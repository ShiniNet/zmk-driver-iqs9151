import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  GetDeviceInfoResponse,
  Notification as CoreNotification,
} from "@zmkfirmware/zmk-studio-ts-client/core";
import type {
  CustomNotification,
  ListCustomSubsystemResponse,
} from "@zmkfirmware/zmk-studio-ts-client/custom";
import type { Notification as KeymapNotification } from "@zmkfirmware/zmk-studio-ts-client/keymap";
import type { Notification as StudioNotification } from "@zmkfirmware/zmk-studio-ts-client";
import {
  callManagedRpc,
  createManagedRpcConnection,
  type ManagedRpcConnection,
} from "./studioRpc";
import {
  connectGattTransport,
  connectSerialTransport,
  isUserCancelledConnectError,
  TransportTimeoutError,
  type ManagedRpcTransport,
  type TransportKind,
} from "./studioTransport";
import {
  classifyConnectionError,
  type ConnectionErrorInfo,
} from "./connectionSupport";

const HANDSHAKE_TIMEOUT_MS = 8000;

export type NotificationSubscription =
  | { type: "core"; callback: (notification: CoreNotification) => void }
  | { type: "keymap"; callback: (notification: KeymapNotification) => void }
  | {
      type: "custom";
      subsystemIndex: number;
      callback: (notification: CustomNotification) => void;
    };

export interface TrackpadConnectionState {
  connection: ManagedRpcConnection | null;
  deviceInfo: GetDeviceInfoResponse | null;
  customSubsystems: ListCustomSubsystemResponse | null;
  isLoading: boolean;
  connectingMethod: TransportKind | null;
  isDisconnecting: boolean;
  error: string | null;
  errorInfo: ConnectionErrorInfo | null;
}

export interface TrackpadConnectionContextValue {
  state: TrackpadConnectionState;
  isConnected: boolean;
  connect: (method: TransportKind) => Promise<void>;
  cancelConnect: () => void;
  disconnect: () => Promise<TransportKind | null>;
  findSubsystem: (identifier: string) => { index: number; identifier: string } | null;
  onNotification: (subscription: NotificationSubscription) => () => void;
}

export const TrackpadConnectionContext =
  createContext<TrackpadConnectionContextValue | null>(null);

