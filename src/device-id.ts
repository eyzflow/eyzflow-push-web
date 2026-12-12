/** The key the EYZFlow players keep the device id under, so a device counts once. */
export const DEVICE_ID_KEY = "eyzflow.deviceId";

/** The part of Web Storage the library uses. */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

let memoryId: string | null = null;

/** A random UUID v4. */
export function uuidV4(): string {
  const c = typeof crypto !== "undefined" ? crypto : undefined;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === "function") c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * The id this browser sends as `x-device-id`: the one the EYZFlow web player already stored, else a new UUID v4,
 * stored for next time. When storage is blocked the id lasts as long as the page.
 */
export function getDeviceId(storage: KeyValueStore | null | undefined = defaultStorage()): string {
  try {
    if (!storage) throw new Error("no storage");
    const stored = storage.getItem(DEVICE_ID_KEY);
    if (stored) return stored;
    const id = uuidV4();
    storage.setItem(DEVICE_ID_KEY, id);
    return id;
  } catch {
    memoryId ??= uuidV4();
    return memoryId;
  }
}

/** Forgets the in-memory fallback id. For tests. */
export function resetMemoryDeviceId(): void {
  memoryId = null;
}

export function defaultStorage(): KeyValueStore | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}
