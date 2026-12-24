import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { outcomeOf, prepareReply, T3Client, type ClientState, replyModes } from "./client";
import { prepareLaunch, resolveLaunch, type ThreadSettings } from "./launch";
import { openRpc } from "./rpc";
import { createSocketUrl, decodePairing, pair, pairCommand, type Pairing } from "./session";
import { startFakeServer, type FakeServer } from "./testing/fake-server";

const REF = { threadId: "t", threadTitle: "Thread", requestId: "r" };
const thread = (fields: object = {}) => ({
  id: "t",
  title: "Thread",
  status: "idle",
  activityRunStatus: null,
  ...fields,
});
const snapshotOf = (...threads: object[]) => ({ kind: "snapshot", snapshot: { threads, projects: [] } });
const detail = (status = "pending", decision?: string) => ({
  projection: {
    runtimeRequests: [{ id: "r", kind: "command", status, decision, responseCapability: { type: "live" } }],
    turnItems: [{ type: "approval_request", requestId: "r", requestKind: "command", prompt: "make" }],
  },
});

let server: FakeServer;
let client: T3Client | undefined;
let saved: Pairing[];

beforeEach(async () => {
  server = await startFakeServer();
  saved = [];
  server.snapshot = detail();
  server.onRequest = ({ tag, chunk }) => tag === "orchestration.subscribeShell" && chunk(snapshotOf(thread()));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  client?.stop();
  client = undefined;
  await server.stop();
});

const connect = (pairing: Pairing) => {
  client = new T3Client({
    pairing,
    onPairing: async (renewed) => void saved.push(renewed),
    retryDelaysMs: [10],
    watchMs: 300,
  });
  client.start();
  return client;
};
const until = (target: T3Client, check: (state: ClientState) => boolean) =>
  vi.waitFor(() => {
    if (!check(target.getState())) throw new Error(`State is ${JSON.stringify(target.getState())}`);
  }, 3000);
const live = async () => {
  const target = connect(await pair({ origin: server.origin, code: "CODE" }));
  await until(target, ({ phase }) => phase === "live");
  return target;
};
const answered = () => server.rpcRequests.filter(({ tag }) => tag === "orchestration.dispatchCommand");

describe("pairing", () => {
  it("spends the code on a key-bound session and asks only for what it needs", async () => {
    const pairing = await pair({ origin: server.origin, code: "CODE" });
    const form = server.httpRequests.at(-1)?.form;
    expect(form?.get("scope")).toBe("orchestration:read orchestration:operate source-control:write");
    expect(form?.get("client_label")).toBe("T3 Threads (Raycast)");
    expect(decodePairing(JSON.parse(JSON.stringify(pairing)))).toEqual(pairing);
    await expect(pair({ origin: server.origin, code: "CODE" })).rejects.toMatchObject({ code: "code-rejected" });
  });

  it.each([
    ["redirects", { status: 302, location: "https://elsewhere.example" }, "not-t3-code"],
    ["is something else", { status: 200, body: "hello" }, "not-t3-code"],
    ["is down behind its proxy", { status: 530 }, "unreachable"],
  ])("sends no code when the server %s", async (_, answer, code) => {
    server.intercept = () => answer;
    await expect(pair({ origin: server.origin, code: "CODE" })).rejects.toMatchObject({ code });
    expect(server.httpRequests.map(({ path }) => path)).toEqual(["/.well-known/t3/environment"]);
  });

  it("refuses another protocol version", async () => {
    server.protocol = 3;
    await expect(pair({ origin: server.origin, code: "CODE" })).rejects.toMatchObject({ code: "unsupported-protocol" });
  });

  it("explains a clock that is off", async () => {
    server.intercept = (path) =>
      path === "/oauth/token" ? { status: 401, body: { dpopFailureReason: "time_window" } } : undefined;
    await expect(pair({ origin: server.origin, code: "CODE" })).rejects.toMatchObject({ code: "clock-skew" });
  });

  it("refuses damaged stored pairings", () => {
    for (const value of [null, "x", {}, { environmentId: "e", key: {} }]) expect(decodePairing(value)).toBeUndefined();
  });
});

describe("pairCommand", () => {
  it("puts the address into the link", () => {
    expect(pairCommand("t3.example.com")).toBe(
      't3 auth pairing create --base-url "https://t3.example.com" --ttl 5m --scope orchestration:read --scope orchestration:operate --scope source-control:write --label "T3 Threads (Raycast)"',
    );
  });

  it.each(["", "http://t3.example.com", "$(id).example.com", 'a";id;"'])(
    "needs a usable address, not %j",
    (address) => {
      expect(pairCommand(address)).toBeUndefined();
    },
  );
});

