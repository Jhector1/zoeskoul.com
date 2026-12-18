import {describe, expect, it} from "vitest";
import {isPublicSocialImagePath, applyNativeSeoToHtml, defaultProjectSeoSettings, parseProjectSeoSettingsChange, readProjectSeoSettings} from "./projectSeoSettings";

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

it("accepts only a bounded public raster path and preserves the old settings shape", () => {
  const old = defaultProjectSeoSettings("Site", null);
  expect(readProjectSeoSettings(old,old)).toEqual(old);
  for (const path of ["/share.png","/assets/share-1.JPG","/images/social.webp"]) {
    expect(isPublicSocialImagePath(path)).toBe(true);
    expect(parseProjectSeoSettingsChange({expected:old,next:{...old,socialImagePath:path}})?.next.socialImagePath).toBe(path);
  }
  for (const path of ["https://other.example/a.png","//other.example/a.png","/../a.png","/a/%2e%2e/a.png","/a.png?token=secret","/a.svg","/a.png#x","/a.png\n","/a\\b.png","/x"+"a".repeat(512)+".png"]) {
    expect(isPublicSocialImagePath(path)).toBe(false);
    expect(parseProjectSeoSettingsChange({expected:old,next:{...old,socialImagePath:path}})).toBeNull();
  }
  expect(parseProjectSeoSettingsChange({expected:{...old,socialImagePath:"/share.png"},next:{...old,socialImagePath:null}})?.next.socialImagePath).toBeNull();
});
