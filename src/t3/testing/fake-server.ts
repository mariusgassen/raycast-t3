import { createHash, createPublicKey, randomUUID, verify } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import type { JsonRecord } from "../json";

interface RpcRequest {
  readonly id: string;
  readonly tag: string;
  readonly payload: JsonRecord;
  readonly chunk: (...values: unknown[]) => void;
  readonly succeed: (value?: unknown) => void;
  readonly fail: (error: unknown) => void;
  readonly socket: WebSocket;
}

/** Checks a proof as a T3 Code server does, including that each one is used once. */
function checkProof(proof: unknown, method: string, url: string, usedIds: Set<string>, token?: string): boolean {
  const [header = "", payload = "", signature = ""] = String(proof).split(".");
  const read = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString());
  const { jwk } = read(header);
  const { htm, htu, jti, ath } = read(payload);
  const key = createPublicKey({ key: jwk, format: "jwk" });
  const hash = token && createHash("sha256").update(token).digest("base64url");
  const isValid = verify(
    "sha256",
    Buffer.from(`${header}.${payload}`),
    { key, dsaEncoding: "ieee-p1363" },
    Buffer.from(signature, "base64url"),
  );
  if (!isValid || jwk.d || htm !== method || htu !== url || ath !== hash || usedIds.has(jti)) return false;
  usedIds.add(jti);
  return true;
}

/** A small T3 Code server: pairing, renewal, tickets, thread snapshots and RPC. */
export async function startFakeServer() {
  const usedIds = new Set<string>();
  const codes = new Set(["CODE"]);
  const tokens = new Set<string>();
  const tickets = new Set<string>();
  const sockets = new Set<WebSocket>();
  const fake = {
    origin: "",
    /** Where the server believes its socket is, if a proxy tells it something else. */
    socketOrigin: undefined as string | undefined,
    environmentId: "env-1",
    protocol: 2 as unknown,
    lifetime: 3600,
    scope: "orchestration:read orchestration:operate source-control:write",
    /** Overrides an HTTP answer. */
    intercept: undefined as
      undefined | ((path: string) => { status: number; body?: unknown; location?: string } | undefined),
    snapshot: {} as unknown,
    onRequest: (() => {}) as (request: RpcRequest) => void,
    httpRequests: [] as { path: string; authorization?: string; form?: URLSearchParams }[],
    rpcRequests: [] as { tag: string; payload: JsonRecord }[],
    frames: [] as JsonRecord[],
    revokeAll: () => tokens.clear(),
    dropSockets: () => sockets.forEach((socket) => socket.terminate()),
    socketCount: () => sockets.size,
    stop: async () => {
      sockets.forEach((socket) => socket.terminate());
      wss.close();
      http.closeAllConnections();
      http.close();
    },
  };

  async function answer(request: IncomingMessage): Promise<{ status: number; body?: unknown; location?: string }> {
    const path = request.url ?? "";
    const form = new URLSearchParams(Buffer.concat(await request.toArray()).toString());
    const { authorization, dpop } = request.headers;
    fake.httpRequests.push({ path, authorization, form });
    const override = fake.intercept?.(path);
    if (override) return override;
    if (path === "/.well-known/t3/environment") {
      const capabilities = { shellThreadFamilies: true, shellOlderSettled: true, threadStop: true };
      return {
        status: 200,
        body: {
          environmentId: fake.environmentId,
          label: "Fake",
          serverVersion: "0.1.17",
          orchestrationProtocolVersion: fake.protocol,
          capabilities,
          somethingNew: 1,
        },
      };
    }
    const refused = { status: 401, body: { _tag: "EnvironmentAuthInvalidError" } };
    if (path === "/oauth/token") {
      if (!checkProof(dpop, "POST", `${fake.origin}/oauth/token`, usedIds)) return refused;
      const subject = form.get("subject_token") ?? "";
      const known = form.get("subject_token_type")?.endsWith("environment-bootstrap") ? codes : tokens;
      if (!known.delete(subject)) return refused;
      const token = randomUUID();
      tokens.add(token);
      return {
        status: 200,
        body: { access_token: token, token_type: "DPoP", expires_in: fake.lifetime, scope: fake.scope },
      };
    }
    const token = authorization?.replace(/^DPoP /, "") ?? "";
    if (!tokens.has(token) || !checkProof(dpop, request.method ?? "", fake.origin + path.split("?")[0], usedIds, token))
      return refused;
    if (path === "/api/auth/websocket-ticket/rpc") {
      const ticket = randomUUID();
      tickets.add(ticket);
      return { status: 200, body: { ticket } };
    }
    return { status: 200, body: fake.snapshot };
  }

  const http = createServer(async (request, response) => {
    const { status, body, location } = await answer(request);
    response.writeHead(status, { "content-type": "application/json", ...(location && { location }) });
    response.end(JSON.stringify(body ?? {}));
  });
  const wss = new WebSocketServer({
    server: http,
    verifyClient: ({ req }: { req: IncomingMessage }) => {
      const { searchParams } = new URL(req.url ?? "", fake.origin);
      const ticket = searchParams.get("wsTicket") ?? "";
      return (
        searchParams.get("orchestrationProtocol") === "2" &&
        tickets.delete(ticket) &&
        checkProof(searchParams.get("dpop"), "GET", `${fake.socketOrigin ?? fake.origin}/ws`, usedIds, ticket)
      );
    },
  });
  wss.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    const send = (message: unknown) => socket.send(JSON.stringify(message));
    socket.on("message", (data) => {
      const frame = JSON.parse(String(data));
      fake.frames.push(frame);
      if (frame._tag === "Ping") send({ _tag: "Pong" });
      if (frame._tag !== "Request") return;
      const requestId = frame.id;
      fake.rpcRequests.push({ tag: frame.tag, payload: frame.payload });
      fake.onRequest({
        ...frame,
        socket,
        chunk: (...values) => send([{ _tag: "Chunk", requestId, values }]),
        succeed: (value) => send({ _tag: "Exit", requestId, exit: { _tag: "Success", value } }),
        fail: (error) => send({ _tag: "Exit", requestId, exit: { _tag: "Failure", cause: [{ _tag: "Fail", error }] } }),
      });
    });
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  fake.origin = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  return fake;
}

export type FakeServer = Awaited<ReturnType<typeof startFakeServer>>;
