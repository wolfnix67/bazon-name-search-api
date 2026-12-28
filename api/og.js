// GET /api/og?url=<page>
// -> { url, title, description, site, image, images[], favicon, source }
// Image chain: og:image -> mShots -> thum.io -> microlink -> favicon.
export const config = { runtime: "edge" };

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0 Safari/537.36";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Cache-Control": "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400",
};
const MIN_BYTES = 4000;

function json(body, status) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: Object.assign({ "Content-Type": "application/json; charset=utf-8" }, CORS),
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url, ms, opts) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    return await fetch(url, Object.assign({ signal: ctl.signal, redirect: "follow" }, opts || {}));
  } finally {
    clearTimeout(t);
  }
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
  return String(s).replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)));
}
function abs(u, base) {
  if (!u) return "";
  try { return new URL(u, base).href; } catch { return ""; }
}

function extract(html, base) {
  const meta = {};
  const tagRe = /<meta\b[^>]*>/gi;
  let m;
  while ((m = tagRe.exec(html))) {
    const a = attrs(m[0]);
    const key = (a.property || a.name || "").toLowerCase();
    const val = a.content || "";
    if (key && val && !(key in meta)) meta[key] = val;
  }
  let title = meta["og:title"] || meta["twitter:title"] || "";
  if (!title) {
    const t = html.match(/<title[^>]*>([\s\S]{1,300}?)<\/title>/i);
    if (t) title = decodeEntities(t[1]).trim();
  }
  const image = meta["og:image:secure_url"] || meta["og:image:url"] || meta["og:image"] ||
    meta["twitter:image"] || meta["twitter:image:src"] || "";

  let favicon = "";
  const icons = [];
  const linkRe = /<link\b[^>]*>/gi;
  while ((m = linkRe.exec(html))) {
    const a = attrs(m[0]);
    const rel = (a.rel || "").toLowerCase();
    if (rel.indexOf("icon") >= 0 && a.href) icons.push(a);
  }
  const pick = icons.find((i) => /apple-touch-icon/i.test(i.rel || "")) ||
    icons.sort((a, b) => (parseInt((b.sizes || "0").split("x")[0], 10) || 0) - (parseInt((a.sizes || "0").split("x")[0], 10) || 0))[0];
  if (pick && pick.href) favicon = abs(pick.href, base);

  return {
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
  if (h === "youtu.be") id = page.pathname.split("/")[1] || "";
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

// A candidate counts only if it is a real, non-trivial raster image.
async function checkImage(url, ms) {
  try {
    const r = await get(url, ms, { headers: { "user-agent": UA, accept: "image/*,*/*;q=0.8" } });
    if (!r.ok) return false;
    const ct = (r.headers.get("content-type") || "").toLowerCase();
    if (ct.indexOf("image/") !== 0) return false;
    if (ct.indexOf("gif") >= 0) return false;            // thum.io spinner
    if (ct.indexOf("svg") >= 0) return false;            // icons only
    const buf = await r.arrayBuffer();
    return buf.byteLength >= MIN_BYTES;
  } catch (e) {
    return false;
  }
}

async function shotMshots(page) {
  const u = "https://s0.wp.com/mshots/v1/" + encodeURIComponent(page.href) + "?w=600&h=400";
  const h = { headers: { "user-agent": UA } };
  try {
    const r = await get(u, 9000, h);          // first call kicks off generation
    if (r.ok) {
      const ct = (r.headers.get("content-type") || "").toLowerCase();
      if (ct.indexOf("image/") === 0 && ct.indexOf("gif") < 0) {
        const buf = await r.arrayBuffer();
        if (buf.byteLength >= MIN_BYTES) return u;
      }
    }
  } catch (e) {}
  await sleep(2500);
  return (await checkImage(u, 9000)) ? u : "";
}

async function shotThumio(page) {
  const u = "https://image.thum.io/get/width/600/crop/400/" + page.href;
  if (await checkImage(u, 9000)) return u;
  await sleep(3000);
  return (await checkImage(u, 9000)) ? u : "";
}

async function shotMicrolink(page) {
  try {
    const r = await get("https://api.microlink.io/?url=" + encodeURIComponent(page.href) + "&screenshot=true&meta=false",
      9000, { headers: { accept: "application/json", "user-agent": UA } });
    if (!r.ok) return "";
    const j = await r.json();
    const u = j && j.data && j.data.screenshot && j.data.screenshot.url;
    if (!u) return "";
    return (await checkImage(u, 6000)) ? u : "";
  } catch (e) {
    return "";
  }
}

export default async function (request) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const target = new URL(request.url).searchParams.get("url");
  if (!target) return json({ error: "missing url" }, 400);
  let page;
  try { page = new URL(target); } catch { return json({ error: "bad url" }, 400); }
  if (page.protocol !== "http:" && page.protocol !== "https:") return json({ error: "bad scheme" }, 400);

  const host = page.hostname.replace(/^www\./, "");
  const ddgFav = "https://icons.duckduckgo.com/ip3/" + host + ".ico";

  // start screenshot generation in parallel with the page fetch
  const shots = [
    shotMshots(page).catch(() => ""),
    shotThumio(page).catch(() => ""),
    shotMicrolink(page).catch(() => ""),
  ];

  let out = { title: "", description: "", site: "", image: "", favicon: "" };
  try {
    const r = await get(page.href, 8000, {
      headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml,*/*;q=0.8", "accept-language": "ar,en;q=0.8" },
    });
    const ct = (r.headers.get("content-type") || "").toLowerCase();
    if (r.ok && (!ct || ct.indexOf("html") >= 0)) {
      const buf = await r.arrayBuffer();
      out = extract(new TextDecoder("utf-8").decode(buf.slice(0, 400000)), r.url || page.href);
    }
  } catch (e) {}

  const images = [];
  const yt = ytThumb(page);
  if (yt) images.push(yt);
  if (out.image && out.image !== yt) {
    if (await checkImage(out.image, 6000)) images.push(out.image);
  }
  let source = images.length ? (yt && images[0] === yt ? "youtube" : "og:image") : "";

  if (!images.length) {
    const results = await Promise.allSettled(shots);
    const names = ["mshots", "thum.io", "microlink"];
    results.forEach((res, i) => {
      const u = res.status === "fulfilled" ? res.value : "";
      if (u) { images.push(u); if (!source) source = names[i]; }
    });
  }

  const fav = out.favicon || ddgFav;
  if (fav && fav !== ddgFav) images.push(fav);
  images.push(ddgFav);

  return json({
    url: page.href,
    title: out.title,
    description: out.description,
    site: out.site,
    image: images[0] || "",
    images,
    favicon: fav,
    source: source || (images.length ? "favicon" : ""),
  });
}
