import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { MetaError } from "@zmkfirmware/zmk-studio-ts-client";
import { LockState } from "@zmkfirmware/zmk-studio-ts-client/core";
import { ErrorConditions } from "@zmkfirmware/zmk-studio-ts-client/meta";
import { callManagedRpc } from "./studioRpc";
import { TrackpadConnectionContext } from "./useTrackpadConnection";
import {
  Notification as SettingsNotification,
  Request,
  Response,
  Setting,
  SettingNotificationKind,
  SettingWriteMode,
} from "./proto/custom_settings";
import {
  CUSTOM_SETTINGS_SUBSYSTEM_ID,
  IQS9151_SETTINGS_SCHEMA,
  IQS9151_SUBSYSTEM_ID,
  SCHEMA_BY_KEY,
  type Lang,
} from "./settingsSchema";

export const SOURCE_CENTRAL = 0;
export const SOURCE_ALL = 0xffffffff;

export type StudioLockState = "unknown" | "locked" | "unlocked";

export interface SettingEntry {
  key: string;
  source: number;
  value: boolean | number;
  hasUnsavedValue: boolean;
  defaultValue: boolean | number;
}

export type SourceValuesMap = Record<number, Record<string, SettingEntry>>;

const PROBE_KEY = "ptr_rotation_deg";
const LIST_PREFIXES = [
  "ptr_cursor_",
  "ptr_scroll_",
  "ptr_rotation_",
  "in_cursor_",
  "in_scroll_",
  "1f_tap_",
  "1f_drag_",
  "2f_tap_",
  "2f_drag_",
  "2f_scroll_",
  "2f_pinch_",
  "3f_tap_",
  "3f_drag_",
  "3f_swipe_",
] as const;

const PROBE_INITIAL_QUIET_MS = 1200;
const PROBE_KNOWN_QUIET_MS = 1600;
const PROBE_EXTRA_NODE_QUIET_MS = 350;
const CHUNK_CENTRAL_QUIET_MS = 700;
const CHUNK_PERIPHERAL_QUIET_MS = 1000;
const CHUNK_SINGLE_KEY_TIMEOUT_MS = 1400;
const CHUNK_OVERALL_TIMEOUT_MS = 4500;
const CHUNK_CENTRAL_GAP_MS = 60;
const CHUNK_PERIPHERAL_GAP_MS = 100;
const RPC_TIMEOUT_MS = 6000;
const WRITE_DEBOUNCE_MS = 250;
const CENTRAL_IMPORT_WRITE_GAP_MS = 30;
const PERIPHERAL_WRITE_ACK_TIMEOUT_MS = 1200;
const PERIPHERAL_WRITE_POST_ACK_MS = 60;
const PERIPHERAL_RETRY_POST_ACK_MS = 120;
const PERIPHERAL_POST_WRITE_SETTLE_MS = 400;
const PERIPHERAL_POST_MUTATION_SETTLE_MS = 600;
const RELOAD_MISSING_SOURCE_RETRY_DELAY_MS = 500;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function upsertSettingToMap(map: SourceValuesMap, s: Setting): boolean {
  const schema = SCHEMA_BY_KEY[s.key];
  const parsedVal = extractSettingValue(s);
  if (!schema || parsedVal === undefined) return false;
  const src = s.source ?? 0;
  if (!map[src]) map[src] = {};
  const defVal =
    s.defaultValue?.boolValue ??
    s.defaultValue?.int32Value ??
    schema.defaultValue;
  map[src][s.key] = {
    key: s.key,
    source: src,
    value: parsedVal,
    hasUnsavedValue: Boolean(s.hasUnsavedValue),
    defaultValue: defVal,
  };
  return true;
}

function hasUnsavedInSources(map: SourceValuesMap, targetSources: number[]): boolean {
  return targetSources.some((src) =>
    Object.values(map[src] ?? {}).some((entry) => entry.hasUnsavedValue),
  );
}

function extractSettingValue(setting: Setting): boolean | number | undefined {
  const v = setting.value;
  if (!v) return undefined;
  if (v.boolValue !== undefined) return v.boolValue;
  if (v.int32Value !== undefined) return v.int32Value;
  return undefined;
}

function buildDemoState(): SourceValuesMap {
  const makeSide = (source: number): Record<string, SettingEntry> => {
    const map: Record<string, SettingEntry> = {};
    for (const item of IQS9151_SETTINGS_SCHEMA) {
      map[item.key] = {
        key: item.key,
        source,
        value: item.defaultValue,
        hasUnsavedValue: false,
        defaultValue: item.defaultValue,
      };
    }
    return map;
  };
  return {
    0: makeSide(0),
    1: makeSide(1),
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number, msg: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(msg)), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function toStudioLockState(state: LockState | undefined): StudioLockState {
  if (state === LockState.ZMK_STUDIO_CORE_LOCK_STATE_LOCKED) return "locked";
  if (state === LockState.ZMK_STUDIO_CORE_LOCK_STATE_UNLOCKED) return "unlocked";
  return "unknown";
}

class SettingWriteRejectedError extends Error {
  readonly isLockError: boolean;
  constructor(message: string, isLockError = false) {
    super(message);
    this.name = "SettingWriteRejectedError";
    this.isLockError = isLockError;
  }
}

function isStreamCorruptedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /Expected SoF|Unexpected SoF|ReadableStream|locked to a reader|GATT|No response/i.test(
    msg,
  );
}

function isLockRelatedError(err: unknown): boolean {
  if (err instanceof SettingWriteRejectedError) return err.isLockError;
  if (err instanceof MetaError && err.condition === ErrorConditions.UNLOCK_REQUIRED) {
    return true;
  }
  if (isStreamCorruptedError(err)) return false;
  const msg = err instanceof Error ? err.message : String(err);
  return /unlock|locked|permission|denied|unauthoriz|secure/i.test(msg);
}

