import { randomUUID } from "node:crypto";
import { decodeApproval, type Approval, type Decision, type RequestStatus } from "./approval";
import { applyThreadItem, hasMessage, readConversation, readHistoryPage, type Conversation } from "./conversation";
import { T3Error, toT3Error } from "./errors";
import { asArray, asNumber, asRecord, asString } from "./json";
import {
  decodeBranches,
  decodeLaunchOptions,
  launchPayload,
  settingCommands,
  type Branches,
  type Launch,
  type LaunchOptions,
  type Project,
  type ThreadSettings,
} from "./launch";
import { decodeQuestionRequest, sameAnswers, type Answers, type QuestionRequest } from "./question";
import type { PullRequestRef } from "./pull-request";
import {
  decodePullRequestComments,
  decodePullRequestDetail,
  mayBeInStack,
  type PullRequestChange,
  type PullRequestComments,
  type PullRequestDetail,
  type ReviewVerdict,
} from "./pull-request-detail";
import { openRpc, type RpcConnection } from "./rpc";
import {
  authorizedRequest,
  canChangeRepositories,
  canOperate,
  createSocketUrl,
  describeServer,
  needsRenewal,
  renew,
  type Pairing,
  type ServerInfo,
} from "./session";
import {
  applyShellItem,
  EMPTY_THREAD_LIST,
  projectList,
  threadRows,
  withOlderSettled,
  type RequestRef,
  type ThreadRow,
} from "./threads";

/** The most T3 returns at once. */
const MAX_BRANCHES = 200;
/** T3 can fetch from the remote before it answers. */
const LAUNCH_MS = 90_000;
/** T3 asks the host, which can take a while. */
const PULL_REQUEST_MS = 60_000;

export interface ClientState {
  /** `stopped` needs the user. `reconnecting` retries by itself. */
  readonly phase: "connecting" | "live" | "reconnecting" | "stopped";
  readonly rows: readonly ThreadRow[];
  /** Those with the newest activity first. */
  readonly projects: readonly Project[];
  readonly hasLoaded: boolean;
  /** Whether the server has settled threads that `loadOlderSettled` would add. */
  readonly hasOlderSettled: boolean;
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

export type AnswerOutcome =
  /** T3 Code recorded the answer. What the agent does with it follows in the thread. */
  | { readonly kind: "recorded" }
  | { readonly kind: "closed"; readonly request: QuestionRequest }
  | { readonly kind: "unknown"; readonly request?: QuestionRequest };

/** T3 Code runs a command ID once, so sending the same reply again cannot deliver it twice. */
export interface Reply {
  readonly threadId: string;
  readonly text: string;
  readonly messageId: string;
  readonly commandId: string;
}

/** `auto` joins a running turn where the agent supports it. `queue` waits for the turn to end. */
export type ReplyMode = "auto" | "queue";

/** T3's `followUpBehavior`: whether a message joins the running turn or waits. */
export type FollowUpBehavior = "steer" | "queue";

/** A message cannot answer a request, so it waits for the turn to end instead of joining it. */
export const mustWait = ({ approval, question }: Pick<ThreadRow, "approval" | "question">) =>
  approval !== undefined || question !== undefined;

/** The ways to send a message to this thread. The first one is the main action. */
export function replyModes(
  row: Pick<ThreadRow, "approval" | "question" | "isRunning">,
  behavior: FollowUpBehavior,
): readonly [ReplyMode, ReplyMode?] {
  if (mustWait(row)) return ["queue"];
  if (!row.isRunning) return ["auto"];
  return behavior === "queue" ? ["queue", "auto"] : ["auto", "queue"];
}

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
const SETTLED_PAGE_SIZE = 25;
const RENEWAL_CHECK_MS = 60_000;
const RETRY_DELAYS_MS = [1_000, 2_000, 5_000, 10_000];

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish);
  });

