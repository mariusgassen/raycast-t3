import { T3Error } from "./errors";
import { asArray, asRecord, asString, type JsonRecord } from "./json";

const OPEN_TIMEOUT_MS = 10_000;
const CALL_TIMEOUT_MS = 20_000;
const PING_EVERY_MS = 5_000;
const SILENCE_LIMIT_MS = 15_000;

export interface RpcConnection {
  call(method: string, payload: unknown, timeoutMs?: number): Promise<unknown>;
  /** Resolves when the server ends the stream or `cancel` is called, rejects when it fails. */
  stream(
    method: string,
    payload: unknown,
    onValue: (value: unknown) => void,
  ): { readonly done: Promise<void>; cancel(): void };
  /** Resolves once the socket is gone, for any reason. */
  readonly closed: Promise<void>;
  close(): void;
}

interface Pending {
  readonly onValue?: (value: unknown) => void;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: T3Error) => void;
}

/** The server's own message for a failed call, from an encoded Effect cause. */
function rejection(cause: unknown): T3Error {
  const errors = (Array.isArray(cause) ? cause : [cause]).map((entry) => asRecord(asRecord(entry)?.error));
  if (errors.some((error) => error?._tag === "EnvironmentAuthorizationError")) {
    return new T3Error("missing-scope", "This connection is not allowed to do that.");
  }
  // Errors about pull requests carry their reason in these fields instead.
  const reason = (error: JsonRecord | undefined) => error?.message ?? error?.detail ?? error?.requirement;
  const message = errors.map((error) => asString(reason(error))).find(Boolean);
  return new T3Error("rejected", message ?? "T3 Code rejected the request.");
}

/** A client for Effect RPC with JSON framing: single calls, streams and cancellation. */
export function openRpc(url: string): Promise<RpcConnection> {
  return new Promise((resolveOpen, rejectOpen) => {
    const socket = new WebSocket(url);
    const pending = new Map<string, Pending>();
    let nextId = 1;
    let isClosed = false;
    let lastFrameAt = Date.now();
    let ping: NodeJS.Timeout | undefined;
    let markClosed = () => {};
    const closed = new Promise<void>((resolve) => (markClosed = resolve));

    const shutDown = () => {
      if (isClosed) return;
      isClosed = true;
      clearTimeout(openTimer);
      clearInterval(ping);
      const lost = new T3Error("disconnected", "The connection to T3 Code was lost.");
      rejectOpen(
        new T3Error(
          "socket-refused",
          "T3 Code answers, but refuses the live connection. A proxy in front of it may not support WebSockets.",
        ),
      );
      for (const entry of [...pending.values()]) entry.reject(lost);
      pending.clear();
      markClosed();
      socket.close();
    };
    const openTimer = setTimeout(shutDown, OPEN_TIMEOUT_MS);

    const send = (message: object) => {
      if (!isClosed) socket.send(JSON.stringify(message));
    };

    const start = (method: string, payload: unknown, entry: Pending): string => {
      const id = String(nextId++);
      if (isClosed) entry.reject(new T3Error("disconnected", "The connection to T3 Code was lost."));
      else {
        pending.set(id, entry);
        send({ _tag: "Request", id, tag: method, payload, headers: [] });
      }
      return id;
    };

    const receive = (value: unknown) => {
      const message = asRecord(value);
      const id = String(message?.requestId);
      const entry = pending.get(id);
      switch (message?._tag) {
        case "Chunk":
          for (const item of entry ? asArray(message.values) : []) entry?.onValue?.(item);
          send({ _tag: "Ack", requestId: message.requestId });
          break;
        case "Exit": {
          pending.delete(id);
          const exit = asRecord(message.exit);
          if (exit?._tag === "Success") entry?.resolve(exit.value);
          else entry?.reject(rejection(exit?.cause));
          break;
        }
        // These name no request, so nothing on this socket can be trusted to finish.
        case "Defect":
        case "ClientProtocolError":
          shutDown();
          break;
      }
    };

    socket.onmessage = ({ data }) => {
      lastFrameAt = Date.now();
      let frame: unknown;
      try {
        frame = JSON.parse(String(data));
      } catch {
        return shutDown();
      }
      for (const message of Array.isArray(frame) ? frame : [frame]) receive(message);
    };
    socket.onerror = shutDown;
    socket.onclose = shutDown;
    socket.onopen = () => {
      if (isClosed) return;
      clearTimeout(openTimer);
      ping = setInterval(() => {
        if (Date.now() - lastFrameAt > SILENCE_LIMIT_MS) shutDown();
        else send({ _tag: "Ping" });
      }, PING_EVERY_MS);
      resolveOpen({
        closed,
        close: shutDown,
        call: (method, payload, timeoutMs = CALL_TIMEOUT_MS) =>
          new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
              pending.delete(id);
              reject(new T3Error("timeout", "T3 Code did not answer in time."));
            }, timeoutMs);
            const id = start(method, payload, {
              resolve: (value) => {
                clearTimeout(timer);
                resolve(value);
              },
              reject: (error) => {
                clearTimeout(timer);
                reject(error);
              },
            });
          }),
        stream: (method, payload, onValue) => {
          let finish = () => {};
          let id = "";
          const done = new Promise<void>((resolve, reject) => {
            finish = resolve;
            id = start(method, payload, { onValue, resolve: () => resolve(), reject });
          });
          return {
            done,
            cancel: () => {
              if (pending.delete(id)) send({ _tag: "Interrupt", requestId: id });
              finish();
            },
          };
        },
      });
    };
  });
}