function formatLockedMessage(lang: Lang): string {
  return lang === "ja"
    ? "キーボードがロックされているため変更を反映できません。キーボードの Studio Unlock キー（&studio_unlock）を押してから再度お試しください。"
    : "Keyboard is locked so changes cannot be applied. Press your keyboard's Studio Unlock key (&studio_unlock) and try again.";
}

function formatStreamErrorMessage(lang: Lang): string {
  return lang === "ja"
    ? "通信フレームが乱れたか接続が途切れました（BLE 通信混雑など）。一度「切断」してから再接続してください。"
    : "Communication stream was interrupted (e.g. BLE congestion). Please disconnect and reconnect.";
}

function formatRpcError(err: unknown, lang: Lang): string {
  if (isStreamCorruptedError(err)) {
    return formatStreamErrorMessage(lang);
  }
  if (isLockRelatedError(err)) {
    return formatLockedMessage(lang);
  }
  return err instanceof Error ? err.message : String(err);
}

export function useIqs9151Settings(demoMode: boolean, lang: Lang) {
  const zmkApp = useContext(TrackpadConnectionContext);
  const [valuesBySource, setValuesBySource] = useState<SourceValuesMap>(() =>
    demoMode ? buildDemoState() : {},
  );
  const [lockState, setLockState] = useState<StudioLockState>(() =>
    demoMode ? "unlocked" : "unknown",
  );
  const [isCheckingLock, setIsCheckingLock] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isMutating, setIsMutating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [pendingKeys, setPendingKeys] = useState<Record<string, boolean>>({});
  const debounceTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const loadSeqRef = useRef(0);
  const lockSeqRef = useRef(0);
  const lockStateRef = useRef<StudioLockState>(lockState);
  const valuesBySourceRef = useRef<SourceValuesMap>(valuesBySource);
  const langRef = useRef<Lang>(lang);
  langRef.current = lang;
  lockStateRef.current = lockState;
  valuesBySourceRef.current = valuesBySource;

  const connection = zmkApp?.state.connection ?? null;
  const onNotification = zmkApp?.onNotification;
  const customSettingsSubIndex = zmkApp?.findSubsystem(CUSTOM_SETTINGS_SUBSYSTEM_ID)?.index;
  const iqsSubIndex = zmkApp?.findSubsystem(IQS9151_SUBSYSTEM_ID)?.index;
  const isConnected = demoMode || Boolean(connection);
  const isSupported =
    demoMode || (customSettingsSubIndex !== undefined && iqsSubIndex !== undefined);
  const isSupportedRef = useRef(isSupported);
  isSupportedRef.current = isSupported;
  const isLocked = !demoMode && lockState === "locked";
  const canEdit = demoMode || lockState === "unlocked";

  useEffect(() => {
    if (demoMode) {
      loadSeqRef.current += 1;
      lockSeqRef.current += 1;
      setValuesBySource(buildDemoState());
      setLockState("unlocked");
      setIsCheckingLock(false);
      setIsLoading(false);
      setError(null);
    } else if (!connection) {
      loadSeqRef.current += 1;
      lockSeqRef.current += 1;
      setValuesBySource({});
      setLockState("unknown");
      setIsCheckingLock(false);
      setIsLoading(false);
      setError(null);
      setStatusMessage(null);
    }
  }, [demoMode, connection]);

  useEffect(() => {
    const timers = debounceTimers.current;
    return () => {
      loadSeqRef.current += 1;
      lockSeqRef.current += 1;
      timers.forEach((t) => clearTimeout(t));
      timers.clear();
    };
  }, []);

  const refreshLockState = useCallback(async (): Promise<StudioLockState> => {
    if (demoMode) {
      setLockState("unlocked");
      return "unlocked";
    }
    if (!connection) {
      setLockState("unknown");
      return "unknown";
    }
    const seq = ++lockSeqRef.current;
    setIsCheckingLock(true);
    try {
      const response = await withTimeout(
        callManagedRpc(connection, { core: { getLockState: true } }),
        RPC_TIMEOUT_MS,
        "Timed out checking keyboard lock state.",
      );
      if (lockSeqRef.current !== seq) {
        return lockStateRef.current;
      }
      const next = toStudioLockState(response.core?.getLockState);
      setLockState(next);
      return next;
    } catch (err) {
      if (lockSeqRef.current !== seq) {
        return lockStateRef.current;
      }
      if (err instanceof MetaError && err.condition === ErrorConditions.RPC_NOT_FOUND) {
        setLockState("unlocked");
        return "unlocked";
      }
      console.warn("Failed to query Studio lock state:", err);
      return lockStateRef.current;
    } finally {
      if (lockSeqRef.current === seq) {
        setIsCheckingLock(false);
      }
    }
  }, [demoMode, connection]);

  const callRpc = useCallback(
    async (request: Request): Promise<Response> => {
      if (!connection || customSettingsSubIndex === undefined) {
        throw new Error("Custom settings RPC subsystem is not available.");
      }
      const payload = Request.encode(request).finish();
      const rpcRes = await withTimeout(
        callManagedRpc(connection, {
          custom: {
            call: {
              subsystemIndex: customSettingsSubIndex,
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
    },
    [connection, customSettingsSubIndex],
  );

  const loadSettings = useCallback(
    async (options?: {
      preserveError?: boolean;
      expectedSources?: number[];
      preserveMissingSources?: boolean;
    }): Promise<SourceValuesMap | null> => {
      if (demoMode) {
        setStatusMessage("Demo settings loaded.");
        return valuesBySourceRef.current;
      }
      if (!onNotification || customSettingsSubIndex === undefined || iqsSubIndex === undefined) {
        return null;
      }

      const seq = ++loadSeqRef.current;
      const prevValues = valuesBySourceRef.current;
      const knownSources =
        options?.expectedSources ??
        Object.keys(prevValues)
          .map(Number)
          .sort((a, b) => a - b);

      setIsLoading(true);
      if (!options?.preserveError) {
        setError(null);
      }

      const nextMap: SourceValuesMap = {};

      const fetchListScope = async (params: {
        scopeSource: number;
        key?: string;
        keyPrefix?: string;
        quietMs: number;
        overallMs: number;
        isComplete: (seenSources: Set<number>, receivedBySource: Map<number, Set<string>>) => boolean;
        dynamicQuietMs?: (seenSources: Set<number>) => number;
      }): Promise<void> => {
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
          if (params.isComplete(seenSources, receivedBySource)) {
            finish();
            return;
          }
          if (quietTimer) clearTimeout(quietTimer);
          const delay = params.dynamicQuietMs ? params.dynamicQuietMs(seenSources) : params.quietMs;
          quietTimer = setTimeout(finish, delay);
        };

        const unsubscribe = onNotification({
          type: "custom",
          subsystemIndex: customSettingsSubIndex,
          callback: (customNotif) => {
            if (loadSeqRef.current !== seq) return;
            try {
              const decoded = SettingsNotification.decode(customNotif.payload);
              const item = decoded.setting;
              if (
                item &&
                item.kind === SettingNotificationKind.SETTING_NOTIFICATION_KIND_LIST_ITEM &&
                item.setting &&
                item.setting.customSubsystemIndex === iqsSubIndex
              ) {
                if (upsertSettingToMap(nextMap, item.setting)) {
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
          await callRpc(
            Request.create({
              listSettings: {
                scope: {
                  customSubsystemIndex: iqsSubIndex,
                  source: params.scopeSource,
                  ...(params.key !== undefined ? { key: params.key } : {}),
                  ...(params.keyPrefix !== undefined ? { keyPrefix: params.keyPrefix } : {}),
                },
                requireMeta: false,
                requireDefault: true,
              },
            }),
          );
          if (loadSeqRef.current !== seq) return;
          bumpQuiet();
          await withTimeout(
            donePromise,
            params.overallMs,
            "Timed out receiving settings list.",
          );
        } finally {
          if (quietTimer) clearTimeout(quietTimer);
          unsubscribe();
        }
      };

      try {
        // Step 1: Discover active nodes using a single-key probe (minimal BLE traffic).
        const runProbe = async (requiredSources: number[]) => {
          await fetchListScope({
            scopeSource: SOURCE_ALL,
            key: PROBE_KEY,
            quietMs:
              requiredSources.length > 0 ? PROBE_KNOWN_QUIET_MS : PROBE_INITIAL_QUIET_MS,
            overallMs: CHUNK_OVERALL_TIMEOUT_MS,
            isComplete: (seen) =>
              requiredSources.length > 0 && requiredSources.every((src) => seen.has(src)),
            dynamicQuietMs: (seen) => {
              if (requiredSources.length > 0) {
                return requiredSources.every((src) => seen.has(src))
                  ? 0
                  : PROBE_KNOWN_QUIET_MS;
              }
              return seen.size >= 2 ? PROBE_EXTRA_NODE_QUIET_MS : PROBE_INITIAL_QUIET_MS;
            },
          });
        };

        await runProbe(knownSources);
        if (loadSeqRef.current !== seq) return null;

        const missingProbeSources = knownSources.filter((src) => !nextMap[src]);
        if (missingProbeSources.length > 0) {
          await sleep(RELOAD_MISSING_SOURCE_RETRY_DELAY_MS);
          if (loadSeqRef.current !== seq) return null;
          await runProbe(missingProbeSources);
          if (loadSeqRef.current !== seq) return null;
        }

        const discoveredSources = Array.from(
          new Set<number>([...Object.keys(nextMap).map(Number), ...knownSources]),
        ).sort((a, b) => a - b);
        const targetSources = discoveredSources.length > 0 ? discoveredSources : [SOURCE_CENTRAL];

        await sleep(CHUNK_PERIPHERAL_GAP_MS);

        // Step 2: Fetch each node sequentially in small keyPrefix chunks (<= 6 items each)
        // so BLE GATT indications and split-relay notifications never collide or overflow.
        for (const src of targetSources) {
          if (loadSeqRef.current !== seq) return null;
          const isCentral = src === SOURCE_CENTRAL;

          for (const prefix of LIST_PREFIXES) {
            if (loadSeqRef.current !== seq) return null;
            const prefixKeys = IQS9151_SETTINGS_SCHEMA.map((item) => item.key).filter((key) =>
              key.startsWith(prefix),
            );
            if (prefixKeys.length === 0) continue;
            // Only skip if EVERY key in this prefix was already fetched (e.g. PROBE_KEY).
            if (prefixKeys.every((key) => Boolean(nextMap[src]?.[key]))) continue;

            await fetchListScope({
              scopeSource: src,
              keyPrefix: prefix,
              quietMs: isCentral ? CHUNK_CENTRAL_QUIET_MS : CHUNK_PERIPHERAL_QUIET_MS,
              overallMs: CHUNK_OVERALL_TIMEOUT_MS,
              isComplete: (_seen, receivedBySource) => {
                const received = receivedBySource.get(src);
                return Boolean(received && prefixKeys.every((key) => received.has(key)));
              },
            });

            await sleep(isCentral ? CHUNK_CENTRAL_GAP_MS : CHUNK_PERIPHERAL_GAP_MS);
          }

          // Step 3: Backfill any individual keys still missing (up to 2 passes).
          // Central uses synchronous getSetting RPC; Peripheral uses single-key listSettings.
          for (let pass = 0; pass < 2; pass++) {
            if (loadSeqRef.current !== seq) return null;
            const missingKeys = IQS9151_SETTINGS_SCHEMA.map((item) => item.key).filter(
              (key) => !nextMap[src]?.[key],
            );
            if (missingKeys.length === 0) break;
            if (!nextMap[src] && pass > 0) {
              // Node did not respond at all; don't issue 52 single-key probes for an offline peripheral.
              break;
            }
            if (!nextMap[src] && !isCentral) {
              break;
            }

            if (isCentral) {
              for (const key of missingKeys) {
                if (loadSeqRef.current !== seq) return null;
                try {
                  const res = await callRpc(
                    Request.create({
                      getSetting: {
                        setting: {
                          customSubsystemIndex: iqsSubIndex,
                          key,
                          source: SOURCE_CENTRAL,
                        },
                        requireMeta: false,
                        requireDefault: true,
                      },
                    }),
                  );
                  if (res.getSetting?.setting) {
                    upsertSettingToMap(nextMap, res.getSetting.setting);
                  }
                } catch {
                  // Ignore single-key fallback error and continue
                }
              }
            } else {
              await sleep(120);
              for (const key of missingKeys) {
                if (loadSeqRef.current !== seq) return null;
                await fetchListScope({
                  scopeSource: src,
                  key,
                  quietMs: CHUNK_SINGLE_KEY_TIMEOUT_MS,
                  overallMs: CHUNK_OVERALL_TIMEOUT_MS,
                  isComplete: () => Boolean(nextMap[src]?.[key]),
                });
                await sleep(CHUNK_PERIPHERAL_GAP_MS);
              }
            }
          }
        }

        const stillMissingSources = knownSources.filter(
          (src) => !nextMap[src] || Object.keys(nextMap[src]).length === 0,
        );

        if (
          (options?.preserveMissingSources || Object.keys(nextMap).length === 0) &&
          stillMissingSources.length > 0
        ) {
          for (const src of stillMissingSources) {
            if (prevValues[src]) {
              nextMap[src] = prevValues[src];
            }
          }
        }

        valuesBySourceRef.current = nextMap;
        setValuesBySource(nextMap);
        return nextMap;
      } catch (err) {
        if (loadSeqRef.current === seq) {
          setError(formatRpcError(err, langRef.current));
        }
        return null;
      } finally {
        if (loadSeqRef.current === seq) {
          setIsLoading(false);
        }
      }
    },
    [demoMode, onNotification, customSettingsSubIndex, iqsSubIndex, callRpc],
  );

  const loadSettingsRef = useRef(loadSettings);
  loadSettingsRef.current = loadSettings;

  useEffect(() => {
    if (demoMode) {
      setLockState("unlocked");
      return;
    }
    if (!connection || !onNotification) {
      setLockState("unknown");
      return;
    }

    let cancelled = false;
    setLockState("unknown");

    const unsubscribe = onNotification({
      type: "core",
      callback: (coreNotif) => {
        if (cancelled || coreNotif.lockStateChanged === undefined) return;
        lockSeqRef.current += 1;
        const next = toStudioLockState(coreNotif.lockStateChanged);
        const prev = lockStateRef.current;
        setLockState(next);

        if (next === "locked") {
          debounceTimers.current.forEach((t) => clearTimeout(t));
          debounceTimers.current.clear();
          setStatusMessage(null);
        } else if (next === "unlocked" && prev === "locked") {
          setError(null);
          setStatusMessage(
            langRef.current === "ja"
              ? "ロックが解除されました。トラックパッド設定を編集できます。"
              : "Keyboard unlocked. You can now edit trackpad settings.",
          );
          if (isSupportedRef.current) {
            void loadSettingsRef.current();
          }
        }
      },
    });

    void refreshLockState();

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [demoMode, connection, onNotification, refreshLockState]);

  useEffect(() => {
    if (!demoMode && isSupported) {
      void loadSettings();
    }
  }, [demoMode, isSupported, loadSettings]);

  const sources = useMemo(() => {
    const keys = Object.keys(valuesBySource)
      .map(Number)
      .sort((a, b) => a - b);
    return keys.length > 0 ? keys : [0];
  }, [valuesBySource]);

  const writeSettingImmediate = useCallback(
    async (
      key: string,
      value: boolean | number,
      targetSource: number,
      options?: { rethrow?: boolean; skipReloadOnError?: boolean },
    ) => {
      const schema = SCHEMA_BY_KEY[key];
      if (!schema) return;

      if (demoMode) {
        setValuesBySource((prev) => {
          const next = { ...prev };
          const targets = targetSource === SOURCE_ALL ? Object.keys(prev).map(Number) : [targetSource];
          for (const src of targets) {
            if (!next[src]) continue;
            next[src] = {
              ...next[src],
              [key]: {
                ...(next[src][key] ?? {
                  key,
                  source: src,
                  defaultValue: schema.defaultValue,
                }),
                value,
                hasUnsavedValue: true,
              },
            };
          }
          return next;
        });
        return;
      }

      if (iqsSubIndex === undefined) return;
      if (lockStateRef.current !== "unlocked") {
        const err = new SettingWriteRejectedError(formatLockedMessage(langRef.current), true);
        setError(err.message);
        if (options?.rethrow) throw err;
        return;
      }

      const timerId = `${targetSource}:${key}`;
      setPendingKeys((p) => ({ ...p, [timerId]: true }));
      setError(null);
      try {
        const res = await callRpc(
          Request.create({
            writeSetting: {
              setting: {
                customSubsystemIndex: iqsSubIndex,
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
          const currentLock = await refreshLockState();
          throw new SettingWriteRejectedError(
            res.status.message || "Firmware did not apply the setting change.",
            currentLock === "locked",
          );
        }
      } catch (err) {
        if (isLockRelatedError(err)) {
          void refreshLockState();
        }
        setError(formatRpcError(err, langRef.current));
        if (!options?.skipReloadOnError) {
          await loadSettings({ preserveError: true, preserveMissingSources: true });
        }
        if (options?.rethrow) throw err;
      } finally {
        setPendingKeys((p) => {
          const copy = { ...p };
          delete copy[timerId];
          return copy;
        });
      }
    },
    [demoMode, iqsSubIndex, callRpc, loadSettings, refreshLockState],
  );

  const updateSetting = useCallback(
    (key: string, value: boolean | number, targetSource: number, immediate = false) => {
      const schema = SCHEMA_BY_KEY[key];
      if (!schema) return;
      if (!demoMode && lockStateRef.current !== "unlocked") {
        setError(formatLockedMessage(langRef.current));
        return;
      }

      // Optimistic local UI update
      setValuesBySource((prev) => {
        const next = { ...prev };
        const targets =
          targetSource === SOURCE_ALL ? Object.keys(prev).map(Number) : [targetSource];
        for (const src of targets) {
          if (!next[src]) next[src] = {};
          next[src] = {
            ...next[src],
            [key]: {
              ...(next[src][key] ?? {
                key,
                source: src,
                defaultValue: schema.defaultValue,
              }),
              value,
              hasUnsavedValue: true,
            },
          };
        }
        return next;
      });

      const timerKey = `${targetSource}:${key}`;
      const existing = debounceTimers.current.get(timerKey);
      if (existing) clearTimeout(existing);

      if (immediate || demoMode) {
        void writeSettingImmediate(key, value, targetSource);
        return;
      }

      const t = setTimeout(() => {
        debounceTimers.current.delete(timerKey);
        void writeSettingImmediate(key, value, targetSource);
      }, WRITE_DEBOUNCE_MS);
      debounceTimers.current.set(timerKey, t);
    },
    [demoMode, writeSettingImmediate],
  );

  const flushDebouncedWrites = useCallback(async () => {
    if (debounceTimers.current.size > 0) {
      await new Promise((r) => setTimeout(r, WRITE_DEBOUNCE_MS + 50));
    }
  }, []);

  const saveAll = useCallback(
    async (targetSource: number) => {
      await flushDebouncedWrites();
      setIsMutating(true);
      setError(null);
      setStatusMessage(null);
      try {
        if (demoMode) {
          setValuesBySource((prev) => {
            const next: SourceValuesMap = {};
            for (const [srcStr, entries] of Object.entries(prev)) {
              const src = Number(srcStr);
              const match = targetSource === SOURCE_ALL || src === targetSource;
              next[src] = {};
              for (const [k, entry] of Object.entries(entries)) {
                next[src][k] = match ? { ...entry, hasUnsavedValue: false } : entry;
              }
            }
            return next;
          });
          setStatusMessage("Saved to Flash (Demo)");
          return;
        }
        if (iqsSubIndex === undefined) return;
        if (lockStateRef.current !== "unlocked") {
          setError(formatLockedMessage(langRef.current));
          return;
        }
        const knownSources = Object.keys(valuesBySourceRef.current).map(Number);
        const sendSave = async (src: number) => {
          await callRpc(
            Request.create({
              saveSettings: {
                scope: {
                  customSubsystemIndex: iqsSubIndex,
                  source: src,
                },
              },
            }),
          );
          if (src !== SOURCE_CENTRAL) {
            await sleep(PERIPHERAL_POST_MUTATION_SETTLE_MS);
          }
        };

        await sendSave(targetSource);
        let reloaded = await loadSettings({
          expectedSources: knownSources,
          preserveMissingSources: true,
        });

        // If a peripheral save relay packet was dropped over BLE, retry once for still-dirty peripherals.
        if (reloaded && targetSource !== SOURCE_CENTRAL) {
          const targetedPeripherals =
            targetSource === SOURCE_ALL
              ? knownSources.filter((src) => src !== SOURCE_CENTRAL)
              : [targetSource];
          const stillDirty = targetedPeripherals.filter((src) =>
            hasUnsavedInSources(reloaded!, [src]),
          );
          if (stillDirty.length > 0) {
            for (const src of stillDirty) {
              await sendSave(src);
            }
            reloaded = await loadSettings({
              expectedSources: knownSources,
              preserveMissingSources: true,
            });
          }
        }

        if (reloaded) {
          setStatusMessage(
            langRef.current === "ja" ? "Flash へ保存しました。" : "Saved to Flash!",
          );
        }
      } catch (err) {
        if (isLockRelatedError(err)) {
          void refreshLockState();
        }
        setError(formatRpcError(err, langRef.current));
      } finally {
        setIsMutating(false);
      }
    },
    [demoMode, iqsSubIndex, callRpc, loadSettings, flushDebouncedWrites, refreshLockState],
  );

  const discardAll = useCallback(
    async (targetSource: number) => {
      debounceTimers.current.forEach((t) => clearTimeout(t));
      debounceTimers.current.clear();
      setIsMutating(true);
      setError(null);
      setStatusMessage(null);
      try {
        if (demoMode) {
          setValuesBySource(buildDemoState());
          setStatusMessage("Discarded unsaved RAM edits (Demo)");
          return;
        }
        if (iqsSubIndex === undefined) return;
        if (lockStateRef.current !== "unlocked") {
          setError(formatLockedMessage(langRef.current));
          return;
        }
        const knownSources = Object.keys(valuesBySourceRef.current).map(Number);
        const sendDiscard = async (src: number) => {
          await callRpc(
            Request.create({
              discardSettings: {
                scope: {
                  customSubsystemIndex: iqsSubIndex,
                  source: src,
                },
              },
            }),
          );
          if (src !== SOURCE_CENTRAL) {
            await sleep(PERIPHERAL_POST_MUTATION_SETTLE_MS);
          }
        };

        await sendDiscard(targetSource);
        let reloaded = await loadSettings({
          expectedSources: knownSources,
          preserveMissingSources: true,
        });

        // If a peripheral discard relay packet was dropped over BLE, retry once for still-dirty peripherals.
        if (reloaded && targetSource !== SOURCE_CENTRAL) {
          const targetedPeripherals =
            targetSource === SOURCE_ALL
              ? knownSources.filter((src) => src !== SOURCE_CENTRAL)
              : [targetSource];
          const stillDirty = targetedPeripherals.filter((src) =>
            hasUnsavedInSources(reloaded!, [src]),
          );
          if (stillDirty.length > 0) {
            for (const src of stillDirty) {
              await sendDiscard(src);
            }
            reloaded = await loadSettings({
              expectedSources: knownSources,
              preserveMissingSources: true,
            });
          }
        }

        if (reloaded) {
          setStatusMessage(
            langRef.current === "ja" ? "未保存の変更を破棄しました。" : "Discarded unsaved changes.",
          );
        }
      } catch (err) {
        if (isLockRelatedError(err)) {
          void refreshLockState();
        }
        setError(formatRpcError(err, langRef.current));
      } finally {
        setIsMutating(false);
      }
    },
    [demoMode, iqsSubIndex, callRpc, loadSettings, refreshLockState],
  );

  const resetAll = useCallback(
    async (targetSource: number) => {
      debounceTimers.current.forEach((t) => clearTimeout(t));
      debounceTimers.current.clear();
      setIsMutating(true);
      setError(null);
      setStatusMessage(null);
      try {
        if (demoMode) {
          setValuesBySource(buildDemoState());
          setStatusMessage("Reset to firmware defaults (Demo)");
          return;
        }
        if (iqsSubIndex === undefined) return;
        if (lockStateRef.current !== "unlocked") {
          setError(formatLockedMessage(langRef.current));
          return;
        }
        const knownSources = Object.keys(valuesBySourceRef.current).map(Number);
        await callRpc(
          Request.create({
            resetSettings: {
              scope: {
                customSubsystemIndex: iqsSubIndex,
                source: targetSource,
              },
            },
          }),
        );
        if (targetSource !== SOURCE_CENTRAL) {
          await sleep(PERIPHERAL_POST_MUTATION_SETTLE_MS);
        }
        await loadSettings({ expectedSources: knownSources, preserveMissingSources: true });
        setStatusMessage(
          langRef.current === "ja"
            ? "ファームウェア初期値に戻しました。"
            : "Reset to firmware defaults.",
        );
      } catch (err) {
        if (isLockRelatedError(err)) {
          void refreshLockState();
        }
        setError(formatRpcError(err, langRef.current));
      } finally {
        setIsMutating(false);
      }
    },
    [demoMode, iqsSubIndex, callRpc, loadSettings, refreshLockState],
  );

  const importJson = useCallback(
    async (jsonText: string) => {
      if (!demoMode && lockStateRef.current !== "unlocked") {
        const msg = formatLockedMessage(langRef.current);
        setError(msg);
        throw new SettingWriteRejectedError(msg, true);
      }
      const parsed = JSON.parse(jsonText) as {
        subsystem?: string;
        sides?: Record<string, Record<string, unknown>>;
      };
      if (!parsed || typeof parsed !== "object" || !parsed.sides || typeof parsed.sides !== "object") {
        throw new Error(
          langRef.current === "ja"
            ? "IQS9151 設定 JSON の形式が正しくありません。"
            : "Invalid IQS9151 settings JSON format.",
        );
      }
      if (parsed.subsystem && parsed.subsystem !== IQS9151_SUBSYSTEM_ID) {
        throw new Error(
          langRef.current === "ja"
            ? `対象外のサブシステム JSON です（${parsed.subsystem}）。`
            : `Unsupported subsystem in JSON (${parsed.subsystem}).`,
        );
      }

      await flushDebouncedWrites();
      const currentValues = valuesBySourceRef.current;

      interface ImportTask {
        src: number;
        key: string;
        value: boolean | number;
      }

      const tasks: ImportTask[] = [];
      let matchedAnySide = false;

      for (const [srcStr, map] of Object.entries(parsed.sides)) {
        const src = Number(srcStr);
        if (!Number.isInteger(src) || !currentValues[src] || !map || typeof map !== "object") {
          continue;
        }
        matchedAnySide = true;
        for (const [key, rawVal] of Object.entries(map)) {
          const schema = SCHEMA_BY_KEY[key];
          if (!schema) continue;

          let normalized: boolean | number;
          if (schema.type === "bool") {
            if (typeof rawVal !== "boolean") continue;
            normalized = rawVal;
          } else {
            if (typeof rawVal !== "number" || !Number.isFinite(rawVal)) continue;
            const rounded = Math.round(rawVal);
            normalized = Math.min(schema.max ?? rounded, Math.max(schema.min ?? rounded, rounded));
          }

          const currentVal = currentValues[src]?.[key]?.value;
          if (currentVal === normalized) {
            continue;
          }
          tasks.push({ src, key, value: normalized });
        }
      }

      if (!matchedAnySide) {
        throw new Error(
          langRef.current === "ja"
            ? "接続中のノードに対応する設定が JSON 内に見つかりませんでした。"
            : "No settings in the JSON matched the currently connected nodes.",
        );
      }

      if (tasks.length === 0) {
        setError(null);
        setStatusMessage(
          langRef.current === "ja"
            ? "現在の設定と一致しているため、変更はありませんでした。"
            : "Settings already match the imported JSON; no changes were needed.",
        );
        return;
      }

      tasks.sort((a, b) => a.src - b.src);

      const confirmedKeys = new Set<string>();
      const taskId = (task: ImportTask) => `${task.src}:${task.key}`;

      const commitLocalEntry = (
        src: number,
        key: string,
        value: boolean | number,
        hasUnsavedValue: boolean,
        defaultValue?: boolean | number,
      ) => {
        const schema = SCHEMA_BY_KEY[key];
        if (!schema) return;
        setValuesBySource((prev) => {
          const prevEntry = prev[src]?.[key];
          const nextEntry: SettingEntry = {
            key,
            source: src,
            value,
            hasUnsavedValue,
            defaultValue: defaultValue ?? prevEntry?.defaultValue ?? schema.defaultValue,
          };
          const next: SourceValuesMap = {
            ...prev,
            [src]: {
              ...(prev[src] ?? {}),
              [key]: nextEntry,
            },
          };
          valuesBySourceRef.current = next;
          return next;
        });
      };

      const fetchSingleKey = async (
        src: number,
        key: string,
      ): Promise<boolean | number | undefined> => {
        if (iqsSubIndex === undefined || customSettingsSubIndex === undefined) return undefined;
        if (src === SOURCE_CENTRAL) {
          const res = await callRpc(
            Request.create({
              getSetting: {
                setting: {
                  customSubsystemIndex: iqsSubIndex,
                  key,
                  source: SOURCE_CENTRAL,
                },
                requireMeta: false,
                requireDefault: true,
              },
            }),
          );
          const s = res.getSetting?.setting;
          if (!s) return undefined;
          const parsedVal = extractSettingValue(s);
          if (parsedVal === undefined) return undefined;
          const defVal =
            s.defaultValue?.boolValue ?? s.defaultValue?.int32Value ?? undefined;
          commitLocalEntry(src, key, parsedVal, Boolean(s.hasUnsavedValue), defVal);
          return parsedVal;
        }

        if (!onNotification) return undefined;
        let resolvedVal: boolean | number | undefined;
        let done = false;
        let resolveWait = () => {};
        const waitPromise = new Promise<void>((resolve) => {
          resolveWait = resolve;
        });

        const unsubscribe = onNotification({
          type: "custom",
          subsystemIndex: customSettingsSubIndex,
          callback: (customNotif) => {
            if (done) return;
            try {
              const decoded = SettingsNotification.decode(customNotif.payload);
              const item = decoded.setting;
              if (
                item &&
                item.kind === SettingNotificationKind.SETTING_NOTIFICATION_KIND_LIST_ITEM &&
                item.setting &&
                item.setting.customSubsystemIndex === iqsSubIndex &&
                (item.setting.source ?? 0) === src &&
                item.setting.key === key
              ) {
                const parsedVal = extractSettingValue(item.setting);
                if (parsedVal !== undefined) {
                  resolvedVal = parsedVal;
                  const defVal =
                    item.setting.defaultValue?.boolValue ??
                    item.setting.defaultValue?.int32Value ??
                    undefined;
                  commitLocalEntry(
                    src,
                    key,
                    parsedVal,
                    Boolean(item.setting.hasUnsavedValue),
                    defVal,
                  );
                }
                done = true;
                resolveWait();
              }
            } catch {
              // Ignore unrelated or malformed notifications
            }
          },
        });

        let timerId: ReturnType<typeof setTimeout> | undefined;
        try {
          await callRpc(
            Request.create({
              listSettings: {
                scope: {
                  customSubsystemIndex: iqsSubIndex,
                  source: src,
                  key,
                },
                requireMeta: false,
                requireDefault: true,
              },
            }),
          );
          await Promise.race([
            waitPromise,
            new Promise<void>((resolve) => {
              timerId = setTimeout(resolve, CHUNK_SINGLE_KEY_TIMEOUT_MS);
            }),
          ]);
        } finally {
          if (timerId) clearTimeout(timerId);
          unsubscribe();
        }
        await sleep(CHUNK_PERIPHERAL_GAP_MS);
        return resolvedVal;
      };

      const writeWithPeripheralAck = async (task: ImportTask, postAckMs: number) => {
        if (demoMode) {
          await writeSettingImmediate(task.key, task.value, task.src, {
            rethrow: true,
            skipReloadOnError: true,
          });
          confirmedKeys.add(taskId(task));
          return;
        }

        if (
          task.src === SOURCE_CENTRAL ||
          !onNotification ||
          customSettingsSubIndex === undefined ||
          iqsSubIndex === undefined
        ) {
          await writeSettingImmediate(task.key, task.value, task.src, {
            rethrow: true,
            skipReloadOnError: true,
          });
          if (task.src === SOURCE_CENTRAL) {
            commitLocalEntry(task.src, task.key, task.value, true);
            confirmedKeys.add(taskId(task));
            await sleep(CENTRAL_IMPORT_WRITE_GAP_MS);
          } else {
            await sleep(postAckMs);
          }
          return;
        }

        let acked = false;
        let resolveAck = () => {};
        const ackPromise = new Promise<void>((resolve) => {
          resolveAck = resolve;
        });

        const unsubscribe = onNotification({
          type: "custom",
          subsystemIndex: customSettingsSubIndex,
          callback: (customNotif) => {
            if (acked) return;
            try {
              const decoded = SettingsNotification.decode(customNotif.payload);
              const item = decoded.setting;
              if (
                item &&
                item.kind === SettingNotificationKind.SETTING_NOTIFICATION_KIND_VALUE_UPDATED &&
                item.setting &&
                item.setting.customSubsystemIndex === iqsSubIndex &&
                (item.setting.source ?? 0) === task.src &&
                item.setting.key === task.key
              ) {
                const parsedVal = extractSettingValue(item.setting);
                if (parsedVal !== undefined) {
                  commitLocalEntry(
                    task.src,
                    task.key,
                    parsedVal,
                    Boolean(item.setting.hasUnsavedValue),
                  );
                  if (parsedVal === task.value) {
                    confirmedKeys.add(taskId(task));
                  }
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
          await writeSettingImmediate(task.key, task.value, task.src, {
            rethrow: true,
            skipReloadOnError: true,
          });
          await Promise.race([
            ackPromise,
            new Promise<void>((resolve) => {
              timeoutId = setTimeout(resolve, PERIPHERAL_WRITE_ACK_TIMEOUT_MS);
            }),
          ]);
        } finally {
          if (timeoutId) clearTimeout(timeoutId);
          unsubscribe();
        }
        await sleep(acked ? postAckMs : Math.max(postAckMs, 180));
      };

      const applyBatch = async (batch: ImportTask[], postAckMs: number, isRetry: boolean) => {
        for (let i = 0; i < batch.length; i++) {
          const task = batch[i];
          setStatusMessage(
            langRef.current === "ja"
              ? isRetry
                ? `未反映の設定を再送信中... (${i + 1} / ${batch.length})`
                : `JSON 設定を適用中... (${i + 1} / ${batch.length})`
              : isRetry
                ? `Retrying unconfirmed settings... (${i + 1} / ${batch.length})`
                : `Importing settings... (${i + 1} / ${batch.length})`,
          );
          await writeWithPeripheralAck(task, postAckMs);
        }
      };

      const verifyUnconfirmed = async (candidates: ImportTask[]): Promise<ImportTask[]> => {
        const mismatched: ImportTask[] = [];
        for (let i = 0; i < candidates.length; i++) {
          const task = candidates[i];
          if (confirmedKeys.has(taskId(task))) continue;
          setStatusMessage(
            langRef.current === "ja"
              ? `反映状態を確認中... (${i + 1} / ${candidates.length})`
              : `Verifying imported settings... (${i + 1} / ${candidates.length})`,
          );
          const actualVal = await fetchSingleKey(task.src, task.key);
          if (actualVal === task.value) {
            confirmedKeys.add(taskId(task));
          } else {
            mismatched.push(task);
          }
        }
        return mismatched;
      };

      setIsMutating(true);
      setError(null);
      setStatusMessage(null);
      try {
        await applyBatch(tasks, PERIPHERAL_WRITE_POST_ACK_MS, false);

        if (!demoMode) {
          let unconfirmed = tasks.filter((t) => !confirmedKeys.has(taskId(t)));
          if (unconfirmed.length > 0) {
            await sleep(PERIPHERAL_POST_WRITE_SETTLE_MS);
            unconfirmed = await verifyUnconfirmed(unconfirmed);
          }

          if (unconfirmed.length > 0) {
            await applyBatch(unconfirmed, PERIPHERAL_RETRY_POST_ACK_MS, true);
            unconfirmed = tasks.filter((t) => !confirmedKeys.has(taskId(t)));
            if (unconfirmed.length > 0) {
              await sleep(PERIPHERAL_POST_WRITE_SETTLE_MS);
              unconfirmed = await verifyUnconfirmed(unconfirmed);
            }
          }

          if (unconfirmed.length > 0) {
            setStatusMessage(null);
            setError(
              langRef.current === "ja"
                ? `${unconfirmed.length} 項目の反映を確認できませんでした。Peripheral が接続されているか確認し、「再読込」または再度 JSON 読込をお試しください。`
                : `Could not verify ${unconfirmed.length} setting(s) after import. Check that the peripheral is connected and try Reload or re-importing.`,
            );
            return;
          }
        }

        setStatusMessage(
          langRef.current === "ja"
            ? `${tasks.length} 項目の設定を RAM に読み込みました（保持するには「Flash へ保存」を押してください）。`
            : `Imported ${tasks.length} setting(s) into RAM (click Save to persist).`,
        );
      } catch (err) {
        setStatusMessage(null);
        setError(formatRpcError(err, langRef.current));
        throw new Error(formatRpcError(err, langRef.current));
      } finally {
        setIsMutating(false);
      }
    },
    [
      flushDebouncedWrites,
      writeSettingImmediate,
      demoMode,
      callRpc,
      onNotification,
      customSettingsSubIndex,
      iqsSubIndex,
    ],
  );

  const exportJson = useCallback(() => {
    const sides: Record<string, Record<string, boolean | number>> = {};
    for (const [srcStr, entries] of Object.entries(valuesBySource)) {
      sides[srcStr] = {};
      for (const [key, entry] of Object.entries(entries)) {
        sides[srcStr][key] = entry.value;
      }
    }
    return JSON.stringify(
      {
        subsystem: IQS9151_SUBSYSTEM_ID,
        exportedAt: new Date().toISOString(),
        sides,
      },
      null,
      2,
    );
  }, [valuesBySource]);

  const hasUnsavedForSource = useCallback(
    (targetSource: number) => {
      const checkSources =
        targetSource === SOURCE_ALL ? sources : [targetSource];
      return checkSources.some((src) =>
        Object.values(valuesBySource[src] ?? {}).some((e) => e.hasUnsavedValue),
      );
    },
    [sources, valuesBySource],
  );

  return {
    isConnected,
    isSupported,
    lockState,
    isLocked,
    canEdit,
    isCheckingLock,
    isLoading,
    isMutating,
    error,
    statusMessage,
    sources,
    valuesBySource,
    pendingCount: Object.keys(pendingKeys).length,
    hasUnsavedForSource,
    refreshLockState,
    loadSettings,
    updateSetting,
    saveAll,
    discardAll,
    resetAll,
    exportJson,
    importJson,
  };
}
