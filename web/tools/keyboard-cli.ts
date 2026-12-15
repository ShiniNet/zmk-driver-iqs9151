import fs from "node:fs";
import { SerialPort } from "serialport";
import WebSocket from "ws";
import {
  decodeStudioResponse,
  encodeStudioFrame,
  encodeStudioRequest,
  ErrorConditions,
  LockState,
  StudioFrameDecoder,
  type CustomSubsystemInfo,
  type StudioNotification,
  type StudioRequest,
  type StudioRequestResponse,
} from "./studioWire";
import { listSerialCandidates, resolveAutoSerialPort } from "./serial-ws-bridge";
import {
  Notification as SettingsNotification,
  Request as SettingsRequest,
  Response as SettingsResponse,
  SettingNotificationKind,
  SettingWriteMode,
} from "../src/proto/custom_settings";
import {
  CUSTOM_SETTINGS_SUBSYSTEM_ID,
  IQS9151_SETTINGS_SCHEMA,
  IQS9151_SUBSYSTEM_ID,
  SCHEMA_BY_KEY,
} from "../src/settingsSchema";
import {
  decodeGetSnapshotResponse,
  encodeGetSnapshotRequest,
} from "../src/settings/settingsSnapshot";
import {
  SOURCE_ALL,
  SOURCE_CENTRAL,
  upsertSettingToMap,
  type DefaultValuesCache,
  type SourceValuesMap,
} from "../src/settings/types";

interface ByteLink {
  send: (bytes: Uint8Array) => Promise<void>;
  onData: (cb: (bytes: Uint8Array) => void) => void;
  close: () => Promise<void>;
  label: string;
}

async function openWsLink(url: string): Promise<ByteLink> {
  const ws = new WebSocket(url);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out connecting to ${url}`)), 8000);
    ws.once("open", () => {
      clearTimeout(timer);
      resolve();
    });
    ws.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  return {
    label: url,
    send: async (bytes) => {
      await new Promise<void>((resolve, reject) => {
        ws.send(bytes, (err) => (err ? reject(err) : resolve()));
      });
    },
    onData: (cb) => {
      ws.on("message", (data) => {
        const bytes = Buffer.isBuffer(data)
          ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
          : data instanceof ArrayBuffer
            ? new Uint8Array(data)
            : new Uint8Array(Buffer.concat(data as Buffer[]));
        cb(bytes);
      });
    },
    close: async () => {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        await new Promise<void>((resolve) => {
          ws.once("close", () => resolve());
          ws.close();
          setTimeout(resolve, 1000);
        });
      }
    },
  };
}

async function openSerialLink(portPath: string, baudRate = 12500): Promise<ByteLink> {
  const serial = new SerialPort({ path: portPath, baudRate, autoOpen: false });
  await new Promise<void>((resolve, reject) => {
    serial.open((err) => {
      if (err) {
        reject(
          new Error(
            `Failed to open ${portPath}: ${err.message}. If serial-ws-bridge is running, pass --bridge ws://127.0.0.1:8765 instead.`,
          ),
        );
      } else {
        resolve();
      }
    });
  });

  return {
    label: portPath,
    send: async (bytes) => {
      await new Promise<void>((resolve, reject) => {
        serial.write(Buffer.from(bytes), (err) => (err ? reject(err) : resolve()));
      });
    },
    onData: (cb) => {
      serial.on("data", (buf: Buffer) => {
        cb(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
      });
    },
    close: async () => {
      if (serial.isOpen) {
        await new Promise<void>((resolve) => serial.close(() => resolve()));
      }
    },
  };
}

