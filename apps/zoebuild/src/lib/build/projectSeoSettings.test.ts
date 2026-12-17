import {describe, expect, it} from "vitest";
import {applyNativeSeoToHtml, defaultProjectSeoSettings, parseProjectSeoSettingsChange, readProjectSeoSettings} from "./projectSeoSettings";

describe("native project SEO", () => {
  it("normalizes defaults and preserves an explicit noindex setting", () => {
    const defaults = defaultProjectSeoSettings("My Site", "A short description");
    expect(readProjectSeoSettings({robots:"noindex,nofollow",sitemapEnabled:false}, defaults)).toMatchObject({title:"My Site",description:"A short description",robots:"noindex,nofollow",sitemapEnabled:false});
  });
  it("accepts only the bounded optimistic-concurrency shape", () => {
    const settings = {title:"Site",description:null,robots:"index,follow",sitemapEnabled:true};
    expect(parseProjectSeoSettingsChange({expected:settings,next:{...settings,title:"Updated"}})?.next.title).toBe("Updated");
    expect(parseProjectSeoSettingsChange({expected:settings,next:{...settings,title:"x".repeat(121)}})).toBeNull();
  });
  it("escapes customer metadata and updates the committed document head", () => {
    const html = applyNativeSeoToHtml("<html><head><title>Old</title></head><body></body></html>", {title:"A & B",description:"Say \"hello\"",robots:"index,follow",sitemapEnabled:true});
    expect(html).toContain("<title>A &amp; B</title>");
    expect(html).toContain('name="description" content="Say &quot;hello&quot;"');
    expect(html).not.toContain("<title>Old</title>");
  });
});
