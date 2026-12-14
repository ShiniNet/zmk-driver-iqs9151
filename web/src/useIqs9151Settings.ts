import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { call_rpc, MetaError } from "@zmkfirmware/zmk-studio-ts-client";
import { LockState } from "@zmkfirmware/zmk-studio-ts-client/core";
import { ErrorConditions } from "@zmkfirmware/zmk-studio-ts-client/meta";
import { ZMKAppContext, ZMKCustomSubsystem } from "@cormoran/zmk-studio-react-hook";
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

const LIST_QUIET_TIMEOUT_MS = 1200;
const LIST_OVERALL_TIMEOUT_MS = 20000;
const RPC_TIMEOUT_MS = 6000;
const WRITE_DEBOUNCE_MS = 250;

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

function isLockRelatedError(err: unknown): boolean {
  if (err instanceof SettingWriteRejectedError) return err.isLockError;
  if (err instanceof MetaError && err.condition === ErrorConditions.UNLOCK_REQUIRED) {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /unlock|locked|permission|denied|unauthoriz|secure/i.test(msg);
}

function formatLockedMessage(lang: Lang): string {
  return lang === "ja"
    ? "キーボードがロックされているため変更を反映できません。キーボードの Studio Unlock キー（&studio_unlock）を押してから再度お試しください。"
    : "Keyboard is locked so changes cannot be applied. Press your keyboard's Studio Unlock key (&studio_unlock) and try again.";
}

function formatRpcError(err: unknown, lang: Lang): string {
  if (isLockRelatedError(err)) {
    return formatLockedMessage(lang);
  }
  return err instanceof Error ? err.message : String(err);
}

export function useIqs9151Settings(demoMode: boolean, lang: Lang) {
  const zmkApp = useContext(ZMKAppContext);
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
  const langRef = useRef<Lang>(lang);
  langRef.current = lang;
  lockStateRef.current = lockState;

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
        call_rpc(connection, { core: { getLockState: true } }),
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
      const service = new ZMKCustomSubsystem(connection, customSettingsSubIndex);
      const payload = Request.encode(request).finish();
      const raw = await withTimeout(
        service.callRPC(payload),
        RPC_TIMEOUT_MS,
        "RPC request timed out.",
      );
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

  const loadSettings = useCallback(async (options?: { preserveError?: boolean }) => {
    if (demoMode) {
      setStatusMessage("Demo settings loaded.");
      return;
    }
    if (!onNotification || customSettingsSubIndex === undefined || iqsSubIndex === undefined) {
      return;
    }

    const seq = ++loadSeqRef.current;
    setIsLoading(true);
    if (!options?.preserveError) {
      setError(null);
    }

    const collected: Setting[] = [];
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
      if (quietTimer) clearTimeout(quietTimer);
      quietTimer = setTimeout(finish, LIST_QUIET_TIMEOUT_MS);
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
            collected.push(item.setting);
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
              source: SOURCE_ALL,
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
        LIST_OVERALL_TIMEOUT_MS,
        "Timed out receiving settings list.",
      );
      if (loadSeqRef.current !== seq) return;

      const nextMap: SourceValuesMap = {};
      for (const s of collected) {
        const schema = SCHEMA_BY_KEY[s.key];
        const parsedVal = extractSettingValue(s);
        if (!schema || parsedVal === undefined) continue;
        const src = s.source ?? 0;
        if (!nextMap[src]) nextMap[src] = {};
        const defVal =
          s.defaultValue?.boolValue ??
          s.defaultValue?.int32Value ??
          schema.defaultValue;
        nextMap[src][s.key] = {
          key: s.key,
          source: src,
          value: parsedVal,
          hasUnsavedValue: Boolean(s.hasUnsavedValue),
          defaultValue: defVal,
        };
      }
      setValuesBySource(nextMap);
    } catch (err) {
      if (loadSeqRef.current === seq) {
        setError(formatRpcError(err, langRef.current));
      }
    } finally {
      if (quietTimer) clearTimeout(quietTimer);
      unsubscribe();
      if (loadSeqRef.current === seq) {
        setIsLoading(false);
      }
    }
  }, [demoMode, onNotification, customSettingsSubIndex, iqsSubIndex, callRpc]);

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
      options?: { rethrow?: boolean },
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
        await loadSettings({ preserveError: true });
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
        await callRpc(
          Request.create({
            saveSettings: {
              scope: {
                customSubsystemIndex: iqsSubIndex,
                source: targetSource,
              },
            },
          }),
        );
        await loadSettings();
        setStatusMessage(
          langRef.current === "ja" ? "Flash へ保存しました。" : "Saved to Flash!",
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
        await callRpc(
          Request.create({
            discardSettings: {
              scope: {
                customSubsystemIndex: iqsSubIndex,
                source: targetSource,
              },
            },
          }),
        );
        await loadSettings();
        setStatusMessage(
          langRef.current === "ja" ? "未保存の変更を破棄しました。" : "Discarded unsaved changes.",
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
        await loadSettings();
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
        sides?: Record<string, Record<string, boolean | number>>;
      };
      if (!parsed.sides || typeof parsed.sides !== "object") {
        throw new Error("Invalid IQS9151 settings JSON format.");
      }
      setIsMutating(true);
      setError(null);
      setStatusMessage(null);
      try {
        for (const [srcStr, map] of Object.entries(parsed.sides)) {
          const src = Number(srcStr);
          if (!Number.isInteger(src) || !valuesBySource[src]) continue;
          for (const [key, val] of Object.entries(map)) {
            if (!SCHEMA_BY_KEY[key]) continue;
            await writeSettingImmediate(key, val, src, { rethrow: true });
          }
        }
        if (!demoMode) {
          await loadSettings();
        }
        setStatusMessage(
          langRef.current === "ja"
            ? "設定を RAM に読み込みました（保持するには「Flash へ保存」を押してください）。"
            : "Imported settings into RAM (click Save to persist).",
        );
      } finally {
        setIsMutating(false);
      }
    },
    [valuesBySource, writeSettingImmediate, demoMode, loadSettings],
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