export class StudioCliClient {
  private link: ByteLink;
  private decoder = new StudioFrameDecoder();
  private nextRequestId = 1;
  private pending = new Map<
    number,
    {
      resolve: (res: StudioRequestResponse) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private notifListeners = new Set<(n: StudioNotification) => void>();

  private subsystems: CustomSubsystemInfo[] = [];

  constructor(link: ByteLink) {
    this.link = link;
    link.onData((chunk) => {
      this.decoder.push(chunk, (frame) => {
        try {
          const decoded = decodeStudioResponse(frame);
          if (decoded.requestResponse) {
            const rr = decoded.requestResponse;
            const entry = this.pending.get(rr.requestId);
            if (entry) {
              clearTimeout(entry.timer);
              this.pending.delete(rr.requestId);
              if (rr.meta?.simpleError !== undefined) {
                entry.reject(new Error(`ZMK Studio MetaError(${rr.meta.simpleError})`));
              } else if (rr.meta?.noResponse) {
                entry.reject(new Error("ZMK Studio returned noResponse"));
              } else {
                entry.resolve(rr);
              }
            }
          }
          if (decoded.notification) {
            for (const listener of this.notifListeners) {
              listener(decoded.notification);
            }
          }
        } catch {
          // Ignore malformed frame
        }
      });
    });
  }

  onNotification(cb: (n: StudioNotification) => void): () => void {
    this.notifListeners.add(cb);
    return () => this.notifListeners.delete(cb);
  }

  async call(
    req: Omit<StudioRequest, "requestId">,
    timeoutMs = 8000,
  ): Promise<StudioRequestResponse> {
    const requestId = this.nextRequestId++;
    const raw = encodeStudioRequest({ ...req, requestId });
    const frame = encodeStudioFrame(raw);

    return new Promise<StudioRequestResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`RPC timeout after ${timeoutMs}ms (requestId=${requestId})`));
      }, timeoutMs);
      this.pending.set(requestId, { resolve, reject, timer });
      this.link.send(frame).catch((err) => {
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
  }

  async getInfo() {
    const devRes = await this.call({ core: { getDeviceInfo: true } });
    let lockState: "locked" | "unlocked" | "unsupported" = "unlocked";
    try {
      const lockRes = await this.call({ core: { getLockState: true } });
      lockState =
        lockRes.core?.getLockState === LockState.ZMK_STUDIO_CORE_LOCK_STATE_LOCKED
          ? "locked"
          : "unlocked";
    } catch (err) {
      if (err instanceof Error && err.message.includes(`MetaError(${ErrorConditions.RPC_NOT_FOUND})`)) {
        lockState = "unsupported";
      } else {
        throw err;
      }
    }

    const subRes = await this.call({ custom: { listCustomSubsystems: {} } });
    this.subsystems = subRes.custom?.listCustomSubsystems?.subsystems ?? [];

    return {
      link: this.link.label,
      deviceName: devRes.core?.getDeviceInfo?.name ?? "",
      serialNumberHex: Buffer.from(devRes.core?.getDeviceInfo?.serialNumber ?? []).toString("hex"),
      lockState,
      subsystems: this.subsystems,
    };
  }

  private async ensureSubsystems(): Promise<{ csIdx: number; iqsIdx: number }> {
    if (this.subsystems.length === 0) {
      const subRes = await this.call({ custom: { listCustomSubsystems: {} } });
      this.subsystems = subRes.custom?.listCustomSubsystems?.subsystems ?? [];
    }
    const cs = this.subsystems.find((s) => s.identifier === CUSTOM_SETTINGS_SUBSYSTEM_ID);
    const iqs = this.subsystems.find((s) => s.identifier === IQS9151_SUBSYSTEM_ID);
    if (!cs || !iqs) {
      throw new Error(
        `Required subsystems not found (found: ${this.subsystems.map((s) => s.identifier).join(", ") || "none"})`,
      );
    }
    return { csIdx: cs.index, iqsIdx: iqs.index };
  }

  async callCustomSettings(request: SettingsRequest): Promise<SettingsResponse> {
    const { csIdx } = await this.ensureSubsystems();
    const payload = SettingsRequest.encode(request).finish();
    const res = await this.call({
      custom: { call: { subsystemIndex: csIdx, payload } },
    });
    const raw = res.custom?.call?.payload;
    if (!raw) throw new Error("Empty custom_settings response");
    const decoded = SettingsResponse.decode(raw);
    if (decoded.error) {
      throw new Error(`Firmware error (${decoded.error.code}): ${decoded.error.message}`);
    }
    return decoded;
  }

  async fetchSnapshot(targetSource: number = SOURCE_ALL): Promise<{
    mode: "snapshot" | "legacy-list";
    sources: number[];
    valuesBySource: SourceValuesMap;
  }> {
    const { csIdx, iqsIdx } = await this.ensureSubsystems();
    const defaultCache: DefaultValuesCache = {};

    try {
      const reqBytes = encodeGetSnapshotRequest(targetSource, true);
      const rpcRes = await this.call(
        { custom: { call: { subsystemIndex: iqsIdx, payload: reqBytes } } },
        10_000,
      );
      const raw = rpcRes.custom?.call?.payload;
      if (raw && raw.length > 0) {
        const decoded = decodeGetSnapshotResponse(raw, defaultCache);
        if (decoded) {
          return {
            mode: "snapshot",
            sources: decoded.sources,
            valuesBySource: decoded.valuesBySource,
          };
        }
      }
    } catch {
      // Fall back to legacy listSettings
    }

    const valuesBySource: SourceValuesMap = {};
    let quietTimer: ReturnType<typeof setTimeout> | undefined;
    let resolveDone = () => {};
    const done = new Promise<void>((r) => {
      resolveDone = r;
    });
    const bump = () => {
      if (quietTimer) clearTimeout(quietTimer);
      quietTimer = setTimeout(resolveDone, 600);
    };

    const unsub = this.onNotification((n) => {
      const cn = n.custom?.customNotification;
      if (!cn || cn.subsystemIndex !== csIdx) return;
      try {
        const dec = SettingsNotification.decode(cn.payload);
        if (
          dec.setting?.kind === SettingNotificationKind.SETTING_NOTIFICATION_KIND_LIST_ITEM &&
          dec.setting.setting &&
          dec.setting.setting.customSubsystemIndex === iqsIdx
        ) {
          upsertSettingToMap(valuesBySource, dec.setting.setting, defaultCache);
          bump();
        }
      } catch {
        // Ignore
      }
    });

    try {
      await this.callCustomSettings(
        SettingsRequest.create({
          listSettings: {
            scope: { customSubsystemIndex: iqsIdx, source: targetSource },
            requireMeta: false,
            requireDefault: true,
          },
        }),
      );
      bump();
      await Promise.race([done, new Promise<void>((r) => setTimeout(r, 8000))]);
    } finally {
      if (quietTimer) clearTimeout(quietTimer);
      unsub();
    }

    const sources = Object.keys(valuesBySource)
      .map(Number)
      .sort((a, b) => a - b);
    return { mode: "legacy-list", sources, valuesBySource };
  }

  async setSetting(
    key: string,
    rawValue: string,
    source: number,
    persist: boolean,
  ): Promise<{ affectedCount: number; message: string; parsedValue: boolean | number }> {
    const { iqsIdx } = await this.ensureSubsystems();
    const schema = SCHEMA_BY_KEY[key];
    if (!schema) {
      throw new Error(`Unknown IQS9151 setting key: ${key}`);
    }
    let parsedValue: boolean | number;
    if (schema.type === "bool") {
      if (rawValue === "true" || rawValue === "1") parsedValue = true;
      else if (rawValue === "false" || rawValue === "0") parsedValue = false;
      else throw new Error(`Invalid bool value for ${key}: ${rawValue} (use true|false)`);
    } else {
      const n = Number(rawValue);
      if (Number.isNaN(n)) throw new Error(`Invalid integer value for ${key}: ${rawValue}`);
      parsedValue = Math.round(n);
    }

    const res = await this.callCustomSettings(
      SettingsRequest.create({
        writeSetting: {
          setting: { customSubsystemIndex: iqsIdx, key, source },
          value:
            schema.type === "bool"
              ? { boolValue: Boolean(parsedValue) }
              : { int32Value: Number(parsedValue) },
          mode: persist
            ? SettingWriteMode.SETTING_WRITE_MODE_PERSIST
            : SettingWriteMode.SETTING_WRITE_MODE_MEMORY,
        },
      }),
    );

    return {
      affectedCount: res.status?.affectedCount ?? 0,
      message: res.status?.message ?? "",
      parsedValue,
    };
  }

  async mutateScope(
    action: "save" | "discard" | "reset",
    source: number,
  ): Promise<{ affectedCount: number; message: string }> {
    const { iqsIdx } = await this.ensureSubsystems();
    const scope = { customSubsystemIndex: iqsIdx, source };
    const req =
      action === "save"
        ? SettingsRequest.create({ saveSettings: { scope } })
        : action === "discard"
          ? SettingsRequest.create({ discardSettings: { scope } })
          : SettingsRequest.create({ resetSettings: { scope } });
    const res = await this.callCustomSettings(req);
    return {
      affectedCount: res.status?.affectedCount ?? 0,
      message: res.status?.message ?? "",
    };
  }

  async close(): Promise<void> {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error("Client closed"));
    }
    this.pending.clear();
    await this.link.close();
  }
}

