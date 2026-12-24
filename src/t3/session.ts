import { normalizeOrigin, transportOf, type PairingTarget } from "./address";
import { T3Error } from "./errors";
import { asNumber, asRecord, asString, type JsonRecord } from "./json";
import { createProof, createProofKey, type ProofKey } from "./proof";

const PROTOCOL_VERSION = 2;
const READ_SCOPE = "orchestration:read";
const OPERATE_SCOPE = "orchestration:operate";
/** Covers everything T3 may change in repositories. T3 has no smaller scope for pull requests. */
const SOURCE_CONTROL_SCOPE = "source-control:write";
const SCOPES = [READ_SCOPE, OPERATE_SCOPE, SOURCE_CONTROL_SCOPE];
const REQUEST_TIMEOUT_MS = 15_000;
const RENEW_BEFORE_MS = 10 * 60_000;

const BOOTSTRAP_TOKEN = "urn:t3:params:oauth:token-type:environment-bootstrap";
const ACCESS_TOKEN = "urn:ietf:params:oauth:token-type:access_token";

export const CLIENT_LABEL = "T3 Threads (Raycast)";

/**
 * The command that creates a pairing link for the server at `address`, or nothing while that is no
 * usable address. It names the address, because `t3 pair` only knows the server's own network.
 */
export function pairCommand(address: string): string | undefined {
  try {
    const origin = normalizeOrigin(address);
    // Whatever a shell could interpret stays out.
    if (!/^[\w.:/[\]-]+$/.test(origin)) return undefined;
    return `t3 auth pairing create --base-url "${origin}" --ttl 5m ${SCOPES.map((scope) => `--scope ${scope}`).join(" ")} --label "${CLIENT_LABEL}"`;
  } catch {
    return undefined;
  }
}

/** Access to one server. Token and key together are a secret that can act as the user there. */
export interface Pairing {
  readonly environmentId: string;
  readonly serverName: string;
  readonly origin: string;
  readonly key: ProofKey;
  readonly token: string;
  readonly expiresAt: number;
  readonly scopes: readonly string[];
}

export interface ServerInfo {
  readonly environmentId: string;
  readonly name: string;
  readonly version: string;
  readonly capabilities: JsonRecord;
}

export const canOperate = (pairing: Pairing) => pairing.scopes.includes(OPERATE_SCOPE);
export const canChangeRepositories = (pairing: Pairing) => pairing.scopes.includes(SOURCE_CONTROL_SCOPE);

export function decodePairing(value: unknown): Pairing | undefined {
  const record = asRecord(value);
  const key = asRecord(record?.key);
  const [environmentId, serverName, origin, token] = [
    asString(record?.environmentId),
    asString(record?.serverName),
    asString(record?.origin),
    asString(record?.token),
  ];
  const [x, y, d, expiresAt] = [asString(key?.x), asString(key?.y), asString(key?.d), asNumber(record?.expiresAt)];
  if (!environmentId || !serverName || !origin || !token || !x || !y || !d || expiresAt === undefined) return undefined;
  const scopes = Array.isArray(record?.scopes) ? record.scopes.filter((scope) => typeof scope === "string") : [];
  return {
    environmentId,
    serverName,
    origin,
    key: { kty: "EC", crv: "P-256", x, y, d },
    token,
    expiresAt,
    scopes,
  };
}

interface HttpAnswer {
  readonly status: number;
  readonly body: JsonRecord | undefined;
}

