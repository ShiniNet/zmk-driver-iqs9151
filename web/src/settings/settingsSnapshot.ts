import {
  SCHEMA_BY_KEY,
  SNAPSHOT_LAYOUTS,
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

const HEADER_SIZE = 8;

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
 * subsystem. Supports the current 59-key layout (20 bools, 39 ints), the legacy
 * 57-key layout (20 bools, 37 ints), and the legacy 52-key layout (19 bools,
 * 33 ints). Returns null if the payload header or dimensions do not match any
 * known layout so callers fall back cleanly.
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
  const layout = SNAPSHOT_LAYOUTS.find(
    (candidate) =>
      candidate.boolKeys.length === boolCount && candidate.intKeys.length === intCount,
  );
  if (!layout) {
    return null;
  }

  const totalCount = boolCount + intCount;
  const boolBytes = Math.ceil(boolCount / 8);
  const valuesSize = boolBytes + intCount * 2;
  const unsavedBytes = Math.ceil(totalCount / 8);
  const entryBaseSize = 2 + valuesSize + unsavedBytes;

  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const valuesBySource: SourceValuesMap = {};
  const sources: number[] = [];
  let pos = HEADER_SIZE;
  let allIncludedDefaults = nodeCount > 0;

  for (let n = 0; n < nodeCount; n++) {
    if (pos + entryBaseSize > raw.length) {
      return null;
    }
    const source = raw[pos];
    const entryFlags = raw[pos + 1];
    const hasDefaults = (entryFlags & SNAP_FLAG_INCLUDE_DEFAULTS) !== 0;
    if (!hasDefaults) allIncludedDefaults = false;

    const entrySize = hasDefaults ? entryBaseSize + valuesSize : entryBaseSize;
    if (pos + entrySize > raw.length) {
      return null;
    }

    const valuesOff = pos + 2;
    const unsavedOff = valuesOff + valuesSize;
    const defaultsOff = unsavedOff + unsavedBytes;

    const entries: Record<string, SettingEntry> = {};
    if (defaultCache && !defaultCache[source]) {
      defaultCache[source] = {};
    }

    for (let i = 0; i < boolCount; i++) {
      const key = layout.boolKeys[i];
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

    for (let i = 0; i < intCount; i++) {
      const key = layout.intKeys[i];
      const schema = SCHEMA_BY_KEY[key];
      const val = view.getInt16(valuesOff + boolBytes + i * 2, true);
      const hasUnsaved = getBit(raw, unsavedOff, boolCount + i);
      const defVal = hasDefaults
        ? view.getInt16(defaultsOff + boolBytes + i * 2, true)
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
