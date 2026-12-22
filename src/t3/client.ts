import { randomUUID } from "node:crypto";
import { decodeApproval, type Approval, type Decision } from "./approval";
import { T3Error, toT3Error } from "./errors";
import { asArray, asNumber, asRecord, asString } from "./json";
import { openRpc, type RpcConnection } from "./rpc";
import {
  authorizedRequest,
  canOperate,
  createSocketUrl,
  describeServer,
  needsRenewal,
  renew,
  type Pairing,
  type ServerInfo,
} from "./session";
import { applyShellItem, EMPTY_THREAD_LIST, threadRows, type RequestRef, type ThreadRow } from "./threads";

export interface ClientState {
  /** `stopped` needs the user. `reconnecting` retries by itself. */
  readonly phase: "connecting" | "live" | "reconnecting" | "stopped";
  readonly rows: readonly ThreadRow[];
  readonly hasLoaded: boolean;
  readonly error?: T3Error;
}

export type Outcome =
  /** The agent did something after the answer. */
  | { readonly kind: "continued" }
  /** T3 Code recorded the answer, but the agent has not moved yet. */
  | { readonly kind: "recorded" }
  | { readonly kind: "run-ended"; readonly status: string }
  | { readonly kind: "undelivered"; readonly message: string }
  /** Somebody answered first, or the request expired. This answer changed nothing. */
  | { readonly kind: "closed"; readonly approval: Approval }
  /** The reply was lost. `approval` is what T3 Code says now, if it could be read. */
  | { readonly kind: "unknown"; readonly approval?: Approval };

export interface ClientOptions {
  readonly pairing: Pairing;
  /** Called with a renewed pairing, which replaces the stored one. */
  readonly onPairing: (pairing: Pairing) => Promise<void>;
  readonly retryDelaysMs?: readonly number[];
  readonly watchMs?: number;
}

// Trying again by itself cannot fix these.
const FATAL = new Set(["unauthorized", "wrong-server", "unsupported-protocol", "insecure-address", "clock-skew"]);
const RUN_ENDED = new Set(["completed", "interrupted", "failed", "cancelled"]);
const RENEWAL_CHECK_MS = 60_000;