describe("openRpc", () => {
  const open = async () => openRpc(await createSocketUrl(await pair({ origin: server.origin, code: "CODE" })));

  it("passes stream values on, acknowledges chunks and ends with the server", async () => {
    server.onRequest = ({ chunk, succeed }) => {
      chunk(1, 2);
      chunk(3);
      succeed();
    };
    const rpc = await open();
    const values: unknown[] = [];
    await rpc.stream("s", {}, (value) => values.push(value)).done;
    expect(values).toEqual([1, 2, 3]);
    await vi.waitFor(() => expect(server.frames.filter(({ _tag }) => _tag === "Ack")).toHaveLength(2));
    rpc.close();
  });

  it("keeps answers apart and reports the server's message", async () => {
    const waiting: (() => void)[] = [];
    server.onRequest = ({ tag, succeed, fail }) => {
      waiting.push(() => (tag === "bad" ? fail({ _tag: "X", message: "No such thread." }) : succeed(tag)));
      if (waiting.length === 3) for (const answer of waiting.reverse()) answer();
    };
    const rpc = await open();
    const results = await Promise.allSettled([rpc.call("a", {}), rpc.call("bad", {}), rpc.call("b", {})]);
    expect(results).toMatchObject([
      { value: "a" },
      { reason: { code: "rejected", message: "No such thread." } },
      { value: "b" },
    ]);
    rpc.close();
  });

  it("interrupts a cancelled stream and ignores what still arrives", async () => {
    let late = () => {};
    server.onRequest = ({ chunk }) => {
      chunk(1);
      late = () => chunk(2);
    };
    const rpc = await open();
    const values: unknown[] = [];
    const stream = rpc.stream("s", {}, (value) => values.push(value));
    await vi.waitFor(() => expect(values).toEqual([1]));
    stream.cancel();
    await stream.done;
    late();
    await vi.waitFor(() => expect(server.frames.map(({ _tag }) => _tag)).toContain("Interrupt"));
    await vi.waitFor(() => expect(server.frames.filter(({ _tag }) => _tag === "Ack")).toHaveLength(2));
    expect(values).toEqual([1]);
    rpc.close();
  });

  it("fails calls and streams when the socket drops, and times out a silent call", async () => {
    server.onRequest = () => {};
    const rpc = await open();
    await expect(rpc.call("slow", {}, 20)).rejects.toMatchObject({ code: "timeout" });
    const pending = Promise.allSettled([rpc.call("a", {}), rpc.stream("s", {}, () => {}).done]);
    await vi.waitFor(() => expect(server.rpcRequests).toHaveLength(3));
    server.dropSockets();
    expect(await pending).toMatchObject([{ reason: { code: "disconnected" } }, { reason: { code: "disconnected" } }]);
    await rpc.closed;
    await expect(rpc.call("a", {})).rejects.toMatchObject({ code: "disconnected" });
  });

  it("closes on a frame it cannot read", async () => {
    server.onRequest = ({ socket }) => socket.send("{oops");
    await expect((await open()).call("a", {})).rejects.toMatchObject({ code: "disconnected" });
  });
});

describe("T3Client", () => {
  it("shows the threads and follows updates", async () => {
    let update = () => {};
    server.onRequest = ({ chunk }) => {
      chunk(snapshotOf(thread()));
      update = () =>
        chunk({
          kind: "thread.updated",
          location: "active",
          thread: thread({ status: "running", activityRunStatus: "running" }),
        });
    };
    const target = await live();
    expect(target.getState().rows).toMatchObject([{ id: "t", status: "ready" }]);
    update();
    await until(target, ({ rows }) => rows[0]?.status === "working");
    expect(server.rpcRequests[0]?.payload).toEqual({ omitIdleSubagents: true, omitOlderSettled: true });
  });

  it("keeps the list and reconnects after the socket drops", async () => {
    const target = await live();
    const phases: string[] = [];
    target.subscribe(() => phases.push(target.getState().phase));
    server.dropSockets();
    await vi.waitFor(() => expect(phases).toContain("live"));
    expect(phases[0]).toBe("reconnecting");
    expect(target.getState().rows).toHaveLength(1);
  });

  it("does not send the token when a different server answers", async () => {
    const pairing = await pair({ origin: server.origin, code: "CODE" });
    server.environmentId = "env-2";
    server.httpRequests.length = 0;
    const target = connect(pairing);
    await until(target, ({ phase }) => phase === "stopped");
    expect(target.getState().error?.code).toBe("wrong-server");
    expect(server.httpRequests.every(({ authorization }) => !authorization)).toBe(true);
  });

  it("renews an old token before using it and saves the new one", async () => {
    const pairing = await pair({ origin: server.origin, code: "CODE" });
    const target = connect({ ...pairing, expiresAt: Date.now() });
    await until(target, ({ phase }) => phase === "live");
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ environmentId: "env-1", key: pairing.key });
    expect(saved[0]?.token).not.toBe(pairing.token);
  });

  it("asks to pair again after the access was revoked", async () => {
    const pairing = await pair({ origin: server.origin, code: "CODE" });
    server.revokeAll();
    const target = connect(pairing);
    await until(target, ({ phase }) => phase === "stopped");
    expect(target.getState().error?.code).toBe("unauthorized");
    expect(server.httpRequests.filter(({ path }) => path === "/oauth/token")).toHaveLength(2);
  });

  it("keeps trying while the server is away, and closes its socket when stopped", async () => {
    const pairing = await pair({ origin: server.origin, code: "CODE" });
    server.intercept = () => ({ status: 503 });
    const target = connect(pairing);
    await until(target, ({ phase, error }) => phase === "reconnecting" && error?.code === "unreachable");
    server.intercept = undefined;
    await until(target, ({ phase }) => phase === "live");
    target.stop();
    await vi.waitFor(() => expect(server.socketCount()).toBe(0));
  });
});