/** Keeps the IDs of a reply that may have arrived, as long as its text is the same. */
export const prepareReply = (threadId: string, text: string, previous?: Reply): Reply =>
  previous?.threadId === threadId && previous.text === text
    ? previous
    : { threadId, text, messageId: randomUUID(), commandId: randomUUID() };

export class T3Client {
  private state: ClientState = {
    phase: "connecting",
    rows: [],
    projects: [],
    hasLoaded: false,
    hasOlderSettled: false,
  };
  private list = EMPTY_THREAD_LIST;
  private pairing: Pairing;
  private rpc: RpcConnection | undefined;
  private renewal: Promise<void> | undefined;
  private isStopped = false;
  private canStopThreads = false;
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

  get canChangePullRequests() {
    return canChangeRepositories(this.pairing);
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
    const delays = this.options.retryDelaysMs ?? RETRY_DELAYS_MS;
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
    this.canStopThreads = capabilities.threadStop === true;

    this.list = EMPTY_THREAD_LIST;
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
          this.list = applyShellItem(this.list, item);
          hasSnapshot ||= asRecord(item)?.kind === "snapshot";
          if (!hasSnapshot) return;
          onLive();
          this.showList();
        },
      );
      await done;
    } finally {
      clearInterval(renewal);
      rpc.close();
    }
  }

  private showList() {
    const hasOlderSettled = this.list.olderSettled !== undefined;
    this.update({
      phase: "live",
      rows: threadRows(this.list),
      projects: projectList(this.list),
      hasLoaded: true,
      hasOlderSettled,
    });
  }

  /** Adds the next settled threads that the server left out of the list. */
  async loadOlderSettled(): Promise<void> {
    const rpc = this.requireLive();
    const before = this.list.olderSettled;
    if (!before) return;
    const page = await rpc.call("orchestration.getOlderSettledThreads", { before, limit: SETTLED_PAGE_SIZE });
    // After a reconnect the list starts anew, and this page would no longer fit.
    if (this.rpc !== rpc || this.list.olderSettled !== before) return;
    this.list = withOlderSettled(this.list, page, SETTLED_PAGE_SIZE);
    this.showList();
  }

  /** Moves a thread to Settled or back. Doing it twice changes nothing. */
  async setSettled(threadId: string, isSettled: boolean): Promise<void> {
    if (!this.canRespond) throw new T3Error("missing-scope", "This connection can only read threads.");
    await this.requireLive().call("orchestration.dispatchCommand", {
      ...(isSettled ? { type: "thread.settle" } : { type: "thread.unsettle", reason: "user" }),
      commandId: randomUUID(),
      threadId,
    });
  }

  /** Changes only what differs. Doing it again after an error is safe. */
  async changeSettings(threadId: string, current: ThreadSettings, next: ThreadSettings): Promise<void> {
    if (!this.canRespond) throw new T3Error("missing-scope", "This connection can only read threads.");
    const rpc = this.requireLive();
    for (const command of settingCommands(current, next)) {
      await rpc.call("orchestration.dispatchCommand", { ...command, commandId: randomUUID(), threadId });
    }
  }

  /** Ends the running turn and its background work. Messages in the queue wait, as in T3. */
  async stopThread(threadId: string): Promise<void> {
    if (!this.canRespond) throw new T3Error("missing-scope", "This connection can only read threads.");
    const rpc = this.requireLive();
    if (!this.canStopThreads) throw new T3Error("rejected", "Update T3 Code to stop threads from here.");
    await rpc.call("orchestration.dispatchCommand", { type: "thread.stop", commandId: randomUUID(), threadId });
  }

  /** With `isFresh`, T3 asks the host again instead of using what it knows. */
  async loadPullRequest(ref: PullRequestRef, isFresh = false): Promise<PullRequestDetail> {
    const rpc = this.requireLive();
    if (isFresh) await rpc.call("pullRequests.invalidate", { reference: ref }, PULL_REQUEST_MS);
    const value = await rpc.call("pullRequests.detail", ref, PULL_REQUEST_MS);
    const stack = mayBeInStack(value)
      ? await rpc.call("pullRequests.stack", ref, PULL_REQUEST_MS).then(
          (found) => (found ? "member" : "none"),
          () => "unknown" as const,
        )
      : "none";
    const detail = decodePullRequestDetail(ref, value, stack);
    if (!detail) throw new T3Error("invalid-response", "T3 Code sent a pull request this extension cannot read.");
    return detail;
  }

  async loadPullRequestComments(ref: PullRequestRef): Promise<PullRequestComments> {
    return decodePullRequestComments(await this.requireLive().call("pullRequests.activity", ref, PULL_REQUEST_MS));
  }

  /** Merging is refused if the pull request has commits that `shown` does not. */
  async changePullRequest(shown: PullRequestDetail, change: PullRequestChange): Promise<"accepted" | "unknown"> {
    const merges = change.action === "merge" || change.action === "enable-auto-merge";
    if (merges && !shown.headSha) throw new T3Error("invalid-input", "The newest commit is unknown.");
    return this.write("pullRequests.runAction", {
      ...shown.ref,
      ...change,
      ...(merges && { expectedHeadSha: shown.headSha }),
    });
  }

  async commentOnPullRequest({ ref }: PullRequestDetail, body: string): Promise<"accepted" | "unknown"> {
    if (!body.trim()) throw new T3Error("invalid-input", "Write a comment first.");
    return this.write("pullRequests.comment", { ...ref, body });
  }

  /** Refused, like a merge, if there are newer commits. */
  async reviewPullRequest(
    { ref, headSha }: PullRequestDetail,
    verdict: ReviewVerdict,
    body: string,
  ): Promise<"accepted" | "unknown"> {
    if (verdict !== "approve" && !body.trim()) throw new T3Error("invalid-input", "Say what should change.");
    return this.write("pullRequests.submitReview", {
      ...ref,
      verdict,
      body,
      comments: [],
      ...(headSha && { expectedHeadSha: headSha }),
    });
  }

  /** Sends a change to the host once. T3 cannot tell a second try from a new one, so nothing repeats it. */
  private async write(method: string, payload: object): Promise<"accepted" | "unknown"> {
    if (!this.canChangePullRequests) {
      throw new T3Error("missing-scope", "This connection can only read pull requests. Pair again to change them.");
    }
    const rpc = this.requireLive();
    try {
      await rpc.call(method, payload, PULL_REQUEST_MS);
      return "accepted";
    } catch (cause) {
      const error = toT3Error(cause);
      if (error.code === "disconnected" || error.code === "timeout") return "unknown";
      throw error;
    }
  }

  private async loadThread(threadId: string, part = "bounded"): Promise<unknown> {
    await this.verifyServer();
    const path = `/api/orchestration/threads/${encodeURIComponent(threadId)}/${part}`;
    return this.withToken(() => authorizedRequest(this.pairing, "GET", path));
  }

  async loadApproval(ref: RequestRef): Promise<Approval> {
    return decodeApproval(ref, await this.loadThread(ref.threadId));
  }

  async loadQuestions(ref: RequestRef): Promise<QuestionRequest> {
    return decodeQuestionRequest(ref, await this.loadThread(ref.threadId));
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
    const result = await this.dispatchAnswer(requestId, { type: "runtime-request.respond", threadId, decision }, () =>
      this.loadApproval(approval),
    );
    if (result.kind !== "recorded") return { kind: result.kind, approval: result.current } as Outcome;
    onRecorded();
    return this.watchAgent(result.rpc, threadId, requestId, result.sequence);
  }

  /** Sends the answers to questions that were shown in full. Never sent twice, like an approval. */
  async answer(request: QuestionRequest, answers: Answers): Promise<AnswerOutcome> {
    if (!this.canRespond) throw new T3Error("missing-scope", "This connection cannot answer questions.");
    if (request.blocked) throw new T3Error("invalid-input", request.blocked);
    const { threadId, requestId } = request;
    // T3 Code itself records `web` as the source of an answer that names none.
    const command = { type: "runtime-request.respond", threadId, answers };
    const result = await this.dispatchAnswer(requestId, command, () => this.loadQuestions(request));
    if (result.kind === "recorded") return { kind: "recorded" };
    if (result.kind === "unknown" && sameAnswers(result.current?.answers, answers)) return { kind: "recorded" };
    return { kind: result.kind, request: result.current } as AnswerOutcome;
  }

  /** Closes a question without an answer. Only for those the agent does not wait for. */
  async dismiss(request: QuestionRequest): Promise<AnswerOutcome> {
    if (!this.canRespond) throw new T3Error("missing-scope", "This connection cannot answer questions.");
    if (!request.canDismiss) throw new T3Error("invalid-input", "This question needs an answer.");
    const command = { type: "thread.user-input.dismiss", threadId: request.threadId };
    const result = await this.dispatchAnswer(request.requestId, command, () => this.loadQuestions(request));
    if (result.kind === "recorded") return { kind: "recorded" };
    return { kind: result.kind, request: result.current } as AnswerOutcome;
  }

  /**
   * Sends a message as the user. `unknown` means that the reply was lost and the thread does not
   * show the message. Sending the same `Reply` again is safe.
   */
  async send(reply: Reply, mode: ReplyMode): Promise<"accepted" | "unknown"> {
    if (!this.canRespond) throw new T3Error("missing-scope", "This connection cannot send messages.");
    if (!reply.text.trim()) throw new T3Error("invalid-input", "Write a message first.");
    return this.deliver(
      reply,
      this.requireLive().call("orchestration.dispatchCommand", {
        type: "message.dispatch",
        ...reply,
        attachments: [],
        createdBy: "user",
        // T3 requires a source and has none for other clients. The user chose this one.
        creationSource: "web",
        ...(mode === "auto"
          ? { deliveryIntent: "auto", dispatchMode: { type: "start_immediately" } }
          : { dispatchMode: { type: "queue_after_active" } }),
      }),
    );
  }

  /** What this server offers for new threads: models, their options, and the user's defaults. */
  async loadLaunchOptions(): Promise<LaunchOptions> {
    return decodeLaunchOptions(await this.requireLive().call("server.getConfig", {}));
  }

  async loadBranches(folder: string): Promise<Branches> {
    const payload = { cwd: folder, refKind: "local", limit: MAX_BRANCHES };
    return decodeBranches(await this.requireLive().call("vcs.listRefs", payload));
  }

  /** Starts a thread as the user. `unknown` and trying again work as with `send`. */
  async launch(launch: Launch): Promise<"accepted" | "unknown"> {
    if (!this.canRespond) throw new T3Error("missing-scope", "This connection cannot start threads.");
    if (!launch.text.trim()) throw new T3Error("invalid-input", "Write a message first.");
    return this.deliver(
      launch,
      this.requireLive().call("orchestration.launchThread", launchPayload(launch), LAUNCH_MS),
    );
  }

  /** Waits for a message to be accepted. If the reply is lost, looks whether the message is there. */
  private async deliver(
    sent: Pick<Reply, "threadId" | "messageId">,
    call: Promise<unknown>,
  ): Promise<"accepted" | "unknown"> {
    try {
      await call;
      return "accepted";
    } catch (cause) {
      const error = toT3Error(cause);
      if (error.code !== "disconnected" && error.code !== "timeout") throw error;
      return (await this.hasArrived(sent).catch(() => false)) ? "accepted" : "unknown";
    }
  }

  async hasArrived({ threadId, messageId }: Pick<Reply, "threadId" | "messageId">): Promise<boolean> {
    return hasMessage(await this.loadConversation(threadId), messageId);
  }

  async loadConversation(threadId: string): Promise<Conversation> {
    return readConversation(await this.loadThread(threadId));
  }

  /** Loads the page of history that ends at `cursor`. */
  async loadOlder(threadId: string, cursor: string): Promise<Conversation> {
    return readHistoryPage(await this.loadThread(threadId, `history?cursor=${encodeURIComponent(cursor)}`));
  }

  /**
   * Keeps one thread up to date until the returned function is called. Reads it again after a lost
   * connection or a missing piece of text.
   */
  follow(threadId: string, onChange: (conversation: Conversation) => void, onError: (error: T3Error) => void) {
    const stopping = new AbortController();
    const { signal } = stopping;
    const run = async () => {
      const delays = this.options.retryDelaysMs ?? RETRY_DELAYS_MS;
      for (let attempt = 0; !signal.aborted && !this.isStopped; attempt++) {
        await this.untilLive(signal);
        const { rpc } = this;
        if (signal.aborted) return;
        if (!rpc) continue;
        try {
          let conversation = await this.loadConversation(threadId);
          if (signal.aborted) return;
          onChange(conversation);
          const stream = rpc.stream(
            "orchestration.subscribeThread",
            { threadId, afterSequence: conversation.sequence, acceptTextDeltas: true, acceptBoundedSnapshot: true },
            (item) => {
              if (signal.aborted) return;
              const next = applyThreadItem(conversation, item);
              if (!next) return stream.cancel();
              attempt = -1;
              if (next === conversation) return;
              conversation = next;
              onChange(conversation);
            },
          );
          const cancel = () => stream.cancel();
          signal.addEventListener("abort", cancel);
          await stream.done.finally(() => signal.removeEventListener("abort", cancel));
        } catch (cause) {
          if (!signal.aborted) onError(toT3Error(cause));
        }
        await pause(delays[Math.min(Math.max(attempt, 0), delays.length - 1)] ?? 1_000, signal);
      }
    };
    void run();
    return () => stopping.abort();
  }

  private untilLive(signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      let unsubscribe = () => {};
      const check = () => {
        if (!signal.aborted && !(this.state.phase === "live" && this.rpc)) return;
        unsubscribe();
        signal.removeEventListener("abort", check);
        resolve();
      };
      unsubscribe = this.subscribe(check);
      signal.addEventListener("abort", check);
      check();
    });
  }

  private requireLive(): RpcConnection {
    if (this.rpc && this.state.phase === "live") return this.rpc;
    throw new T3Error("disconnected", "Not connected to T3 Code. Nothing was sent. Try again in a moment.");
  }

  /** Sends one command that closes a request, and finds out what became of the request if that fails. */
  private async dispatchAnswer<T extends { readonly status: RequestStatus }>(
    requestId: string,
    command: object,
    load: () => Promise<T>,
  ): Promise<
    | { readonly kind: "recorded"; readonly rpc: RpcConnection; readonly sequence: number }
    | { readonly kind: "closed"; readonly current: T }
    | { readonly kind: "unknown"; readonly current?: T }
  > {
    const rpc = this.requireLive();
    if (this.answering.has(requestId)) throw new T3Error("invalid-input", "This request is already being answered.");
    this.answering.add(requestId);
    try {
      const payload = { ...command, commandId: randomUUID(), requestId };
      const sequence = asNumber(asRecord(await rpc.call("orchestration.dispatchCommand", payload))?.sequence);
      if (sequence !== undefined) return { kind: "recorded", rpc, sequence };
      return { kind: "unknown", current: await load().catch(() => undefined) };
    } catch (cause) {
      const error = toT3Error(cause);
      const current = await load().catch(() => undefined);
      if (error.code === "disconnected" || error.code === "timeout") return { kind: "unknown", current };
      if (current && current.status !== "pending") return { kind: "closed", current };
      throw error;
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
