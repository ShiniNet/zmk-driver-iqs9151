import { WebSocketServer, type WebSocket } from "ws";
import {
  decodeStudioRequest,
  encodeStudioFrame,
  encodeStudioResponse,
  ErrorConditions,
  LockState,
  StudioFrameDecoder,
  type StudioRequest,
  type StudioResponse,
} from "../../tools/studioWire";
import {
  Notification as SettingsNotification,
  Request as SettingsRequest,
  Response as SettingsResponse,
  SettingNotificationKind,
  SettingWriteMode,
  type Setting,
  type SettingValue,
} from "../../src/proto/custom_settings";
import {
  CUSTOM_SETTINGS_SUBSYSTEM_ID,
  IQS9151_SETTINGS_SCHEMA,
  IQS9151_SUBSYSTEM_ID,
  SCHEMA_BY_KEY,
  SNAPSHOT_BOOL_KEYS,
  SNAPSHOT_INT_KEYS,
  SNAPSHOT_V1_LEGACY_BOOL_KEYS,
  SNAPSHOT_V1_LEGACY_INT_KEYS,
  SNAPSHOT_V2_LEGACY_BOOL_KEYS,
  SNAPSHOT_V2_LEGACY_INT_KEYS,
} from "../../src/settingsSchema";

const SNAP_MAGIC = 0x51;
const SNAP_VERSION = 0x01;
const SNAP_OP_GET_SNAPSHOT = 0x01;
const SNAP_FLAG_INCLUDE_DEFAULTS = 0x01;
const SNAP_SOURCE_ALL_BYTE = 0xff;
const SNAP_STATUS_OK = 0x00;

const SOURCE_CENTRAL = 0;
const SOURCE_ALL = 0xffffffff;

export type SnapshotMode = "v3" | "v2_legacy" | "v2" | "v1_legacy" | "unsupported";
export type VirtualLockState = "locked" | "unlocked";

export interface VirtualSettingRecord {
  ram: boolean | number;
  flash: boolean | number;
  defaultValue: boolean | number;
}

export interface RpcLogEntry {
  kind:
    | "getDeviceInfo"
    | "getLockState"
    | "listCustomSubsystems"
    | "iqsSnapshot"
    | "listSettings"
    | "getSetting"
    | "writeSetting"
    | "saveSettings"
    | "discardSettings"
    | "resetSettings";
  source?: number;
  key?: string;
  keyPrefix?: string;
  value?: boolean | number;
  timestamp: number;
}

export interface VirtualKeyboardOptions {
  deviceName?: string;
  sources?: number[];
  initialLockState?: VirtualLockState;
  snapshotMode?: SnapshotMode;
  includeIqsSubsystem?: boolean;
  includeCustomSettingsSubsystem?: boolean;
  peripheralDelayMs?: number;
  dropPeripheralWriteAcks?: boolean;
  handshakeHang?: boolean;
  initialOverrides?: Record<
    number,
    Record<string, Partial<VirtualSettingRecord>>
  >;
}

interface VirtualNode {
  source: number;
  online: boolean;
  settings: Map<string, VirtualSettingRecord>;
}

function setBit(bytes: Uint8Array, offset: number, bitIndex: number, value: boolean): void {
  if (!value) return;
  const byteIndex = offset + Math.floor(bitIndex / 8);
  bytes[byteIndex] |= 1 << (bitIndex % 8);
}

function toSettingValue(key: string, val: boolean | number): SettingValue {
  const schema = SCHEMA_BY_KEY[key];
  if (schema?.type === "bool") {
    return { boolValue: Boolean(val) };
  }
  return { int32Value: Math.round(Number(val)) };
}

export class VirtualIqs9151Keyboard {
  private wss: WebSocketServer | null = null;
  private clients = new Set<WebSocket>();
  private port = 0;

  private deviceName: string;
  private lockState: VirtualLockState;
  private snapshotMode: SnapshotMode;
  private includeIqsSubsystem: boolean;
  private includeCustomSettingsSubsystem: boolean;
  private peripheralDelayMs: number;
  private dropPeripheralWriteAcks: boolean;
  private handshakeHang: boolean;

  private readonly customSettingsSubIndex = 0;
  private readonly iqsSubIndex = 1;

