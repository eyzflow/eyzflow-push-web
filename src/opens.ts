import { EYZFlowPushError } from "./errors";
import { pushRefKey, type PushRef } from "./messages";

/** How long an open waits for a viewer to sign in, and how long a reported one is remembered. */
export const PENDING_OPEN_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** A failed report is tried again once, after this long (or at the next init, sync or open, if sooner). */
export const OPEN_RETRY_DELAY_MS = 30 * 1000;
const MAX_PENDING = 20;

interface PendingOpenEntry {
  ref: PushRef;
  /** When the push was opened (ms). */
  at: number;
  /** Failed reports so far. */
  attempts: number;
}

interface OpensState {
  pending: PendingOpenEntry[];
  /** Opens already reported, by pushRefKey, with when. */
  done: Record<string, number>;
}

export interface OpenReporterDeps {
  /** Sends one open. Rejects with EYZFlowPushError. */
  send(ref: PushRef): Promise<void>;
  signedIn(): Promise<boolean>;
  /** Reads the reporter's JSON: null when there is none, undefined when storage is blocked. */
  load(): string | null | undefined;
  save(value: string | null): void;
  now(): number;
  setTimer(run: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  onError(error: EYZFlowPushError): void;
}

function isRef(value: unknown): value is PushRef {
  if (!value || typeof value !== "object") return false;
  const ref = value as Record<string, unknown>;
  if (typeof ref.campaign_id === "string") return true;
  return typeof ref.journey_id === "string" && typeof ref.journey_step_id === "string";
}

/** Not worth a second try: the backend said the request itself is wrong (400 push_ref_required, 404, ...). */
function isFinal(error: unknown): boolean {
  if (!(error instanceof EYZFlowPushError)) return false;
  const status = error.status;
  if (status === null || status >= 500) return false;
  return status >= 400 && status !== 401 && status !== 403 && status !== 408 && status !== 429;
}

/**
 * Reports notification opens to the EYZFlow API, so campaigns and journeys get revenue credit. An open waits, in
 * storage, until a viewer is signed in, for at most 24 hours. Each campaign or journey step is reported once; a
 * failed report is tried once more, then dropped. Never throws.
 */
export class OpenReporter {
  private memory: OpensState = { pending: [], done: {} };
  private queue: Promise<void> = Promise.resolve();
  private timer: unknown = null;
  private stopped = false;

  constructor(private readonly deps: OpenReporterDeps) {}

  /** A push was opened: keeps it and reports it when a viewer is signed in. Repeats of a known open are ignored. */
  record(ref: PushRef | null): Promise<void> {
    if (!ref) return Promise.resolve();
    return this.serial(async () => {
      const state = this.read();
      const key = pushRefKey(ref);
      if (state.done[key] !== undefined || state.pending.some((entry) => pushRefKey(entry.ref) === key)) return;
      state.pending.push({ ref, at: this.deps.now(), attempts: 0 });
      while (state.pending.length > MAX_PENDING) state.pending.shift();
      this.write(state);
    }).then(() => this.flush());
  }

  /** Sends the waiting opens when a viewer is signed in. */
  flush(): Promise<void> {
    return this.serial(() => this.flushNow());
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) this.deps.clearTimer(this.timer);
    this.timer = null;
  }

  private serial(run: () => Promise<void>): Promise<void> {
    const next = this.queue.then(run, run).catch(() => undefined);
    this.queue = next;
    return next;
  }

  private async flushNow(): Promise<void> {
    if (this.stopped) return;
    let state = this.read();
    // Saves what read() pruned, so opens older than 24 hours leave storage too.
    this.write(state);
    if (!state.pending.length) return;
    const signedIn = await this.deps.signedIn().catch(() => false);
    if (!signedIn) return;
    let retry = false;
    for (const entry of [...state.pending]) {
      let outcome: "sent" | "wait" | "retry" | "drop";
      try {
        await this.deps.send(entry.ref);
        outcome = "sent";
      } catch (error) {
        const wrapped = error instanceof EYZFlowPushError ? error : new EYZFlowPushError("http", String((error as Error)?.message ?? error));
        if (wrapped.code === "not_signed_in") outcome = "wait";
        else {
          outcome = !isFinal(wrapped) && entry.attempts < 1 ? "retry" : "drop";
          this.deps.onError(wrapped);
        }
      }
      // Read again: another tab may have reported or added opens meanwhile.
      state = this.read();
      const key = pushRefKey(entry.ref);
      const index = state.pending.findIndex((other) => pushRefKey(other.ref) === key);
      if (outcome === "sent") state.done[key] = this.deps.now();
      if (index >= 0) {
        if (outcome === "sent" || outcome === "drop") state.pending.splice(index, 1);
        else if (outcome === "retry") {
          state.pending[index].attempts = entry.attempts + 1;
          retry = true;
        }
      }
      this.write(state);
      // Signed out meanwhile: the rest waits too.
      if (outcome === "wait") break;
    }
    if (retry && this.timer === null && !this.stopped) {
      this.timer = this.deps.setTimer(() => {
        this.timer = null;
        void this.flush();
      }, OPEN_RETRY_DELAY_MS);
    }
  }

  /** The stored state, with opens older than 24 hours dropped. */
  private read(): OpensState {
    let state: OpensState = this.memory;
    const raw = this.safeLoad();
    if (raw !== undefined) {
      state = { pending: [], done: {} };
      if (raw) {
        try {
          const parsed = JSON.parse(raw) as Partial<OpensState> | null;
          if (parsed && Array.isArray(parsed.pending)) {
            state.pending = parsed.pending.filter(
              (entry): entry is PendingOpenEntry => !!entry && isRef(entry.ref) && typeof entry.at === "number" && typeof entry.attempts === "number",
            );
          }
          if (parsed && parsed.done && typeof parsed.done === "object") {
            for (const [key, at] of Object.entries(parsed.done)) if (typeof at === "number") state.done[key] = at;
          }
        } catch {
          // Unreadable: start over.
        }
      }
    }
    const now = this.deps.now();
    const fresh = (at: number) => at <= now && now - at <= PENDING_OPEN_MAX_AGE_MS;
    state.pending = state.pending.filter((entry) => fresh(entry.at));
    for (const [key, at] of Object.entries(state.done)) if (!fresh(at)) delete state.done[key];
    return state;
  }

  /** undefined when storage is blocked: the state then lives in memory for this page. */
  private safeLoad(): string | null | undefined {
    try {
      return this.deps.load();
    } catch {
      return undefined;
    }
  }

  private write(state: OpensState): void {
    this.memory = state;
    const empty = !state.pending.length && !Object.keys(state.done).length;
    try {
      this.deps.save(empty ? null : JSON.stringify(state));
    } catch {
      // Storage blocked: kept in memory for this page.
    }
  }
}
