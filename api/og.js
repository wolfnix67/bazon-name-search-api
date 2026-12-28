// GET /api/og?url=<page>  ->  { url, title, description, image, favicon, site }
// Returns OpenGraph/Twitter image + favicon for a page, with long edge caching.
export const config = { runtime: "edge" };

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Cache-Control": "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400",
};

function json(body, status) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: Object.assign({ "Content-Type": "application/json; charset=utf-8" }, CORS),
  });
}

function attrs(tag) {
  const out = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let m;
  while ((m = re.exec(tag))) {
    const v = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4];
    out[m[1].toLowerCase()] = decodeEntities(v || "");
  }
  return out;
}

function decodeEntities(s) {
  return String(s)
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)));
}

function abs(u, base) {
  if (!u) return "";
  try {
    return new URL(u, base).href;
  } catch {
    return "";
  }
}

function extract(html, base) {
  const meta = {};
  const tagRe = /<meta\b[^>]*>/gi;
  let m;
  while ((m = tagRe.exec(html))) {
    const a = attrs(m[0]);
    const key = (a.property || a.name || "").toLowerCase();
    const val = a.content || "";
    if (!key || !val) continue;
    if (!(key in meta)) meta[key] = val;
  }

  let title = meta["og:title"] || meta["twitter:title"] || "";
  if (!title) {
    const t = html.match(/<title[^>]*>([\s\S]{1,300}?)<\/title>/i);
    if (t) title = decodeEntities(t[1]).trim();
  }

  let image =
    meta["og:image:secure_url"] ||
    meta["og:image:url"] ||
    meta["og:image"] ||
    meta["twitter:image"] ||
    meta["twitter:image:src"] ||
    "";

  let favicon = "";
  const linkRe = /<link\b[^>]*>/gi;
  const icons = [];
  while ((m = linkRe.exec(html))) {
    const a = attrs(m[0]);
    const rel = (a.rel || "").toLowerCase();
    if (rel.indexOf("icon") >= 0 && a.href) icons.push(a);
  }
  const pick =
    icons.find((i) => /apple-touch-icon/i.test(i.rel || "") && /180|192|512/.test(i.sizes || "")) ||
    icons.find((i) => /apple-touch-icon/i.test(i.rel || "")) ||
    icons.sort((a, b) => (parseInt((b.sizes || "0").split("x")[0], 10) || 0) - (parseInt((a.sizes || "0").split("x")[0], 10) || 0))[0];
  if (pick && pick.href) favicon = abs(pick.href, base);

  return {
    url: base,
    title: title.slice(0, 300),
    description: (meta["og:description"] || meta["twitter:description"] || meta["description"] || "").slice(0, 500),
    site: meta["og:site_name"] || "",
    image: image ? abs(image, base) : "",
    favicon,
  };
}

function ytThumb(page) {
  const h = page.hostname.replace(/^www\./, "");
  const isYt = h === "youtu.be" || h === "m.youtube.com" || /(^|\.)youtube\.com$/.test(h);
  if (!isYt) return "";
  let id = "";
  if (h === "youtu.be") id = (page.pathname.split("/")[1] || "");
  else {
    id = page.searchParams.get("v") || "";
    if (!id) {
      const m = page.pathname.match(/^\/(?:shorts|embed|live|v)\/([\w-]{6,})/);
      if (m) id = m[1];
    }
  }
  id = id.replace(/[^\w-]/g, "");
  return id ? "https://i.ytimg.com/vi/" + id + "/hqdefault.jpg" : "";
}

export default async function (request) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

  const target = new URL(request.url).searchParams.get("url");
  if (!target) return json({ error: "missing url" }, 400);

  let page;
  try {
    page = new URL(target);
  } catch {
    return json({ error: "bad url" }, 400);
  }
  if (page.protocol !== "http:" && page.protocol !== "https:") return json({ error: "bad scheme" }, 400);

  const host = page.hostname.replace(/^www\./, "");
  const fallbackFav = "https://icons.duckduckgo.com/ip3/" + host + ".ico";

  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 7000);
    const r = await fetch(page.href, {
      redirect: "follow",
      signal: ctl.signal,
      headers: {
        "user-agent": "Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36",
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "accept-language": "ar,en;q=0.8",
      },
    });
    clearTimeout(timer);

    const ct = (r.headers.get("content-type") || "").toLowerCase();
    if (ct && ct.indexOf("html") < 0) {
      return json({ url: page.href, title: "", image: "", favicon: fallbackFav, site: "" });
    }
    const buf = await r.arrayBuffer();
    const html = new TextDecoder("utf-8").decode(buf.slice(0, 400000));
    const out = extract(html, r.url || page.href);
    if (!out.image) out.image = ytThumb(page);
    if (!out.favicon) out.favicon = fallbackFav;
    return json(out);
  } catch (e) {
    return json({ url: page.href, title: "", image: ytThumb(page), favicon: fallbackFav, site: "", error: "fetch_failed" });
  }
}