async function request(origin: string, path: string, init: RequestInit = {}): Promise<HttpAnswer> {
  transportOf(origin);
  const { host } = new URL(origin);
  let response: Response;
  try {
    response = await fetch(origin + path, {
      ...init,
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new T3Error("unreachable", `Could not reach ${host}. Check the address and that T3 Code is running there.`);
  }
  if (response.status >= 300 && response.status < 400) {
    throw new T3Error("not-t3-code", `${host} redirects elsewhere. Use the server's own address.`);
  }
  // Proxies and tunnels use 502 and up, including numbers of their own, when the server behind them is gone.
  if (response.status >= 502) {
    throw new T3Error("unreachable", `${host} answers, but T3 Code behind it does not.`);
  }
  const body: unknown = await response.json().catch(() => undefined);
  return { status: response.status, body: asRecord(body) };
}

export async function describeServer(origin: string): Promise<ServerInfo> {
  const { status, body } = await request(origin, "/.well-known/t3/environment");
  const environmentId = asString(body?.environmentId);
  if (status !== 200 || !environmentId) {
    throw new T3Error("not-t3-code", `${new URL(origin).host} is not a T3 Code server.`);
  }
  const version = asString(body?.serverVersion) ?? "unknown";
  const protocol = asNumber(body?.orchestrationProtocolVersion);
  if (protocol !== PROTOCOL_VERSION) {
    throw new T3Error(
      "unsupported-protocol",
      `T3 Code ${version} uses protocol ${protocol ?? "unknown"}, but this extension supports protocol ${PROTOCOL_VERSION}.`,
    );
  }
  return {
    environmentId,
    name: asString(body?.label) ?? new URL(origin).host,
    version,
    capabilities: asRecord(body?.capabilities) ?? {},
  };
}

function failure({ status, body }: HttpAnswer, refused: T3Error): T3Error {
  if (body?.dpopFailureReason === "time_window") {
    return new T3Error(
      "clock-skew",
      "This Mac's clock and the server's differ by more than 5 minutes. Correct the time.",
    );
  }
  if (status === 401 || status === 400) return refused;
  if (status === 403) return new T3Error("missing-scope", "This connection is not allowed to do that.");
  return new T3Error("invalid-response", `T3 Code answered with an error (${status}).`);
}

const PAIR_AGAIN = new T3Error("unauthorized", "T3 Code no longer accepts this connection. Pair again.");

async function exchange(origin: string, key: ProofKey, subject: Record<string, string>, refused: T3Error) {
  const answer = await request(origin, "/oauth/token", {
    method: "POST",
    headers: { dpop: createProof(key, "POST", `${origin}/oauth/token`) },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      requested_token_type: ACCESS_TOKEN,
      ...subject,
    }),
  });
  if (answer.status !== 200) throw failure(answer, refused);
  const token = asString(answer.body?.access_token);
  const lifetime = asNumber(answer.body?.expires_in);
  if (!token || lifetime === undefined || answer.body?.token_type !== "DPoP") {
    throw new T3Error("invalid-response", "T3 Code sent an unexpected answer while connecting.");
  }
  return {
    token,
    expiresAt: Date.now() + lifetime * 1000,
    scopes: asString(answer.body.scope)?.split(" ") ?? [],
  };
}

/** Spends a one-time pairing code on a session bound to a new key. */
export async function pair({ origin, code }: PairingTarget): Promise<Pairing> {
  const server = await describeServer(origin);
  const key = createProofKey();
  const session = await exchange(
    origin,
    key,
    {
      subject_token: code,
      subject_token_type: BOOTSTRAP_TOKEN,
      scope: SCOPES.join(" "),
      client_label: CLIENT_LABEL,
      client_device_type: "desktop",
      client_os: "macOS",
    },
    new T3Error("code-rejected", "The code is wrong, used or expired. Codes work once. Create a new one."),
  );
  if (!session.scopes.includes(READ_SCOPE)) {
    throw new T3Error("missing-scope", "This code does not allow reading threads. Create a new one.");
  }
  return { environmentId: server.environmentId, serverName: server.name, origin, key, ...session };
}

export const needsRenewal = (pairing: Pairing, now = Date.now()) => pairing.expiresAt - now < RENEW_BEFORE_MS;

/** An expired token still renews until the session has been idle for 30 days. */
export async function renew(pairing: Pairing): Promise<Pairing> {
  const session = await exchange(
    pairing.origin,
    pairing.key,
    { subject_token: pairing.token, subject_token_type: ACCESS_TOKEN },
    PAIR_AGAIN,
  );
  return { ...pairing, ...session };
}

export async function authorizedRequest(pairing: Pairing, method: "GET" | "POST", path: string): Promise<JsonRecord> {
  const answer = await request(pairing.origin, path, {
    method,
    headers: {
      authorization: `DPoP ${pairing.token}`,
      dpop: createProof(pairing.key, method, pairing.origin + path, pairing.token),
      "x-t3-orchestration-protocol": String(PROTOCOL_VERSION),
    },
  });
  if (answer.status !== 200) throw failure(answer, PAIR_AGAIN);
  if (!answer.body) throw new T3Error("invalid-response", "T3 Code sent an answer this extension cannot read.");
  return answer.body;
}

/**
 * The socket address holds a one-use ticket and proof. Never log it.
 *
 * `signAsHttp` is for servers behind a proxy that marks sockets as `wss`, as Traefik does. T3 Code
 * recognizes only `https` there and compares the proof with an `http` address. The socket itself
 * stays encrypted.
 */
export async function createSocketUrl(pairing: Pairing, signAsHttp = false): Promise<string> {
  const ticket = asString((await authorizedRequest(pairing, "POST", "/api/auth/websocket-ticket/rpc")).ticket);
  if (!ticket) throw new T3Error("invalid-response", "T3 Code sent an unexpected answer while connecting.");
  const url = new URL("/ws", pairing.origin);
  const proof = createProof(
    pairing.key,
    "GET",
    signAsHttp ? url.toString().replace(/^https:/, "http:") : url.toString(),
    ticket,
  );
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("orchestrationProtocol", String(PROTOCOL_VERSION));
  url.searchParams.set("wsTicket", ticket);
  url.searchParams.set("dpop", proof);
  return url.toString();
}
