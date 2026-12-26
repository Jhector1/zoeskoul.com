import { afterEach, describe, expect, it, vi } from "vitest";
import { syncZoeComposerLayout } from "./zoeComposerLayout";

// Geometry fixture; actual native text wrapping is checked in browser acceptance.
function fixture(value = "", width = 340, minimum = 36, maximum = 144) {
  const row = { clientWidth: width, dataset: {} };
  const textarea = { value, style: {} };
  const measure = {
    value: "", style: { width: "", height: "" },
    get scrollHeight() {
      const chars = Math.max(1, Math.floor((parseFloat(this.style.width) - 10) / 8));
      return 16 + 20 * this.value.split("\n").reduce((lines, line) => lines + Math.max(1, Math.ceil(line.length / chars)), 0);
    },
  };
  const action = (width: number) => ({ getBoundingClientRect: () => ({ width }) });
  vi.stubGlobal("getComputedStyle", () => ({ paddingLeft: "6px", paddingRight: "6px", columnGap: "4px", minHeight: `${minimum}px`, maxHeight: `${maximum}px` }));
  const layout = (hasAttachments = false) => syncZoeComposerLayout({
    row: row as unknown as HTMLElement,
    textarea: textarea as unknown as HTMLTextAreaElement,
    measure: measure as unknown as HTMLTextAreaElement,
    leading: action(30) as unknown as HTMLElement,
    trailing: action(69) as unknown as HTMLElement,
    hasAttachments,
  });
  return { row, textarea, measure, layout };
}

afterEach(() => vi.unstubAllGlobals());

describe("adaptive shared Zoe composer", () => {
  it("keeps empty and short drafts compact", () => {
    const f = fixture();
    expect(f.layout()).toEqual({ expanded: false, height: 36 });
    f.textarea.value = "Build a site";
    expect(f.layout()).toEqual({ expanded: false, height: 36 });
  });
  it("stays expanded when text wraps at compact width but fits full width", () => {
    const f = fixture("w".repeat(30));
    for (let i = 0; i < 5; i++) expect(f.layout()).toEqual({ expanded: true, height: 36 });
    expect(f.measure.style.width).toBe("328px");
  });
  it("expands with a newline and caps long prompts", () => {
    const f = fixture("one\ntwo");
    expect(f.layout()).toEqual({ expanded: true, height: 56 });
    f.textarea.value = "long\n".repeat(100);
    expect(f.layout()).toEqual({ expanded: true, height: 144 });
  });
  it("expands for attachments, then collapses without discarding text", () => {
    const f = fixture("Hello");
    expect(f.layout(true)).toEqual({ expanded: true, height: 36 });
    expect(f.row.dataset).toEqual({ expanded: "true", hasAttachments: "true" });
    expect(f.layout()).toEqual({ expanded: false, height: 36 });
    expect(f.textarea.value).toBe("Hello");
  });
  it("reads the actual CSS height bounds at either density", () => {
    const f = fixture("", 720, 40.5, 162);
    expect(f.layout()).toEqual({ expanded: false, height: 40.5 });
    f.textarea.value = "long\n".repeat(100);
    expect(f.layout()).toEqual({ expanded: true, height: 162 });
  });
  it("recalculates on narrow and wide rail changes", () => {
    const f = fixture("Hello", 145);
    expect(f.layout().expanded).toBe(true);
    f.row.clientWidth = 340;
    expect(f.layout().expanded).toBe(false);
  });
});
