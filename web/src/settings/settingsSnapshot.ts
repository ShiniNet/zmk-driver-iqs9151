import {
  SCHEMA_BY_KEY,
  SNAPSHOT_BOOL_KEYS,
  SNAPSHOT_INT_KEYS,
} from "../settingsSchema";
import {
  SOURCE_ALL,
  type DefaultValuesCache,
  type SettingEntry,
  type SourceValuesMap,
} from "./types";

const SNAP_MAGIC = 0x51;
const SNAP_VERSION = 0x01;
const SNAP_OP_GET_SNAPSHOT = 0x01;
const SNAP_FLAG_INCLUDE_DEFAULTS = 0x01;
const SNAP_SOURCE_ALL_BYTE = 0xff;
const SNAP_STATUS_OK = 0x00;

const BOOL_COUNT = SNAPSHOT_BOOL_KEYS.length;
const INT_COUNT = SNAPSHOT_INT_KEYS.length;
const TOTAL_COUNT = BOOL_COUNT + INT_COUNT;
const BOOL_BYTES = Math.ceil(BOOL_COUNT / 8);
const VALUES_SIZE = BOOL_BYTES + INT_COUNT * 2;
const UNSAVED_BYTES = Math.ceil(TOTAL_COUNT / 8);
const HEADER_SIZE = 8;
const ENTRY_BASE_SIZE = 2 + VALUES_SIZE + UNSAVED_BYTES;

function getBit(bytes: Uint8Array, offset: number, bitIndex: number): boolean {
  const byteIndex = offset + Math.floor(bitIndex / 8);
  const mask = 1 << (bitIndex % 8);
  return (bytes[byteIndex] & mask) !== 0;
}

export function encodeGetSnapshotRequest(
  targetSource: number,
  includeDefaults: boolean,
): Uint8Array {
  const targetByte =
    targetSource === SOURCE_ALL ? SNAP_SOURCE_ALL_BYTE : targetSource & 0xff;
  return new Uint8Array([
    SNAP_MAGIC,
    SNAP_VERSION,
    SNAP_OP_GET_SNAPSHOT,
    includeDefaults ? SNAP_FLAG_INCLUDE_DEFAULTS : 0x00,
    targetByte,
  ]);
}

export interface DecodedSnapshot {
  valuesBySource: SourceValuesMap;
  sources: number[];
  includedDefaults: boolean;
}

/**
 * Decodes a compact binary snapshot returned by the shininet__iqs9151 custom RPC
 * subsystem. Returns null if the payload header/version/dimensions do not match,
 * allowing callers to fall back cleanly to cormoran_custom_settings.
 */
export function decodeGetSnapshotResponse(
  raw: Uint8Array,
  defaultCache?: DefaultValuesCache,
): DecodedSnapshot | null {
  if (raw.length < HEADER_SIZE) return null;
  if (
    raw[0] !== SNAP_MAGIC ||
    raw[1] !== SNAP_VERSION ||
    raw[2] !== SNAP_OP_GET_SNAPSHOT ||
    raw[3] !== SNAP_STATUS_OK
  ) {
    return null;
  }
  const boolCount = raw[4];
  const intCount = raw[5];
  const nodeCount = raw[6];
  if (boolCount !== BOOL_COUNT || intCount !== INT_COUNT) {
    return null;
  }

  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const valuesBySource: SourceValuesMap = {};
  const sources: number[] = [];
  let pos = HEADER_SIZE;
  let allIncludedDefaults = nodeCount > 0;

  for (let n = 0; n < nodeCount; n++) {
    if (pos + ENTRY_BASE_SIZE > raw.length) {
      return null;
    }
    const source = raw[pos];
    const entryFlags = raw[pos + 1];
    const hasDefaults = (entryFlags & SNAP_FLAG_INCLUDE_DEFAULTS) !== 0;
    if (!hasDefaults) allIncludedDefaults = false;

    const entrySize = hasDefaults ? ENTRY_BASE_SIZE + VALUES_SIZE : ENTRY_BASE_SIZE;
    if (pos + entrySize > raw.length) {
      return null;
    }

    const valuesOff = pos + 2;
    const unsavedOff = valuesOff + VALUES_SIZE;
    const defaultsOff = unsavedOff + UNSAVED_BYTES;

    const entries: Record<string, SettingEntry> = {};
    if (defaultCache && !defaultCache[source]) {
      defaultCache[source] = {};
    }

    for (let i = 0; i < BOOL_COUNT; i++) {
      const key = SNAPSHOT_BOOL_KEYS[i];
      const schema = SCHEMA_BY_KEY[key];
      const val = getBit(raw, valuesOff, i);
      const hasUnsaved = getBit(raw, unsavedOff, i);
      const defVal = hasDefaults
        ? getBit(raw, defaultsOff, i)
        : (defaultCache?.[source]?.[key] ?? schema.defaultValue);
      if (defaultCache && (hasDefaults || defaultCache[source][key] === undefined)) {
        defaultCache[source][key] = defVal;
      }
      entries[key] = {
        key,
        source,
        value: val,
        hasUnsavedValue: hasUnsaved,
        defaultValue: defVal,
      };
    }

    for (let i = 0; i < INT_COUNT; i++) {
      const key = SNAPSHOT_INT_KEYS[i];
      const schema = SCHEMA_BY_KEY[key];
      const val = view.getInt16(valuesOff + BOOL_BYTES + i * 2, true);
      const hasUnsaved = getBit(raw, unsavedOff, BOOL_COUNT + i);
      const defVal = hasDefaults
        ? view.getInt16(defaultsOff + BOOL_BYTES + i * 2, true)
        : (defaultCache?.[source]?.[key] ?? schema.defaultValue);
      if (defaultCache && (hasDefaults || defaultCache[source][key] === undefined)) {
        defaultCache[source][key] = defVal;
      }
      entries[key] = {
        key,
        source,
        value: val,
        hasUnsavedValue: hasUnsaved,
        defaultValue: defVal,
      };
    }

    valuesBySource[source] = entries;
    sources.push(source);
    pos += entrySize;
  }

  sources.sort((a, b) => a - b);
  return {
    valuesBySource,
    sources,
    includedDefaults: allIncludedDefaults,
  };
}
