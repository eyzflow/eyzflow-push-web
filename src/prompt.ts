/** Words on the soft prompt. Every one can be replaced, e.g. with the site's own language. */
export interface PromptTexts {
  title: string;
  body: string;
  allow: string;
  later: string;
}

/** Colours of the soft prompt, any CSS colour. The dark ones apply when the system is in dark mode. */
export interface PromptColors {
  background: string;
  text: string;
  mutedText: string;
  accent: string;
  accentText: string;
  border: string;
  darkBackground: string;
  darkText: string;
  darkMutedText: string;
  darkAccent: string;
  darkAccentText: string;
  darkBorder: string;
}

/** Where the prompt slides in. */
export type PromptPosition = "bottom-right" | "bottom-left" | "top-right" | "top-left" | "bottom" | "top";

/**
 * The soft prompt, set in code. Every option left out comes from the storefront's prompt settings in the EYZFlow
 * dashboard, and without those from the built-in defaults.
 */
export interface PromptOptions {
  /**
   * Show the prompt by itself (default: the dashboard's on/off, else true). false: only when you call
   * EYZFlowPush.showPrompt().
   */
  auto?: boolean;
  /**
   * When the automatic prompt appears: "delay" after `delayMs`, "moment" when you call
   * EYZFlowPush.promptMoment(name) with the matching `moment`, "manual" only from showPrompt(). Default: the
   * dashboard's choice, else "delay".
   */
  trigger?: "delay" | "moment" | "manual";
  /** Wait this long after init before the automatic prompt (default: the dashboard's seconds, else 3000 ms). */
  delayMs?: number;
  /** The app moment that shows the prompt when `trigger` is "moment", e.g. "first_play". */
  moment?: string;
  /** After "Not now", do not show the prompt again for this many days (default: the dashboard's days, else 30). */
  snoozeDays?: number;
  /**
   * The prompt asks the marketing question ("Get news and offers as notifications?"), so "Allow" also records the
   * viewer's yes to campaigns (default: the dashboard's switch, else true). Set false when your texts ask only about notifications; then call
   * setConsent() after your own consent question.
   */
  asksConsent?: boolean;
  /** Where it slides in (default: the dashboard's position, else "bottom-right"). */
  position?: PromptPosition;
  texts?: Partial<PromptTexts>;
  colors?: Partial<PromptColors>;
}

export const DEFAULT_TEXTS: PromptTexts = {
  title: "Get news and offers as notifications?",
  body: "We will let you know about new titles and offers. You can turn this off at any time.",
  allow: "Allow",
  later: "Not now",
};

export const DEFAULT_COLORS: PromptColors = {
  background: "#ffffff",
  text: "#171717",
  mutedText: "#525252",
  accent: "#4f46e5",
  accentText: "#ffffff",
  border: "#e5e5e5",
  darkBackground: "#171717",
  darkText: "#fafafa",
  darkMutedText: "#a3a3a3",
  darkAccent: "#818cf8",
  darkAccentText: "#0a0a0a",
  darkBorder: "#2e2e2e",
};

export interface SoftPromptHandlers {
  /** Runs inside the click on "Allow", so the browser's own prompt may be asked from it. */
  onAllow: () => void;
  /** "Not now", Escape or the prompt being closed. */
  onLater: () => void;
}

export interface SoftPrompt {
  element: HTMLElement;
  close: () => void;
}

export const PROMPT_HOST_ID = "eyzflow-push-prompt";

/** How the prompt's markup is placed: fixed on the page, or inside a preview container. */
export interface PromptLayout {
  /** "page": fixed to the viewport, slides in. "container": absolute inside its container, shown at once. */
  frame: "page" | "container";
  /** "auto" follows the system's dark mode; "light" and "dark" pick one palette. */
  theme: "auto" | "light" | "dark";
}

function palette(colors: PromptColors, dark: boolean): string {
  return dark
    ? `--bg: ${colors.darkBackground}; --fg: ${colors.darkText}; --muted: ${colors.darkMutedText};
    --accent: ${colors.darkAccent}; --accent-fg: ${colors.darkAccentText}; --border: ${colors.darkBorder};`
    : `--bg: ${colors.background}; --fg: ${colors.text}; --muted: ${colors.mutedText};
  --accent: ${colors.accent}; --accent-fg: ${colors.accentText}; --border: ${colors.border};`;
}

