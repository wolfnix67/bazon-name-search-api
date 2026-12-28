// GET /api/img?url=<page> -> 302 to the best image for that page.
// Usable directly as <img src>, so it works even where fetch/CORS is blocked.
import { resolve, parsePage } from "../lib/ogcore.js";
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
  try {
    const r = await resolve(p.page);
    const idx = Math.max(0, Math.min(9, Number(new URL(request.url).searchParams.get("i") || 0)));
    const target = r.images[idx] || "";
    if (!target) return new Response("no image", { status: 404, headers: CORS });
    return new Response(null, { status: 302, headers: Object.assign({ Location: target }, CORS) });
  } catch (e) {
    return new Response("resolve failed", { status: 404, headers: CORS });
  }
}