export async function openCliClient(opts: {
  bridgeUrl?: string;
  port?: string;
  baudRate?: number;
}): Promise<StudioCliClient> {
  if (opts.bridgeUrl) {
    return new StudioCliClient(await openWsLink(opts.bridgeUrl));
  }
  const portPath = opts.port || (await resolveAutoSerialPort()).path;
  return new StudioCliClient(await openSerialLink(portPath, opts.baudRate ?? 12500));
}

function parseSource(raw?: string): number {
  if (!raw || raw === "all") return SOURCE_ALL;
  if (raw === "central") return SOURCE_CENTRAL;
  const n = Number(raw);
  if (Number.isNaN(n) || n < 0) {
    throw new Error(`Invalid --source value: ${raw} (use 0, 1, central, or all)`);
  }
  return n;
}

function parseArgs(argv: string[]) {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const name = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        flags[name] = true;
      } else {
        flags[name] = next;
        i++;
      }
    } else {
      positionals.push(a);
    }
  }
  return { command: positionals[0] || "help", args: positionals.slice(1), flags };
}

async function runWatchLog(portPath: string, baudRate: number, durationSec: number, outFile?: string) {
  const serial = new SerialPort({ path: portPath, baudRate, autoOpen: false });
  await new Promise<void>((resolve, reject) => {
    serial.open((err) => (err ? reject(err) : resolve()));
  });
  const outStream = outFile ? fs.createWriteStream(outFile, { flags: "a" }) : null;
  console.error(
    `[watch-log] Reading ${portPath} @ ${baudRate} baud${outFile ? ` -> ${outFile}` : ""} (${durationSec > 0 ? `${durationSec}s` : "Ctrl+C to stop"})`,
  );

  serial.on("data", (chunk: Buffer) => {
    const text = chunk.toString("utf-8");
    process.stdout.write(text);
    outStream?.write(text);
  });

  await new Promise<void>((resolve) => {
    const finish = () => {
      outStream?.end();
      serial.close(() => resolve());
    };
    if (durationSec > 0) {
      setTimeout(finish, durationSec * 1000);
    }
    process.once("SIGINT", finish);
    process.once("SIGTERM", finish);
  });
}

