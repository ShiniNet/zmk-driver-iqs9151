import { MetaError, NoResponseError } from "@zmkfirmware/zmk-studio-ts-client";
import { LockState } from "@zmkfirmware/zmk-studio-ts-client/core";
import { ErrorConditions } from "@zmkfirmware/zmk-studio-ts-client/meta";
import { callManagedRpc, type ManagedRpcConnection } from "../studioRpc";
import type { NotificationSubscription } from "../useTrackpadConnection";
import {
  Notification as SettingsNotification,
  Request,
  Response,
  SettingNotificationKind,
  SettingWriteMode,
} from "../proto/custom_settings";
import { IQS9151_SETTINGS_SCHEMA, SCHEMA_BY_KEY, type Lang } from "../settingsSchema";
import {
  SettingWriteRejectedError,
  formatLockedMessage,
  isStreamCorruptedError,
  toStudioLockState,
} from "./settingsErrors";
import {
  PROBE_KEY,
  RPC_TIMEOUT_MS,
  getTransportProfile,
  type TransportProfile,
} from "./settingsProfile";
import {
  decodeGetSnapshotResponse,
  encodeGetSnapshotRequest,
  type DecodedSnapshot,
} from "./settingsSnapshot";
import {
  SOURCE_ALL,
  SOURCE_CENTRAL,
  cloneSourceValuesMap,
  countLoadedEntries,
  extractSettingValue,
  getDirtyKeysBySource,
  getModifiedFromDefaultKeysBySource,
  hasUnsavedInSources,
  sleep,
  upsertSettingToMap,
  withTimeout,
  type DefaultValuesCache,
  type ImportTask,
  type LoadProgress,
  type SourceValuesMap,
  type StudioLockState,
} from "./types";

type OnNotificationFn = (subscription: NotificationSubscription) => () => void;

export interface SettingsClientConfig {
  connection: ManagedRpcConnection;
  onNotification: OnNotificationFn;
  customSettingsSubIndex: number;
  iqsSubIndex: number;
}

export interface LoadSettingsParams {
  baseValues: SourceValuesMap;
  defaultCache: DefaultValuesCache;
  knownSources: number[];
  targetSources?: number[];
  discoverNodes?: boolean;
  preserveMissingSources?: boolean;
  isCancelled: () => boolean;
  onPartialUpdate?: (values: SourceValuesMap, progress: LoadProgress) => void;
}

export interface MutationParams {
  targetSource: number;
  currentValues: SourceValuesMap;
  defaultCache: DefaultValuesCache;
  isCancelled: () => boolean;
  onPartialUpdate?: (values: SourceValuesMap, progress: LoadProgress) => void;
}

const ALL_SCHEMA_KEYS = IQS9151_SETTINGS_SCHEMA.map((item) => item.key);
const TOTAL_SCHEMA_KEYS = ALL_SCHEMA_KEYS.length;

function getKeysForPrefix(prefix: string): string[] {
  return ALL_SCHEMA_KEYS.filter((key) => key.startsWith(prefix));
}

function hasCachedDefaultsForSource(cache: DefaultValuesCache, src: number): boolean {
  const side = cache[src];
  if (!side) return false;
  return ALL_SCHEMA_KEYS.every((key) => side[key] !== undefined);
}

export class Iqs9151SettingsClient {
  private readonly conn: ManagedRpcConnection;
  private readonly onNotification: OnNotificationFn;
  private readonly customSettingsSubIndex: number;
  private readonly iqsSubIndex: number;
  readonly profile: TransportProfile;

  private snapshotSupport: "unknown" | "supported" | "unsupported" = "unknown";

  constructor(config: SettingsClientConfig) {
    this.conn = config.connection;
    this.onNotification = config.onNotification;
    this.customSettingsSubIndex = config.customSettingsSubIndex;
    this.iqsSubIndex = config.iqsSubIndex;
    this.profile = getTransportProfile(config.connection.transport.kind);
  }

  async getLockState(): Promise<StudioLockState> {
    try {
      const response = await withTimeout(
        callManagedRpc(this.conn, { core: { getLockState: true } }),
        RPC_TIMEOUT_MS,
        "Timed out checking keyboard lock state.",
      );
      return toStudioLockState(response.core?.getLockState as LockState | undefined);
    } catch (err) {
      if (err instanceof MetaError && err.condition === ErrorConditions.RPC_NOT_FOUND) {
        return "unlocked";
      }
      throw err;
    }
  }

  async callCustomSettingsRpc(request: Request): Promise<Response> {
    const payload = Request.encode(request).finish();
    const rpcRes = await withTimeout(
      callManagedRpc(this.conn, {
        custom: {
          call: {
            subsystemIndex: this.customSettingsSubIndex,
            payload,
          },
        },
      }),
      RPC_TIMEOUT_MS,
      "RPC request timed out.",
    );
    const raw = rpcRes.custom?.call?.payload;
    if (!raw) {
      throw new Error("Empty RPC response from keyboard.");
    }
    const decoded = Response.decode(raw);
    if (decoded.error) {
      throw new Error(decoded.error.message || "Firmware rejected the request.");
    }
    return decoded;
  }

