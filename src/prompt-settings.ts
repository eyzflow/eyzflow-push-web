import { DEFAULT_COLORS, DEFAULT_TEXTS, type PromptColors, type PromptOptions, type PromptPosition, type PromptTexts } from "./prompt";

/** When the automatic prompt appears: after N seconds, after an app moment, or only from the app's own button. */
export type PromptTrigger = "delay" | "moment" | "manual";
/** The library's own popup, or a content block the site draws with `renderPrompt`. */
export type PromptStyle = "standard" | "block";

export const PROMPT_POSITIONS: readonly PromptPosition[] = ["bottom-right", "bottom-left", "top-right", "top-left", "bottom", "top"];
const TRIGGERS: readonly PromptTrigger[] = ["delay", "moment", "manual"];
const STYLES: readonly PromptStyle[] = ["standard", "block"];

/** Prompt colours as the dashboard saves them (snake_case), any CSS colour. Missing ones use the library default. */
export interface DashboardPromptColors {
  background?: string;
  text?: string;
  muted_text?: string;
  accent?: string;
  accent_text?: string;
  border?: string;
  dark_background?: string;
  dark_text?: string;
  dark_muted_text?: string;
  dark_accent?: string;
  dark_accent_text?: string;
  dark_border?: string;
}

/**
 * A content block for the prompt, the same shape the public `/content-blocks` endpoint returns for a block. Its
 * `content` holds the texts and pictures per locale, with the block template's placeholders.
 */
export interface PromptBlock {
  id: string;
  template_key: string | null;
  block_group: string | null;
  content: Record<string, unknown>;
  [key: string]: unknown;
}

/** The prompt settings the team saved in the EYZFlow dashboard, resolved for the web (push-config `prompt_by_platform.web`). */
export interface DashboardPrompt {
  enabled: boolean;
  trigger: PromptTrigger;
  delay_seconds: number;
  moment: string | null;
  snooze_days: number;
  asks_consent: boolean;
  style: PromptStyle;
  position: PromptPosition;
  /** By locale ("en", "de", ...); an empty string means the library default. */
  texts: Record<string, Partial<PromptTexts>>;
  colors: DashboardPromptColors;
  /** The content block when `style` is "block"; null otherwise or when the block is gone. */
  block: PromptBlock | null;
}

/** push-config `prompt_by_platform`. Null when the team never saved prompt settings. */
export interface PromptByPlatform {
  web: DashboardPrompt | null;
  ios: DashboardPrompt | null;
  android: DashboardPrompt | null;
}

const COLOR_KEYS: ReadonlyArray<[keyof DashboardPromptColors, keyof PromptColors]> = [
  ["background", "background"],
  ["text", "text"],
  ["muted_text", "mutedText"],
  ["accent", "accent"],
  ["accent_text", "accentText"],
  ["border", "border"],
  ["dark_background", "darkBackground"],
  ["dark_text", "darkText"],
  ["dark_muted_text", "darkMutedText"],
  ["dark_accent", "darkAccent"],
  ["dark_accent_text", "darkAccentText"],
  ["dark_border", "darkBorder"],
];

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const FUNCTIONAL = /^(?:rgba?|hsla?)\(\s*[0-9.%,\s/+-]+\)$/i;
const NAMED = /^[a-z]{3,20}$/i;

/**
 * Whether a colour that came from the dashboard may go into the prompt's <style>. Only the forms the backend accepts
 * pass (`#rgb[a]`, `#rrggbb[aa]`, `rgb()/rgba()/hsl()/hsla()` with plain numbers, a named colour), and where the
 * browser has `CSS.supports`, only what it reads as a colour. Anything else is dropped, so a value can never close
 * the rule or load a URL.
 */
