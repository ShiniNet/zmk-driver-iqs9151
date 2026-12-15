import type { RpcTransport } from "@zmkfirmware/zmk-studio-ts-client/transport/index";
import { UserCancelledError } from "@zmkfirmware/zmk-studio-ts-client/transport/errors";

export type TransportKind = "serial" | "gatt";

export interface ManagedRpcTransport extends RpcTransport {
  readonly kind: TransportKind;
  /**
   * Idempotently closes the underlying transport (stopping notifications /
   * disconnecting GATT or closing the serial port) and waits for OS/driver
   * teardown cooldown to complete.
   */
  close: () => Promise<void>;
}

const ZMK_STUDIO_SERVICE_UUID = "00000000-0196-6107-c967-c5cfb1c2482a";
const ZMK_STUDIO_RPC_CHRC_UUID = "00000001-0196-6107-c967-c5cfb1c2482a";

const SERIAL_OPEN_TIMEOUT_MS = 8000;
const SERIAL_CLOSE_TIMEOUT_MS = 3000;
const SERIAL_DISCONNECT_COOLDOWN_MS = 200;

const GATT_CONNECT_TIMEOUT_MS = 10000;
const GATT_STEP_TIMEOUT_MS = 8000;
const GATT_STOP_NOTIF_TIMEOUT_MS = 2500;
const GATT_DISCONNECT_WAIT_MS = 2000;
const GATT_DISCONNECT_COOLDOWN_MS = 150;
const WS_CONNECT_TIMEOUT_MS = 8000;
const WS_CLOSE_TIMEOUT_MS = 2000;

export type TestTransportFactory = (
  kind: TransportKind,
  signal?: AbortSignal,
) => Promise<ManagedRpcTransport>;

declare global {
  interface Window {
    __TRACKPAD_STUDIO_TEST_TRANSPORT__?: TestTransportFactory;
  }
}

/**
 * Resolves a local-only WebSocket bridge URL from `?wsBridge=ws://127.0.0.1:...`.
 * Non-loopback hosts are strictly rejected so production builds remain safe.
 */
