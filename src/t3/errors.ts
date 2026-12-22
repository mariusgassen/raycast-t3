export type T3ErrorCode =
  | "invalid-input"
  | "insecure-address"
  | "unreachable"
  | "not-t3-code"
  | "unsupported-protocol"
  | "wrong-server"
  | "code-rejected"
  | "unauthorized"
  | "clock-skew"
  | "missing-scope"
  | "socket-refused"
  | "disconnected"
  | "timeout"
  | "rejected"
  | "invalid-response";

/** Messages are shown to the user, so they never contain a code, token, key, proof or ticket. */
export class T3Error extends Error {
  constructor(
    readonly code: T3ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "T3Error";
  }
}

export const toT3Error = (error: unknown): T3Error =>
  error instanceof T3Error ? error : new T3Error("invalid-response", "Something unexpected went wrong. Try again.");
