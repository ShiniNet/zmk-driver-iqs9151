import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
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
} from "./settingsSchema";

export const SOURCE_CENTRAL = 0;
export const SOURCE_ALL = 0xffffffff;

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

export function useIqs9151Settings(demoMode: boolean) {
  const zmkApp = useContext(ZMKAppContext);
  const [valuesBySource, setValuesBySource] = useState<SourceValuesMap>(() =>
    demoMode ? buildDemoState() : {},
  );
  const [isLoading, setIsLoading] = useState(false);
  const [isMutating, setIsMutating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [pendingKeys, setPendingKeys] = useState<Record<string, boolean>>({});
  const debounceTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const loadSeqRef = useRef(0);

  const connection = zmkApp?.state.connection ?? null;
  const onNotification = zmkApp?.onNotification;
  const customSettingsSubIndex = zmkApp?.findSubsystem(CUSTOM_SETTINGS_SUBSYSTEM_ID)?.index;
  const iqsSubIndex = zmkApp?.findSubsystem(IQS9151_SUBSYSTEM_ID)?.index;
  const isConnected = demoMode || Boolean(connection);
  const isSupported =
    demoMode || (customSettingsSubIndex !== undefined && iqsSubIndex !== undefined);

  useEffect(() => {
    if (demoMode) {
      loadSeqRef.current += 1;
      setValuesBySource(buildDemoState());
      setIsLoading(false);
      setError(null);
    } else if (!connection) {
      loadSeqRef.current += 1;
      setValuesBySource({});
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

  const loadSettings = useCallback(async () => {
    if (demoMode) {
      setStatusMessage("Demo settings loaded.");
      return;
    }
    if (!onNotification || customSettingsSubIndex === undefined || iqsSubIndex === undefined) {
      return;
    }

    const seq = ++loadSeqRef.current;
    setIsLoading(true);
    setError(null);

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
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (quietTimer) clearTimeout(quietTimer);
      unsubscribe();
      if (loadSeqRef.current === seq) {
        setIsLoading(false);
      }
    }
  }, [demoMode, onNotification, customSettingsSubIndex, iqsSubIndex, callRpc]);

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
    async (key: string, value: boolean | number, targetSource: number) => {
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

      const timerId = `${targetSource}:${key}`;
      setPendingKeys((p) => ({ ...p, [timerId]: true }));
      setError(null);
      try {
        await callRpc(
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
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        await loadSettings();
      } finally {
        setPendingKeys((p) => {
          const copy = { ...p };
          delete copy[timerId];
          return copy;
        });
      }
    },
    [demoMode, iqsSubIndex, callRpc, loadSettings],
  );

  const updateSetting = useCallback(
    (key: string, value: boolean | number, targetSource: number, immediate = false) => {
      const schema = SCHEMA_BY_KEY[key];
      if (!schema) return;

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
        setStatusMessage("Saved to Flash!");
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setIsMutating(false);
      }
    },
    [demoMode, iqsSubIndex, callRpc, loadSettings, flushDebouncedWrites],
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
        setStatusMessage("Discarded unsaved changes.");
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setIsMutating(false);
      }
    },
    [demoMode, iqsSubIndex, callRpc, loadSettings],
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
        setStatusMessage("Reset to firmware defaults.");
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setIsMutating(false);
      }
    },
    [demoMode, iqsSubIndex, callRpc, loadSettings],
  );

  const importJson = useCallback(
    async (jsonText: string) => {
      const parsed = JSON.parse(jsonText) as {
        subsystem?: string;
        sides?: Record<string, Record<string, boolean | number>>;
      };
      if (!parsed.sides || typeof parsed.sides !== "object") {
        throw new Error("Invalid IQS9151 settings JSON format.");
      }
      setIsMutating(true);
      setError(null);
      try {
        for (const [srcStr, map] of Object.entries(parsed.sides)) {
          const src = Number(srcStr);
          if (!Number.isInteger(src) || !valuesBySource[src]) continue;
          for (const [key, val] of Object.entries(map)) {
            if (!SCHEMA_BY_KEY[key]) continue;
            await writeSettingImmediate(key, val, src);
          }
        }
        if (!demoMode) {
          await loadSettings();
        }
        setStatusMessage("Imported settings into RAM (click Save to persist).");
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
    isLoading,
    isMutating,
    error,
    statusMessage,
    sources,
    valuesBySource,
    pendingCount: Object.keys(pendingKeys).length,
    hasUnsavedForSource,
    loadSettings,
    updateSetting,
    saveAll,
    discardAll,
    resetAll,
    exportJson,
    importJson,
  };
}
