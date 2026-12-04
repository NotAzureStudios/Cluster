// Reads a page's link-preview tags. Pure: no I/O, so it can be tested directly.

const decode = (value: string) => value.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code))).replace(/\s+/g, " ").trim();

function metaContent(head: string, ...names: string[]) {
  for (const name of names) {
    const pattern = new RegExp(`<meta\\b[^>]*(?:property|name)=["']${name.replace(/[:.]/g, "\\$&")}["'][^>]*>`, "i");
    const tag = head.match(pattern)?.[0];
    const content = tag?.match(/\bcontent=["']([^"']*)["']/i)?.[1];
    if (content?.trim()) return decode(content);
  }
  return undefined;
}

/** Title, description, site name and picture from a page's <head>. */
export function parseLinkHead(html: string) {
  const head = html.match(/<head[\s\S]*?<\/head>/i)?.[0] || html;
  return {
    title: (metaContent(head, "og:title", "twitter:title") || decode(head.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "")).slice(0, 200) || undefined,
    description: metaContent(head, "og:description", "twitter:description", "description")?.slice(0, 400),
    siteName: metaContent(head, "og:site_name", "application-name")?.slice(0, 80),
    imageRef: metaContent(head, "og:image:secure_url", "og:image", "twitter:image", "twitter:image:src"),
  };
}

