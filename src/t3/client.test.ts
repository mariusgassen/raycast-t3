import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { outcomeOf, T3Client, type ClientState } from "./client";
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
    expect(form?.get("scope")).toBe("orchestration:read orchestration:operate");
    expect(form?.get("client_label")).toBe("Raycast (unofficial)");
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
  const rights = '--scope orchestration:read --scope orchestration:operate --label "Raycast (unofficial)"';

  it("puts a known address into the link", () => {
    expect(pairCommand("t3.example.com")).toBe(
      `t3 auth pairing create --base-url "https://t3.example.com" --ttl 5m ${rights}`,
    );
  });

  it.each(["", "http://t3.example.com", "$(id).example.com", 'a";id;"'])("ignores %j", (address) => {
    expect(pairCommand(address)).toBe(`t3 pair ${rights}`);
  });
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