export function resolveLocalWsBridgeUrl(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get("wsBridge");
    if (!raw) return null;
    const parsed = new URL(raw);
    if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1" && host !== "[::1]") {
      logWarn("WS", `Rejected non-loopback wsBridge host: ${parsed.hostname}`);
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export async function connectWebSocketBridgeTransport(
  url: string,
  kind: TransportKind,
  signal?: AbortSignal,
): Promise<ManagedRpcTransport> {
  if (signal?.aborted) {
    throw new UserCancelledError("Connection cancelled", {});
  }

  logInfo("WS", `Connecting via local bridge (${kind}): ${url}`);
  const ws = new WebSocket(url);
  ws.binaryType = "arraybuffer";

  let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
  let streamClosed = false;
  const bufferedChunks: Uint8Array[] = [];

  const safeCloseController = () => {
    if (streamClosed || !streamController) return;
    streamClosed = true;
    try {
      streamController.close();
    } catch {
      // Stream may already be closed/errored; ignore safely.
    }
  };

  const onMessage = (ev: MessageEvent) => {
    if (streamClosed) return;
    let bytes: Uint8Array | null = null;
    if (ev.data instanceof ArrayBuffer) {
      bytes = new Uint8Array(ev.data.slice(0));
    } else if (ev.data instanceof Uint8Array) {
      bytes = new Uint8Array(ev.data);
    }
    if (!bytes || bytes.length === 0) return;

    if (streamController) {
      try {
        streamController.enqueue(bytes);
      } catch {
        // Ignore late frame after stream close
      }
    } else {
      bufferedChunks.push(bytes);
    }
  };

  ws.addEventListener("message", onMessage);

  try {
    await withStepTimeout(
      new Promise<void>((resolve, reject) => {
        const onOpen = () => {
          cleanup();
          resolve();
        };
        const onError = () => {
          cleanup();
          reject(new Error(`Failed to connect to local WebSocket bridge (${url}).`));
        };
        const onCloseBeforeOpen = (ev: CloseEvent) => {
          cleanup();
          reject(
            new Error(
              `Local WebSocket bridge closed before opening (code=${ev.code}${ev.reason ? `: ${ev.reason}` : ""}).`,
            ),
          );
        };
        const cleanup = () => {
          ws.removeEventListener("open", onOpen);
          ws.removeEventListener("error", onError);
          ws.removeEventListener("close", onCloseBeforeOpen);
        };
        ws.addEventListener("open", onOpen, { once: true });
        ws.addEventListener("error", onError, { once: true });
        ws.addEventListener("close", onCloseBeforeOpen, { once: true });
      }),
      WS_CONNECT_TIMEOUT_MS,
      kind,
      "ws.open",
      `Timed out connecting to local WebSocket bridge (${url}).`,
      signal,
    );
  } catch (err) {
    ws.removeEventListener("message", onMessage);
    try {
      ws.close();
    } catch {
      // Ignore close error
    }
    throw err;
  }

  const onClose = () => {
    ws.removeEventListener("message", onMessage);
    safeCloseController();
  };
  ws.addEventListener("close", onClose, { once: true });

  const readable = new ReadableStream<Uint8Array>({
    start(controller) {
      streamController = controller;
      while (bufferedChunks.length > 0 && !streamClosed) {
        const chunk = bufferedChunks.shift();
        if (chunk) controller.enqueue(chunk);
      }
      if (ws.readyState === WebSocket.CLOSING || ws.readyState === WebSocket.CLOSED) {
        safeCloseController();
      }
    },
    cancel() {
      streamClosed = true;
      streamController = null;
      bufferedChunks.length = 0;
    },
  });

  const writable = new WritableStream<Uint8Array>({
    async write(chunk) {
      if (ws.readyState !== WebSocket.OPEN) {
        throw new Error("Local WebSocket bridge is disconnected.");
      }
      ws.send(chunk);
    },
  });

  const abortController = new AbortController();
  let closePromise: Promise<void> | null = null;
  const close = (): Promise<void> => {
    if (closePromise) return closePromise;
    closePromise = (async () => {
      ws.removeEventListener("message", onMessage);
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        await new Promise<void>((resolve) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            ws.removeEventListener("close", finish);
            resolve();
          };
          const timer = setTimeout(finish, WS_CLOSE_TIMEOUT_MS);
          ws.addEventListener("close", finish, { once: true });
          try {
            ws.close();
          } catch {
            finish();
          }
        });
      }
      safeCloseController();
    })();
    return closePromise;
  };

  const onAbort = () => {
    abortController.signal.removeEventListener("abort", onAbort);
    void close();
  };
  abortController.signal.addEventListener("abort", onAbort);

  const label = `ws-bridge(${kind})`;
  logInfo("WS", `Local WebSocket bridge ready (${label})`);
  return {
    kind,
    label,
    abortController,
    readable,
    writable,
    close,
  };
}

// Minimal ambient interfaces for Web Serial & Web Bluetooth (no extra @types packages needed)
interface WebSerialPort {
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
  getInfo: () => { usbVendorId?: number; usbProductId?: number };
  open: (options: { baudRate: number }) => Promise<void>;
  close: () => Promise<void>;
}

interface WebSerialNavigator extends Navigator {
  serial?: {
    requestPort: (options?: Record<string, unknown>) => Promise<WebSerialPort>;
  };
}

interface WebBluetoothCharacteristic extends EventTarget {
  value?: DataView;
  properties: {
    writeWithoutResponse?: boolean;
  };
  startNotifications: () => Promise<WebBluetoothCharacteristic>;
  stopNotifications: () => Promise<WebBluetoothCharacteristic>;
  writeValue: (value: BufferSource) => Promise<void>;
  writeValueWithoutResponse: (value: BufferSource) => Promise<void>;
}

interface WebBluetoothService {
  getCharacteristic: (uuid: string) => Promise<WebBluetoothCharacteristic>;
}

interface WebBluetoothGattServer {
  connected: boolean;
  connect: () => Promise<WebBluetoothGattServer>;
  disconnect: () => void;
  getPrimaryService: (uuid: string) => Promise<WebBluetoothService>;
}

