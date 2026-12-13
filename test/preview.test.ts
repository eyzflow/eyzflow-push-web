import { afterEach, describe, expect, it } from "vitest";
import { mountPromptPreview, PROMPT_PREVIEW_ATTRIBUTE } from "../src/preview";
import { DEFAULT_TEXTS, PROMPT_HOST_ID, promptCss, DEFAULT_COLORS } from "../src/prompt";

afterEach(() => {
  document.body.innerHTML = "";
});

function mount(options: Parameters<typeof mountPromptPreview>[1] = {}) {
  const container = document.createElement("div");
  document.body.append(container);
  const remove = mountPromptPreview(container, options);
  const host = container.querySelector(`[${PROMPT_PREVIEW_ATTRIBUTE}]`) as HTMLElement;
  const root = host.shadowRoot as ShadowRoot;
  return { container, remove, host, root, css: root.querySelector("style")?.textContent ?? "" };
}

describe("mountPromptPreview", () => {
  it("draws the same markup as the popup inside the container, open and not interactive", () => {
    const { host, root, container } = mount({ texts: { title: "Neu?", body: "", allow: "Ja" } });
    expect(host.parentElement).toBe(container);
    expect(document.getElementById(PROMPT_HOST_ID)).toBeNull();
    expect(root.querySelector("h2")?.textContent).toBe("Neu?");
    expect(root.querySelector("p")?.textContent).toBe(DEFAULT_TEXTS.body);
    expect(root.querySelector(".allow")?.textContent).toBe("Ja");
    expect(root.querySelector(".later")?.textContent).toBe("Not now");
    expect(root.querySelector(".panel")?.classList.contains("open")).toBe(true);
    expect(host.getAttribute("aria-hidden")).toBe("true");
    expect(host.hasAttribute("inert")).toBe(true);
    for (const button of Array.from(root.querySelectorAll("button"))) expect(button.tabIndex).toBe(-1);
    expect(container.style.position).toBe("relative");
  });

  it("sits inside the container, not the viewport", () => {
    const { css } = mount({ position: "bottom" });
    expect(css).toContain("position: absolute; bottom: 16px; left: 50%");
    expect(css).toContain("min(360px, calc(100% - 32px))");
    expect(css).not.toContain("100vw");
    expect(css).not.toContain("position: fixed");
    // The panel's high z-index stays inside the preview instead of rising over the settings page.
    expect(css).toMatch(/:host \{[^}]*isolation: isolate;/);
  });

  it("shows the chosen theme's palette, from dashboard colour keys, dropping unsafe ones", () => {
    const light = mount({ colors: { accent: "#ff0000", dark_accent: "#00ff00", border: "red}*{x:y" } });
    expect(light.css).toContain("--accent: #ff0000");
    expect(light.css).not.toContain("#00ff00");
    expect(light.css).toContain(`--border: ${DEFAULT_COLORS.border}`);
    expect(light.css).not.toContain("prefers-color-scheme");
    const dark = mount({ colors: { accent: "#ff0000", dark_accent: "#00ff00" }, theme: "dark" });
    expect(dark.css).toContain("--accent: #00ff00");
    expect(dark.css).not.toContain("#ff0000");
  });

  it("uses the popup's CSS rules", () => {
    const { css } = mount({ position: "top-left" });
    const popup = promptCss(DEFAULT_COLORS, "top-left");
    for (const rule of [".later { background: transparent;", ".allow { background: var(--accent);", "h2 { margin: 0 0 4px;"]) {
      expect(css).toContain(rule);
      expect(popup).toContain(rule);
    }
  });

  it("removes itself and restores the container; mounting twice works", () => {
    const { container, remove } = mount();
    const second = mountPromptPreview(container, {});
    expect(container.querySelectorAll(`[${PROMPT_PREVIEW_ATTRIBUTE}]`)).toHaveLength(2);
    remove();
    second();
    second();
    expect(container.querySelectorAll(`[${PROMPT_PREVIEW_ATTRIBUTE}]`)).toHaveLength(0);
  });
});