  private nodes = new Map<number, VirtualNode>();
  private rpcLog: RpcLogEntry[] = [];
  private pendingTimers = new Set<ReturnType<typeof setTimeout>>();

  constructor(options: VirtualKeyboardOptions = {}) {
    this.deviceName = options.deviceName ?? "LaLaPadGen2 (Virtual)";
    this.lockState = options.initialLockState ?? "unlocked";
    this.snapshotMode = options.snapshotMode ?? "v2";
    this.includeIqsSubsystem = options.includeIqsSubsystem ?? true;
    this.includeCustomSettingsSubsystem = options.includeCustomSettingsSubsystem ?? true;
    this.peripheralDelayMs = options.peripheralDelayMs ?? 15;
    this.dropPeripheralWriteAcks = options.dropPeripheralWriteAcks ?? false;
    this.handshakeHang = options.handshakeHang ?? false;

    const sources = options.sources ?? [0, 1];
    const activeKeys = this.getActiveKeySet();
    for (const src of sources) {
      const settings = new Map<string, VirtualSettingRecord>();
      for (const item of IQS9151_SETTINGS_SCHEMA) {
        if (!activeKeys.has(item.key)) continue;
        const ov = options.initialOverrides?.[src]?.[item.key];
        const defVal = ov?.defaultValue ?? item.defaultValue;
        const flashVal = ov?.flash ?? defVal;
        const ramVal = ov?.ram ?? flashVal;
        settings.set(item.key, {
          ram: ramVal,
          flash: flashVal,
          defaultValue: defVal,
        });
      }
      this.nodes.set(src, { source: src, online: true, settings });
    }
  }

  private getActiveKeySet(): Set<string> {
    if (this.snapshotMode === "v1_legacy") {
      return new Set<string>([
        ...SNAPSHOT_V1_LEGACY_BOOL_KEYS,
        ...SNAPSHOT_V1_LEGACY_INT_KEYS,
      ]);
    }
    if (this.snapshotMode === "v2_legacy") {
      return new Set<string>([
        ...SNAPSHOT_V2_LEGACY_BOOL_KEYS,
        ...SNAPSHOT_V2_LEGACY_INT_KEYS,
      ]);
    }
    return new Set<string>(IQS9151_SETTINGS_SCHEMA.map((s) => s.key));
  }

  async start(host = "127.0.0.1", port = 0): Promise<string> {
    if (this.wss) {
      return this.url;
    }
    this.wss = new WebSocketServer({ host, port });
    await new Promise<void>((resolve, reject) => {
      this.wss!.once("listening", () => resolve());
      this.wss!.once("error", (err) => reject(err));
    });
    const addr = this.wss.address();
    if (typeof addr === "object" && addr) {
      this.port = addr.port;
    }

    this.wss.on("connection", (ws) => {
      this.clients.add(ws);
      const decoder = new StudioFrameDecoder();

      ws.on("message", (data) => {
        const bytes =
          data instanceof Buffer
            ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
            : data instanceof ArrayBuffer
              ? new Uint8Array(data)
              : new Uint8Array(Buffer.concat(data as Buffer[]));
        decoder.push(bytes, (frame) => {
          this.handleStudioFrame(ws, frame);
        });
      });

      ws.on("close", () => {
        this.clients.delete(ws);
      });
    });

    return this.url;
  }

  get url(): string {
    return `ws://127.0.0.1:${this.port}`;
  }