interface WebBluetoothDevice extends EventTarget {
  name?: string;
  gatt?: WebBluetoothGattServer;
}

interface WebBluetoothNavigator extends Navigator {
  bluetooth?: {
    requestDevice: (options: Record<string, unknown>) => Promise<WebBluetoothDevice>;
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function logInfo(tag: string, message: string, detail?: unknown): void {
  if (detail !== undefined) {
    console.info(`[TrackpadStudio][${tag}] ${message}`, detail);
  } else {
    console.info(`[TrackpadStudio][${tag}] ${message}`);
  }
}

function logWarn(tag: string, message: string, detail?: unknown): void {
  if (detail !== undefined) {
    console.warn(`[TrackpadStudio][${tag}] ${message}`, detail);
  } else {
    console.warn(`[TrackpadStudio][${tag}] ${message}`);
  }
}

export class TransportTimeoutError extends Error {
  readonly step: string;
  readonly transportKind: TransportKind;

  constructor(transportKind: TransportKind, step: string, message: string) {
    super(message);
    this.name = "TransportTimeoutError";
    this.step = step;
    this.transportKind = transportKind;
  }
}

export function isUserCancelledConnectError(err: unknown): boolean {
  if (err instanceof UserCancelledError) return true;
  if (err instanceof DOMException && err.name === "NotFoundError") return true;
  if (err instanceof Error && err.name === "UserCancelledError") return true;
  return false;
}

function withStepTimeout<T>(
  promise: Promise<T>,
  ms: number,
  transportKind: TransportKind,
  step: string,
  timeoutMessage: string,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) {
    return Promise.reject(new UserCancelledError("Connection cancelled", {}));
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new UserCancelledError("Connection cancelled", {}));
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new TransportTimeoutError(transportKind, step, timeoutMessage));
    }, ms);

    signal?.addEventListener("abort", onAbort, { once: true });

    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      },
    );
  });
}

async function safeCloseSerialPort(port: WebSerialPort): Promise<void> {
  // Wait briefly if upstream pipe cancellation is still releasing stream locks.
  for (let i = 0; i < 10; i++) {
    const rLocked = Boolean(port.readable?.locked);
    const wLocked = Boolean(port.writable?.locked);
    if (!rLocked && !wLocked) break;
    await sleep(25);
  }

  try {
    const w = port.writable;
    if (w && !w.locked) {
      await withStepTimeout(
        w.close(),
        1000,
        "serial",
        "writable.close",
        "Timed out closing serial writable stream.",
      );
    }
  } catch {
    // Stream may already be aborted/closed; safe to ignore.
  }

  try {
    const r = port.readable;
    if (r && !r.locked) {
      await withStepTimeout(
        r.cancel(),
        1000,
        "serial",
        "readable.cancel",
        "Timed out cancelling serial readable stream.",
      );
    }
  } catch {
    // Stream may already be cancelled/errored; safe to ignore.
  }

  try {
    await withStepTimeout(
      port.close(),
      SERIAL_CLOSE_TIMEOUT_MS,
      "serial",
      "port.close",
      "Timed out closing serial port.",
    );
  } catch (err) {
    logWarn("USB", "port.close() error during cleanup", err);
  }
}