export function isSafePromptColor(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const v = value.trim();
  if (!v || v.length > 40) return false;
  if (!(HEX.test(v) || FUNCTIONAL.test(v) || NAMED.test(v))) return false;
  const css = typeof CSS !== "undefined" ? CSS : null;
  if (css && typeof css.supports === "function") {
    try {
      return css.supports("color", v);
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Untrusted colours (dashboard or preview data) as the prompt's colours: takes the dashboard's snake_case keys or
 * the library's camelCase ones and keeps only safe values.
 */
export function safePromptColors(input: DashboardPromptColors | Partial<PromptColors> | null | undefined): Partial<PromptColors> {
  const out: Partial<PromptColors> = {};
  if (!input || typeof input !== "object") return out;
  const source = input as Record<string, unknown>;
  for (const [wire, own] of COLOR_KEYS) {
    const value = source[wire] !== undefined ? source[wire] : source[own];
    if (isSafePromptColor(value)) out[own] = value.trim();
  }
  return out;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function cleanTexts(value: unknown): Partial<PromptTexts> {
  const t = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const out: Partial<PromptTexts> = {};
  for (const key of ["title", "body", "allow", "later"] as const) {
    const v = str(t[key]).trim();
    if (v) out[key] = v;
  }
  return out;
}

function numberIn(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

/** Reads one platform of `prompt_by_platform` defensively. Null when it is missing or not an object. */
export function parseDashboardPrompt(value: unknown): DashboardPrompt | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const texts: Record<string, Partial<PromptTexts>> = {};
  if (v.texts && typeof v.texts === "object" && !Array.isArray(v.texts)) {
    for (const [locale, entry] of Object.entries(v.texts as Record<string, unknown>)) texts[locale.toLowerCase()] = cleanTexts(entry);
  }
  const rawBlock = v.block as Record<string, unknown> | null | undefined;
  const block =
    rawBlock && typeof rawBlock === "object" && typeof rawBlock.id === "string"
      ? ({
          ...rawBlock,
          id: rawBlock.id,
          template_key: typeof rawBlock.template_key === "string" ? rawBlock.template_key : null,
          block_group: typeof rawBlock.block_group === "string" ? rawBlock.block_group : null,
          content: rawBlock.content && typeof rawBlock.content === "object" ? (rawBlock.content as Record<string, unknown>) : {},
        } as PromptBlock)
      : null;
  const moment = typeof v.moment === "string" && v.moment.trim() ? v.moment.trim() : null;
  const colors: DashboardPromptColors = {};
  if (v.colors && typeof v.colors === "object") {
    for (const [wire] of COLOR_KEYS) {
      const c = (v.colors as Record<string, unknown>)[wire];
      if (isSafePromptColor(c)) colors[wire] = c.trim();
    }
  }
  return {
    enabled: v.enabled !== false,
    trigger: oneOf(v.trigger, TRIGGERS, "delay"),
    delay_seconds: numberIn(v.delay_seconds, 0, 600, 3),
    moment,
    snooze_days: numberIn(v.snooze_days, 1, 365, 30),
    asks_consent: v.asks_consent !== false,
    style: block ? oneOf(v.style, STYLES, "standard") : "standard",
    position: oneOf(v.position, PROMPT_POSITIONS, "bottom-right"),
    texts,
    colors,
    block,
  };
}

/** Reads `prompt_by_platform` defensively. Null when the team never saved prompt settings. */
export function parsePromptByPlatform(value: unknown): PromptByPlatform | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  return { web: parseDashboardPrompt(v.web), ios: parseDashboardPrompt(v.ios), android: parseDashboardPrompt(v.android) };
}

/**
 * The texts for a locale from the dashboard's texts by locale: the exact locale ("de-at"), then its language
 * ("de"), then "en". The first of those with any text wins; its empty fields use the library defaults.
 */
export function pickPromptTexts(texts: Record<string, Partial<PromptTexts>> | null | undefined, locale: string | null | undefined): Partial<PromptTexts> {
  if (!texts) return {};
  const byKey = new Map<string, Partial<PromptTexts>>();
  for (const [key, value] of Object.entries(texts)) byKey.set(key.toLowerCase(), cleanTexts(value));
  const wanted = (locale ?? "").trim().toLowerCase().replace(/_/g, "-");
  const candidates = [wanted, wanted.split("-")[0], "en"].filter((c, i, all) => c && all.indexOf(c) === i);
  for (const candidate of candidates) {
    const entry = byKey.get(candidate);
    if (entry && Object.keys(entry).length) return entry;
  }
  return {};
}

/** The prompt as it will behave on this page: code options over dashboard settings over the built-in defaults. */
export interface ResolvedPrompt {
  /** Shows by itself (by delay or moment). False: only showPrompt(). */
  automatic: boolean;
  trigger: PromptTrigger;
  delayMs: number;
  moment: string | null;
  snoozeDays: number;
  asksConsent: boolean;
  style: PromptStyle;
  position: PromptPosition;
  texts: PromptTexts;
  colors: PromptColors;
  block: PromptBlock | null;
}

/**
 * Merges the site's code options, the dashboard's settings for the web and the defaults. Code wins field by field;
 * `auto: false` in code means "manual". Dashboard colours are filtered by `isSafePromptColor`; code colours are the
 * site's own and kept as they are.
 */
export function resolvePrompt(code: PromptOptions | undefined, dashboard: DashboardPrompt | null | undefined, locale: string | null | undefined): ResolvedPrompt {
  const c = code ?? {};
  const d = dashboard ?? null;
  const trigger: PromptTrigger = c.auto === false ? "manual" : (c.trigger ?? d?.trigger ?? "delay");
  const automatic = c.auto ?? d?.enabled ?? true;
  const definedTexts = Object.fromEntries(Object.entries(c.texts ?? {}).filter(([, v]) => typeof v === "string" && v !== "")) as Partial<PromptTexts>;
  const definedColors = Object.fromEntries(Object.entries(c.colors ?? {}).filter(([, v]) => typeof v === "string" && v !== "")) as Partial<PromptColors>;
  const block = d?.style === "block" ? d.block : null;
  return {
    automatic: automatic && trigger !== "manual",
    trigger,
    delayMs: Math.max(0, c.delayMs ?? (d ? d.delay_seconds * 1000 : 3000)),
    moment: c.moment ?? d?.moment ?? null,
    snoozeDays: c.snoozeDays ?? d?.snooze_days ?? 30,
    asksConsent: c.asksConsent ?? d?.asks_consent ?? true,
    style: block ? "block" : "standard",
    position: c.position ?? d?.position ?? "bottom-right",
    texts: { ...DEFAULT_TEXTS, ...pickPromptTexts(d?.texts, locale), ...definedTexts },
    colors: { ...DEFAULT_COLORS, ...safePromptColors(d?.colors), ...definedColors },
    block,
  };
}
