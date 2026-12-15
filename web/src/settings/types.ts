import type { Setting } from "../proto/custom_settings";
import { IQS9151_SETTINGS_SCHEMA, SCHEMA_BY_KEY } from "../settingsSchema";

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
export type DefaultValuesCache = Record<number, Record<string, boolean | number>>;

export interface LoadProgress {
  received: number;
  total: number;
}

export interface ImportTask {
  src: number;
  key: string;
  value: boolean | number;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function withTimeout<T>(promise: Promise<T>, ms: number, msg: string): Promise<T> {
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

export function extractSettingValue(setting: Setting): boolean | number | undefined {
  const v = setting.value;
  if (!v) return undefined;
  if (v.boolValue !== undefined) return v.boolValue;
  if (v.int32Value !== undefined) return v.int32Value;
  return undefined;
}

export function upsertSettingToMap(
  map: SourceValuesMap,
  s: Setting,
  defaultCache?: DefaultValuesCache,
): boolean {
  const schema = SCHEMA_BY_KEY[s.key];
  const parsedVal = extractSettingValue(s);
  if (!schema || parsedVal === undefined) return false;
  const src = s.source ?? 0;
  if (!map[src]) map[src] = {};
  const explicitDefault = s.defaultValue?.boolValue ?? s.defaultValue?.int32Value;
  const defVal =
    explicitDefault ?? defaultCache?.[src]?.[s.key] ?? schema.defaultValue;
  if (defaultCache) {
    if (!defaultCache[src]) defaultCache[src] = {};
    if (explicitDefault !== undefined || defaultCache[src][s.key] === undefined) {
      defaultCache[src][s.key] = defVal;
    }
  }
  map[src][s.key] = {
    key: s.key,
    source: src,
    value: parsedVal,
    hasUnsavedValue: Boolean(s.hasUnsavedValue),
    defaultValue: defVal,
  };
  return true;
}

export function cloneSourceValuesMap(map: SourceValuesMap): SourceValuesMap {
  const copy: SourceValuesMap = {};
  for (const [srcStr, entries] of Object.entries(map)) {
    copy[Number(srcStr)] = { ...entries };
  }
  return copy;
}

export function hasUnsavedInSources(map: SourceValuesMap, targetSources: number[]): boolean {
  return targetSources.some((src) =>
    Object.values(map[src] ?? {}).some((entry) => entry.hasUnsavedValue),
  );
}

export function getDirtyKeysBySource(
  map: SourceValuesMap,
  targetSources: number[],
): Map<number, string[]> {
  const result = new Map<number, string[]>();
  for (const src of targetSources) {
    const keys = Object.values(map[src] ?? {})
      .filter((entry) => entry.hasUnsavedValue)
      .map((entry) => entry.key);
    result.set(src, keys);
  }
  return result;
}

export function getModifiedFromDefaultKeysBySource(
  map: SourceValuesMap,
  targetSources: number[],
): Map<number, string[]> {
  const result = new Map<number, string[]>();
  for (const src of targetSources) {
    const keys = Object.values(map[src] ?? {})
      .filter((entry) => entry.hasUnsavedValue || entry.value !== entry.defaultValue)
      .map((entry) => entry.key);
    result.set(src, keys);
  }
  return result;
}

export function isSourceFullyLoaded(map: SourceValuesMap, src: number): boolean {
  const entries = map[src];
  if (!entries) return false;
  return IQS9151_SETTINGS_SCHEMA.every((item) => Boolean(entries[item.key]));
}

export function countLoadedEntries(map: SourceValuesMap, targetSources: number[]): number {
  let count = 0;
  for (const src of targetSources) {
    count += Object.keys(map[src] ?? {}).length;
  }
  return count;
}

export function buildDemoState(): SourceValuesMap {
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
