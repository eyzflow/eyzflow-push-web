import { describe, expect, it } from "vitest";
import { base64UrlToUint8Array, uint8ArrayToBase64Url } from "../src/base64url";
import { fakeKey } from "./helpers";

describe("base64url", () => {
  it("decodes without padding and with - and _", () => {
    expect(Array.from(base64UrlToUint8Array("-_8"))).toEqual([0xfb, 0xff]);
    expect(Array.from(base64UrlToUint8Array("AQID"))).toEqual([1, 2, 3]);
  });

  it("round-trips a 65-byte VAPID key", () => {
    const key = fakeKey(3);
    const bytes = base64UrlToUint8Array(key);
    expect(bytes).toHaveLength(65);
    expect(bytes[0]).toBe(4);
    expect(uint8ArrayToBase64Url(bytes)).toBe(key);
    expect(uint8ArrayToBase64Url(bytes.buffer)).toBe(key);
  });
});