describe("behind a proxy with HTTPS", () => {
  const ticketCount = () => server.httpRequests.filter(({ path }) => path.includes("websocket-ticket")).length;

  /** Sends what goes to https://t3.test to the fake server, as a proxy would. */
  const startProxy = () => {
    const target = server.origin;
    const { fetch, WebSocket } = globalThis;
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => fetch(url.replace("https://t3.test", target), init));
    vi.stubGlobal(
      "WebSocket",
      class extends WebSocket {
        constructor(url: string) {
          super(url.replace("wss://t3.test", target.replace("http", "ws")));
        }
      },
    );
    server.origin = "https://t3.test";
  };

  it("connects when the proxy makes the server see http for sockets, and remembers it", async () => {
    startProxy();
    server.socketOrigin = "http://t3.test";
    const target = await live();
    expect(ticketCount()).toBe(2);
    server.dropSockets();
    await vi.waitFor(() => expect(ticketCount()).toBe(3));
    await until(target, ({ phase }) => phase === "live");
    expect(ticketCount()).toBe(3);
  });

  it("needs no second try when the server sees https", async () => {
    startProxy();
    await live();
    expect(ticketCount()).toBe(1);
  });

  it("says that sockets are refused instead of only loading", async () => {
    startProxy();
    server.socketOrigin = "https://other.test";
    const target = connect(await pair({ origin: server.origin, code: "CODE" }));
    await until(target, ({ error }) => error?.code === "socket-refused");
    expect(target.getState().phase).toBe("reconnecting");
  });
});

