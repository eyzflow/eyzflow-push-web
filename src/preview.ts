import { DEFAULT_COLORS, DEFAULT_TEXTS, buildPrompt, type PromptColors, type PromptPosition, type PromptTexts } from "./prompt";
import { PROMPT_POSITIONS, safePromptColors, type DashboardPromptColors } from "./prompt-settings";

export interface PromptPreviewOptions {
  /** The words; empty or missing ones show the library defaults. */
  texts?: Partial<PromptTexts>;
  /**
   * The colours, with the dashboard's snake_case keys (`muted_text`, `dark_background`, ...) or the library's
   * camelCase ones. Values that are not a plain CSS colour are dropped, as on a site.
   */
  colors?: DashboardPromptColors | Partial<PromptColors>;
  /** Where the popup sits inside the container (default "bottom-right"). */
  position?: PromptPosition;
  /** Which palette to show (default "light"). */
  theme?: "light" | "dark";
}

/** Marks the preview's host element, so tests and styles can find it. */
export const PROMPT_PREVIEW_ATTRIBUTE = "data-eyzflow-push-preview";

/**
 * Draws the soft prompt inside `container` for a settings page: the same markup and CSS as the real popup, in a
 * shadow root on a child element, placed inside the container instead of the viewport, shown at once and not
 * interactive. Gives a function that removes it. Mount again to show changes.
 */
export function mountPromptPreview(container: HTMLElement, options: PromptPreviewOptions = {}): () => void {
  const doc = container.ownerDocument;
  const texts: PromptTexts = { ...DEFAULT_TEXTS };
  for (const key of ["title", "body", "allow", "later"] as const) {
    const value = options.texts?.[key];
    if (typeof value === "string" && value.trim()) texts[key] = value;
  }
  const colors: PromptColors = { ...DEFAULT_COLORS, ...safePromptColors(options.colors) };
  const position = options.position && PROMPT_POSITIONS.includes(options.position) ? options.position : "bottom-right";
  const theme = options.theme === "dark" ? "dark" : "light";

  const { host, panel, allow, later } = buildPrompt(doc, texts, colors, position, { frame: "container", theme });
  host.setAttribute(PROMPT_PREVIEW_ATTRIBUTE, "");
  host.setAttribute("aria-hidden", "true");
  host.setAttribute("inert", "");
  panel.classList.add("open");
  panel.removeAttribute("aria-modal");
  panel.setAttribute("role", "presentation");
  for (const button of [allow, later]) {
    button.tabIndex = -1;
    button.setAttribute("aria-hidden", "true");
  }

  const view = doc.defaultView;
  const madeRelative = !!view && ["", "static"].includes(view.getComputedStyle(container).position);
  const previousPosition = container.style.position;
  if (madeRelative) container.style.position = "relative";
  container.append(host);

  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    host.remove();
    // Another preview may still be mounted in the same container and need the position.
    if (madeRelative && !container.querySelector(`[${PROMPT_PREVIEW_ATTRIBUTE}]`)) container.style.position = previousPosition;
  };
}
