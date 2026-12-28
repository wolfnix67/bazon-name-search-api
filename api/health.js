import handler from "../worker.js";
import { env, withPath } from "../lib/env.js";

export const config = { runtime: "edge" };

export default function (request) {
  return handler.fetch(withPath(request, "/api/health"), env());
}