describe("respond", () => {
  const onDispatch = (dispatch: FakeServer["onRequest"], watch: FakeServer["onRequest"] = () => {}) => {
    server.onRequest = (request) => {
      if (request.tag === "orchestration.subscribeShell") request.chunk(snapshotOf(thread()));
      else if (request.tag === "orchestration.dispatchCommand") dispatch(request);
      else watch(request);
    };
  };

  it("reports success in steps: recorded by T3 Code, then continued by the agent", async () => {
    onDispatch(
      ({ succeed }) => succeed({ sequence: 7 }),
      ({ payload, chunk }) => {
        expect(payload).toEqual({ threadId: "t", afterSequence: 7 });
        chunk({ kind: "synchronized" }, { kind: "text-delta", sequence: 8 });
      },
    );
    const target = await live();
    const onRecorded = vi.fn();
    const approval = await target.loadApproval(REF);
    expect(await target.respond(approval, "accept", onRecorded)).toEqual({ kind: "continued" });
    expect(onRecorded).toHaveBeenCalledOnce();
    expect(answered()).toMatchObject([
      { payload: { type: "runtime-request.respond", threadId: "t", requestId: "r", decision: "accept" } },
    ]);
  });

  it("does not claim that the agent continued when it stays silent", async () => {
    onDispatch(({ succeed }) => succeed({ sequence: 7 }));
    const target = await live();
    expect(await target.respond(await target.loadApproval(REF), "decline", () => {})).toEqual({ kind: "recorded" });
  });

  it.each(["resolved", "expired", "cancelled"])("says so when the request is already %s", async (status) => {
    onDispatch(({ fail }) => {
      server.snapshot = detail(status, "decline");
      fail({ message: `Runtime request r is ${status}.` });
    });
    const target = await live();
    const onRecorded = vi.fn();
    const outcome = await target.respond(await target.loadApproval(REF), "accept", onRecorded);
    expect(outcome).toMatchObject({ kind: "closed", approval: { status } });
    expect(onRecorded).not.toHaveBeenCalled();
  });

  it("passes on a rejection while the request is still open", async () => {
    onDispatch(({ fail }) => fail({ message: "Try later." }));
    const target = await live();
    const answer = target.respond(await target.loadApproval(REF), "accept", () => {});
    await expect(answer).rejects.toMatchObject({ message: "Try later." });
  });

  it("does not guess or resend when the reply is lost", async () => {
    onDispatch(() => {
      server.snapshot = detail("resolved", "accept");
      server.dropSockets();
    });
    const target = await live();
    const outcome = await target.respond(await target.loadApproval(REF), "accept", () => {});
    expect(outcome).toMatchObject({ kind: "unknown", approval: { status: "resolved", decision: "accept" } });
    await until(target, ({ phase }) => phase === "live");
    expect(answered()).toHaveLength(1);
  });

  it("sends nothing twice, unoffered, without the right, or while disconnected", async () => {
    onDispatch(({ succeed }) => succeed({ sequence: 7 }));
    const target = await live();
    const approval = await target.loadApproval(REF);
    const first = target.respond(approval, "accept", () => {});
    await expect(target.respond(approval, "accept", () => {})).rejects.toMatchObject({ code: "invalid-input" });
    await first;
    await expect(target.respond(approval, "acceptAlways", () => {})).rejects.toMatchObject({ code: "invalid-input" });
    await expect(target.respond({ ...approval, blocked: "x" }, "accept", () => {})).rejects.toThrow();
    server.intercept = () => ({ status: 503 });
    server.dropSockets();
    await until(target, ({ phase }) => phase === "reconnecting");
    await expect(target.respond(approval, "accept", () => {})).rejects.toMatchObject({ code: "disconnected" });
    expect(answered()).toHaveLength(1);
  });

  it("only reads with a read-only pairing", async () => {
    server.scope = "orchestration:read";
    const target = await live();
    const answer = target.respond(await target.loadApproval(REF), "accept", () => {});
    await expect(answer).rejects.toMatchObject({ code: "missing-scope" });
    expect(answered()).toHaveLength(0);
  });
});

describe("questions", () => {
  const question = (status = "pending", fields: object = {}) => ({
    projection: {
      runtimeRequests: [{ id: "r", kind: "user_input", status, responseCapability: { type: "message" }, ...fields }],
      turnItems: [
        { type: "user_input_request", requestId: "r", questions: [{ id: "q", question: "Which?", options: [] }] },
      ],
    },
  });
  const onDispatch = (dispatch: FakeServer["onRequest"]) => {
    server.snapshot = question();
    server.onRequest = (request) => {
      if (request.tag === "orchestration.subscribeShell") request.chunk(snapshotOf(thread()));
      else dispatch(request);
    };
  };

  it("sends the answers once and leaves the source to T3 Code", async () => {
    onDispatch(({ succeed }) => succeed({ sequence: 7 }));
    const target = await live();
    const request = await target.loadQuestions(REF);
    expect(await target.answer(request, { q: "This" })).toEqual({ kind: "recorded" });
    const [sent] = answered();
    expect(sent?.payload).toMatchObject({
      type: "runtime-request.respond",
      threadId: "t",
      requestId: "r",
      answers: { q: "This" },
    });
    expect(sent?.payload).not.toHaveProperty("creationSource");
  });

  it("says so when somebody answered first", async () => {
    onDispatch(({ fail }) => {
      server.snapshot = question("resolved", { answers: { q: "Other" } });
      fail({ message: "Runtime request r is resolved." });
    });
    const target = await live();
    const outcome = await target.answer(await target.loadQuestions(REF), { q: "This" });
    expect(outcome).toMatchObject({ kind: "closed", request: { status: "resolved" } });
  });

  it.each([
    ["recorded", "resolved", { answers: { q: "This" } }],
    ["unknown", "resolved", { answers: { q: "Other" } }],
    ["unknown", "pending", {}],
  ])("reports %s after a lost reply when the question is %s", async (kind, status, fields) => {
    onDispatch(() => {
      server.snapshot = question(status, fields);
      server.dropSockets();
    });
    const target = await live();
    expect(await target.answer(await target.loadQuestions(REF), { q: "This" })).toMatchObject({ kind });
    await until(target, ({ phase }) => phase === "live");
    expect(answered()).toHaveLength(1);
  });

  it("dismisses only what the agent does not wait for", async () => {
    onDispatch(({ succeed }) => succeed({ sequence: 7 }));
    const target = await live();
    const request = await target.loadQuestions(REF);
    expect(await target.dismiss(request)).toEqual({ kind: "recorded" });
    expect(answered()).toMatchObject([{ payload: { type: "thread.user-input.dismiss", requestId: "r" } }]);
    await expect(target.dismiss({ ...request, canDismiss: false })).rejects.toThrow();
    expect(answered()).toHaveLength(1);
  });
});

