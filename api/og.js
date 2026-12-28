// GET /api/og?url=<page> -> metadata + ordered image candidates
import { resolve, parsePage } from "../lib/ogcore.js";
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
export default async function (request) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const p = parsePage(request);
  if (p.error) return json({ error: p.error }, 400);
  try {
    const r = await resolve(p.page);
    return json({
      url: p.page.href,
      title: r.meta.title,
      description: r.meta.description,
      site: r.meta.site,
      image: r.images[0] || "",
      images: r.images,
      favicon: r.fav,
      source: r.source,
    });
  } catch (e) {
    return json({ url: p.page.href, title: "", image: "", images: [], favicon: "", source: "", error: "resolve_failed" }, 200);
  }
}
