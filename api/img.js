// GET /api/img?url=<page>&i=0 -> streams the best image for that page.
// Streaming (not redirect) so hotlink/referer rules can't block it and it works
// anywhere <img> works, even where fetch/CORS is restricted (Android WebView).
import { resolve, parsePage, get, UA } from "../lib/ogcore.js";
export const config = { runtime: "edge" };
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Cache-Control": "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400",
};
export default async function (request) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const p = parsePage(request);
  if (p.error) return new Response(p.error, { status: 400, headers: CORS });
  const idx = Math.max(0, Math.min(9, Number(new URL(request.url).searchParams.get("i") || 0)));
  try {
    const r = await resolve(p.page);
    const target = r.images[idx] || "";
    if (!target) return new Response("no image", { status: 404, headers: CORS });
    const img = await get(target, 12000, { headers: { "user-agent": UA, accept: "image/*,*/*;q=0.8" } });
    if (!img.ok) return new Response("image fetch " + img.status, { status: 404, headers: CORS });
    const ct = (img.headers.get("content-type") || "image/jpeg").toLowerCase();
    if (ct.indexOf("image/") !== 0) return new Response("not an image", { status: 404, headers: CORS });
    const buf = await img.arrayBuffer();
    if (!buf.byteLength) return new Response("empty", { status: 404, headers: CORS });
    return new Response(buf, {
      status: 200,
      headers: Object.assign({ "Content-Type": ct, "Content-Length": String(buf.byteLength) }, CORS),
    });
  } catch (e) {
    return new Response("resolve failed", { status: 404, headers: CORS });
  }
}