describe("send", () => {
  const reply = prepareReply("t", "Hello");
  const onDispatch = (dispatch: FakeServer["onRequest"]) => {
    server.onRequest = (request) => {
      if (request.tag === "orchestration.subscribeShell") request.chunk(snapshotOf(thread()));
      else dispatch(request);
    };
  };

  it.each([
    ["auto", { deliveryIntent: "auto", dispatchMode: { type: "start_immediately" } }],
    ["queue", { dispatchMode: { type: "queue_after_active" } }],
  ] as const)("sends a message in %s mode with all fields T3 Code requires", async (mode, fields) => {
    onDispatch(({ succeed }) => succeed({ sequence: 7 }));
    const target = await live();
    expect(await target.send(reply, mode)).toBe("accepted");
    expect(answered().map(({ payload }) => payload)).toEqual([
      {
        type: "message.dispatch",
        threadId: "t",
        text: "Hello",
        messageId: reply.messageId,
        commandId: reply.commandId,
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        ...fields,
      },
    ]);
  });

  it.each([
    ["accepted", [{ id: reply.messageId, role: "user", text: "Hello" }]],
    ["unknown", []],
  ])("looks for the message after a lost reply: %s", async (result, messages) => {
    onDispatch(() => {
      server.snapshot = { projection: { messages } };
      server.dropSockets();
    });
    const target = await live();
    expect(await target.send(reply, "auto")).toBe(result);
    await until(target, ({ phase }) => phase === "live");
    expect(answered()).toHaveLength(1);
  });

  it("passes on a refusal, and sends nothing empty, read-only or while disconnected", async () => {
    onDispatch(({ fail }) => fail({ message: "Thread t is deleted." }));
    const target = await live();
    await expect(target.send(reply, "auto")).rejects.toMatchObject({ message: "Thread t is deleted." });
    await expect(target.send({ ...reply, text: " " }, "auto")).rejects.toMatchObject({ code: "invalid-input" });
    server.intercept = () => ({ status: 503 });
    server.dropSockets();
    await until(target, ({ phase }) => phase === "reconnecting");
    await expect(target.send(reply, "auto")).rejects.toMatchObject({ code: "disconnected" });
    expect(answered()).toHaveLength(1);
  });

  it("keeps the IDs for the same text only", () => {
    expect(prepareReply("t", "Hello", reply)).toBe(reply);
    expect(prepareReply("t", "Hello!", reply).commandId).not.toBe(reply.commandId);
    expect(prepareReply("t2", "Hello", reply).messageId).not.toBe(reply.messageId);
  });
});

describe("launch", () => {
  const model = { slug: "m", name: "M", capabilities: { optionDescriptors: [] } };
  const provider = { instanceId: "a", enabled: true, installed: true, models: [model] };
  const start = async (onLaunch: (request: Parameters<FakeServer["onRequest"]>[0]) => void) => {
    server.onRequest = (request) => {
      if (request.tag === "orchestration.subscribeShell") {
        const projects = [
          { id: "old", title: "Old", archivedAt: "2026-01-01T00:00:00.000Z" },
          { id: "p", title: "P" },
        ];
        request.chunk({ kind: "snapshot", snapshot: { threads: [], projects } });
      } else if (request.tag === "server.getConfig") request.succeed({ providers: [provider] });
      else if (request.tag === "orchestration.launchThread") onLaunch(request);
    };
    const target = connect(await pair({ origin: server.origin, code: "CODE" }));
    await until(target, ({ phase }) => phase === "live");
    const { projects } = target.getState();
    expect(projects.map(({ id }) => id)).toEqual(["p"]);
    const [project] = projects;
    const setup = project && resolveLaunch(await target.loadLaunchOptions(), project, {});
    if (!setup) throw new Error("Nothing to launch.");
    return { target, launch: prepareLaunch("p", "Hello", setup) };
  };

  it("starts a thread with the server's options", async () => {
    const { target, launch } = await start(({ succeed }) => succeed({ threadId: "new" }));
    expect(await target.launch(launch)).toBe("accepted");
    const { payload } = server.rpcRequests.find(({ tag }) => tag === "orchestration.launchThread") ?? {};
    expect(payload).toMatchObject({ projectId: "p", threadId: launch.threadId, modelSelection: { model: "m" } });
  });

  it("passes on a refusal", async () => {
    const { target, launch } = await start(({ fail }) => fail({ message: "No such project." }));
    await expect(target.launch(launch)).rejects.toMatchObject({ code: "rejected", message: "No such project." });
  });

  it("looks for the thread after a lost reply", async () => {
    const lost = await start(({ socket }) => socket.terminate());
    server.snapshot = { projection: { messages: [] } };
    expect(await lost.target.launch(lost.launch)).toBe("unknown");
    await until(lost.target, ({ phase }) => phase === "live");
    server.snapshot = { projection: { messages: [{ id: lost.launch.messageId, role: "user", text: "Hello" }] } };
    expect(await lost.target.launch(lost.launch)).toBe("accepted");
  });
});

