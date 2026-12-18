export type ProjectSeoSettings = Readonly<{
  title: string;
  description: string | null;
  robots: "index,follow" | "noindex,nofollow";
  sitemapEnabled: boolean;
  socialImagePath?: string | null;
}>;

/** Only a same-site public raster image path, never a private media URL,
 * presigned object, arbitrary external URL or path traversal. The gateway
 * independently verifies the file in the selected immutable client artifact. */
export function isPublicSocialImagePath(value: unknown): value is string {
  return typeof value === "string" && value.length <= 512 && /^\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9._-]*\.(?:png|jpe?g|webp|gif)$(?![\s\S])/i.test(value) && !value.includes("..");
}

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text || text.length > max || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text)) return null;
  return text;
}

export function defaultProjectSeoSettings(title: string, description: string | null): ProjectSeoSettings {
  return {
    title: cleanText(title, 120) ?? "",
    description: cleanText(description, 320),
    robots: "index,follow",
    sitemapEnabled: true,
  };
}

export function readProjectSeoSettings(value: unknown, defaults: ProjectSeoSettings): ProjectSeoSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) return defaults;
  const record = value as Record<string, unknown>;
  const title = cleanText(record.title, 120) ?? defaults.title;
  const description = record.description === null ? null : cleanText(record.description, 320) ?? defaults.description;
  const robots = record.robots === "noindex,nofollow" ? "noindex,nofollow" : "index,follow";
  const sitemapEnabled = typeof record.sitemapEnabled === "boolean" ? record.sitemapEnabled : defaults.sitemapEnabled;
  const socialImagePath = record.socialImagePath === null || isPublicSocialImagePath(record.socialImagePath) ? record.socialImagePath : undefined;
  return {title, description, robots, sitemapEnabled, ...(socialImagePath === undefined ? {} : {socialImagePath})};
}

export function parseProjectSeoSettingsChange(value: unknown): {expected: ProjectSeoSettings; next: ProjectSeoSettings} | null {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).sort().join(",") !== "expected,next") return null;
  const decode = (input: unknown): ProjectSeoSettings | null => {
    if (!input || typeof input !== "object" || Array.isArray(input)) return null;
    const record = input as Record<string, unknown>;
    const keys = Object.keys(record).sort().join(",");
    if (keys !== "description,robots,sitemapEnabled,title" && keys !== "description,robots,sitemapEnabled,socialImagePath,title") return null;
    if ("socialImagePath" in record && record.socialImagePath !== null && !isPublicSocialImagePath(record.socialImagePath)) return null;
    const title = cleanText(record.title, 120);
    const description = record.description === null ? null : cleanText(record.description, 320);
    if (title === null || (record.description !== null && description === null) || (record.robots !== "index,follow" && record.robots !== "noindex,nofollow") || typeof record.sitemapEnabled !== "boolean") return null;
    return {title, description, robots: record.robots, sitemapEnabled: record.sitemapEnabled, ...("socialImagePath" in record ? {socialImagePath: record.socialImagePath as string | null} : {})};
  };
  const input = value as Record<string, unknown>;
  const expected = decode(input.expected);
  const next = decode(input.next);
  return expected && next ? {expected, next} : null;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[character]!));
}

/** Applies only server-owned metadata to the committed document head. */
export function applyNativeSeoToHtml(html: string, settings: ProjectSeoSettings): string {
  if (!/<head(?:\s[^>]*)?>/i.test(html)) return html;
  const title = escapeHtml(settings.title);
  const description = settings.description === null ? null : escapeHtml(settings.description);
  let output = html.replace(/<title(?:\s[^>]*)?>[\s\S]*?<\/title>/i, `<title>${title}</title>`);
  if (!/<title(?:\s[^>]*)?>/i.test(output)) output = output.replace(/<head(?:\s[^>]*)?>/i, (head) => `${head}<title>${title}</title>`);
  const metadata = [
    description === null ? "" : `<meta name="description" content="${description}">`,
    `<meta name="robots" content="${settings.robots}">`,
  ].filter(Boolean).join("");
  if (metadata) output = output.replace(/<head(?:\s[^>]*)?>/i, (head) => `${head}${metadata}`);
  return output;
}
