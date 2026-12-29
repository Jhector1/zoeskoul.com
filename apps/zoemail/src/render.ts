import sanitize from "sanitize-html";
import { get } from "node:https";
import { endpoint } from "./network";
import { parse, scan, attachment, need } from "./provider";

// No client fetch. Restrict even opt-in remote reads to approved HTTPS image origins.
async function image(url: URL) {
  need(
    url.protocol === "https:" &&
      !url.port &&
      !url.username &&
      !url.password &&
      process.env.ZOEMAIL_IMAGE_HOSTS?.split(",").includes(url.hostname),
  );
  const pin = await endpoint(url.hostname, 443);
  return new Promise<Buffer>((resolve, reject) => {
    const req = get(
      {
        host: pin.host,
        port: 443,
        ...pin.tls,
        path: url.pathname + url.search,
        headers: { Host: url.hostname },
        signal: AbortSignal.timeout(4000),
      },
      (r) => {
        if (r.statusCode !== 200) {
          r.destroy();
          reject(Error());
          return;
        }
        const parts: Buffer[] = [];
        let size = 0;
        r.on("data", (b) => {
          if ((size += b.length) > 500000) r.destroy(Error());
          else parts.push(b);
        });
        r.on("error", reject).on("end", () => resolve(Buffer.concat(parts)));
      },
    );
    req.on("error", reject);
  });
}
export async function renderMessage(raw: Buffer, remote: boolean, limit: number) {
  const { html, files } = await parse(raw);
  const sources = new Set<string>(),
    approved = new Map<string, string>();
  let blocked = false;
  const release = (src: string) => {
    const data = approved.get(src) ?? "";
    approved.delete(src);
    return data;
  };
  const render = () =>
    sanitize(html, {
      allowedTags: [
        "p",
        "div",
        "h1",
        "h2",
        "h3",
        "h4",
        "hr",
        "br",
        "strong",
        "b",
        "em",
        "i",
        "u",
        "s",
        "span",
        "blockquote",
        "pre",
        "code",
        "table",
        "thead",
        "tfoot",
        "tbody",
        "tr",
        "td",
        "th",
        "ul",
        "ol",
        "li",
        "img",
      ],
      allowedAttributes: {
        img: ["src", "alt"],
        td: ["colspan", "rowspan"],
        th: ["colspan"],
        "*": ["style"],
      },
      allowedStyles: {
        "*": {
          color: [/^#[a-f0-9]{3,8}$/i],
          "background-color": [/^#[a-f0-9]{3,8}$/i],
          "text-align": [/^(left|center|right)$/],
          "font-weight": [/^(bold|[1-9]00)$/],
        },
      },
      allowedSchemesByTag: { img: ["data"] },
      nestingLimit: 48,
      transformTags: {
        a: (_, a) => ({
          tagName: "span",
          attribs: {},
          text: /^https:\/\//i.test(a.href ?? "") ? a.href.slice(0, 512) : "[link removed]",
        }),
        img: (_, a) => {
          const src = a.src ?? "";
          if (src.startsWith("https:")) blocked = true;
          if (sources.size < 6) sources.add(src);
          return {
            tagName: "img",
            attribs: { alt: (a.alt ?? "Image blocked").slice(0, 120), src: release(src) },
          };
        },
      },
    });
  render();
  let bytes = 0;
  for (const src of sources)
    try {
      const data = src.startsWith("cid:")
        ? files.find((f) => f.cid === src.slice(4))?.content
        : remote
          ? await image(new URL(src))
          : null;
      if (!data || !data.length || (bytes += data.length) > 1500000) continue;
      const type = data[0] === 137 ? "png" : "jpeg";
      attachment("inline." + type, data, limit);
      await scan(data);
      approved.set(src, "data:image/" + type + ";base64," + data.toString("base64"));
    } catch {
      /* Keep alt text when an image cannot be released. */
    }
  let embedded = 0;
  const safe = render().replace(/src="data:image\/[a-z]+;base64,[^"]+"/g, (s) =>
    (embedded += s.length) > 2100000 ? 'alt="Image blocked"' : s,
  );
  return { html: safe, blocked };
}