describe("running threads", () => {
  const settings: ThreadSettings = {
    selection: { instanceId: "a", model: "m", options: { effort: "low" } },
    runtimeMode: "full-access",
    interactionMode: "default",
  };
  const start = async (fails?: string) => {
    server.onRequest = ({ tag, payload, chunk, succeed, fail }) => {
      if (tag === "orchestration.subscribeShell") chunk(snapshotOf(thread()));
      else if ((payload as { type?: string }).type === fails) fail({ message: "Busy." });
      else succeed({ sequence: 1 });
    };
    return live();
  };

  it("changes only what differs", async () => {
    const target = await start();
    const selection = { ...settings.selection, options: { effort: "high" } };
    await target.changeSettings("t", settings, settings);
    expect(answered()).toHaveLength(0);
    await target.changeSettings("t", settings, { ...settings, selection, interactionMode: "plan" });
    expect(answered().map(({ payload }) => payload)).toMatchObject([
      {
        type: "thread.model-selection.set",
        threadId: "t",
        modelSelection: { instanceId: "a", model: "m", options: [{ id: "effort", value: "high" }] },
      },
      { type: "thread.interaction-mode.set", interactionMode: "plan" },
    ]);
  });

  it("ends at the first refusal", async () => {
    const target = await start("thread.runtime-mode.set");
    const next: ThreadSettings = { ...settings, runtimeMode: "approval-required", interactionMode: "plan" };
    await expect(target.changeSettings("t", settings, next)).rejects.toMatchObject({ message: "Busy." });
    expect(answered()).toHaveLength(1);
  });

  it("stops a thread", async () => {
    const target = await start();
    await target.stopThread("t");
    expect(answered().map(({ payload }) => payload)).toMatchObject([{ type: "thread.stop", threadId: "t" }]);
  });
});