/** The prompt's CSS. The real popup and mountPromptPreview use the same rules; only placement and theme differ. */
export function promptCss(colors: PromptColors, position: PromptPosition, layout: PromptLayout = { frame: "page", theme: "auto" }): string {
  const page = layout.frame === "page";
  const span = page ? "100vw" : "100%";
  const vertical = position.startsWith("top") ? "top" : "bottom";
  const horizontal = position.endsWith("left") ? "left: 16px;" : position.endsWith("right") ? "right: 16px;" : `left: 50%; margin-left: calc(min(360px, ${span} - 32px) / -2);`;
  const offset = vertical === "top" ? "-16px" : "16px";
  const host = page ? ":host { all: initial; }" : ":host { all: initial; position: absolute; inset: 0; display: block; overflow: hidden; pointer-events: none; isolation: isolate; z-index: 0; }";
  const dark = layout.theme === "dark";
  const auto = layout.theme === "auto";
  return `
${host}
.panel {
  ${palette(colors, dark)}
  position: ${page ? "fixed" : "absolute"}; ${vertical}: 16px; ${horizontal}
  z-index: 2147483000; box-sizing: border-box;
  inline-size: min(360px, calc(${span} - 32px));
  padding: 16px; border-radius: 14px; border: 1px solid var(--border);
  background: var(--bg); color: var(--fg);
  box-shadow: 0 10px 30px rgb(0 0 0 / 0.18);
  font: 14px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  ${page ? `opacity: 0; transform: translateY(${offset});
  transition: opacity 200ms ease-out, transform 200ms ease-out;` : ""}
}
.panel.open { opacity: 1; transform: none; }
h2 { margin: 0 0 4px; font-size: 16px; line-height: 1.3; font-weight: 600; overflow-wrap: anywhere; }
p { margin: 0 0 14px; color: var(--muted); overflow-wrap: anywhere; }
.actions { display: flex; gap: 8px; justify-content: flex-end; flex-wrap: wrap; }
button {
  font: inherit; font-weight: 500; cursor: pointer; min-block-size: 36px; padding: 6px 14px;
  border-radius: 9px; border: 1px solid transparent;
}
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.later { background: transparent; color: var(--fg); border-color: var(--border); }
.later:hover { background: color-mix(in srgb, var(--fg) 6%, transparent); }
.allow { background: var(--accent); color: var(--accent-fg); }
.allow:hover { filter: brightness(1.08); }${
    auto
      ? `
@media (prefers-color-scheme: dark) {
  .panel {
    ${palette(colors, true)}
  }
}`
      : ""
  }
@media (prefers-reduced-motion: reduce) {
  .panel { transform: none; transition: opacity 1ms linear; }
}
@media (forced-colors: active) {
  .panel { border-color: CanvasText; }
  .allow { border-color: ButtonText; }
}`;
}

/** The prompt's elements, before they are put on the page. */
export interface PromptParts {
  host: HTMLElement;
  root: ShadowRoot;
  panel: HTMLElement;
  allow: HTMLButtonElement;
  later: HTMLButtonElement;
}

/** Builds the prompt's shadow-root markup. Shared by showSoftPrompt and mountPromptPreview. */
export function buildPrompt(doc: Document, texts: PromptTexts, colors: PromptColors, position: PromptPosition, layout: PromptLayout): PromptParts {
  const host = doc.createElement("div");
  const root = host.attachShadow({ mode: "open" });
  const style = doc.createElement("style");
  style.textContent = promptCss(colors, position, layout);

  const panel = doc.createElement("div");
  panel.className = "panel";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "false");
  panel.setAttribute("aria-labelledby", "eyzflow-push-title");
  panel.setAttribute("aria-describedby", "eyzflow-push-body");

  const title = doc.createElement("h2");
  title.id = "eyzflow-push-title";
  title.textContent = texts.title;
  const body = doc.createElement("p");
  body.id = "eyzflow-push-body";
  body.textContent = texts.body;

  const actions = doc.createElement("div");
  actions.className = "actions";
  const later = doc.createElement("button");
  later.type = "button";
  later.className = "later";
  later.textContent = texts.later;
  const allow = doc.createElement("button");
  allow.type = "button";
  allow.className = "allow";
  allow.textContent = texts.allow;
  actions.append(later, allow);
  panel.append(title, body, actions);
  root.append(style, panel);
  return { host, root, panel, allow, later };
}

/**
 * Shows the soft prompt: a small non-modal dialog that slides in with "Allow" and "Not now". Keyboard: Tab moves
 * between the two buttons, Escape is "Not now". Focus goes to "Allow" when it opens (not while the viewer is typing in a field) and back where it was when it
 * closes. Screen readers hear the title and text as the dialog's name and description.
 */
export function showSoftPrompt(doc: Document, options: PromptOptions, handlers: SoftPromptHandlers): SoftPrompt {
  const texts: PromptTexts = { ...DEFAULT_TEXTS, ...options.texts };
  const colors: PromptColors = { ...DEFAULT_COLORS, ...options.colors };
  doc.getElementById(PROMPT_HOST_ID)?.remove();

  const { host, panel, allow, later } = buildPrompt(doc, texts, colors, options.position ?? "bottom-right", { frame: "page", theme: "auto" });
  host.id = PROMPT_HOST_ID;

  const previousFocus = doc.activeElement as HTMLElement | null;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    doc.removeEventListener("keydown", onKey, true);
    host.remove();
    if (previousFocus && typeof previousFocus.focus === "function" && previousFocus.isConnected) {
      previousFocus.focus({ preventScroll: true });
    }
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    close();
    handlers.onLater();
  };

  allow.addEventListener("click", () => {
    // The browser only asks for permission from inside a user's click, so the handler runs before anything else.
    handlers.onAllow();
    close();
  });
  later.addEventListener("click", () => {
    close();
    handlers.onLater();
  });
  doc.addEventListener("keydown", onKey, true);

  (doc.body ?? doc.documentElement).append(host);
  // Take focus so keyboard users reach the buttons at once, unless the viewer is typing somewhere.
  const active = doc.activeElement as HTMLElement | null;
  const typing = !!active && (active.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName));
  if (!typing) allow.focus({ preventScroll: true });
  const view = doc.defaultView;
  const open = () => panel.classList.add("open");
  if (view && typeof view.requestAnimationFrame === "function") view.requestAnimationFrame(open);
  else open();

  return { element: host, close };
}
