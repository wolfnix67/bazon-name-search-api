// Deno Deploy entrypoint for the name-search tool.
// Same behaviour as the Cloudflare Worker: the whole handler lives in worker.js.
import handler from "./worker.js";

const env = new Proxy({}, {
  get(_t, key) {
    try { return Deno.env.get(String(key)); } catch { return undefined; }
  },
  has(_t, key) {
    try { return Deno.env.get(String(key)) !== undefined; } catch { return false; }
  },
});

Deno.serve((request: Request) => handler.fetch(request, env));