export async function connectSerialTransport(
  signal?: AbortSignal,
): Promise<ManagedRpcTransport> {
  if (typeof window !== "undefined" && window.__TRACKPAD_STUDIO_TEST_TRANSPORT__) {
    return window.__TRACKPAD_STUDIO_TEST_TRANSPORT__("serial", signal);
  }
  const wsBridgeUrl = resolveLocalWsBridgeUrl();
  if (wsBridgeUrl) {
    return connectWebSocketBridgeTransport(wsBridgeUrl, "serial", signal);
  }

  const nav = navigator as WebSerialNavigator;
  if (!nav.serial) {
    throw new Error("Web Serial API is not supported in this browser.");
  }

  logInfo("USB", "Requesting serial port...");
  let port: WebSerialPort;
  try {
    port = await nav.serial.requestPort({});
  } catch (err) {
    if (err instanceof DOMException && err.name === "NotFoundError") {
      throw new UserCancelledError("User cancelled serial port selection", { cause: err });
    }
    throw err;
  }

  if (signal?.aborted) {
    throw new UserCancelledError("Connection cancelled", {});
  }

  // If the same SerialPort handle was left open by an interrupted session, close it first.
  if (port.readable || port.writable) {
    logWarn("USB", "Selected port appears already open; closing before reopen...");
    await safeCloseSerialPort(port);
    await sleep(SERIAL_DISCONNECT_COOLDOWN_MS);
  }

  logInfo("USB", "Opening serial port (baudRate=12500)...");
  try {
    await withStepTimeout(
      port.open({ baudRate: 12500 }),
      SERIAL_OPEN_TIMEOUT_MS,
      "serial",
      "port.open",
      "Timed out opening USB serial port. Check if another tab or app is using the port.",
      signal,
    );
  } catch (err) {
    if (err instanceof DOMException && err.name === "NetworkError") {
      throw new Error(
        "Failed to open the serial port. Check the permissions of the device and verify it is not in use by another process.",
        { cause: err },
      );
    }
    throw err;
  }

  if (signal?.aborted) {
    await safeCloseSerialPort(port);
    throw new UserCancelledError("Connection cancelled", {});
  }

  const readable = port.readable;
  const writable = port.writable;
  if (!readable || !writable) {
    await safeCloseSerialPort(port);
    throw new Error("Serial port opened without readable/writable streams.");
  }

  const info = port.getInfo();
  const label = `${info.usbVendorId?.toLocaleString() || ""}:${info.usbProductId?.toLocaleString() || ""}`;
  const abortController = new AbortController();

  let closePromise: Promise<void> | null = null;
  const close = (): Promise<void> => {
    if (closePromise) return closePromise;
    closePromise = (async () => {
      logInfo("USB", "Closing serial port...");
      await safeCloseSerialPort(port);
      await sleep(SERIAL_DISCONNECT_COOLDOWN_MS);
      logInfo("USB", "Serial port closed.");
    })();
    return closePromise;
  };

  const onAbort = () => {
    abortController.signal.removeEventListener("abort", onAbort);
    void close();
  };
  abortController.signal.addEventListener("abort", onAbort);

  logInfo("USB", `Serial transport ready (${label})`);
  return {
    kind: "serial",
    label,
    abortController,
    readable,
    writable,
    close,
  };
}