describe("pull requests", () => {
  const ref = { projectId: "p", repository: "o/r", number: 7 };
  const actions = ["merge", "close"];
  const value = {
    number: 7,
    title: "Title",
    state: "open",
    mergeability: "mergeable",
    headSha: "abc",
    capabilities: { actions, mergeMethods: ["squash"], comment: true, stacks: true, stackActions: true },
    viewerPermissions: { actions, comment: true },
    mergeCapabilities: { squash: true },
  };
  const start = async (answers: Record<string, (request: Parameters<FakeServer["onRequest"]>[0]) => void> = {}) => {
    server.onRequest = (request) => {
      const answer = answers[request.tag];
      if (request.tag === "orchestration.subscribeShell") request.chunk(snapshotOf(thread()));
      else if (answer) answer(request);
      else request.succeed(request.tag === "pullRequests.detail" ? value : null);
    };
    return live();
  };
  const sent = () => server.rpcRequests.filter(({ tag }) => tag !== "orchestration.subscribeShell");

  it("asks the host again only when told to", async () => {
    const target = await start();
    expect(await target.loadPullRequest(ref)).toMatchObject({ stack: "none", offers: { merge: ["squash"] } });
    expect(sent().map(({ tag }) => tag)).toEqual(["pullRequests.detail", "pullRequests.stack"]);
    await target.loadPullRequest(ref, true);
    expect(sent()[2]).toEqual({ tag: "pullRequests.invalidate", payload: { reference: ref } });
  });

  it("offers no merge in a stack, or if T3 cannot tell", async () => {
    const answers = [{ id: "s" }, undefined];
    const target = await start({
      "pullRequests.stack": ({ succeed, fail }) => {
        const stack = answers.shift();
        return stack ? succeed(stack) : fail({ detail: "No." });
      },
    });
    expect(await target.loadPullRequest(ref)).toMatchObject({ stack: "member", offers: { merge: [] } });
    expect(await target.loadPullRequest(ref)).toMatchObject({ stack: "unknown", offers: { merge: [] } });
  });

  it("merges only the commit that was shown, and passes on the reason of a refusal", async () => {
    const target = await start({
      "pullRequests.runAction": ({ fail }) =>
        fail({ _tag: "PullRequestOperationError", operation: "runAction", detail: "The head is now def." }),
    });
    const shown = await target.loadPullRequest(ref);
    await expect(target.changePullRequest(shown, { action: "merge", mergeMethod: "squash" })).rejects.toMatchObject({
      code: "rejected",
      message: "The head is now def.",
    });
    expect(sent().at(-1)?.payload).toEqual({ ...ref, action: "merge", mergeMethod: "squash", expectedHeadSha: "abc" });
    const unknownHead = { ...shown, headSha: undefined } as unknown as typeof shown;
    await expect(
      target.changePullRequest(unknownHead, { action: "merge", mergeMethod: "squash" }),
    ).rejects.toMatchObject({ code: "invalid-input" });
  });

  it("comments, reviews and closes", async () => {
    const target = await start();
    const shown = await target.loadPullRequest(ref);
    await target.commentOnPullRequest(shown, "Hello");
    expect(sent().at(-1)).toEqual({ tag: "pullRequests.comment", payload: { ...ref, body: "Hello" } });
    await target.reviewPullRequest(shown, "approve", "");
    expect(sent().at(-1)).toEqual({
      tag: "pullRequests.submitReview",
      payload: { ...ref, verdict: "approve", body: "", comments: [], expectedHeadSha: "abc" },
    });
    await target.changePullRequest(shown, { action: "close" });
    expect(sent().at(-1)?.payload).toEqual({ ...ref, action: "close" });
    const count = sent().length;
    await expect(target.commentOnPullRequest(shown, " ")).rejects.toMatchObject({ code: "invalid-input" });
    await expect(target.reviewPullRequest(shown, "request-changes", "")).rejects.toMatchObject({
      code: "invalid-input",
    });
    expect(sent()).toHaveLength(count);
  });

  it("does not repeat a change whose reply was lost", async () => {
    const target = await start({ "pullRequests.comment": () => server.dropSockets() });
    const shown = await target.loadPullRequest(ref);
    expect(await target.commentOnPullRequest(shown, "Hello")).toBe("unknown");
    await until(target, ({ phase }) => phase === "live");
    expect(sent().filter(({ tag }) => tag === "pullRequests.comment")).toHaveLength(1);
  });

  it("only reads with a pairing from before", async () => {
    server.scope = "orchestration:read orchestration:operate";
    const target = await start();
    expect(target.canChangePullRequests).toBe(false);
    const shown = await target.loadPullRequest(ref);
    await expect(target.changePullRequest(shown, { action: "close" })).rejects.toMatchObject({ code: "missing-scope" });
    expect(sent().some(({ tag }) => tag === "pullRequests.runAction")).toBe(false);
  });
});

describe("settled threads", () => {
  const settled = (id: string) => thread({ id, settledOverride: "settled", settledAt: "2026-01-01T00:00:00.000Z" });

  it("loads those the server left out", async () => {
    server.onRequest = ({ tag, chunk, succeed }) => {
      if (tag === "orchestration.getOlderSettledThreads") return succeed({ threads: [settled("old")] });
      const olderSettled = { before: "2026-01-02T00:00:00.000Z", counts: [{ projectId: "p", count: 1 }] };
      chunk({ kind: "snapshot", snapshot: { threads: [thread()], projects: [], olderSettled } });
    };
    const target = await live();
    expect(target.getState().hasOlderSettled).toBe(true);
    await target.loadOlderSettled();
    expect(server.rpcRequests.at(-1)?.payload).toEqual({
      before: { settledAt: "2026-01-02T00:00:00.000Z" },
      limit: 25,
    });
    expect(target.getState()).toMatchObject({ hasOlderSettled: false, rows: [{ id: "t" }, { id: "old" }] });
  });

  it("settles and unsettles", async () => {
    server.onRequest = ({ tag, chunk, succeed }) =>
      tag === "orchestration.dispatchCommand" ? succeed({ sequence: 1 }) : chunk(snapshotOf(thread()));
    const target = await live();
    await target.setSettled("t", true);
    await target.setSettled("t", false);
    expect(answered().map(({ payload }) => payload)).toMatchObject([
      { type: "thread.settle", threadId: "t" },
      { type: "thread.unsettle", threadId: "t", reason: "user" },
    ]);
  });

  it("changes nothing with a read-only pairing", async () => {
    server.scope = "orchestration:read";
    const target = await live();
    await expect(target.setSettled("t", true)).rejects.toMatchObject({ code: "missing-scope" });
    expect(answered()).toHaveLength(0);
  });
});

