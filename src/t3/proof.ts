import { createHash, createPrivateKey, generateKeyPairSync, randomUUID, sign } from "node:crypto";

export interface ProofKey {
  readonly kty: "EC";
  readonly crv: "P-256";
  readonly x: string;
  readonly y: string;
  readonly d: string;
}

export function createProofKey(): ProofKey {
  const { x, y, d } = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });
  if (!x || !y || !d) throw new Error("Could not create a key.");
  return { kty: "EC", crv: "P-256", x, y, d };
}

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** A DPoP proof (RFC 9449): shows that the sender holds the key its token is bound to. */
export function createProof(key: ProofKey, method: string, url: string, token?: string, now = Date.now()): string {
  const target = new URL(url);
  target.search = "";
  target.hash = "";
  const { kty, crv, x, y } = key;
  const unsigned = [
    encode({ typ: "dpop+jwt", alg: "ES256", jwk: { kty, crv, x, y } }),
    encode({
      htm: method,
      htu: target.toString(),
      jti: randomUUID(),
      iat: Math.floor(now / 1000),
      ...(token ? { ath: createHash("sha256").update(token).digest("base64url") } : {}),
    }),
  ].join(".");
  const privateKey = createPrivateKey({ key: { ...key }, format: "jwk" });
  const signature = sign("sha256", Buffer.from(unsigned), { key: privateKey, dsaEncoding: "ieee-p1363" });
  return `${unsigned}.${signature.toString("base64url")}`;
}
