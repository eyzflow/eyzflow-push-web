import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TEXTS, PROMPT_HOST_ID, showSoftPrompt } from "../src/prompt";

function parts() {
  const host = document.getElementById(PROMPT_HOST_ID);
  const root = host?.shadowRoot;
  const buttons = Array.from(root?.querySelectorAll("button") ?? []);
  return {
    host,
    root,
    dialog: root?.querySelector("[role=dialog]") as HTMLElement | null,
    later: buttons.find((b) => b.className === "later") as HTMLButtonElement,
    allow: buttons.find((b) => b.className === "allow") as HTMLButtonElement,
  };
}

describe("soft prompt", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("is a labelled dialog with Allow and Not now", () => {
    showSoftPrompt(document, {}, { onAllow: vi.fn(), onLater: vi.fn() });
    const { dialog, root, allow, later } = parts();
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute("aria-modal")).toBe("false");
    const title = root?.getElementById(dialog?.getAttribute("aria-labelledby") ?? "");
    const body = root?.getElementById(dialog?.getAttribute("aria-describedby") ?? "");
    expect(title?.textContent).toBe(DEFAULT_TEXTS.title);
    expect(body?.textContent).toBe(DEFAULT_TEXTS.body);
    expect(allow.textContent).toBe("Allow");
    expect(later.textContent).toBe("Not now");
    expect(allow.type).toBe("button");
  });

  it("takes the site's words and colours", () => {
    showSoftPrompt(
      document,
      { texts: { title: "Neuigkeiten?", allow: "Erlauben", later: "Nicht jetzt" }, colors: { accent: "#ff0000", darkAccent: "#00ff00" } },
      { onAllow: vi.fn(), onLater: vi.fn() },
    );
    const { root, allow, later } = parts();
    expect(root?.querySelector("h2")?.textContent).toBe("Neuigkeiten?");
    expect(allow.textContent).toBe("Erlauben");
    expect(later.textContent).toBe("Nicht jetzt");
    const css = root?.querySelector("style")?.textContent ?? "";
    expect(css).toContain("--accent: #ff0000");
    expect(css).toContain("--accent: #00ff00");
  });

  it("follows dark mode and reduced motion", () => {
    showSoftPrompt(document, {}, { onAllow: vi.fn(), onLater: vi.fn() });
    const css = parts().root?.querySelector("style")?.textContent ?? "";
    expect(css).toContain("@media (prefers-color-scheme: dark)");
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*{\s*\.panel { transform: none;/);
  });

  it("runs onAllow inside the click, then closes", () => {
    const onAllow = vi.fn();
    const onLater = vi.fn();
    showSoftPrompt(document, {}, { onAllow, onLater });
    parts().allow.click();
    expect(onAllow).toHaveBeenCalledTimes(1);
    expect(onLater).not.toHaveBeenCalled();
    expect(document.getElementById(PROMPT_HOST_ID)).toBeNull();
  });

  it("Not now and Escape both answer later", () => {
    const onLater = vi.fn();
    showSoftPrompt(document, {}, { onAllow: vi.fn(), onLater });
    parts().later.click();
    expect(onLater).toHaveBeenCalledTimes(1);

    showSoftPrompt(document, {}, { onAllow: vi.fn(), onLater });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(onLater).toHaveBeenCalledTimes(2);
    expect(document.getElementById(PROMPT_HOST_ID)).toBeNull();
  });

  it("moves focus to Allow and gives it back on close", () => {
    const button = document.createElement("button");
    document.body.append(button);
    button.focus();
    const prompt = showSoftPrompt(document, {}, { onAllow: vi.fn(), onLater: vi.fn() });
    expect(parts().root?.activeElement).toBe(parts().allow);
    prompt.close();
    expect(document.activeElement).toBe(button);
  });

  it("does not take focus from a field the viewer is typing in", () => {
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    showSoftPrompt(document, {}, { onAllow: vi.fn(), onLater: vi.fn() });
    expect(document.activeElement).toBe(input);
  });
});