describe("follow", () => {
  it("loads older history from T3 Code's cursor", async () => {
    const target = await live();
    server.snapshot = { items: [], nextCursor: "next" };
    expect(await target.loadOlder("t", "a/b=")).toMatchObject({ olderCursor: "next" });
    expect(server.httpRequests.at(-1)?.path).toBe("/api/orchestration/threads/t/history?cursor=a%2Fb%3D");
  });

  const snapshot = (text: string, snapshotSequence: number) => ({
    snapshotSequence,
    projection: { messages: [{ id: "m", role: "assistant", text, streaming: true }] },
  });
  const delta = (offset: number, chunk: string, sequence: number) => ({
    kind: "text-delta",
    target: "message",
    id: "m",
    offset,
    chunk,
    sequence,
  });

  it("follows the text, and reads the thread again after a gap or a lost connection", async () => {
    server.snapshot = snapshot("Hel", 5);
    let push: (...values: unknown[]) => void = () => {};
    const watched = () => server.rpcRequests.filter(({ tag }) => tag === "orchestration.subscribeThread");
    server.onRequest = ({ tag, chunk }) => {
      if (tag === "orchestration.subscribeShell") chunk(snapshotOf(thread()));
      else push = chunk;
    };
    const target = await live();
    let text: string | undefined;
    const stop = target.follow("t", ({ messages }) => (text = messages.get("m")?.text), vi.fn());
    await vi.waitFor(() => expect(watched()).toHaveLength(1));
    expect(watched()[0]?.payload).toMatchObject({ threadId: "t", afterSequence: 5, acceptTextDeltas: true });
    push(delta(3, "lo", 6));
    await vi.waitFor(() => expect(text).toBe("Hello"));

    server.snapshot = snapshot("Hello wor", 8);
    push(delta(8, "r", 8));
    await vi.waitFor(() => expect(watched()).toHaveLength(2));
    push(delta(9, "ld", 9));
    await vi.waitFor(() => expect(text).toBe("Hello world"));

    server.snapshot = snapshot("Hello world!", 10);
    server.dropSockets();
    await vi.waitFor(() => expect(text).toBe("Hello world!"));
    await vi.waitFor(() => expect(watched()).toHaveLength(3));

    stop();
    await vi.waitFor(() => expect(server.frames.at(-1)?._tag).toBe("Interrupt"));
    push(delta(12, "?", 11));
    await vi.waitFor(() => expect(server.frames.at(-1)?._tag).toBe("Ack"));
    expect(text).toBe("Hello world!");
  });
});

describe("outcomeOf", () => {
  const event = (type: string, payload: object, sequence = 8) => ({
    kind: "event",
    sequence,
    event: { type, payload },
  });
  const failure = {
    id: "turn-item:runtime-request-delivery-failure:r",
    type: "error",
    failure: { message: "Not delivered." },
  };

  it.each([
    [event("turn-item.updated", { type: "command_execution" }), { kind: "continued" }],
    [event("message.updated", { role: "assistant" }), { kind: "continued" }],
    [event("run.updated", { status: "failed" }), { kind: "run-ended", status: "failed" }],
    [event("turn-item.updated", failure), { kind: "undelivered", message: "Not delivered." }],
    [
      { kind: "snapshot", projection: { turnItems: [failure] } },
      { kind: "undelivered", message: "Not delivered." },
    ],
    [event("turn-item.updated", { type: "approval_request" }), undefined],
    [event("message.updated", { role: "user" }), undefined],
    [event("run.updated", { status: "running" }), undefined],
    [event("turn-item.updated", { type: "command_execution" }, 7), undefined],
    [event("new.event", {}), undefined],
    [{ kind: "synchronized" }, undefined],
    [null, undefined],
  ])("reads %j", (item, outcome) => {
    expect(outcomeOf(item, "r", 7)).toEqual(outcome);
  });
});

describe("replyModes", () => {
  const request = { threadId: "t", threadTitle: "T", requestId: "r" };
  const row = { approval: undefined, question: undefined, isRunning: true };

  it("puts the way from the settings first while the agent works", () => {
    expect(replyModes(row, "steer")).toEqual(["auto", "queue"]);
    expect(replyModes(row, "queue")).toEqual(["queue", "auto"]);
    expect(replyModes({ ...row, isRunning: false }, "queue")).toEqual(["auto"]);
  });

  it("only waits while a request is open", () => {
    for (const behavior of ["steer", "queue"] as const) {
      expect(replyModes({ ...row, approval: request }, behavior)).toEqual(["queue"]);
      expect(replyModes({ ...row, question: request, isRunning: false }, behavior)).toEqual(["queue"]);
    }
  });
});
