import {
  MetaError,
  NoResponseError,
  Request,
  Response,
  type RequestResponse,
  type RpcConnection,
} from "@zmkfirmware/zmk-studio-ts-client";
import { get_decoder, get_encoder } from "@zmkfirmware/zmk-studio-ts-client/framing";
import type { ManagedRpcTransport } from "./studioTransport";

const PIPELINE_SETTLE_TIMEOUT_MS = 1500;

/**
 * Per-connection async mutex that supports AbortSignal while waiting for
 * acquisition, eliminating global mutex deadlocks across reconnects.
 */
class AbortableMutex {
  private locked = false;
  private waiters: Array<{
    resolve: () => void;
    reject: (err: unknown) => void;
    cleanup: () => void;
  }> = [];

  async runExclusive<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException("Connection aborted", "AbortError");
    }

    if (this.locked) {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          const idx = this.waiters.findIndex((w) => w.resolve === resolve);
          if (idx >= 0) this.waiters.splice(idx, 1);
          reject(signal?.reason ?? new DOMException("Connection aborted", "AbortError"));
        };
        const cleanup = () => {
          signal?.removeEventListener("abort", onAbort);
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        this.waiters.push({ resolve, reject, cleanup });
      });
    }

    this.locked = true;
    try {
      return await fn();
    } finally {
      this.locked = false;
      const next = this.waiters.shift();
      if (next) {
        next.cleanup();
        next.resolve();
      }
    }
  }
}

export interface ManagedRpcConnection extends RpcConnection {
  readonly transport: ManagedRpcTransport;
  readonly signal: AbortSignal;
  readonly mutex: AbortableMutex;
  /**
   * Aborts RPC streams, waits for both TX and RX pipelines to settle/unlock,
   * then awaits `transport.close()`. Idempotent.
   */
  close: () => Promise<void>;
}

function waitWithTimeout(promise: Promise<unknown>, ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    promise.finally(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

export function createManagedRpcConnection(
  transport: ManagedRpcTransport,
  abortController: AbortController,
): ManagedRpcConnection {
  const { signal } = abortController;

  // TX pipeline: Request -> protobuf bytes -> ZMK framing -> transport.writable
  const { writable: request_writable, readable: byte_readable } = new TransformStream<
    Request,
    Uint8Array
  >({
    transform(chunk, controller) {
      const bytes = Request.encode(chunk).finish();
      controller.enqueue(bytes);
    },
  });

  const encoderStream = new TransformStream<Uint8Array, Uint8Array>(get_encoder());
  const txEncodeDone = byte_readable
    .pipeTo(encoderStream.writable, { signal })
    .catch(() => {});
  const txWriteDone = encoderStream.readable
    .pipeTo(transport.writable, { signal })
    .catch(() => {});

  // RX pipeline: transport.readable -> ZMK deframing -> Response.decode -> tee -> [reqResp, notif]
  const decoderStream = new TransformStream<Uint8Array, Uint8Array>(get_decoder());
  const responseStream = new TransformStream<Uint8Array, Response>({
    transform(chunk, controller) {
      controller.enqueue(Response.decode(chunk));
    },
  });

  const rxDecodeDone = transport.readable
    .pipeTo(decoderStream.writable, { signal })
    .catch(() => {});
  const rxParseDone = decoderStream.readable
    .pipeTo(responseStream.writable, { signal })
    .catch(() => {});

  const [respBranch, notifBranch] = responseStream.readable.tee();

  const reqRespFilter = new TransformStream<Response, RequestResponse>({
    transform(chunk, controller) {
      if (chunk.requestResponse) {
        controller.enqueue(chunk.requestResponse);
      }
    },
  });
  const rxReqRespDone = respBranch
    .pipeTo(reqRespFilter.writable, { signal })
    .catch(() => {});

  const notifFilter = new TransformStream<Response, NonNullable<Response["notification"]>>({
    transform(chunk, controller) {
      if (chunk.notification) {
        controller.enqueue(chunk.notification);
      }
    },
  });
  const rxNotifDone = notifBranch
    .pipeTo(notifFilter.writable, { signal })
    .catch(() => {});

  const pipelinesSettled = Promise.allSettled([
    txEncodeDone,
    txWriteDone,
    rxDecodeDone,
    rxParseDone,
    rxReqRespDone,
    rxNotifDone,
  ]);

  let closePromise: Promise<void> | null = null;
  const close = (): Promise<void> => {
    if (closePromise) return closePromise;
    closePromise = (async () => {
      if (!abortController.signal.aborted) {
        abortController.abort(new DOMException("Disconnected", "AbortError"));
      }

      // Wait for BOTH TX and RX pipelines to release locks on transport streams
      // (with a bounded timeout so a wedged underlying write cannot hang teardown).
      await waitWithTimeout(pipelinesSettled, PIPELINE_SETTLE_TIMEOUT_MS);

      try {
        if (!byte_readable.locked) {
          await byte_readable.cancel();
        }
      } catch {
        // Already cancelled/errored.
      }

      await transport.close();
    })();
    return closePromise;
  };

  // If the transport dies externally (e.g., USB unplugged or BLE dropped), ensure
  // abortController & transport cleanup still complete cleanly.
  void Promise.race([txWriteDone, rxDecodeDone]).then(() => {
    if (!signal.aborted) {
      void close();
    }
  });

  return {
    label: transport.label,
    request_response_readable: reqRespFilter.readable,
    request_writable,
    notification_readable: notifFilter.readable,
    current_request: 0,
    transport,
    signal,
    mutex: new AbortableMutex(),
    close,
  };
}

export async function callManagedRpc(
  conn: ManagedRpcConnection,
  req: Omit<Request, "requestId">,
): Promise<RequestResponse> {
  return await conn.mutex.runExclusive(async () => {
    if (conn.signal.aborted) {
      throw conn.signal.reason ?? new DOMException("Connection aborted", "AbortError");
    }

    const request: Request = { ...req, requestId: conn.current_request++ };

    const writer = conn.request_writable.getWriter();
    try {
      await writer.write(request);
    } finally {
      writer.releaseLock();
    }

    const reader = conn.request_response_readable.getReader();
    let result: ReadableStreamReadResult<RequestResponse>;
    try {
      result = await reader.read();
    } finally {
      reader.releaseLock();
    }

    const { done, value } = result;
    if (done || !value) {
      throw new Error("No response");
    }
    if (value.requestId !== request.requestId) {
      throw new Error("Mismatch request IDs");
    }
    if (value.meta?.noResponse) {
      throw new NoResponseError();
    }
    if (value.meta?.simpleError) {
      throw new MetaError(value.meta.simpleError);
    }
    return value;
  }, conn.signal);
}
