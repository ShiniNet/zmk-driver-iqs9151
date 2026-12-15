import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { TrackpadConnectionContext } from "./useTrackpadConnection";
import {
  CUSTOM_SETTINGS_SUBSYSTEM_ID,
  IQS9151_SUBSYSTEM_ID,
  SCHEMA_BY_KEY,
  type Lang,
} from "./settingsSchema";
import { Iqs9151SettingsClient } from "./settings/settingsClient";
import {
  SettingWriteRejectedError,
  formatLockedMessage,
  formatRpcError,
  isLockRelatedError,
  toStudioLockState,
} from "./settings/settingsErrors";
import { parseAndDiffImportJson, serializeExportJson } from "./settings/settingsJson";
import { WRITE_DEBOUNCE_MS } from "./settings/settingsProfile";
import {
  SOURCE_ALL,
  SOURCE_CENTRAL,
  buildDemoState,
  isSourceFullyLoaded,
  sleep,
  type DefaultValuesCache,
  type ImportTask,
  type LoadProgress,
  type SettingEntry,
  type SourceValuesMap,
  type StudioLockState,
} from "./settings/types";

export { SOURCE_ALL, SOURCE_CENTRAL };
export type { LoadProgress, SettingEntry, SourceValuesMap, StudioLockState };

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
  const [loadProgress, setLoadProgress] = useState<LoadProgress | null>(null);
  const [isMutating, setIsMutating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [pendingKeys, setPendingKeys] = useState<Record<string, boolean>>({});

  interface PendingWriteJob {
    key: string;
    value: boolean | number;
    targetSource: number;
  }

  const debounceTimers = useRef<
    Map<string, PendingWriteJob & { timer: ReturnType<typeof setTimeout> }>
  >(new Map());
  const queuedWritesRef = useRef<Map<string, PendingWriteJob>>(new Map());
  const writeDrainPromiseRef = useRef<Promise<void> | null>(null);
  const writeEpochRef = useRef(0);
  const defaultCacheRef = useRef<DefaultValuesCache>({});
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

  const client = useMemo(() => {
    if (
      demoMode ||
      !connection ||
      !onNotification ||
      customSettingsSubIndex === undefined ||
      iqsSubIndex === undefined
    ) {
      return null;
    }
    return new Iqs9151SettingsClient({
      connection,
      onNotification,
      customSettingsSubIndex,
      iqsSubIndex,
    });
  }, [demoMode, connection, onNotification, customSettingsSubIndex, iqsSubIndex]);

  const cancelPendingWrites = useCallback(() => {
    writeEpochRef.current += 1;
    debounceTimers.current.forEach((entry) => clearTimeout(entry.timer));
    debounceTimers.current.clear();
    queuedWritesRef.current.clear();
    setPendingKeys({});
  }, []);

  useEffect(() => {
    if (demoMode) {
      loadSeqRef.current += 1;
      lockSeqRef.current += 1;
      cancelPendingWrites();
      defaultCacheRef.current = {};
      setValuesBySource(buildDemoState());
      setLockState("unlocked");
      setIsCheckingLock(false);
      setIsLoading(false);
      setLoadProgress(null);
      setError(null);
    } else if (!connection) {
      loadSeqRef.current += 1;
      lockSeqRef.current += 1;
      cancelPendingWrites();
      defaultCacheRef.current = {};
      setValuesBySource({});
      setLockState("unknown");
      setIsCheckingLock(false);
      setIsLoading(false);
      setLoadProgress(null);
      setError(null);
      setStatusMessage(null);
    } else {
      // Clear cached defaults whenever a new connection instance is established.
      defaultCacheRef.current = {};
    }
  }, [demoMode, connection, cancelPendingWrites]);

  useEffect(() => {
    return () => {
      loadSeqRef.current += 1;
      lockSeqRef.current += 1;
      writeEpochRef.current += 1;
      debounceTimers.current.forEach((entry) => clearTimeout(entry.timer));
      debounceTimers.current.clear();
      queuedWritesRef.current.clear();
    };
  }, []);

  const refreshLockState = useCallback(async (): Promise<StudioLockState> => {
    if (demoMode) {
      setLockState("unlocked");
      return "unlocked";
    }
    if (!client) {
      setLockState("unknown");
      return "unknown";
    }
    const seq = ++lockSeqRef.current;
    setIsCheckingLock(true);
    try {
      const next = await client.getLockState();
      if (lockSeqRef.current !== seq) {
        return lockStateRef.current;
      }
      setLockState(next);
      return next;
    } catch (err) {
      if (lockSeqRef.current !== seq) {
        return lockStateRef.current;
      }
      console.warn("Failed to query Studio lock state:", err);
      return lockStateRef.current;
    } finally {
      if (lockSeqRef.current === seq) {
        setIsCheckingLock(false);
      }
    }
  }, [demoMode, client]);

  const loadSettings = useCallback(
    async (options?: {
      preserveError?: boolean;
      expectedSources?: number[];
      targetSources?: number[];
      discoverNodes?: boolean;
      preserveMissingSources?: boolean;
    }): Promise<SourceValuesMap | null> => {
      if (demoMode) {
        setStatusMessage("Demo settings loaded.");
        return valuesBySourceRef.current;
      }
      if (!client) {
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
      setLoadProgress(null);
      if (!options?.preserveError) {
        setError(null);
      }

      const isCancelled = () => loadSeqRef.current !== seq;

      try {
        const nextMap = await client.loadSettings({
          baseValues: prevValues,
          defaultCache: defaultCacheRef.current,
          knownSources,
          targetSources: options?.targetSources,
          discoverNodes: options?.discoverNodes,
          preserveMissingSources: options?.preserveMissingSources,
          isCancelled,
          onPartialUpdate: (partial, progress) => {
            if (isCancelled()) return;
            valuesBySourceRef.current = partial;
            setValuesBySource(partial);
            setLoadProgress(progress);
          },
        });
        if (!nextMap || isCancelled()) {
          return null;
        }
        valuesBySourceRef.current = nextMap;
        setValuesBySource(nextMap);
        return nextMap;
      } catch (err) {
        if (!isCancelled()) {
          setError(formatRpcError(err, langRef.current));
        }
        return null;
      } finally {
        if (!isCancelled()) {
          setIsLoading(false);
          setLoadProgress(null);
        }
      }
    },
    [demoMode, client],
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
          cancelPendingWrites();
          setStatusMessage(null);
        } else if (next === "unlocked" && prev === "locked") {
          setError(null);
          setStatusMessage(
            langRef.current === "ja"
              ? "ロックが解除されました。トラックパッド設定を編集できます。"
              : "Keyboard unlocked. You can now edit trackpad settings.",
          );
          // Read permissions are UNSECURE so settings are already readable while locked;
          // only reload on unlock if initial data was not yet fully fetched.
          const loaded = valuesBySourceRef.current;
          const loadedSources = Object.keys(loaded).map(Number);
          const alreadyLoaded =
            loadedSources.length > 0 &&
            loadedSources.every((src) => isSourceFullyLoaded(loaded, src));
          if (isSupportedRef.current && !alreadyLoaded) {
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
  }, [demoMode, connection, onNotification, refreshLockState, cancelPendingWrites]);

  useEffect(() => {
    if (!demoMode && isSupported && client) {
      void loadSettings();
    }
  }, [demoMode, isSupported, client, loadSettings]);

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
          const targets =
            targetSource === SOURCE_ALL ? Object.keys(prev).map(Number) : [targetSource];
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

      if (!client) return;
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
        const expectedPeripherals =
          targetSource === SOURCE_CENTRAL
            ? []
            : targetSource === SOURCE_ALL
              ? Object.keys(valuesBySourceRef.current)
                  .map(Number)
                  .filter((src) => src !== SOURCE_CENTRAL)
              : [targetSource];
        await client.writeSettingMemoryPaced(
          key,
          value,
          targetSource,
          expectedPeripherals,
          refreshLockState,
        );
      } catch (err) {
        if (isLockRelatedError(err)) {
          void refreshLockState();
        }
        setError(formatRpcError(err, langRef.current));
        if (!options?.skipReloadOnError) {
          const targetSources =
            targetSource === SOURCE_ALL ? undefined : [targetSource];
          await loadSettings({
            preserveError: true,
            targetSources,
            preserveMissingSources: true,
          });
        }
        if (options?.rethrow) throw err;
      } finally {
        setPendingKeys((p) => {
          if (debounceTimers.current.has(timerId) || queuedWritesRef.current.has(timerId)) {
            return p;
          }
          const copy = { ...p };
          delete copy[timerId];
          return copy;
        });
      }
    },
    [demoMode, client, loadSettings, refreshLockState],
  );

  const enqueueWrite = useCallback(
    (key: string, value: boolean | number, targetSource: number) => {
      const timerKey = `${targetSource}:${key}`;
      queuedWritesRef.current.set(timerKey, { key, value, targetSource });
      setPendingKeys((p) => (p[timerKey] ? p : { ...p, [timerKey]: true }));

      if (writeDrainPromiseRef.current) {
        return;
      }

      const epoch = writeEpochRef.current;
      let drain: Promise<void> | null = null;
      drain = (async () => {
        try {
          while (writeEpochRef.current === epoch && queuedWritesRef.current.size > 0) {
            const first = queuedWritesRef.current.entries().next().value as
              | [string, PendingWriteJob]
              | undefined;
            if (!first) break;
            const [jobKey, job] = first;
            queuedWritesRef.current.delete(jobKey);
            await writeSettingImmediate(job.key, job.value, job.targetSource);
          }
        } finally {
          if (writeDrainPromiseRef.current === drain) {
            writeDrainPromiseRef.current = null;
          }
        }
      })();
      writeDrainPromiseRef.current = drain;
    },
    [writeSettingImmediate],
  );

  const updateSetting = useCallback(
    (key: string, value: boolean | number, targetSource: number, immediate = false) => {
      const schema = SCHEMA_BY_KEY[key];
      if (!schema) return;
      if (!demoMode && lockStateRef.current !== "unlocked") {
        setError(formatLockedMessage(langRef.current));
        return;
      }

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
        valuesBySourceRef.current = next;
        return next;
      });

      const timerKey = `${targetSource}:${key}`;
      const existing = debounceTimers.current.get(timerKey);
      if (existing) clearTimeout(existing.timer);

      if (demoMode) {
        void writeSettingImmediate(key, value, targetSource);
        return;
      }

      if (immediate) {
        debounceTimers.current.delete(timerKey);
        enqueueWrite(key, value, targetSource);
        return;
      }

      setPendingKeys((p) => (p[timerKey] ? p : { ...p, [timerKey]: true }));
      const timer = setTimeout(() => {
        debounceTimers.current.delete(timerKey);
        enqueueWrite(key, value, targetSource);
      }, WRITE_DEBOUNCE_MS);
      debounceTimers.current.set(timerKey, { timer, key, value, targetSource });
    },
    [demoMode, writeSettingImmediate, enqueueWrite],
  );

  const flushDebouncedWrites = useCallback(async () => {
    if (debounceTimers.current.size > 0) {
      const entries = Array.from(debounceTimers.current.values());
      debounceTimers.current.clear();
      for (const entry of entries) {
        clearTimeout(entry.timer);
        enqueueWrite(entry.key, entry.value, entry.targetSource);
      }
    }
    while (writeDrainPromiseRef.current) {
      await writeDrainPromiseRef.current;
    }
  }, [enqueueWrite]);

  const runBulkMutation = useCallback(
    async (
      kind: "save" | "discard" | "reset",
      targetSource: number,
      demoAction: () => void,
      successMsg: { ja: string; en: string },
    ) => {
      if (kind === "save") {
        await flushDebouncedWrites();
      } else {
        cancelPendingWrites();
        // Wait briefly if a single RPC was already mid-flight before starting bulk mutation
        if (writeDrainPromiseRef.current) {
          await writeDrainPromiseRef.current;
        }
      }

      setIsMutating(true);
      setError(null);
      setStatusMessage(null);
      try {
        if (demoMode) {
          demoAction();
          return;
        }
        if (!client) return;
        if (lockStateRef.current !== "unlocked") {
          setError(formatLockedMessage(langRef.current));
          return;
        }

        const seq = ++loadSeqRef.current;
        const isCancelled = () => loadSeqRef.current !== seq;
        const params = {
          targetSource,
          currentValues: valuesBySourceRef.current,
          defaultCache: defaultCacheRef.current,
          isCancelled,
          onPartialUpdate: (partial: SourceValuesMap, progress: LoadProgress) => {
            if (isCancelled()) return;
            valuesBySourceRef.current = partial;
            setValuesBySource(partial);
            setLoadProgress(progress);
          },
        };

        const updated =
          kind === "save"
            ? await client.saveSettingsSmart(params)
            : kind === "discard"
              ? await client.discardSettingsSmart(params)
              : await client.resetSettingsSmart(params);

        if (updated && !isCancelled()) {
          valuesBySourceRef.current = updated;
          setValuesBySource(updated);
          setStatusMessage(successMsg[langRef.current]);
        }
      } catch (err) {
        if (isLockRelatedError(err)) {
          void refreshLockState();
        }
        setError(formatRpcError(err, langRef.current));
      } finally {
        setLoadProgress(null);
        setIsMutating(false);
      }
    },
    [demoMode, client, flushDebouncedWrites, cancelPendingWrites, refreshLockState],
  );

  const saveAll = useCallback(
    async (targetSource: number) => {
      await runBulkMutation(
        "save",
        targetSource,
        () => {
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
        },
        { ja: "Flash へ保存しました。", en: "Saved to Flash!" },
      );
    },
    [runBulkMutation],
  );

  const discardAll = useCallback(
    async (targetSource: number) => {
      await runBulkMutation(
        "discard",
        targetSource,
        () => {
          setValuesBySource(buildDemoState());
          setStatusMessage("Discarded unsaved RAM edits (Demo)");
        },
        { ja: "未保存の変更を破棄しました。", en: "Discarded unsaved changes." },
      );
    },
    [runBulkMutation],
  );

  const resetAll = useCallback(
    async (targetSource: number) => {
      await runBulkMutation(
        "reset",
        targetSource,
        () => {
          setValuesBySource(buildDemoState());
          setStatusMessage("Reset to firmware defaults (Demo)");
        },
        { ja: "ファームウェア初期値に戻しました。", en: "Reset to firmware defaults." },
      );
    },
    [runBulkMutation],
  );

  const importJson = useCallback(
    async (jsonText: string) => {
      if (!demoMode && lockStateRef.current !== "unlocked") {
        const msg = formatLockedMessage(langRef.current);
        setError(msg);
        throw new SettingWriteRejectedError(msg, true);
      }

      await flushDebouncedWrites();
      const { tasks } = parseAndDiffImportJson(
        jsonText,
        valuesBySourceRef.current,
        langRef.current,
      );

      if (tasks.length === 0) {
        setError(null);
        setStatusMessage(
          langRef.current === "ja"
            ? "現在の設定と一致しているため、変更はありませんでした。"
            : "Settings already match the imported JSON; no changes were needed.",
        );
        return;
      }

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

      const applyBatch = async (
        batch: ImportTask[],
        postAckMs: number,
        isRetry: boolean,
      ) => {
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
          if (demoMode || !client) {
            await writeSettingImmediate(task.key, task.value, task.src, {
              rethrow: true,
              skipReloadOnError: true,
            });
            confirmedKeys.add(taskId(task));
          } else {
            await client.writeImportTaskWithAck(
              task,
              postAckMs,
              langRef.current,
              refreshLockState,
              (src, key, val, unsaved, matched) => {
                commitLocalEntry(src, key, val, unsaved);
                if (matched) confirmedKeys.add(`${src}:${key}`);
              },
            );
          }
        }
      };

      const verifyUnconfirmed = async (candidates: ImportTask[]): Promise<ImportTask[]> => {
        if (!client) return [];
        const mismatched: ImportTask[] = [];
        const workingMap: SourceValuesMap = {};
        for (let i = 0; i < candidates.length; i++) {
          const task = candidates[i];
          if (confirmedKeys.has(taskId(task))) continue;
          setStatusMessage(
            langRef.current === "ja"
              ? `反映状態を確認中... (${i + 1} / ${candidates.length})`
              : `Verifying imported settings... (${i + 1} / ${candidates.length})`,
          );
          const actualVal = await client.fetchSingleKey(
            task.src,
            task.key,
            workingMap,
            defaultCacheRef.current,
            () => false,
          );
          const entry = workingMap[task.src]?.[task.key];
          if (entry) {
            commitLocalEntry(
              task.src,
              task.key,
              entry.value,
              entry.hasUnsavedValue,
              entry.defaultValue,
            );
          }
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
        const postAckMs = client?.profile.peripheralWritePostAckMs ?? 60;
        const retryPostAckMs = client?.profile.peripheralRetryPostAckMs ?? 120;
        const postWriteSettleMs = client?.profile.peripheralPostWriteSettleMs ?? 350;

        await applyBatch(tasks, postAckMs, false);

        if (!demoMode && client) {
          let unconfirmed = tasks.filter((t) => !confirmedKeys.has(taskId(t)));
          if (unconfirmed.length > 0) {
            await sleep(postWriteSettleMs);
            unconfirmed = await verifyUnconfirmed(unconfirmed);
          }

          if (unconfirmed.length > 0) {
            await applyBatch(unconfirmed, retryPostAckMs, true);
            unconfirmed = tasks.filter((t) => !confirmedKeys.has(taskId(t)));
            if (unconfirmed.length > 0) {
              await sleep(postWriteSettleMs);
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
        const formatted = formatRpcError(err, langRef.current);
        setError(formatted);
        throw new Error(formatted);
      } finally {
        setIsMutating(false);
      }
    },
    [flushDebouncedWrites, writeSettingImmediate, demoMode, client, refreshLockState],
  );

  const exportJson = useCallback(
    () => serializeExportJson(valuesBySource),
    [valuesBySource],
  );

  const hasUnsavedForSource = useCallback(
    (targetSource: number) => {
      const checkSources = targetSource === SOURCE_ALL ? sources : [targetSource];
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
    loadProgress,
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