  /**
   * Attempts a fast binary bulk snapshot via the shininet__iqs9151 custom RPC
   * subsystem. Marks the connection as unsupported and returns null on legacy
   * firmware so callers seamlessly fall back to cormoran_custom_settings.
   */
  async tryFetchSnapshot(
    targetSource: number,
    includeDefaults: boolean,
    defaultCache: DefaultValuesCache,
  ): Promise<DecodedSnapshot | null> {
    if (this.snapshotSupport === "unsupported") {
      return null;
    }

    const payload = encodeGetSnapshotRequest(targetSource, includeDefaults);
    try {
      const rpcRes = await withTimeout(
        callManagedRpc(this.conn, {
          custom: {
            call: {
              subsystemIndex: this.iqsSubIndex,
              payload,
            },
          },
        }),
        this.profile.snapshotTimeoutMs,
        "Snapshot RPC timed out.",
      );
      const raw = rpcRes.custom?.call?.payload;
      if (!raw || raw.length === 0) {
        this.snapshotSupport = "unsupported";
        return null;
      }
      const decoded = decodeGetSnapshotResponse(raw, defaultCache);
      if (!decoded) {
        this.snapshotSupport = "unsupported";
        return null;
      }
      this.snapshotSupport = "supported";
      return decoded;
    } catch (err) {
      if (isStreamCorruptedError(err)) {
        throw err;
      }
      if (
        err instanceof MetaError ||
        err instanceof NoResponseError ||
        (err instanceof Error && /not found|unsupported|rejected/i.test(err.message))
      ) {
        this.snapshotSupport = "unsupported";
        return null;
      }
      if (this.snapshotSupport === "unknown") {
        this.snapshotSupport = "unsupported";
        return null;
      }
      return null;
    }
  }

