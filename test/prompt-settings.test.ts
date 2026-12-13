import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_COLORS, DEFAULT_TEXTS } from "../src/prompt";
import { isSafePromptColor, parseDashboardPrompt, pickPromptTexts, resolvePrompt, safePromptColors } from "../src/prompt-settings";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("dashboard colours", () => {
  it("without CSS.supports, keeps only the backend's colour forms", () => {
    for (const ok of ["#abc", "#abcd", "#aabbcc", "#aabbccdd", "rgb(1, 2, 3)", "rgba(1 2 3 / 50%)", "hsl(120, 50%, 50%)", "rebeccapurple"]) {
      expect(isSafePromptColor(ok)).toBe(true);
    }
    for (const bad of ["", "#ab", "red;}body{display:none", "url(https://x.test/a)", "var(--x)", "rgb(1,2,3) url(x)", "expression(alert(1))", 5, null, "a".repeat(41)]) {
      expect(isSafePromptColor(bad)).toBe(false);
    }
  });

  it("with CSS.supports, also needs the browser to read it as a colour", () => {
    const supports = vi.fn((_: string, value: string) => value !== "notacolor");
    vi.stubGlobal("CSS", { supports });
    expect(isSafePromptColor("notacolor")).toBe(false);
    expect(isSafePromptColor("red")).toBe(true);
    expect(supports).toHaveBeenCalledWith("color", "red");
    // The pattern still applies first, so CSS.supports never sees a url().
    expect(isSafePromptColor("var(--x, ) url(https://x.test)")).toBe(false);
    expect(supports).not.toHaveBeenCalledWith("color", "var(--x, ) url(https://x.test)");
  });

  it("maps snake_case or camelCase keys to the prompt's colours", () => {
    expect(safePromptColors({ muted_text: "#111", dark_background: "#222", accent: "javascript:x" })).toEqual({ mutedText: "#111", darkBackground: "#222" });
    expect(safePromptColors({ mutedText: "#333" })).toEqual({ mutedText: "#333" });
    expect(safePromptColors(null)).toEqual({});
  });
});

describe("texts by locale", () => {
  const texts = { en: { title: "News?" }, de: { title: "Neu?" }, "de-at": { title: "Servus?" }, fr: {} };
  it("picks the exact locale, then the language, then en", () => {
    expect(pickPromptTexts(texts, "de-AT")).toEqual({ title: "Servus?" });
    expect(pickPromptTexts(texts, "de-CH")).toEqual({ title: "Neu?" });
    expect(pickPromptTexts(texts, "de_DE")).toEqual({ title: "Neu?" });
    expect(pickPromptTexts(texts, "fr")).toEqual({ title: "News?" });
    expect(pickPromptTexts(texts, "nl")).toEqual({ title: "News?" });
    expect(pickPromptTexts({}, "nl")).toEqual({});
  });
});

describe("resolvePrompt", () => {
  it("is the defaults with neither code nor dashboard", () => {
    expect(resolvePrompt(undefined, null, "en")).toEqual({
      automatic: true,
      trigger: "delay",
      delayMs: 3000,
      moment: null,
      snoozeDays: 30,
      asksConsent: true,
      style: "standard",
      position: "bottom-right",
      texts: DEFAULT_TEXTS,
      colors: DEFAULT_COLORS,
      block: null,
    });
  });

  it("takes the dashboard, with code winning field by field", () => {
    const dashboard = parseDashboardPrompt({
      enabled: true,
      trigger: "moment",
      moment: "first_play",
      delay_seconds: 5,
      snooze_days: 7,
      asks_consent: false,
      position: "top",
      texts: { en: { title: "Dash", body: "Dash body" } },
      colors: { accent: "#000000", text: "#111111" },
    });
    const resolved = resolvePrompt({ delayMs: 100, texts: { title: "Code", body: "" }, colors: { accent: "var(--brand)" } }, dashboard, "en");
    expect(resolved).toMatchObject({ automatic: true, trigger: "moment", moment: "first_play", delayMs: 100, snoozeDays: 7, asksConsent: false, position: "top" });
    expect(resolved.texts).toEqual({ ...DEFAULT_TEXTS, title: "Code", body: "Dash body" });
    expect(resolved.colors.accent).toBe("var(--brand)");
    expect(resolved.colors.text).toBe("#111111");
  });

  it("auto: false in code means manual; enabled: false on the dashboard means no automatic prompt", () => {
    expect(resolvePrompt({ auto: false }, parseDashboardPrompt({ trigger: "delay" }), "en")).toMatchObject({ automatic: false, trigger: "manual" });
    expect(resolvePrompt(undefined, parseDashboardPrompt({ enabled: false }), "en")).toMatchObject({ automatic: false });
    expect(resolvePrompt({ auto: true }, parseDashboardPrompt({ enabled: false }), "en")).toMatchObject({ automatic: true });
  });

  it("uses a block only for style block with a block", () => {
    const block = { id: "b", template_key: "pp_01", block_group: "push_prompt", content: {} };
    expect(resolvePrompt(undefined, parseDashboardPrompt({ style: "block", block }), "en")).toMatchObject({ style: "block", block: { id: "b" } });
    expect(resolvePrompt(undefined, parseDashboardPrompt({ style: "block", block: null }), "en")).toMatchObject({ style: "standard", block: null });
    expect(resolvePrompt(undefined, parseDashboardPrompt({ style: "standard", block }), "en")).toMatchObject({ style: "standard", block: null });
  });
});
