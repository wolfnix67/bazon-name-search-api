export function env() {
  var p;
  try { p = (typeof process !== "undefined" && process && process.env) ? process.env : {}; } catch (e) { p = {}; }
  return new Proxy(p, {
    get: function (t, k) { try { return t[String(k)]; } catch (e) { return undefined; } },
    has: function (t, k) { try { return String(k) in t; } catch (e) { return false; } }
  });
}

export function withPath(req, path) {
  var u = new URL(req.url);
  u.pathname = path;
  var init = { method: req.method, headers: req.headers };
  if (req.method !== "GET" && req.method !== "HEAD") init.body = req.body;
  return new Request(u.toString(), init);
}
