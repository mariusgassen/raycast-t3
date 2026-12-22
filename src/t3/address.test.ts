import { describe, expect, it } from "vitest";
import { normalizeOrigin, parsePairingInput, readPastedLink, transportOf } from "./address";

describe("parsePairingInput", () => {
  it.each([
    ["https://t3.example.com/pair#token=ABC", "", "https://t3.example.com"],
    ["t3.example.com/pair#token=ABC", "", "https://t3.example.com"],
    ["https://t3.example.com/pair?token=ABC", "", "https://t3.example.com"],
    ["https://app.t3.codes/pair?host=https%3A%2F%2Fmac.example.com#token=ABC", "", "https://mac.example.com"],
    ["t3code://pair?pairingUrl=https%3A%2F%2Ft3.example.com%2Fpair%23token%3DABC", "", "https://t3.example.com"],
    [" t3.example.com ", " ABC ", "https://t3.example.com"],
    ["localhost:3773", "ABC", "http://localhost:3773"],
    ["localhost:3773/pair#token=ABC", "", "http://localhost:3773"],
    ["http://100.100.1.2:3773", "ABC", "http://100.100.1.2:3773"],
  ])("reads %s", (address, code, origin) => {
    expect(parsePairingInput(address, code)).toEqual({ origin, code: "ABC" });
  });

  it.each([
    ["t3.example.com", ""],
    ["", "ABC"],
    ["t3code://threads/a/b", "ABC"],
    ["https://app.t3.codes/pair#token=ABC", ""],
    ["https://user:secret@t3.example.com", "ABC"],
  ])("refuses %s", (address, code) => {
    expect(() => parsePairingInput(address, code)).toThrow(expect.objectContaining({ code: "invalid-input" }));
  });
});

describe("readPastedLink", () => {
  const link = "https://t3.example.com/pair#token=ABC";

  it("splits a pasted link", () => {
    expect(readPastedLink("", link)).toEqual({ origin: "https://t3.example.com", code: "ABC" });
  });

  it("leaves typing and other text alone", () => {
    expect(readPastedLink(link.slice(0, -1), link)).toBeUndefined();
    expect(readPastedLink("", "t3.example.com")).toBeUndefined();
    expect(readPastedLink("", "WXYZ1234")).toBeUndefined();
    expect(readPastedLink(link, "")).toBeUndefined();
  });
});

describe("transportOf", () => {
  it("allows plain HTTP only close to home", () => {
    expect(transportOf("https://t3.example.com")).toBe("encrypted");
    expect(transportOf("http://[::1]:3773")).toBe("loopback");
    expect(transportOf("http://192.168.1.4")).toBe("private-plain");
    expect(transportOf("http://mac.tailnet.ts.net")).toBe("private-plain");
    for (const origin of ["http://t3.example.com", "http://8.8.8.8", "http://127.0.0.1.example.com"]) {
      expect(() => transportOf(origin)).toThrow(expect.objectContaining({ code: "insecure-address" }));
    }
  });

  it("applies to addresses as they are entered", () => {
    expect(() => normalizeOrigin("http://t3.example.com")).toThrow(/HTTPS/);
  });
});