export function useTrackpadConnection(): TrackpadConnectionContextValue {
  const [state, setState] = useState<TrackpadConnectionState>({
    connection: null,
    deviceInfo: null,
    customSubsystems: null,
    isLoading: false,
    connectingMethod: null,
    isDisconnecting: false,
    error: null,
    errorInfo: null,
  });

  const activeConnectionRef = useRef<ManagedRpcConnection | null>(null);
  const connectAbortRef = useRef<AbortController | null>(null);
  const disconnectPromiseRef = useRef<Promise<TransportKind | null> | null>(null);
  const notifReaderRef = useRef<ReadableStreamDefaultReader<StudioNotification> | null>(
    null,
  );
  const connectSeqRef = useRef(0);

  const notificationCallbacksRef = useRef<{
    core: Set<(notification: CoreNotification) => void>;
    keymap: Set<(notification: KeymapNotification) => void>;
  }>({
    core: new Set(),
    keymap: new Set(),
  });
  const customNotificationCallbacksRef = useRef<
    Map<number, Set<(notification: CustomNotification) => void>>
  >(new Map());

  const clearAllNotificationCallbacks = useCallback(() => {
    notificationCallbacksRef.current.core.clear();
    notificationCallbacksRef.current.keymap.clear();
    customNotificationCallbacksRef.current.clear();
  }, []);

  const disconnect = useCallback(async (): Promise<TransportKind | null> => {
    if (disconnectPromiseRef.current) {
      return disconnectPromiseRef.current;
    }

    const activeConn = activeConnectionRef.current;
    const activeKind: TransportKind | null = activeConn?.transport.kind ?? null;
    const pendingConnectAbort = connectAbortRef.current;

    // Invalidate any in-flight connect attempt.
    connectSeqRef.current += 1;
    activeConnectionRef.current = null;
    connectAbortRef.current = null;
    clearAllNotificationCallbacks();

    if (!activeConn && !pendingConnectAbort) {
      setState({
        connection: null,
        deviceInfo: null,
        customSubsystems: null,
        isLoading: false,
        connectingMethod: null,
        isDisconnecting: false,
        error: null,
        errorInfo: null,
      });
      return null;
    }

    setState({
      connection: null,
      deviceInfo: null,
      customSubsystems: null,
      isLoading: false,
      connectingMethod: null,
      isDisconnecting: true,
      error: null,
      errorInfo: null,
    });

    const teardown = (async (): Promise<TransportKind | null> => {
      try {
        console.info("[TrackpadStudio] Disconnecting active session...");

        // Release notification reader lock before tearing down pipelines.
        const reader = notifReaderRef.current;
        notifReaderRef.current = null;
        if (reader) {
          try {
            await reader.cancel();
          } catch {
            // Safe to ignore if already cancelled/errored.
          }
        }

        if (pendingConnectAbort && !pendingConnectAbort.signal.aborted) {
          pendingConnectAbort.abort(new DOMException("Disconnected", "AbortError"));
        }

        if (activeConn) {
          await activeConn.close();
        }
      } catch (err) {
        console.warn("[TrackpadStudio] Error during disconnect teardown:", err);
      } finally {
        disconnectPromiseRef.current = null;
        setState((prev) => ({
          ...prev,
          isDisconnecting: false,
        }));
        console.info("[TrackpadStudio] Disconnect teardown finished.");
      }
      return activeKind;
    })();

    disconnectPromiseRef.current = teardown;
    return teardown;
  }, [clearAllNotificationCallbacks]);

  const cancelConnect = useCallback(() => {
    const ctrl = connectAbortRef.current;
    if (ctrl && !ctrl.signal.aborted) {
      console.info("[TrackpadStudio] Cancelling in-progress connection...");
      ctrl.abort(new DOMException("Connection cancelled by user", "AbortError"));
    }
  }, []);

  const startNotificationPump = useCallback(
    (conn: ManagedRpcConnection) => {
      const reader = conn.notification_readable.getReader();
      notifReaderRef.current = reader;

      void (async () => {
        try {
          while (!conn.signal.aborted) {
            const { done, value } = await reader.read();
            if (done) {
              if (!conn.signal.aborted && activeConnectionRef.current === conn) {
                console.info("[TrackpadStudio] Notification stream ended; disconnecting.");
                void disconnect();
              }
              break;
            }
            if (!value) continue;

            if (value.core) {
              notificationCallbacksRef.current.core.forEach((cb) => cb(value.core!));
            } else if (value.keymap) {
              notificationCallbacksRef.current.keymap.forEach((cb) => cb(value.keymap!));
            } else if (value.custom?.customNotification) {
              const customNotif = value.custom.customNotification;
              const callbacks = customNotificationCallbacksRef.current.get(
                customNotif.subsystemIndex,
              );
              callbacks?.forEach((cb) => cb(customNotif));
            }
          }
        } catch (err) {
          if (!conn.signal.aborted && activeConnectionRef.current === conn) {
            console.error("[TrackpadStudio] Notification stream error:", err);
            void disconnect();
          }
        } finally {
          if (notifReaderRef.current === reader) {
            notifReaderRef.current = null;
          }
          try {
            reader.releaseLock();
          } catch {
            // Ignore if already released.
          }
        }
      })();
    },
    [disconnect],
  );

  const connect = useCallback(
    async (method: TransportKind): Promise<void> => {
      // Wait for any previous disconnect teardown to finish completely before reconnecting.
      if (disconnectPromiseRef.current) {
        await disconnectPromiseRef.current;
      }
      if (activeConnectionRef.current) {
        await disconnect();
      }

      const seq = ++connectSeqRef.current;
      const sessionAbort = new AbortController();
      connectAbortRef.current = sessionAbort;

      setState((prev) => ({
        ...prev,
        isLoading: true,
        connectingMethod: method,
        isDisconnecting: false,
        error: null,
        errorInfo: null,
      }));

      let transport: ManagedRpcTransport | null = null;
      let managedConn: ManagedRpcConnection | null = null;
      let handshakeTimedOut = false;
      let handshakeTimer: ReturnType<typeof setTimeout> | undefined;

      try {
        transport =
          method === "serial"
            ? await connectSerialTransport(sessionAbort.signal)
            : await connectGattTransport(sessionAbort.signal);

        if (connectSeqRef.current !== seq || sessionAbort.signal.aborted) {
          await transport.close();
          return;
        }

        managedConn = createManagedRpcConnection(transport, sessionAbort);

        // Arm handshake timeout that actually aborts the connection (releasing
        // per-connection RPC mutex and tearing down streams/transport).
        handshakeTimer = setTimeout(() => {
          handshakeTimedOut = true;
          console.warn(
            `[TrackpadStudio] Handshake timed out after ${HANDSHAKE_TIMEOUT_MS}ms`,
          );
          sessionAbort.abort(
            new Error(
              "Connection timed out: the keyboard did not respond to initial RPC.",
            ),
          );
        }, HANDSHAKE_TIMEOUT_MS);

        console.info("[TrackpadStudio] Fetching device info...");
        const deviceInfoRes = await callManagedRpc(managedConn, {
          core: { getDeviceInfo: true },
        });
        const deviceInfo = deviceInfoRes.core?.getDeviceInfo ?? null;
        if (!deviceInfo) {
          throw new Error("Failed to get device information.");
        }

        let customSubsystems: ListCustomSubsystemResponse | null = null;
        try {
          console.info("[TrackpadStudio] Listing custom subsystems...");
          const subRes = await callManagedRpc(managedConn, {
            custom: { listCustomSubsystems: {} },
          });
          customSubsystems = subRes.custom?.listCustomSubsystems ?? null;
        } catch (subErr) {
          if (handshakeTimedOut || sessionAbort.signal.aborted) {
            throw subErr;
          }
          console.warn("[TrackpadStudio] Failed to list custom subsystems:", subErr);
        }

        if (connectSeqRef.current !== seq || sessionAbort.signal.aborted) {
          await managedConn.close();
          return;
        }

        clearTimeout(handshakeTimer);
        handshakeTimer = undefined;

        activeConnectionRef.current = managedConn;
        startNotificationPump(managedConn);
        setState({
          connection: managedConn,
          deviceInfo,
          customSubsystems,
          isLoading: false,
          connectingMethod: null,
          isDisconnecting: false,
          error: null,
          errorInfo: null,
        });
        console.info(
          `[TrackpadStudio] Connected to ${deviceInfo.name || managedConn.label}`,
        );
      } catch (err) {
        if (handshakeTimer !== undefined) {
          clearTimeout(handshakeTimer);
          handshakeTimer = undefined;
        }

        // Always tear down any partially-opened connection/transport on failure.
        if (managedConn) {
          await managedConn.close();
        } else if (transport) {
          await transport.close();
        }

        if (connectSeqRef.current !== seq) {
          return;
        }

        connectAbortRef.current = null;

        if (!handshakeTimedOut && isUserCancelledConnectError(err)) {
          setState((prev) => ({
            ...prev,
            isLoading: false,
            connectingMethod: null,
            error: null,
            errorInfo: null,
          }));
          return;
        }

        console.error("[TrackpadStudio] Connection failed:", err);
        let errorMessage: string;
        if (handshakeTimedOut) {
          errorMessage =
            "Connection timed out: the keyboard did not respond. Press Studio Unlock (&studio_unlock) and try again.";
        } else if (err instanceof TransportTimeoutError) {
          errorMessage = `${err.message} (step: ${err.step})`;
        } else if (err instanceof Error) {
          errorMessage = err.message;
        } else {
          errorMessage = String(err);
        }
        const errorInfo = classifyConnectionError(err, method, handshakeTimedOut);

        setState((prev) => ({
          ...prev,
          isLoading: false,
          connectingMethod: null,
          error: errorMessage,
          errorInfo,
        }));
      }
    },
    [disconnect, startNotificationPump],
  );

  // Clean up on unmount.
  useEffect(() => {
    return () => {
      const reader = notifReaderRef.current;
      notifReaderRef.current = null;
      if (reader) {
        void reader.cancel().catch(() => {});
      }
      const active = activeConnectionRef.current;
      activeConnectionRef.current = null;
      if (active) {
        void active.close();
      }
    };
  }, []);

  const findSubsystem = useCallback(
    (identifier: string) => {
      if (!state.customSubsystems) return null;
      const subsystem = state.customSubsystems.subsystems.find(
        (s) => s.identifier === identifier,
      );
      return subsystem
        ? { index: subsystem.index, identifier: subsystem.identifier }
        : null;
    },
    [state.customSubsystems],
  );

  const onNotification = useCallback((subscription: NotificationSubscription) => {
    if (subscription.type === "core") {
      notificationCallbacksRef.current.core.add(subscription.callback);
      return () => {
        notificationCallbacksRef.current.core.delete(subscription.callback);
      };
    }
    if (subscription.type === "keymap") {
      notificationCallbacksRef.current.keymap.add(subscription.callback);
      return () => {
        notificationCallbacksRef.current.keymap.delete(subscription.callback);
      };
    }
    const { subsystemIndex, callback } = subscription;
    let callbacks = customNotificationCallbacksRef.current.get(subsystemIndex);
    if (!callbacks) {
      callbacks = new Set();
      customNotificationCallbacksRef.current.set(subsystemIndex, callbacks);
    }
    callbacks.add(callback);
    return () => {
      const set = customNotificationCallbacksRef.current.get(subsystemIndex);
      if (set) {
        set.delete(callback);
        if (set.size === 0) {
          customNotificationCallbacksRef.current.delete(subsystemIndex);
        }
      }
    };
  }, []);

  const isConnected = Boolean(state.connection);

  return useMemo(
    () => ({
      state,
      isConnected,
      connect,
      cancelConnect,
      disconnect,
      findSubsystem,
      onNotification,
    }),
    [state, isConnected, connect, cancelConnect, disconnect, findSubsystem, onNotification],
  );
}
