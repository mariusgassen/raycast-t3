import { isIPv4, isIPv6 } from "node:net";
import { T3Error } from "./errors";

export interface PairingTarget {
  /** Scheme, host and port only. */
  readonly origin: string;
  readonly code: string;
}

const HOSTED_APP_HOST = "app.t3.codes";

const isLoopback = (host: string) =>
  host === "localhost" || host.endsWith(".localhost") || host === "::1" || (isIPv4(host) && host.startsWith("127."));

function isPrivateAddress(host: string): boolean {
  if (isIPv4(host)) {
    const [a = 0, b = 0] = host.split(".").map(Number);
    return (
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (isIPv6(host)) return /^(f[cd]|fe[89ab])/i.test(host);
  return host.endsWith(".local") || host.endsWith(".home.arpa") || host.endsWith(".ts.net") || !host.includes(".");
}

export type Transport = "encrypted" | "loopback" | "private-plain";

/** Refuses plain HTTP to public addresses, where anyone on the way could read or change the traffic. */
export function transportOf(origin: string): Transport {
  const { protocol, hostname } = new URL(origin);
  if (protocol === "https:") return "encrypted";
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (isLoopback(host)) return "loopback";
  if (isPrivateAddress(host)) return "private-plain";
  throw new T3Error(
    "insecure-address",
    "This address needs HTTPS. Plain HTTP works only on this Mac or a private network.",
  );
}

function parseUrl(value: string): URL | undefined {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}

/** The origin of a hostname or URL. Without a scheme it is HTTPS, or HTTP on this Mac. */
export function normalizeOrigin(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) throw new T3Error("invalid-input", "Enter the server's address.");
  const hasScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(trimmed);
  let url = parseUrl(hasScheme ? trimmed : `https://${trimmed}`);
  if (url && !hasScheme && isLoopback(url.hostname.replace(/^\[|\]$/g, ""))) url = parseUrl(`http://${trimmed}`);
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) {
    throw new T3Error("invalid-input", "This is not a valid server address.");
  }
  transportOf(url.origin);
  return url.origin;
}

const codeFromUrl = (url: URL) =>
  new URLSearchParams(url.hash.slice(1)).get("token")?.trim() || url.searchParams.get("token")?.trim();

/** Reads what `t3 pair` prints: a pairing link of any kind, or an address with a separate code. */
export function parsePairingInput(address: string, code: string): PairingTarget {
  let link = address.trim();
  let url = parseUrl(link);
  if (url && /^t3code(-[a-z]+)?:$/.test(url.protocol)) {
    link = url.host === "pair" ? (url.searchParams.get("pairingUrl")?.trim() ?? "") : "";
    if (!link) throw new T3Error("invalid-input", "This is not a pairing link.");
  }
  // `localhost:3773` alone would parse as a URL with the scheme `localhost:`.
  url = parseUrl(link.includes("://") ? link : `https://${link}`);
  const pairingCode = code.trim() || (url && codeFromUrl(url));
  if (!pairingCode) throw new T3Error("invalid-input", "Enter the pairing code.");
  const hostedFor = url?.searchParams.get("host")?.trim();
  if (url?.hostname === HOSTED_APP_HOST && !hostedFor) {
    throw new T3Error("invalid-input", "This link names no server. Enter the server's own address.");
  }
  return { origin: normalizeOrigin(hostedFor || link), code: pairingCode };
}

/**
 * The server and code of a pairing link that was just pasted into a field. Typing changes one
 * character at a time and is left alone, because a half-typed link would already look complete.
 */
export function readPastedLink(previous: string, next: string): PairingTarget | undefined {
  if (next.length - previous.length < 2) return undefined;
  try {
    return parsePairingInput(next, "");
  } catch {
    return undefined;
  }
}