  private async fetchListScope(params: {
    targetMap: SourceValuesMap;
    defaultCache: DefaultValuesCache;
    scopeSource: number;
    key?: string;
    keyPrefix?: string;
    requireDefault: boolean;
    quietMs: number;
    overallMs: number;
    isCancelled: () => boolean;
    isComplete: (
      seenSources: Set<number>,
      receivedBySource: Map<number, Set<string>>,
    ) => boolean;
    dynamicQuietMs?: (seenSources: Set<number>) => number;
  }): Promise<void> {
    const seenSources = new Set<number>();
    const receivedBySource = new Map<number, Set<string>>();
    let quietTimer: ReturnType<typeof setTimeout> | undefined;
    let resolved = false;
    let resolveDone = () => {};

    const donePromise = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });

    const finish = () => {
      if (resolved) return;
      resolved = true;
      if (quietTimer) clearTimeout(quietTimer);
      resolveDone();
    };

    const bumpQuiet = () => {
      if (resolved) return;
      if (params.isCancelled() || params.isComplete(seenSources, receivedBySource)) {
        finish();
        return;
      }
      if (quietTimer) clearTimeout(quietTimer);
      const delay = params.dynamicQuietMs
        ? params.dynamicQuietMs(seenSources)
        : params.quietMs;
      quietTimer = setTimeout(finish, delay);
    };

    const unsubscribe = this.onNotification({
      type: "custom",
      subsystemIndex: this.customSettingsSubIndex,
      callback: (customNotif) => {
        if (params.isCancelled()) {
          finish();
          return;
        }
        try {
          const decoded = SettingsNotification.decode(customNotif.payload);
          const item = decoded.setting;
          if (
            item &&
            item.kind === SettingNotificationKind.SETTING_NOTIFICATION_KIND_LIST_ITEM &&
            item.setting &&
            item.setting.customSubsystemIndex === this.iqsSubIndex
          ) {
            if (upsertSettingToMap(params.targetMap, item.setting, params.defaultCache)) {
              const src = item.setting.source ?? 0;
              seenSources.add(src);
              let keys = receivedBySource.get(src);
              if (!keys) {
                keys = new Set<string>();
                receivedBySource.set(src, keys);
              }
              keys.add(item.setting.key);
            }
            bumpQuiet();
          }
        } catch {
          // Ignore unrelated or malformed notifications
        }
      },
    });

    try {
      await this.callCustomSettingsRpc(
        Request.create({
          listSettings: {
            scope: {
              customSubsystemIndex: this.iqsSubIndex,
              source: params.scopeSource,
              ...(params.key !== undefined ? { key: params.key } : {}),
              ...(params.keyPrefix !== undefined ? { keyPrefix: params.keyPrefix } : {}),
            },
            requireMeta: false,
            requireDefault: params.requireDefault,
          },
        }),
      );
      if (params.isCancelled()) return;
      bumpQuiet();
      await withTimeout(donePromise, params.overallMs, "Timed out receiving settings list.");
    } finally {
      if (quietTimer) clearTimeout(quietTimer);
      unsubscribe();
    }
  }

  async fetchSingleKey(
    src: number,
    key: string,
    targetMap: SourceValuesMap,
    defaultCache: DefaultValuesCache,
    isCancelled: () => boolean,
    requireDefault?: boolean,
  ): Promise<boolean | number | undefined> {
    const needDefault =
      requireDefault ?? defaultCache[src]?.[key] === undefined;

    if (src === SOURCE_CENTRAL) {
      const res = await this.callCustomSettingsRpc(
        Request.create({
          getSetting: {
            setting: {
              customSubsystemIndex: this.iqsSubIndex,
              key,
              source: SOURCE_CENTRAL,
            },
            requireMeta: false,
            requireDefault: needDefault,
          },
        }),
      );
      const s = res.getSetting?.setting;
      if (!s) return undefined;
      if (upsertSettingToMap(targetMap, s, defaultCache)) {
        return targetMap[src]?.[key]?.value;
      }
      return undefined;
    }

    await this.fetchListScope({
      targetMap,
      defaultCache,
      scopeSource: src,
      key,
      requireDefault: needDefault,
      quietMs: this.profile.chunkSingleKeyTimeoutMs,
      overallMs: this.profile.chunkOverallTimeoutMs,
      isCancelled,
      isComplete: (_seen, receivedBySource) =>
        Boolean(receivedBySource.get(src)?.has(key)),
    });
    if (!isCancelled()) {
      await sleep(this.profile.chunkPeripheralGapMs);
    }
    return targetMap[src]?.[key]?.value;
  }

  private async fetchSourcesChunked(params: {
    sourcesToFetch: number[];
    nextMap: SourceValuesMap;
    defaultCache: DefaultValuesCache;
    totalTargetSources: number[];
    isCancelled: () => boolean;
    onPartialUpdate?: (values: SourceValuesMap, progress: LoadProgress) => void;
  }): Promise<void> {
    const {
      sourcesToFetch,
      nextMap,
      defaultCache,
      totalTargetSources,
      isCancelled,
      onPartialUpdate,
    } = params;
    const totalExpected = Math.max(1, totalTargetSources.length) * TOTAL_SCHEMA_KEYS;

    const emitProgress = () => {
      if (!onPartialUpdate || isCancelled()) return;
      onPartialUpdate(cloneSourceValuesMap(nextMap), {
        received: countLoadedEntries(nextMap, totalTargetSources),
        total: totalExpected,
      });
    };

    for (const src of sourcesToFetch) {
      if (isCancelled()) return;
      const isCentral = src === SOURCE_CENTRAL;
      const prefixes = isCentral
        ? this.profile.centralPrefixes
        : this.profile.peripheralPrefixes;
      const requireDefault = !hasCachedDefaultsForSource(defaultCache, src);
      const quietMs = isCentral
        ? this.profile.chunkCentralQuietMs
        : this.profile.chunkPeripheralQuietMs;
      const gapMs = isCentral
        ? this.profile.chunkCentralGapMs
        : this.profile.chunkPeripheralGapMs;

      for (const prefix of prefixes) {
        if (isCancelled()) return;
        const prefixKeys = getKeysForPrefix(prefix);
        if (prefixKeys.length === 0) continue;
        if (prefixKeys.every((key) => Boolean(nextMap[src]?.[key]))) continue;

        await this.fetchListScope({
          targetMap: nextMap,
          defaultCache,
          scopeSource: src,
          keyPrefix: prefix,
          requireDefault,
          quietMs,
          overallMs: this.profile.chunkOverallTimeoutMs,
          isCancelled,
          isComplete: (_seen, receivedBySource) => {
            const received = receivedBySource.get(src);
            return Boolean(received && prefixKeys.every((key) => received.has(key)));
          },
        });

        emitProgress();

        if (!isCancelled() && gapMs > 0) {
          await sleep(gapMs);
        }
      }

      // Backfill any individual keys still missing (up to 2 passes).
      for (let pass = 0; pass < 2; pass++) {
        if (isCancelled()) return;
        const missingKeys = ALL_SCHEMA_KEYS.filter((key) => !nextMap[src]?.[key]);
        if (missingKeys.length === 0) break;
        if (!nextMap[src] && (!isCentral || pass > 0)) {
          break;
        }

        if (isCentral) {
          for (const key of missingKeys) {
            if (isCancelled()) return;
            try {
              await this.fetchSingleKey(
                SOURCE_CENTRAL,
                key,
                nextMap,
                defaultCache,
                isCancelled,
                requireDefault,
              );
            } catch {
              // Ignore single-key fallback error and continue
            }
          }
          emitProgress();
        } else {
          await sleep(80);
          for (const key of missingKeys) {
            if (isCancelled()) return;
            await this.fetchSingleKey(
              src,
              key,
              nextMap,
              defaultCache,
              isCancelled,
              requireDefault,
            );
          }
          emitProgress();
        }
      }
    }
  }

  private async runNodeProbe(params: {
    nextMap: SourceValuesMap;
    defaultCache: DefaultValuesCache;
    requiredSources: number[];
    initialQuietOverrideMs?: number;
    isCancelled: () => boolean;
  }): Promise<void> {
    const { nextMap, defaultCache, requiredSources, initialQuietOverrideMs, isCancelled } =
      params;
    const initialQuiet = initialQuietOverrideMs ?? this.profile.probeInitialQuietMs;
    await this.fetchListScope({
      targetMap: nextMap,
      defaultCache,
      scopeSource: SOURCE_ALL,
      key: PROBE_KEY,
      requireDefault: true,
      quietMs: requiredSources.length > 0 ? this.profile.probeKnownQuietMs : initialQuiet,
      overallMs: this.profile.chunkOverallTimeoutMs,
      isCancelled,
      isComplete: (seen) =>
        requiredSources.length > 0 && requiredSources.every((src) => seen.has(src)),
      dynamicQuietMs: (seen) => {
        if (requiredSources.length > 0) {
          return requiredSources.every((src) => seen.has(src))
            ? 0
            : this.profile.probeKnownQuietMs;
        }
        return seen.size >= 2 ? this.profile.probeExtraNodeQuietMs : initialQuiet;
      },
    });
  }

  async loadSettings(params: LoadSettingsParams): Promise<SourceValuesMap | null> {
    const {
      baseValues,
      defaultCache,
      knownSources,
      targetSources: requestedSources,
      discoverNodes = false,
      preserveMissingSources = false,
      isCancelled,
      onPartialUpdate,
    } = params;

    const isPartialScope = Boolean(requestedSources && requestedSources.length > 0);
    const nextMap: SourceValuesMap = isPartialScope ? cloneSourceValuesMap(baseValues) : {};
    if (isPartialScope && requestedSources) {
      for (const src of requestedSources) {
        delete nextMap[src];
      }
    }

    // Fast path (Phase 2): try compact binary snapshot RPC on shininet__iqs9151.
    const snapshotTarget =
      requestedSources && requestedSources.length === 1
        ? requestedSources[0]
        : SOURCE_ALL;
    const sourcesToCheckDefaults =
      requestedSources && requestedSources.length > 0
        ? requestedSources
        : knownSources.length > 0
          ? knownSources
          : [SOURCE_CENTRAL];
    const needDefaults =
      knownSources.length === 0 ||
      sourcesToCheckDefaults.some((src) => !hasCachedDefaultsForSource(defaultCache, src));

    const snap = await this.tryFetchSnapshot(snapshotTarget, needDefaults, defaultCache);
    if (isCancelled()) return null;

    if (snap && snap.sources.length > 0) {
      for (const src of snap.sources) {
        if (!isPartialScope || requestedSources!.includes(src)) {
          nextMap[src] = snap.valuesBySource[src];
        }
      }

      const expectedList = isPartialScope
        ? requestedSources!
        : Array.from(new Set<number>([...snap.sources, ...knownSources])).sort((a, b) => a - b);

      // Retry any known source missing from the first snapshot (e.g., transient BLE drop
      // or mixed new-central / legacy-peripheral firmware).
      const missingAfterSnap = expectedList.filter((src) => !nextMap[src]);
      if (missingAfterSnap.length > 0) {
        await sleep(this.profile.reloadMissingSourceRetryDelayMs);
        if (isCancelled()) return null;

        for (const src of missingAfterSnap) {
          const retrySnap = await this.tryFetchSnapshot(
            src,
            !hasCachedDefaultsForSource(defaultCache, src),
            defaultCache,
          );
          if (isCancelled()) return null;
          if (retrySnap?.valuesBySource[src]) {
            nextMap[src] = retrySnap.valuesBySource[src];
          }
        }

        const stillMissing = expectedList.filter((src) => !nextMap[src]);
        if (stillMissing.length > 0) {
          // Legacy peripheral fallback via cormoran_custom_settings.
          await this.fetchSourcesChunked({
            sourcesToFetch: stillMissing,
            nextMap,
            defaultCache,
            totalTargetSources: expectedList,
            isCancelled,
            onPartialUpdate,
          });
          if (isCancelled()) return null;
        }
      } else if (!isPartialScope && knownSources.length === 0 && snap.sources.length === 1) {
        // Initial connect with only 1 node from snapshot: quick probe in case a legacy
        // peripheral (without snapshot relay support) is attached.
        const probeMap: SourceValuesMap = {};
        await this.runNodeProbe({
          nextMap: probeMap,
          defaultCache,
          requiredSources: [],
          initialQuietOverrideMs: 450,
          isCancelled,
        });
        if (isCancelled()) return null;
        const extraLegacySources = Object.keys(probeMap)
          .map(Number)
          .filter((src) => !nextMap[src])
          .sort((a, b) => a - b);
        if (extraLegacySources.length > 0) {
          for (const src of extraLegacySources) {
            nextMap[src] = probeMap[src];
          }
          const allSources = Array.from(
            new Set<number>([...Object.keys(nextMap).map(Number)]),
          ).sort((a, b) => a - b);
          onPartialUpdate?.(cloneSourceValuesMap(nextMap), {
            received: countLoadedEntries(nextMap, allSources),
            total: allSources.length * TOTAL_SCHEMA_KEYS,
          });
          await this.fetchSourcesChunked({
            sourcesToFetch: extraLegacySources,
            nextMap,
            defaultCache,
            totalTargetSources: allSources,
            isCancelled,
            onPartialUpdate,
          });
          if (isCancelled()) return null;
        }
      }

      if (preserveMissingSources) {
        for (const src of knownSources) {
          if (!nextMap[src] && baseValues[src]) {
            nextMap[src] = baseValues[src];
          }
        }
      }

      const finalSources = Object.keys(nextMap)
        .map(Number)
        .sort((a, b) => a - b);
      onPartialUpdate?.(cloneSourceValuesMap(nextMap), {
        received: countLoadedEntries(nextMap, finalSources),
        total: Math.max(1, finalSources.length) * TOTAL_SCHEMA_KEYS,
      });
      return nextMap;
    }

    // Fallback path (Phase 1): optimized chunked cormoran_custom_settings loading.
    let sourcesToLoad: number[];
    if (isPartialScope && requestedSources) {
      sourcesToLoad = [...requestedSources].sort((a, b) => a - b);
    } else if (knownSources.length > 0 && !discoverNodes) {
      sourcesToLoad = [...knownSources].sort((a, b) => a - b);
    } else {
      await this.runNodeProbe({
        nextMap,
        defaultCache,
        requiredSources: knownSources,
        isCancelled,
      });
      if (isCancelled()) return null;

      const missingProbeSources = knownSources.filter((src) => !nextMap[src]);
      if (missingProbeSources.length > 0) {
        await sleep(this.profile.reloadMissingSourceRetryDelayMs);
        if (isCancelled()) return null;
        await this.runNodeProbe({
          nextMap,
          defaultCache,
          requiredSources: missingProbeSources,
          isCancelled,
        });
        if (isCancelled()) return null;
      }

      const discovered = Array.from(
        new Set<number>([...Object.keys(nextMap).map(Number), ...knownSources]),
      ).sort((a, b) => a - b);
      sourcesToLoad = discovered.length > 0 ? discovered : [SOURCE_CENTRAL];

      if (this.profile.postProbeGapMs > 0) {
        await sleep(this.profile.postProbeGapMs);
      }
    }

    if (isCancelled()) return null;

    await this.fetchSourcesChunked({
      sourcesToFetch: sourcesToLoad,
      nextMap,
      defaultCache,
      totalTargetSources: sourcesToLoad,
      isCancelled,
      onPartialUpdate,
    });
    if (isCancelled()) return null;

    const stillMissingSources = knownSources.filter(
      (src) => !nextMap[src] || Object.keys(nextMap[src]).length === 0,
    );
    if (
      (preserveMissingSources || Object.keys(nextMap).length === 0) &&
      stillMissingSources.length > 0
    ) {
      for (const src of stillMissingSources) {
        if (baseValues[src]) {
          nextMap[src] = baseValues[src];
        }
      }
    }

    return nextMap;
  }

  async writeSettingMemory(
    key: string,
    value: boolean | number,
    targetSource: number,
    checkLockOnZeroAffected: () => Promise<StudioLockState>,
  ): Promise<void> {
    const schema = SCHEMA_BY_KEY[key];
    if (!schema) return;
    const res = await this.callCustomSettingsRpc(
      Request.create({
        writeSetting: {
          setting: {
            customSubsystemIndex: this.iqsSubIndex,
            key,
            source: targetSource,
          },
          value:
            schema.type === "bool"
              ? { boolValue: Boolean(value) }
              : { int32Value: Math.round(Number(value)) },
          mode: SettingWriteMode.SETTING_WRITE_MODE_MEMORY,
        },
      }),
    );
    const targetsLocalCentral =
      targetSource === SOURCE_CENTRAL || targetSource === SOURCE_ALL;
    if (targetsLocalCentral && res.status && res.status.affectedCount === 0) {
      const currentLock = await checkLockOnZeroAffected();
      throw new SettingWriteRejectedError(
        res.status.message || "Firmware did not apply the setting change.",
        currentLock === "locked",
      );
    }
  }

  /**
   * Writes a setting to RAM and, when the target includes one or more split
   * peripherals, waits for peripheral VALUE_UPDATED ACK(s) plus a brief
   * post-ACK pacing gap so rapid consecutive edits never overflow the BLE
   * Split Relay queue.
   */
  async writeSettingMemoryPaced(
    key: string,
    value: boolean | number,
    targetSource: number,
    expectedPeripheralSources: number[],
    checkLockOnZeroAffected: () => Promise<StudioLockState>,
  ): Promise<void> {
    const peripheralTargets = expectedPeripheralSources.filter(
      (src) => src !== SOURCE_CENTRAL,
    );
    if (peripheralTargets.length === 0) {
      await this.writeSettingMemory(key, value, targetSource, checkLockOnZeroAffected);
      return;
    }

    const expectedSet = new Set<number>(peripheralTargets);
    const ackedSources = new Set<number>();
    let resolved = false;
    let resolveAck = () => {};
    const ackPromise = new Promise<void>((resolve) => {
      resolveAck = resolve;
    });

    const unsubscribe = this.onNotification({
      type: "custom",
      subsystemIndex: this.customSettingsSubIndex,
      callback: (customNotif) => {
        if (resolved) return;
        try {
          const decoded = SettingsNotification.decode(customNotif.payload);
          const item = decoded.setting;
          if (
            item &&
            item.kind === SettingNotificationKind.SETTING_NOTIFICATION_KIND_VALUE_UPDATED &&
            item.setting &&
            item.setting.customSubsystemIndex === this.iqsSubIndex &&
            item.setting.key === key
          ) {
            const src = item.setting.source ?? 0;
            if (expectedSet.has(src)) {
              ackedSources.add(src);
              if (ackedSources.size >= expectedSet.size) {
                resolved = true;
                resolveAck();
              }
            }
          }
        } catch {
          // Ignore unrelated or malformed notifications
        }
      },
    });

    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      await this.writeSettingMemory(key, value, targetSource, checkLockOnZeroAffected);
      await Promise.race([
        ackPromise,
        new Promise<void>((resolve) => {
          timeoutId = setTimeout(resolve, this.profile.peripheralWriteAckTimeoutMs);
        }),
      ]);
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      unsubscribe();
    }

    const allAcked = ackedSources.size >= expectedSet.size;
    const postAckMs = this.profile.peripheralWritePostAckMs;
    await sleep(allAcked ? postAckMs : Math.max(postAckMs, 160));
  }

  async writeImportTaskWithAck(
    task: ImportTask,
    postAckMs: number,
    lang: Lang,
    checkLockOnZeroAffected: () => Promise<StudioLockState>,
    onConfirmed: (
      src: number,
      key: string,
      value: boolean | number,
      hasUnsavedValue: boolean,
      matchedExpected: boolean,
    ) => void,
  ): Promise<void> {
    if (task.src === SOURCE_CENTRAL) {
      await this.writeSettingMemory(
        task.key,
        task.value,
        task.src,
        checkLockOnZeroAffected,
      );
      onConfirmed(task.src, task.key, task.value, true, true);
      await sleep(this.profile.centralImportWriteGapMs);
      return;
    }

    let acked = false;
    let resolveAck = () => {};
    const ackPromise = new Promise<void>((resolve) => {
      resolveAck = resolve;
    });

    const unsubscribe = this.onNotification({
      type: "custom",
      subsystemIndex: this.customSettingsSubIndex,
      callback: (customNotif) => {
        if (acked) return;
        try {
          const decoded = SettingsNotification.decode(customNotif.payload);
          const item = decoded.setting;
          if (
            item &&
            item.kind === SettingNotificationKind.SETTING_NOTIFICATION_KIND_VALUE_UPDATED &&
            item.setting &&
            item.setting.customSubsystemIndex === this.iqsSubIndex &&
            (item.setting.source ?? 0) === task.src &&
            item.setting.key === task.key
          ) {
            const parsedVal = extractSettingValue(item.setting);
            if (parsedVal !== undefined) {
              onConfirmed(
                task.src,
                task.key,
                parsedVal,
                Boolean(item.setting.hasUnsavedValue),
                parsedVal === task.value,
              );
            }
            acked = true;
            resolveAck();
          }
        } catch {
          // Ignore unrelated or malformed notifications
        }
      },
    });

    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      await this.writeSettingMemory(
        task.key,
        task.value,
        task.src,
        checkLockOnZeroAffected,
      );
      await Promise.race([
        ackPromise,
        new Promise<void>((resolve) => {
          timeoutId = setTimeout(resolve, this.profile.peripheralWriteAckTimeoutMs);
        }),
      ]);
    } catch (err) {
      if (err instanceof SettingWriteRejectedError && err.isLockError) {
        throw new SettingWriteRejectedError(formatLockedMessage(lang), true);
      }
      throw err;
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      unsubscribe();
    }
    await sleep(acked ? postAckMs : Math.max(postAckMs, 160));
  }

  /**
   * Collects peripheral notifications of a specific kind (SAVED / DISCARDED / RESET)
   * while executing a mutation RPC, updating nextMap in-place and returning received keys.
   */
  private async runMutationCollectingPeripheralNotifs(params: {
    rpcRequest: Request;
    expectedKind: SettingNotificationKind;
    waitMs: number;
    expectedKeysBySource: Map<number, Set<string>>;
    nextMap: SourceValuesMap;
    defaultCache: DefaultValuesCache;
    isCancelled: () => boolean;
  }): Promise<Map<number, Set<string>>> {
    const received = new Map<number, Set<string>>();
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let resolveWait = () => {};
    const waitPromise = new Promise<void>((resolve) => {
      resolveWait = resolve;
    });

    const isAllExpectedReceived = (): boolean => {
      let hasAnyExpected = false;
      for (const [src, keys] of params.expectedKeysBySource.entries()) {
        if (src === SOURCE_CENTRAL || keys.size === 0) continue;
        hasAnyExpected = true;
        const got = received.get(src);
        if (!got) return false;
        for (const k of keys) {
          if (!got.has(k)) return false;
        }
      }
      return hasAnyExpected;
    };

    const finish = () => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolveWait();
    };

    const unsubscribe = this.onNotification({
      type: "custom",
      subsystemIndex: this.customSettingsSubIndex,
      callback: (customNotif) => {
        if (done || params.isCancelled()) return;
        try {
          const decoded = SettingsNotification.decode(customNotif.payload);
          const item = decoded.setting;
          if (
            item &&
            item.kind === params.expectedKind &&
            item.setting &&
            item.setting.customSubsystemIndex === this.iqsSubIndex
          ) {
            if (upsertSettingToMap(params.nextMap, item.setting, params.defaultCache)) {
              const src = item.setting.source ?? 0;
              let set = received.get(src);
              if (!set) {
                set = new Set<string>();
                received.set(src, set);
              }
              set.add(item.setting.key);
              if (isAllExpectedReceived()) {
                finish();
              }
            }
          }
        } catch {
          // Ignore unrelated or malformed notifications
        }
      },
    });

    try {
      await this.callCustomSettingsRpc(params.rpcRequest);
      if (params.isCancelled()) return received;
      if (params.waitMs > 0 && !done) {
        timer = setTimeout(finish, params.waitMs);
        await waitPromise;
      }
    } finally {
      if (timer) clearTimeout(timer);
      unsubscribe();
    }
    return received;
  }

  private resolveTargetedSources(
    targetSource: number,
    currentValues: SourceValuesMap,
  ): number[] {
    const known = Object.keys(currentValues)
      .map(Number)
      .sort((a, b) => a - b);
    if (targetSource === SOURCE_ALL) {
      return known.length > 0 ? known : [SOURCE_CENTRAL];
    }
    return [targetSource];
  }

  private async verifyOrReloadSources(params: {
    targeted: number[];
    keysToVerifyBySource: Map<number, string[]>;
    alreadyConfirmedBySource?: Map<number, Set<string>>;
    nextMap: SourceValuesMap;
    defaultCache: DefaultValuesCache;
    knownSources: number[];
    isCancelled: () => boolean;
    onPartialUpdate?: (values: SourceValuesMap, progress: LoadProgress) => void;
  }): Promise<SourceValuesMap | null> {
    const {
      targeted,
      keysToVerifyBySource,
      alreadyConfirmedBySource,
      nextMap,
      defaultCache,
      knownSources,
      isCancelled,
      onPartialUpdate,
    } = params;

    // Fast path: if snapshot RPC is supported, refresh targeted sources in 1 round-trip.
    if (this.snapshotSupport === "supported") {
      return await this.loadSettings({
        baseValues: nextMap,
        defaultCache,
        knownSources,
        targetSources: targeted,
        preserveMissingSources: true,
        isCancelled,
        onPartialUpdate,
      });
    }

    // Legacy firmware path: verify only affected keys when small, otherwise reload only targeted sources.
    const sourcesNeedingChunkReload: number[] = [];
    for (const src of targeted) {
      if (isCancelled()) return null;
      const confirmed = alreadyConfirmedBySource?.get(src);
      const pending = (keysToVerifyBySource.get(src) ?? []).filter(
        (key) => !confirmed?.has(key),
      );
      if (pending.length === 0) continue;

      if (pending.length <= this.profile.diffReloadMaxKeysPerSource) {
        for (const key of pending) {
          if (isCancelled()) return null;
          await this.fetchSingleKey(src, key, nextMap, defaultCache, isCancelled);
        }
      } else {
        sourcesNeedingChunkReload.push(src);
      }
    }

    if (sourcesNeedingChunkReload.length > 0) {
      const reloaded = await this.loadSettings({
        baseValues: nextMap,
        defaultCache,
        knownSources,
        targetSources: sourcesNeedingChunkReload,
        preserveMissingSources: true,
        isCancelled,
        onPartialUpdate,
      });
      if (!reloaded) return null;
      return reloaded;
    }

    return nextMap;
  }

  async saveSettingsSmart(params: MutationParams): Promise<SourceValuesMap | null> {
    const { targetSource, currentValues, defaultCache, isCancelled, onPartialUpdate } = params;
    const knownSources = Object.keys(currentValues).map(Number).sort((a, b) => a - b);
    const targeted = this.resolveTargetedSources(targetSource, currentValues);
    const includesPeripheral = targeted.some((src) => src !== SOURCE_CENTRAL);
    const dirtyBySource = getDirtyKeysBySource(currentValues, targeted);
    const expectedSets = new Map<number, Set<string>>();
    for (const [src, keys] of dirtyBySource.entries()) {
      expectedSets.set(src, new Set(keys));
    }

    const nextMap = cloneSourceValuesMap(currentValues);

    const runSave = async (src: number, waitForNotifs: boolean) => {
      const req = Request.create({
        saveSettings: {
          scope: {
            customSubsystemIndex: this.iqsSubIndex,
            source: src,
          },
        },
      });
      if (this.snapshotSupport === "supported" || !waitForNotifs) {
        await this.callCustomSettingsRpc(req);
        if (src !== SOURCE_CENTRAL) {
          await sleep(
            this.snapshotSupport === "supported"
              ? this.profile.peripheralSnapshotMutationSettleMs
              : this.profile.peripheralPostMutationSettleMs,
          );
        }
        return new Map<number, Set<string>>();
      }
      return await this.runMutationCollectingPeripheralNotifs({
        rpcRequest: req,
        expectedKind: SettingNotificationKind.SETTING_NOTIFICATION_KIND_SAVED,
        waitMs: this.profile.peripheralMutationNotifWaitMs,
        expectedKeysBySource: expectedSets,
        nextMap,
        defaultCache,
        isCancelled,
      });
    };

    const confirmed = await runSave(targetSource, includesPeripheral);
    if (isCancelled()) return null;

    let result = await this.verifyOrReloadSources({
      targeted,
      keysToVerifyBySource: dirtyBySource,
      alreadyConfirmedBySource: confirmed,
      nextMap,
      defaultCache,
      knownSources,
      isCancelled,
      onPartialUpdate,
    });
    if (!result || isCancelled()) return null;

    // Retry once for any peripheral whose save relay packet was dropped over BLE.
    if (includesPeripheral) {
      const stillDirty = targeted.filter(
        (src) => src !== SOURCE_CENTRAL && hasUnsavedInSources(result!, [src]),
      );
      if (stillDirty.length > 0) {
        for (const src of stillDirty) {
          await runSave(src, false);
          if (isCancelled()) return null;
        }
        const retryDirty = getDirtyKeysBySource(result, stillDirty);
        result = await this.verifyOrReloadSources({
          targeted: stillDirty,
          keysToVerifyBySource: retryDirty,
          nextMap: result,
          defaultCache,
          knownSources,
          isCancelled,
          onPartialUpdate,
        });
      }
    }

    return result;
  }

  async discardSettingsSmart(params: MutationParams): Promise<SourceValuesMap | null> {
    const { targetSource, currentValues, defaultCache, isCancelled, onPartialUpdate } = params;
    const knownSources = Object.keys(currentValues).map(Number).sort((a, b) => a - b);
    const targeted = this.resolveTargetedSources(targetSource, currentValues);
    const includesPeripheral = targeted.some((src) => src !== SOURCE_CENTRAL);
    const dirtyBySource = getDirtyKeysBySource(currentValues, targeted);
    const expectedSets = new Map<number, Set<string>>();
    for (const [src, keys] of dirtyBySource.entries()) {
      expectedSets.set(src, new Set(keys));
    }

    const nextMap = cloneSourceValuesMap(currentValues);

    const runDiscard = async (src: number, waitForNotifs: boolean) => {
      const req = Request.create({
        discardSettings: {
          scope: {
            customSubsystemIndex: this.iqsSubIndex,
            source: src,
          },
        },
      });
      if (this.snapshotSupport === "supported" || !waitForNotifs) {
        await this.callCustomSettingsRpc(req);
        if (src !== SOURCE_CENTRAL) {
          await sleep(
            this.snapshotSupport === "supported"
              ? this.profile.peripheralSnapshotMutationSettleMs
              : this.profile.peripheralPostMutationSettleMs,
          );
        }
        return new Map<number, Set<string>>();
      }
      return await this.runMutationCollectingPeripheralNotifs({
        rpcRequest: req,
        expectedKind: SettingNotificationKind.SETTING_NOTIFICATION_KIND_DISCARDED,
        waitMs: this.profile.peripheralMutationNotifWaitMs,
        expectedKeysBySource: expectedSets,
        nextMap,
        defaultCache,
        isCancelled,
      });
    };

    const confirmed = await runDiscard(targetSource, includesPeripheral);
    if (isCancelled()) return null;

    let result = await this.verifyOrReloadSources({
      targeted,
      keysToVerifyBySource: dirtyBySource,
      alreadyConfirmedBySource: confirmed,
      nextMap,
      defaultCache,
      knownSources,
      isCancelled,
      onPartialUpdate,
    });
    if (!result || isCancelled()) return null;

    // Retry once for any peripheral whose discard relay packet was dropped over BLE.
    if (includesPeripheral) {
      const stillDirty = targeted.filter(
        (src) => src !== SOURCE_CENTRAL && hasUnsavedInSources(result!, [src]),
      );
      if (stillDirty.length > 0) {
        for (const src of stillDirty) {
          await runDiscard(src, false);
          if (isCancelled()) return null;
        }
        const retryDirty = getDirtyKeysBySource(result, stillDirty);
        result = await this.verifyOrReloadSources({
          targeted: stillDirty,
          keysToVerifyBySource: retryDirty,
          nextMap: result,
          defaultCache,
          knownSources,
          isCancelled,
          onPartialUpdate,
        });
      }
    }

    return result;
  }

  async resetSettingsSmart(params: MutationParams): Promise<SourceValuesMap | null> {
    const { targetSource, currentValues, defaultCache, isCancelled, onPartialUpdate } = params;
    const knownSources = Object.keys(currentValues).map(Number).sort((a, b) => a - b);
    const targeted = this.resolveTargetedSources(targetSource, currentValues);
    const includesPeripheral = targeted.some((src) => src !== SOURCE_CENTRAL);
    const modifiedBySource = getModifiedFromDefaultKeysBySource(currentValues, targeted);
    const expectedSets = new Map<number, Set<string>>();
    for (const [src, keys] of modifiedBySource.entries()) {
      expectedSets.set(src, new Set(keys));
    }

    const nextMap = cloneSourceValuesMap(currentValues);

    const runReset = async (src: number, waitForNotifs: boolean) => {
      const req = Request.create({
        resetSettings: {
          scope: {
            customSubsystemIndex: this.iqsSubIndex,
            source: src,
          },
        },
      });
      if (this.snapshotSupport === "supported" || !waitForNotifs) {
        await this.callCustomSettingsRpc(req);
        if (src !== SOURCE_CENTRAL) {
          await sleep(
            this.snapshotSupport === "supported"
              ? this.profile.peripheralSnapshotMutationSettleMs
              : this.profile.peripheralPostMutationSettleMs,
          );
        }
        return new Map<number, Set<string>>();
      }
      return await this.runMutationCollectingPeripheralNotifs({
        rpcRequest: req,
        expectedKind: SettingNotificationKind.SETTING_NOTIFICATION_KIND_RESET,
        waitMs: this.profile.peripheralMutationNotifWaitMs,
        expectedKeysBySource: expectedSets,
        nextMap,
        defaultCache,
        isCancelled,
      });
    };

    const confirmed = await runReset(targetSource, includesPeripheral);
    if (isCancelled()) return null;

    let result = await this.verifyOrReloadSources({
      targeted,
      keysToVerifyBySource: modifiedBySource,
      alreadyConfirmedBySource: confirmed,
      nextMap,
      defaultCache,
      knownSources,
      isCancelled,
      onPartialUpdate,
    });
    if (!result || isCancelled()) return null;

    // Retry once for any peripheral that still differs from default after reset over BLE.
    if (includesPeripheral) {
      const stillNonDefault = targeted.filter((src) => {
        if (src === SOURCE_CENTRAL) return false;
        const mod = getModifiedFromDefaultKeysBySource(result!, [src]).get(src) ?? [];
        return mod.length > 0;
      });
      if (stillNonDefault.length > 0) {
        for (const src of stillNonDefault) {
          await runReset(src, false);
          if (isCancelled()) return null;
        }
        const retryMod = getModifiedFromDefaultKeysBySource(result, stillNonDefault);
        result = await this.verifyOrReloadSources({
          targeted: stillNonDefault,
          keysToVerifyBySource: retryMod,
          nextMap: result,
          defaultCache,
          knownSources,
          isCancelled,
          onPartialUpdate,
        });
      }
    }

    return result;
  }
}