  async stop(): Promise<void> {
    for (const timer of this.pendingTimers) {
      clearTimeout(timer);
    }
    this.pendingTimers.clear();

    for (const ws of this.clients) {
      try {
        ws.terminate();
      } catch {
        // Ignore close errors
      }
    }
    this.clients.clear();

    if (this.wss) {
      const server = this.wss;
      this.wss = null;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  setLockState(next: VirtualLockState, emitNotification = true): void {
    this.lockState = next;
    if (!emitNotification) return;
    const protoLock =
      next === "unlocked"
        ? LockState.ZMK_STUDIO_CORE_LOCK_STATE_UNLOCKED
        : LockState.ZMK_STUDIO_CORE_LOCK_STATE_LOCKED;
    this.broadcastStudioResponse({
      notification: {
        core: {
          lockStateChanged: protoLock,
        },
      },
    });
  }

  setPeripheralOnline(source: number, online: boolean): void {
    const node = this.nodes.get(source);
    if (node) {
      node.online = online;
    }
  }

  setSnapshotMode(mode: SnapshotMode): void {
    this.snapshotMode = mode;
  }

  setDropPeripheralWriteAcks(drop: boolean): void {
    this.dropPeripheralWriteAcks = drop;
  }

  setHandshakeHang(hang: boolean): void {
    this.handshakeHang = hang;
  }

  getNodeSetting(source: number, key: string): (VirtualSettingRecord & { hasUnsaved: boolean }) | null {
    const rec = this.nodes.get(source)?.settings.get(key);
    if (!rec) return null;
    return {
      ...rec,
      hasUnsaved: rec.ram !== rec.flash,
    };
  }

  setNodeSetting(
    source: number,
    key: string,
    ram: boolean | number,
    flash?: boolean | number,
  ): void {
    const node = this.nodes.get(source);
    const rec = node?.settings.get(key);
    if (!rec) return;
    rec.ram = ram;
    if (flash !== undefined) {
      rec.flash = flash;
    }
  }

  getRpcLog(): readonly RpcLogEntry[] {
    return this.rpcLog;
  }

  clearRpcLog(): void {
    this.rpcLog = [];
  }

  disconnectAllClients(): void {
    for (const ws of this.clients) {
      try {
        ws.close();
      } catch {
        // Ignore
      }
    }
  }

  private schedule(ms: number, fn: () => void): void {
    const timer = setTimeout(() => {
      this.pendingTimers.delete(timer);
      fn();
    }, ms);
    this.pendingTimers.add(timer);
  }

  private sendStudioResponse(ws: WebSocket, msg: StudioResponse): void {
    if (ws.readyState !== 1) return;
    const raw = encodeStudioResponse(msg);
    ws.send(encodeStudioFrame(raw));
  }

  private broadcastStudioResponse(msg: StudioResponse): void {
    const raw = encodeStudioResponse(msg);
    const frame = encodeStudioFrame(raw);
    for (const ws of this.clients) {
      if (ws.readyState === 1) {
        ws.send(frame);
      }
    }
  }

  private emitCustomSettingNotification(
    ws: WebSocket,
    kind: SettingNotificationKind,
    setting: Setting,
    delayMs = 0,
  ): void {
    const send = () => {
      const payload = SettingsNotification.encode(
        SettingsNotification.create({
          setting: { kind, setting },
        }),
      ).finish();
      this.sendStudioResponse(ws, {
        notification: {
          custom: {
            customNotification: {
              subsystemIndex: this.customSettingsSubIndex,
              payload,
            },
          },
        },
      });
    };
    if (delayMs > 0) {
      this.schedule(delayMs, send);
    } else {
      send();
    }
  }

  private buildProtoSetting(
    source: number,
    key: string,
    rec: VirtualSettingRecord,
    requireDefault: boolean,
  ): Setting {
    const hasUnsaved = rec.ram !== rec.flash;
    return {
      customSubsystemIndex: this.iqsSubIndex,
      key,
      source,
      hasUnsavedValue: hasUnsaved,
      value: toSettingValue(key, rec.ram),
      ...(requireDefault && rec.ram !== rec.defaultValue
        ? { defaultValue: toSettingValue(key, rec.defaultValue) }
        : {}),
    };
  }

  private resolveTargetNodes(source: number | undefined): VirtualNode[] {
    if (source === undefined) {
      const central = this.nodes.get(SOURCE_CENTRAL);
      return central && central.online ? [central] : [];
    }
    if (source === SOURCE_ALL) {
      return Array.from(this.nodes.values())
        .filter((n) => n.online)
        .sort((a, b) => a.source - b.source);
    }
    const node = this.nodes.get(source);
    return node && node.online ? [node] : [];
  }

  private handleStudioFrame(ws: WebSocket, frame: Uint8Array): void {
    let req: StudioRequest;
    try {
      req = decodeStudioRequest(frame);
    } catch {
      return;
    }

    const requestId = req.requestId ?? 0;

    if (this.handshakeHang && (req.core?.getDeviceInfo || req.custom?.listCustomSubsystems)) {
      return;
    }

    if (req.core) {
      if (req.core.getDeviceInfo) {
        this.rpcLog.push({ kind: "getDeviceInfo", timestamp: Date.now() });
        this.sendStudioResponse(ws, {
          requestResponse: {
            requestId,
            core: {
              getDeviceInfo: {
                name: this.deviceName,
                serialNumber: new Uint8Array([0x01, 0x02, 0x03, 0x04]),
              },
            },
          },
        });
        return;
      }

      if (req.core.getLockState) {
        this.rpcLog.push({ kind: "getLockState", timestamp: Date.now() });
        this.sendStudioResponse(ws, {
          requestResponse: {
            requestId,
            core: {
              getLockState:
                this.lockState === "unlocked"
                  ? LockState.ZMK_STUDIO_CORE_LOCK_STATE_UNLOCKED
                  : LockState.ZMK_STUDIO_CORE_LOCK_STATE_LOCKED,
            },
          },
        });
        return;
      }

      if (req.core.lock) {
        this.setLockState("locked", true);
        this.sendStudioResponse(ws, {
          requestResponse: {
            requestId,
            core: {},
          },
        });
        return;
      }
    }

    if (req.custom) {
      if (req.custom.listCustomSubsystems) {
        this.rpcLog.push({ kind: "listCustomSubsystems", timestamp: Date.now() });
        const subsystems = [];
        if (this.includeCustomSettingsSubsystem) {
          subsystems.push({
            index: this.customSettingsSubIndex,
            identifier: CUSTOM_SETTINGS_SUBSYSTEM_ID,
            uiUrl: [],
          });
        }
        if (this.includeIqsSubsystem) {
          subsystems.push({
            index: this.iqsSubIndex,
            identifier: IQS9151_SUBSYSTEM_ID,
            uiUrl: ["https://shininet.github.io/zmk-driver-iqs9151/"],
          });
        }
        this.sendStudioResponse(ws, {
          requestResponse: {
            requestId,
            custom: {
              listCustomSubsystems: { subsystems },
            },
          },
        });
        return;
      }

      if (req.custom.call) {
        const { subsystemIndex, payload } = req.custom.call;
        if (subsystemIndex === this.iqsSubIndex && this.includeIqsSubsystem) {
          this.handleIqsRpc(ws, requestId, payload);
          return;
        }
        if (
          subsystemIndex === this.customSettingsSubIndex &&
          this.includeCustomSettingsSubsystem
        ) {
          this.handleCustomSettingsRpc(ws, requestId, payload);
          return;
        }
      }
    }

    this.sendStudioResponse(ws, {
      requestResponse: {
        requestId,
        meta: {
          simpleError: ErrorConditions.RPC_NOT_FOUND,
        },
      },
    });
  }

  private handleIqsRpc(ws: WebSocket, requestId: number, payload: Uint8Array): void {
    this.rpcLog.push({ kind: "iqsSnapshot", timestamp: Date.now() });

    if (this.snapshotMode === "unsupported") {
      this.sendStudioResponse(ws, {
        requestResponse: {
          requestId,
          meta: {
            simpleError: ErrorConditions.RPC_NOT_FOUND,
          },
        },
      });
      return;
    }

    if (
      payload.length < 5 ||
      payload[0] !== SNAP_MAGIC ||
      payload[1] !== SNAP_VERSION ||
      payload[2] !== SNAP_OP_GET_SNAPSHOT
    ) {
      this.sendStudioResponse(ws, {
        requestResponse: {
          requestId,
          custom: {
            call: {
              subsystemIndex: this.iqsSubIndex,
              payload: new Uint8Array([SNAP_MAGIC, SNAP_VERSION, SNAP_OP_GET_SNAPSHOT, 0x01, 0, 0, 0, 0]),
            },
          },
        },
      });
      return;
    }

    const includeDefaults = (payload[3] & SNAP_FLAG_INCLUDE_DEFAULTS) !== 0;
    const targetByte = payload[4];
    const targetNodes =
      targetByte === SNAP_SOURCE_ALL_BYTE
        ? this.resolveTargetNodes(SOURCE_ALL)
        : this.resolveTargetNodes(targetByte);

    const boolKeys =
      this.snapshotMode === "v1_legacy"
        ? SNAPSHOT_V1_LEGACY_BOOL_KEYS
        : this.snapshotMode === "v2_legacy"
          ? SNAPSHOT_V2_LEGACY_BOOL_KEYS
          : SNAPSHOT_BOOL_KEYS;
    const intKeys =
      this.snapshotMode === "v1_legacy"
        ? SNAPSHOT_V1_LEGACY_INT_KEYS
        : this.snapshotMode === "v2_legacy"
          ? SNAPSHOT_V2_LEGACY_INT_KEYS
          : SNAPSHOT_INT_KEYS;

    const boolCount = boolKeys.length;
    const intCount = intKeys.length;
    const totalCount = boolCount + intCount;
    const boolBytes = Math.ceil(boolCount / 8);
    const valuesSize = boolBytes + intCount * 2;
    const unsavedBytes = Math.ceil(totalCount / 8);
    const entryBaseSize = 2 + valuesSize + unsavedBytes;
    const entrySize = includeDefaults ? entryBaseSize + valuesSize : entryBaseSize;

    const out = new Uint8Array(8 + targetNodes.length * entrySize);
    const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
    out[0] = SNAP_MAGIC;
    out[1] = SNAP_VERSION;
    out[2] = SNAP_OP_GET_SNAPSHOT;
    out[3] = SNAP_STATUS_OK;
    out[4] = boolCount;
    out[5] = intCount;
    out[6] = targetNodes.length;
    out[7] = 0x00;

    let pos = 8;
    for (const node of targetNodes) {
      out[pos] = node.source & 0xff;
      out[pos + 1] = includeDefaults ? SNAP_FLAG_INCLUDE_DEFAULTS : 0x00;

      const valuesOff = pos + 2;
      const unsavedOff = valuesOff + valuesSize;
      const defaultsOff = unsavedOff + unsavedBytes;

      for (let i = 0; i < boolCount; i++) {
        const key = boolKeys[i];
        const rec = node.settings.get(key);
        const val = Boolean(rec?.ram ?? SCHEMA_BY_KEY[key].defaultValue);
        const defVal = Boolean(rec?.defaultValue ?? SCHEMA_BY_KEY[key].defaultValue);
        const unsaved = rec ? rec.ram !== rec.flash : false;
        setBit(out, valuesOff, i, val);
        setBit(out, unsavedOff, i, unsaved);
        if (includeDefaults) {
          setBit(out, defaultsOff, i, defVal);
        }
      }

      for (let i = 0; i < intCount; i++) {
        const key = intKeys[i];
        const rec = node.settings.get(key);
        const val = Number(rec?.ram ?? SCHEMA_BY_KEY[key].defaultValue);
        const defVal = Number(rec?.defaultValue ?? SCHEMA_BY_KEY[key].defaultValue);
        const unsaved = rec ? rec.ram !== rec.flash : false;
        view.setInt16(valuesOff + boolBytes + i * 2, val, true);
        setBit(out, unsavedOff, boolCount + i, unsaved);
        if (includeDefaults) {
          view.setInt16(defaultsOff + boolBytes + i * 2, defVal, true);
        }
      }

      pos += entrySize;
    }

    this.sendStudioResponse(ws, {
      requestResponse: {
        requestId,
        custom: {
          call: {
            subsystemIndex: this.iqsSubIndex,
            payload: out,
          },
        },
      },
    });
  }

  private replyCustomSettings(ws: WebSocket, requestId: number, res: SettingsResponse): void {
    const payload = SettingsResponse.encode(res).finish();
    this.sendStudioResponse(ws, {
      requestResponse: {
        requestId,
        custom: {
          call: {
            subsystemIndex: this.customSettingsSubIndex,
            payload,
          },
        },
      },
    });
  }

  private handleCustomSettingsRpc(ws: WebSocket, requestId: number, payload: Uint8Array): void {
    let req: SettingsRequest;
    try {
      req = SettingsRequest.decode(payload);
    } catch {
      this.replyCustomSettings(
        ws,
        requestId,
        SettingsResponse.create({ error: { code: 1, message: "Malformed custom_settings request" } }),
      );
      return;
    }

    if (req.listSettings) {
      const scope = req.listSettings.scope;
      const requireDefault = req.listSettings.requireDefault;
      this.rpcLog.push({
        kind: "listSettings",
        source: scope?.source,
        key: scope?.key,
        keyPrefix: scope?.keyPrefix,
        timestamp: Date.now(),
      });

      const nodes = this.resolveTargetNodes(scope?.source);
      let count = 0;
      for (const node of nodes) {
        const isPeripheral = node.source !== SOURCE_CENTRAL;
        let idx = 0;
        for (const [key, rec] of node.settings.entries()) {
          if (scope?.key && key !== scope.key) continue;
          if (scope?.keyPrefix && !key.startsWith(scope.keyPrefix)) continue;
          count++;
          const protoSetting = this.buildProtoSetting(node.source, key, rec, requireDefault);
          const delay = isPeripheral ? this.peripheralDelayMs + Math.min(idx, 10) : 0;
          this.emitCustomSettingNotification(
            ws,
            SettingNotificationKind.SETTING_NOTIFICATION_KIND_LIST_ITEM,
            protoSetting,
            delay,
          );
          idx++;
        }
      }
      this.replyCustomSettings(
        ws,
        requestId,
        SettingsResponse.create({ status: { affectedCount: count, message: "" } }),
      );
      return;
    }

    if (req.getSetting) {
      const ref = req.getSetting.setting;
      const src = ref?.source ?? SOURCE_CENTRAL;
      const key = ref?.key ?? "";
      this.rpcLog.push({
        kind: "getSetting",
        source: src,
        key,
        timestamp: Date.now(),
      });
      const node = this.nodes.get(src);
      const rec = node?.online ? node.settings.get(key) : undefined;
      if (!rec) {
        this.replyCustomSettings(
          ws,
          requestId,
          SettingsResponse.create({ error: { code: 2, message: `Setting not found: ${key}` } }),
        );
        return;
      }
      this.replyCustomSettings(
        ws,
        requestId,
        SettingsResponse.create({
          getSetting: {
            setting: this.buildProtoSetting(src, key, rec, req.getSetting.requireDefault),
          },
        }),
      );
      return;
    }

    if (req.writeSetting) {
      const ref = req.writeSetting.setting;
      const key = ref?.key ?? "";
      const val = req.writeSetting.value;
      const parsedVal =
        val?.boolValue !== undefined ? val.boolValue : val?.int32Value;
      this.rpcLog.push({
        kind: "writeSetting",
        source: ref?.source,
        key,
        value: parsedVal,
        timestamp: Date.now(),
      });

      if (this.lockState === "locked") {
        this.replyCustomSettings(
          ws,
          requestId,
          SettingsResponse.create({
            status: { affectedCount: 0, message: "Studio is locked" },
          }),
        );
        return;
      }

      if (parsedVal === undefined) {
        this.replyCustomSettings(
          ws,
          requestId,
          SettingsResponse.create({ error: { code: 3, message: "Missing setting value" } }),
        );
        return;
      }

      const nodes = this.resolveTargetNodes(ref?.source);
      let affected = 0;
      for (const node of nodes) {
        const rec = node.settings.get(key);
        if (!rec) continue;
        rec.ram = parsedVal;
        if (req.writeSetting.mode === SettingWriteMode.SETTING_WRITE_MODE_PERSIST) {
          rec.flash = parsedVal;
        }
        affected++;
        if (node.source !== SOURCE_CENTRAL && !this.dropPeripheralWriteAcks) {
          const protoSetting = this.buildProtoSetting(node.source, key, rec, false);
          this.emitCustomSettingNotification(
            ws,
            SettingNotificationKind.SETTING_NOTIFICATION_KIND_VALUE_UPDATED,
            protoSetting,
            this.peripheralDelayMs,
          );
        }
      }

      this.replyCustomSettings(
        ws,
        requestId,
        SettingsResponse.create({ status: { affectedCount: affected, message: "" } }),
      );
      return;
    }

    if (req.saveSettings) {
      const scope = req.saveSettings.scope;
      this.rpcLog.push({
        kind: "saveSettings",
        source: scope?.source,
        key: scope?.key,
        keyPrefix: scope?.keyPrefix,
        timestamp: Date.now(),
      });

      if (this.lockState === "locked") {
        this.replyCustomSettings(
          ws,
          requestId,
          SettingsResponse.create({
            status: { affectedCount: 0, message: "Studio is locked" },
          }),
        );
        return;
      }

      const nodes = this.resolveTargetNodes(scope?.source);
      let affected = 0;
      for (const node of nodes) {
        for (const [key, rec] of node.settings.entries()) {
          if (scope?.key && key !== scope.key) continue;
          if (scope?.keyPrefix && !key.startsWith(scope.keyPrefix)) continue;
          const wasDirty = rec.ram !== rec.flash;
          rec.flash = rec.ram;
          if (wasDirty) {
            affected++;
            if (node.source !== SOURCE_CENTRAL) {
              this.emitCustomSettingNotification(
                ws,
                SettingNotificationKind.SETTING_NOTIFICATION_KIND_SAVED,
                this.buildProtoSetting(node.source, key, rec, false),
                this.peripheralDelayMs,
              );
            }
          }
        }
      }

      this.replyCustomSettings(
        ws,
        requestId,
        SettingsResponse.create({ status: { affectedCount: affected, message: "" } }),
      );
      return;
    }

    if (req.discardSettings) {
      const scope = req.discardSettings.scope;
      this.rpcLog.push({
        kind: "discardSettings",
        source: scope?.source,
        key: scope?.key,
        keyPrefix: scope?.keyPrefix,
        timestamp: Date.now(),
      });

      if (this.lockState === "locked") {
        this.replyCustomSettings(
          ws,
          requestId,
          SettingsResponse.create({
            status: { affectedCount: 0, message: "Studio is locked" },
          }),
        );
        return;
      }

      const nodes = this.resolveTargetNodes(scope?.source);
      let affected = 0;
      for (const node of nodes) {
        for (const [key, rec] of node.settings.entries()) {
          if (scope?.key && key !== scope.key) continue;
          if (scope?.keyPrefix && !key.startsWith(scope.keyPrefix)) continue;
          const wasDirty = rec.ram !== rec.flash;
          rec.ram = rec.flash;
          if (wasDirty) {
            affected++;
            if (node.source !== SOURCE_CENTRAL) {
              this.emitCustomSettingNotification(
                ws,
                SettingNotificationKind.SETTING_NOTIFICATION_KIND_DISCARDED,
                this.buildProtoSetting(node.source, key, rec, false),
                this.peripheralDelayMs,
              );
            }
          }
        }
      }

      this.replyCustomSettings(
        ws,
        requestId,
        SettingsResponse.create({ status: { affectedCount: affected, message: "" } }),
      );
      return;
    }

    if (req.resetSettings) {
      const scope = req.resetSettings.scope;
      this.rpcLog.push({
        kind: "resetSettings",
        source: scope?.source,
        key: scope?.key,
        keyPrefix: scope?.keyPrefix,
        timestamp: Date.now(),
      });

      if (this.lockState === "locked") {
        this.replyCustomSettings(
          ws,
          requestId,
          SettingsResponse.create({
            status: { affectedCount: 0, message: "Studio is locked" },
          }),
        );
        return;
      }

      const nodes = this.resolveTargetNodes(scope?.source);
      let affected = 0;
      for (const node of nodes) {
        for (const [key, rec] of node.settings.entries()) {
          if (scope?.key && key !== scope.key) continue;
          if (scope?.keyPrefix && !key.startsWith(scope.keyPrefix)) continue;
          const changed = rec.ram !== rec.defaultValue || rec.flash !== rec.defaultValue;
          rec.ram = rec.defaultValue;
          rec.flash = rec.defaultValue;
          if (changed) {
            affected++;
            if (node.source !== SOURCE_CENTRAL) {
              this.emitCustomSettingNotification(
                ws,
                SettingNotificationKind.SETTING_NOTIFICATION_KIND_RESET,
                this.buildProtoSetting(node.source, key, rec, false),
                this.peripheralDelayMs,
              );
            }
          }
        }
      }

      this.replyCustomSettings(
        ws,
        requestId,
        SettingsResponse.create({ status: { affectedCount: affected, message: "" } }),
      );
      return;
    }

    this.replyCustomSettings(
      ws,
      requestId,
      SettingsResponse.create({ error: { code: 4, message: "Unsupported custom_settings RPC" } }),
    );
  }
}