export class T3Client {
  private state: ClientState = { phase: "connecting", rows: [], hasLoaded: false };
  private pairing: Pairing;
  private rpc: RpcConnection | undefined;
  private renewal: Promise<void> | undefined;
  private isStopped = false;
  private signAsHttp = false;
  private wake = () => {};
  private readonly answering = new Set<string>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly options: ClientOptions) {
    this.pairing = options.pairing;
  }

  readonly getState = () => this.state;

  /** Calls `listener` on every change. Returns a function that ends that. */
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  get canRespond() {
    return canOperate(this.pairing);
  }

  start() {
    void this.run();
  }

  stop() {
    this.isStopped = true;
    this.rpc?.close();
    this.wake();
  }

  private update(change: Partial<ClientState>) {
    if (this.isStopped) return;
    this.state = { ...this.state, error: undefined, ...change };
    for (const listener of this.listeners) listener();
  }

  private async run() {
    const delays = this.options.retryDelaysMs ?? [1_000, 2_000, 5_000, 10_000];
    for (let attempt = 0; !this.isStopped; attempt++) {
      let error: T3Error;
      try {
        await this.connectOnce(() => (attempt = -1));
        error = new T3Error("disconnected", "The connection to T3 Code was lost.");
      } catch (cause) {
        error = toT3Error(cause);
      }
      this.rpc = undefined;
      if (FATAL.has(error.code)) return this.update({ phase: "stopped", error });
      this.update({ phase: "reconnecting", error });
      const delay = delays[Math.min(Math.max(attempt, 0), delays.length - 1)] ?? 1_000;
      if (!this.isStopped) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, delay);
          this.wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
    }
  }

  /** Checks which server answers before any credential goes out. */
  private async verifyServer(): Promise<ServerInfo> {
    const server = await describeServer(this.pairing.origin);
    if (server.environmentId !== this.pairing.environmentId) {
      throw new T3Error("wrong-server", "A different T3 Code server answers at this address. Pair again to use it.");
    }
    return server;
  }

  private renew(): Promise<void> {
    this.renewal ??= (async () => {
      this.pairing = await renew(this.pairing);
      await this.options.onPairing(this.pairing);
    })().finally(() => (this.renewal = undefined));
    return this.renewal;
  }

  /** Renews once if the server refuses the token, for example after this Mac slept. */
  private async withToken<T>(use: () => Promise<T>): Promise<T> {
    if (needsRenewal(this.pairing)) await this.renew();
    try {
      return await use();
    } catch (error) {
      if (toT3Error(error).code !== "unauthorized") throw error;
      await this.renew();
      return use();
    }
  }

  private async openSocket(): Promise<RpcConnection> {
    const open = async () => openRpc(await this.withToken(() => createSocketUrl(this.pairing, this.signAsHttp)));
    try {
      return await open();
    } catch (error) {
      const isHttps = this.pairing.origin.startsWith("https:");
      if (this.isStopped || !isHttps || toT3Error(error).code !== "socket-refused") throw error;
      // The refusal does not say why, so this tries the other address a proxy can make the server see.
      this.signAsHttp = !this.signAsHttp;
      return open();
    }
  }

  private async connectOnce(onLive: () => void) {
    const { capabilities } = await this.verifyServer();
    const rpc = await this.openSocket();
    if (this.isStopped) return rpc.close();
    this.rpc = rpc;

    let list = EMPTY_THREAD_LIST;
    let hasSnapshot = false;
    // Renewing extends the session in place, so the open socket keeps working.
    const renewal = setInterval(() => {
      if (needsRenewal(this.pairing)) this.renew().catch(() => {});
    }, RENEWAL_CHECK_MS);
    try {
      const { done } = rpc.stream(
        "orchestration.subscribeShell",
        {
          ...(capabilities.shellThreadFamilies === true && { omitIdleSubagents: true }),
          ...(capabilities.shellOlderSettled === true && { omitOlderSettled: true }),
        },
        (item) => {
          list = applyShellItem(list, item);
          hasSnapshot ||= asRecord(item)?.kind === "snapshot";
          if (!hasSnapshot) return;
          onLive();
          this.update({ phase: "live", rows: threadRows(list), hasLoaded: true });
        },
      );
      await done;
    } finally {
      clearInterval(renewal);
      rpc.close();
    }
  }

  async loadApproval(ref: RequestRef): Promise<Approval> {
    await this.verifyServer();
    const path = `/api/orchestration/threads/${encodeURIComponent(ref.threadId)}/bounded`;
    return decodeApproval(ref, await this.withToken(() => authorizedRequest(this.pairing, "GET", path)));
  }

  /**
   * Sends one answer to a request that was shown in full. It is never sent twice: when the reply is
   * lost, the result is `unknown` and the caller decides.
   */
  async respond(approval: Approval, decision: Decision, onRecorded: () => void): Promise<Outcome> {
    const { threadId, requestId } = approval;
    if (!this.canRespond) throw new T3Error("missing-scope", "This connection cannot respond to approvals.");
    if (approval.blocked || !approval.options.some((option) => option.decision === decision)) {
      throw new T3Error("invalid-input", "This request does not offer that answer.");
    }
    const { rpc } = this;
    if (!rpc || this.state.phase !== "live") {
      throw new T3Error("disconnected", "Not connected to T3 Code. Nothing was sent. Try again in a moment.");
    }
    if (this.answering.has(requestId)) throw new T3Error("invalid-input", "This request is already being answered.");
    this.answering.add(requestId);
    try {
      let sequence: number | undefined;
      try {
        const command = { type: "runtime-request.respond", commandId: randomUUID(), threadId, requestId, decision };
        sequence = asNumber(asRecord(await rpc.call("orchestration.dispatchCommand", command))?.sequence);
      } catch (cause) {
        const error = toT3Error(cause);
        const current = await this.loadApproval(approval).catch(() => undefined);
        if (error.code === "disconnected" || error.code === "timeout") return { kind: "unknown", approval: current };
        if (current && current.status !== "pending") return { kind: "closed", approval: current };
        throw error;
      }
      if (sequence === undefined)
        return { kind: "unknown", approval: await this.loadApproval(approval).catch(() => undefined) };
      onRecorded();
      return await this.watchAgent(rpc, threadId, requestId, sequence);
    } finally {
      this.answering.delete(requestId);
    }
  }

  /** Recording an answer does not prove that the agent got it, so this waits for what comes after. */
  private watchAgent(rpc: RpcConnection, threadId: string, requestId: string, afterSequence: number): Promise<Outcome> {
    return new Promise((resolve) => {
      let cancel = () => {};
      const finish = (outcome: Outcome) => {
        clearTimeout(timer);
        resolve(outcome);
        cancel();
      };
      const timer = setTimeout(() => finish({ kind: "recorded" }), this.options.watchMs ?? 30_000);
      const stream = rpc.stream("orchestration.subscribeThread", { threadId, afterSequence }, (item) => {
        const outcome = outcomeOf(item, requestId, afterSequence);
        if (outcome) finish(outcome);
      });
      cancel = stream.cancel;
      stream.done.then(
        () => finish({ kind: "recorded" }),
        () => finish({ kind: "recorded" }),
      );
    });
  }
}

/** What one item of `orchestration.subscribeThread` says about an answer recorded at `afterSequence`. */
export function outcomeOf(value: unknown, requestId: string, afterSequence: number): Outcome | undefined {
  const item = asRecord(value);
  const deliveryFailureId = `turn-item:runtime-request-delivery-failure:${requestId}`;
  const undelivered = (turnItem: unknown): Outcome => ({
    kind: "undelivered",
    message:
      asString(asRecord(asRecord(turnItem)?.failure)?.message) ??
      "T3 Code could not confirm that your answer reached the agent.",
  });
  if (item?.kind === "snapshot") {
    const failed = asArray(asRecord(item.projection)?.turnItems).find(
      (entry) => asRecord(entry)?.id === deliveryFailureId,
    );
    return failed ? undelivered(failed) : undefined;
  }
  if ((asNumber(item?.sequence) ?? 0) <= afterSequence) return undefined;
  if (item?.kind === "text-delta") return { kind: "continued" };
  if (item?.kind !== "event") return undefined;
  const event = asRecord(item.event);
  const payload = asRecord(event?.payload);
  switch (event?.type) {
    case "turn-item.updated":
      if (payload?.id === deliveryFailureId) return undelivered(payload);
      return ["approval_request", "user_input_request", "user_message", "error"].includes(String(payload?.type))
        ? undefined
        : { kind: "continued" };
    case "message.updated":
      return payload?.role === "assistant" ? { kind: "continued" } : undefined;
    case "run.updated": {
      const status = asString(payload?.status) ?? "";
      if (!RUN_ENDED.has(status)) return undefined;
      return status === "completed" ? { kind: "continued" } : { kind: "run-ended", status };
    }
    default:
      return undefined;
  }
}