export async function connectGattTransport(
  signal?: AbortSignal,
): Promise<ManagedRpcTransport> {
  if (typeof window !== "undefined" && window.__TRACKPAD_STUDIO_TEST_TRANSPORT__) {
    return window.__TRACKPAD_STUDIO_TEST_TRANSPORT__("gatt", signal);
  }
  const wsBridgeUrl = resolveLocalWsBridgeUrl();
  if (wsBridgeUrl) {
    return connectWebSocketBridgeTransport(wsBridgeUrl, "gatt", signal);
  }

  const nav = navigator as WebBluetoothNavigator;
  if (!nav.bluetooth) {
    throw new Error("Web Bluetooth API is not supported in this browser.");
  }

  const isBluefy = (() => {
    try {
      return navigator.userAgent.includes("Bluefy");
    } catch {
      return false;
    }
  })();

  const serviceUUID = isBluefy
    ? ZMK_STUDIO_SERVICE_UUID.toUpperCase()
    : ZMK_STUDIO_SERVICE_UUID;
  const rpcChrcUUID = isBluefy
    ? ZMK_STUDIO_RPC_CHRC_UUID.toUpperCase()
    : ZMK_STUDIO_RPC_CHRC_UUID;
  const filters = isBluefy
    ? [{ services: ["battery_service"] }]
    : [{ services: [serviceUUID] }, { services: ["battery_service"] }];

  logInfo("BLE", "Requesting Bluetooth device...");
  let dev: WebBluetoothDevice;
  try {
    dev = await nav.bluetooth.requestDevice({
      optionalServices: [serviceUUID],
      filters,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "NotFoundError") {
      throw new UserCancelledError("User cancelled Bluetooth device selection", {
        cause: err,
      });
    }
    throw err;
  }

  if (!dev.gatt) {
    throw new Error("Selected Bluetooth device has no GATT server.");
  }

  if (signal?.aborted) {
    throw new UserCancelledError("Connection cancelled", {});
  }

  const gatt = dev.gatt;
  const label = dev.name || "Unknown BLE Device";

  let char: WebBluetoothCharacteristic | null = null;
  let vcListener: ((ev: Event) => void) | null = null;
  let disconnectListener: (() => void) | null = null;
  let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
  let streamClosed = false;
  const bufferedChunks: Uint8Array[] = [];

  const safeCloseController = () => {
    if (streamClosed || !streamController) return;
    streamClosed = true;
    try {
      streamController.close();
    } catch {
      // Stream may already be cancelled/errored by AbortSignal; ignore safely.
    }
  };

  const cleanupGatt = async (reason: string): Promise<void> => {
    logInfo("BLE", `Cleaning up GATT transport (${reason})...`);

    if (char && vcListener) {
      char.removeEventListener("characteristicvaluechanged", vcListener);
      vcListener = null;
    }
    if (disconnectListener) {
      dev.removeEventListener("gattserverdisconnected", disconnectListener);
      disconnectListener = null;
    }

    // Stop characteristic indications BEFORE gatt.disconnect() so Windows WinRT
    // releases the GATT subscription cleanly and avoids hanging on reconnect.
    if (char && gatt.connected) {
      try {
        logInfo("BLE", "Stopping characteristic notifications...");
        await withStepTimeout(
          char.stopNotifications(),
          GATT_STOP_NOTIF_TIMEOUT_MS,
          "gatt",
          "stopNotifications",
          "Timed out stopping BLE notifications.",
        );
        await sleep(50);
      } catch (err) {
        logWarn("BLE", "stopNotifications() failed during cleanup (continuing)", err);
      }
    }

    if (gatt.connected) {
      logInfo("BLE", "Disconnecting GATT server...");
      await new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          dev.removeEventListener("gattserverdisconnected", onDisconnected);
          resolve();
        };
        const onDisconnected = () => {
          logInfo("BLE", "gattserverdisconnected received.");
          finish();
        };
        const timer = setTimeout(() => {
          logWarn("BLE", "gattserverdisconnected wait timed out (continuing)");
          finish();
        }, GATT_DISCONNECT_WAIT_MS);

        dev.addEventListener("gattserverdisconnected", onDisconnected, { once: true });
        try {
          gatt.disconnect();
        } catch (err) {
          logWarn("BLE", "gatt.disconnect() threw", err);
          finish();
        }
        if (!gatt.connected) {
          // Some browsers flip gatt.connected synchronously; give event one tick.
          setTimeout(finish, 30);
        }
      });
    }

    safeCloseController();
    await sleep(GATT_DISCONNECT_COOLDOWN_MS);
    logInfo("BLE", "GATT cleanup complete.");
  };

  try {
    if (!gatt.connected) {
      logInfo("BLE", `Connecting GATT server (${label})...`);
      await withStepTimeout(
        gatt.connect(),
        GATT_CONNECT_TIMEOUT_MS,
        "gatt",
        "gatt.connect",
        "Timed out connecting to Bluetooth GATT server. Try pressing Studio Unlock (&studio_unlock) or reloading the page.",
        signal,
      );
    } else {
      logInfo("BLE", `GATT server already connected (${label}), reusing session...`);
    }

    logInfo("BLE", "Discovering ZMK Studio primary service...");
    const svc = await withStepTimeout(
      gatt.getPrimaryService(serviceUUID),
      GATT_STEP_TIMEOUT_MS,
      "gatt",
      "getPrimaryService",
      "Timed out discovering ZMK Studio BLE service. Try reloading the page or pressing Studio Unlock (&studio_unlock).",
      signal,
    );

    logInfo("BLE", "Getting RPC characteristic...");
    char = await withStepTimeout(
      svc.getCharacteristic(rpcChrcUUID),
      GATT_STEP_TIMEOUT_MS,
      "gatt",
      "getCharacteristic",
      "Timed out getting ZMK Studio RPC characteristic.",
      signal,
    );

    // Best-effort reset of stale indication state on same-device reconnect.
    try {
      logInfo("BLE", "Resetting notifications (stopNotifications)...");
      await withStepTimeout(
        char.stopNotifications(),
        GATT_STOP_NOTIF_TIMEOUT_MS,
        "gatt",
        "pre-stopNotifications",
        "Timed out resetting BLE notifications.",
        signal,
      );
    } catch (err) {
      if (isUserCancelledConnectError(err)) {
        throw err;
      }
      // Expected if notifications are not currently active on this characteristic.
      logInfo("BLE", "Pre-connect stopNotifications skipped/ignored", err);
    }

    // Register characteristicvaluechanged BEFORE startNotifications() so no initial frame is missed.
    vcListener = (ev: Event) => {
      const buf = (ev.target as WebBluetoothCharacteristic | null)?.value?.buffer;
      if (!buf) return;
      const bytes = new Uint8Array(buf.slice(0));
      if (streamClosed) return;
      if (streamController) {
        try {
          streamController.enqueue(bytes);
        } catch {
          // Stream already closed/errored; ignore late notification.
        }
      } else {
        bufferedChunks.push(bytes);
      }
    };
    char.addEventListener("characteristicvaluechanged", vcListener);

    logInfo("BLE", "Starting characteristic notifications...");
    await withStepTimeout(
      char.startNotifications(),
      GATT_STEP_TIMEOUT_MS,
      "gatt",
      "startNotifications",
      "Timed out starting BLE notifications. Ensure Studio Unlock (&studio_unlock) is active.",
      signal,
    );
  } catch (err) {
    await cleanupGatt("connect-failed");
    throw err;
  }

  const activeChar = char;

  disconnectListener = () => {
    logInfo("BLE", "Device disconnected unexpectedly (gattserverdisconnected).");
    if (vcListener) {
      activeChar.removeEventListener("characteristicvaluechanged", vcListener);
      vcListener = null;
    }
    if (disconnectListener) {
      dev.removeEventListener("gattserverdisconnected", disconnectListener);
      disconnectListener = null;
    }
    safeCloseController();
  };
  dev.addEventListener("gattserverdisconnected", disconnectListener);

  const readable = new ReadableStream<Uint8Array>({
    start(controller) {
      streamController = controller;
      while (bufferedChunks.length > 0 && !streamClosed) {
        const chunk = bufferedChunks.shift();
        if (chunk) controller.enqueue(chunk);
      }
      if (!gatt.connected) {
        safeCloseController();
      }
    },
    cancel() {
      streamClosed = true;
      streamController = null;
      bufferedChunks.length = 0;
    },
  });

  const writable = new WritableStream<Uint8Array>({
    async write(chunk) {
      if (!gatt.connected) {
        throw new Error("Bluetooth GATT server is disconnected.");
      }
      if (!isBluefy && activeChar.properties.writeWithoutResponse) {
        await activeChar.writeValueWithoutResponse(chunk as BufferSource);
        return;
      }
      const mtu = 20;
      for (let i = 0; i < chunk.length; i += mtu) {
        const slice = chunk.slice(i, Math.min(i + mtu, chunk.length));
        await activeChar.writeValue(slice as BufferSource);
      }
    },
  });

  const abortController = new AbortController();
  let closePromise: Promise<void> | null = null;
  const close = (): Promise<void> => {
    if (closePromise) return closePromise;
    closePromise = cleanupGatt("disconnect");
    return closePromise;
  };

  const onAbort = () => {
    abortController.signal.removeEventListener("abort", onAbort);
    void close();
  };
  abortController.signal.addEventListener("abort", onAbort);

  logInfo("BLE", `GATT transport ready (${label})`);
  return {
    kind: "gatt",
    label,
    abortController,
    readable,
    writable,
    close,
  };
}
