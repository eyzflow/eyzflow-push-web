import { afterEach, describe, expect, it } from "vitest";
import { DEVICE_ID_KEY, getDeviceId, resetMemoryDeviceId, uuidV4 } from "../src/device-id";
import { memoryStore } from "./helpers";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("device id", () => {
  afterEach(() => {
    resetMemoryDeviceId();
    localStorage.clear();
  });

  it("uses the key the EYZFlow players use", () => {
    expect(DEVICE_ID_KEY).toBe("eyzflow.deviceId");
  });

  it("reads the id a player already stored", () => {
    const store = memoryStore({ "eyzflow.deviceId": "player-id" });
    expect(getDeviceId(store)).toBe("player-id");
  });

  it("creates a UUID v4 once and keeps it", () => {
    const store = memoryStore();
    const id = getDeviceId(store);
    expect(id).toMatch(UUID);
    expect(store.data["eyzflow.deviceId"]).toBe(id);
    expect(getDeviceId(store)).toBe(id);
  });

  it("uses localStorage by default", () => {
    const id = getDeviceId();
    expect(localStorage.getItem("eyzflow.deviceId")).toBe(id);
  });

  it("keeps an id for the page when storage is blocked", () => {
    const blocked = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("SecurityError");
      },
      removeItem: () => undefined,
    };
    const id = getDeviceId(blocked);
    expect(id).toMatch(UUID);
    expect(getDeviceId(blocked)).toBe(id);
    expect(getDeviceId(null)).toBe(id);
  });

  it("makes v4 UUIDs without randomUUID", () => {
    const original = crypto.randomUUID;
    Object.defineProperty(crypto, "randomUUID", { value: undefined, configurable: true });
    try {
      expect(uuidV4()).toMatch(UUID);
    } finally {
      Object.defineProperty(crypto, "randomUUID", { value: original, configurable: true });
    }
  });
});