const isMain =
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop() || "");

if (isMain) {
  (async () => {
    const { command, args, flags } = parseArgs(process.argv.slice(2));
    const asJson = Boolean(flags.json);
    const bridgeUrl =
      typeof flags.bridge === "string"
        ? flags.bridge
        : process.env.HW_BRIDGE_URL || undefined;
    const port = typeof flags.port === "string" ? flags.port : undefined;
    const baudRate = typeof flags.baud === "string" ? Number(flags.baud) : 12500;

    if (command === "help" || flags.help) {
      console.log(`LaLaPadGen2 / IQS9151 Keyboard Monitor & Control CLI

Connection flags (optional; auto-detects USB port if omitted):
  --bridge <ws://127.0.0.1:8765>   Connect via running serial-ws-bridge (or env HW_BRIDGE_URL)
  --port <COMx>                    Connect directly to USB serial port
  --json                           Output machine-readable JSON

Commands:
  ports                                        List available USB serial ports
  info                                         Show device info, lock state & custom subsystems
  snapshot [--source all|0|1] [--diff-only]    Fetch all 57 IQS9151 settings (RAM/unsaved/default)
  get <key> [--source 0|1]                     Read a single setting value
  set <key> <value> [--source 0|1|all] [--persist]  Write setting to RAM (or Flash with --persist)
  save [--source all|0|1]                      Save RAM changes to Flash
  discard [--source all|0|1]                   Discard unsaved RAM changes
  reset [--source all|0|1] --yes               Reset settings to firmware defaults
  watch-lock [--duration 30]                   Stream live lockStateChanged notifications
  watch-log --port <COMy> [--baud 115200] [--duration 30] [--out file.log]
                                               Capture USB serial firmware debug logs (e.g. during BLE test)
`);
      process.exit(0);
    }

    if (command === "ports") {
      const ports = await listSerialCandidates();
      console.log(JSON.stringify(ports, null, 2));
      process.exit(0);
    }

    if (command === "watch-log") {
      const logPort = port || (await resolveAutoSerialPort()).path;
      const logBaud = typeof flags.baud === "string" ? Number(flags.baud) : 115200;
      const duration = typeof flags.duration === "string" ? Number(flags.duration) : 0;
      const outFile = typeof flags.out === "string" ? flags.out : undefined;
      await runWatchLog(logPort, logBaud, duration, outFile);
      process.exit(0);
    }

    const client = await openCliClient({ bridgeUrl, port, baudRate });
    try {
      if (command === "info") {
        const info = await client.getInfo();
        console.log(JSON.stringify(info, null, 2));
      } else if (command === "snapshot") {
        const source = parseSource(typeof flags.source === "string" ? flags.source : "all");
        const diffOnly = Boolean(flags["diff-only"]);
        const snap = await client.fetchSnapshot(source);

        if (diffOnly) {
          for (const src of snap.sources) {
            const filtered: typeof snap.valuesBySource[number] = {};
            for (const [k, entry] of Object.entries(snap.valuesBySource[src] ?? {})) {
              if (entry.hasUnsavedValue || entry.value !== entry.defaultValue) {
                filtered[k] = entry;
              }
            }
            snap.valuesBySource[src] = filtered;
          }
        }

        if (asJson) {
          console.log(JSON.stringify(snap, null, 2));
        } else {
          console.log(
            `Snapshot mode=${snap.mode} sources=[${snap.sources.join(", ")}] schemaKeys=${IQS9151_SETTINGS_SCHEMA.length}`,
          );
          for (const src of snap.sources) {
            console.log(`\n--- Source ${src} (${src === 0 ? "Central" : `Peripheral ${src}`}) ---`);
            const entries = Object.values(snap.valuesBySource[src] ?? {});
            if (entries.length === 0) {
              console.log("  (no entries)");
              continue;
            }
            for (const e of entries) {
              const dirty = e.hasUnsavedValue ? " [UNSAVED]" : "";
              const mod = e.value !== e.defaultValue ? ` (default=${String(e.defaultValue)})` : "";
              console.log(`  ${e.key.padEnd(28)} = ${String(e.value)}${mod}${dirty}`);
            }
          }
        }
      } else if (command === "get") {
        const key = args[0];
        if (!key) throw new Error("Usage: get <key> [--source 0|1]");
        const source = parseSource(typeof flags.source === "string" ? flags.source : "0");
        const snap = await client.fetchSnapshot(source);
        const result: Record<number, unknown> = {};
        for (const src of snap.sources) {
          result[src] = snap.valuesBySource[src]?.[key] ?? null;
        }
        console.log(JSON.stringify(result, null, 2));
      } else if (command === "set") {
        const [key, rawValue] = args;
        if (!key || rawValue === undefined) {
          throw new Error("Usage: set <key> <value> [--source 0|1|all] [--persist]");
        }
        const source = parseSource(typeof flags.source === "string" ? flags.source : "0");
        const persist = Boolean(flags.persist);
        const res = await client.setSetting(key, rawValue, source, persist);
        console.log(JSON.stringify({ key, source, persist, ...res }, null, 2));
      } else if (command === "save" || command === "discard" || command === "reset") {
        if (command === "reset" && !flags.yes) {
          throw new Error("Refusing to reset Flash defaults without --yes flag.");
        }
        const source = parseSource(typeof flags.source === "string" ? flags.source : "all");
        const res = await client.mutateScope(command, source);
        console.log(JSON.stringify({ action: command, source, ...res }, null, 2));
      } else if (command === "watch-lock") {
        const duration = typeof flags.duration === "string" ? Number(flags.duration) : 30;
        const initial = await client.getInfo();
        console.log(
          JSON.stringify({
            event: "initial",
            lockState: initial.lockState,
            timestamp: new Date().toISOString(),
          }),
        );
        const unsub = client.onNotification((n) => {
          if (n.core?.lockStateChanged !== undefined) {
            const state =
              n.core.lockStateChanged === LockState.ZMK_STUDIO_CORE_LOCK_STATE_UNLOCKED
                ? "unlocked"
                : "locked";
            console.log(
              JSON.stringify({
                event: "lockStateChanged",
                lockState: state,
                timestamp: new Date().toISOString(),
              }),
            );
          }
        });
        await new Promise<void>((resolve) => {
          const timer = duration > 0 ? setTimeout(resolve, duration * 1000) : null;
          process.once("SIGINT", () => {
            if (timer) clearTimeout(timer);
            resolve();
          });
        });
        unsub();
      } else {
        throw new Error(`Unknown command: ${command}. Run with --help for usage.`);
      }
    } finally {
      await client.close();
    }
  })().catch((err) => {
    console.error("[keyboard-cli] Error:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
