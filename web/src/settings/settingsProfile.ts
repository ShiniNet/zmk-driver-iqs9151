import type { TransportKind } from "../studioTransport";

export const PROBE_KEY = "ptr_rotation_deg";

export const RPC_TIMEOUT_MS = 6000;
export const WRITE_DEBOUNCE_MS = 250;

/**
 * Coarse prefixes for fast USB Central reads (5 chunks covering all 52 keys;
 * "ptr_" runs first so the default Pointer tab renders immediately).
 */
const USB_CENTRAL_PREFIXES = ["ptr_", "in_", "1f_", "2f_", "3f_"] as const;

/**
 * Queue-safe prefixes for BLE and Split Relay reads (9 chunks, <= 9 items each,
 * staying well below the 16-item peripheral/relay notification queue limits
 * while cutting round-trips compared to the previous 14-prefix split).
 */
const SAFE_CHUNK_PREFIXES = [
  "ptr_",
  "in_cursor_",
  "in_scroll_",
  "1f_",
  "2f_tap_",
  "2f_drag_",
  "2f_scroll_",
  "2f_pinch_",
  "3f_",
] as const;

export interface TransportProfile {
  readonly kind: TransportKind;
  readonly centralPrefixes: readonly string[];
  readonly peripheralPrefixes: readonly string[];
  readonly probeInitialQuietMs: number;
  readonly probeKnownQuietMs: number;
  readonly probeExtraNodeQuietMs: number;
  readonly postProbeGapMs: number;
  readonly chunkCentralQuietMs: number;
  readonly chunkPeripheralQuietMs: number;
  readonly chunkSingleKeyTimeoutMs: number;
  readonly chunkOverallTimeoutMs: number;
  readonly chunkCentralGapMs: number;
  readonly chunkPeripheralGapMs: number;
  readonly centralImportWriteGapMs: number;
  readonly peripheralWriteAckTimeoutMs: number;
  readonly peripheralWritePostAckMs: number;
  readonly peripheralRetryPostAckMs: number;
  readonly peripheralPostWriteSettleMs: number;
  readonly peripheralPostMutationSettleMs: number;
  readonly peripheralSnapshotMutationSettleMs: number;
  readonly peripheralMutationNotifWaitMs: number;
  readonly reloadMissingSourceRetryDelayMs: number;
  readonly snapshotTimeoutMs: number;
  readonly diffReloadMaxKeysPerSource: number;
}

const SERIAL_PROFILE: TransportProfile = {
  kind: "serial",
  centralPrefixes: USB_CENTRAL_PREFIXES,
  peripheralPrefixes: SAFE_CHUNK_PREFIXES,
  probeInitialQuietMs: 900,
  probeKnownQuietMs: 1200,
  probeExtraNodeQuietMs: 140,
  postProbeGapMs: 25,
  chunkCentralQuietMs: 380,
  chunkPeripheralQuietMs: 700,
  chunkSingleKeyTimeoutMs: 1000,
  chunkOverallTimeoutMs: 4000,
  chunkCentralGapMs: 15,
  chunkPeripheralGapMs: 45,
  centralImportWriteGapMs: 15,
  peripheralWriteAckTimeoutMs: 1000,
  peripheralWritePostAckMs: 40,
  peripheralRetryPostAckMs: 90,
  peripheralPostWriteSettleMs: 300,
  peripheralPostMutationSettleMs: 350,
  peripheralSnapshotMutationSettleMs: 180,
  peripheralMutationNotifWaitMs: 300,
  reloadMissingSourceRetryDelayMs: 350,
  snapshotTimeoutMs: 2500,
  diffReloadMaxKeysPerSource: 10,
};

const GATT_PROFILE: TransportProfile = {
  kind: "gatt",
  centralPrefixes: SAFE_CHUNK_PREFIXES,
  peripheralPrefixes: SAFE_CHUNK_PREFIXES,
  probeInitialQuietMs: 1100,
  probeKnownQuietMs: 1400,
  probeExtraNodeQuietMs: 220,
  postProbeGapMs: 50,
  chunkCentralQuietMs: 550,
  chunkPeripheralQuietMs: 850,
  chunkSingleKeyTimeoutMs: 1200,
  chunkOverallTimeoutMs: 4500,
  chunkCentralGapMs: 30,
  chunkPeripheralGapMs: 60,
  centralImportWriteGapMs: 30,
  peripheralWriteAckTimeoutMs: 1200,
  peripheralWritePostAckMs: 55,
  peripheralRetryPostAckMs: 110,
  peripheralPostWriteSettleMs: 350,
  peripheralPostMutationSettleMs: 450,
  peripheralSnapshotMutationSettleMs: 220,
  peripheralMutationNotifWaitMs: 350,
  reloadMissingSourceRetryDelayMs: 450,
  snapshotTimeoutMs: 3000,
  diffReloadMaxKeysPerSource: 8,
};

export function getTransportProfile(kind: TransportKind | undefined): TransportProfile {
  return kind === "serial" ? SERIAL_PROFILE : GATT_PROFILE;
}
