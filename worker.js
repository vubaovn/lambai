import { onRequest } from "./functions/api/[[route]].js";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      const rest = url.pathname.slice(5).replace(/^\/+|\/+$/g, "");
      const route = rest ? rest.split("/") : [];
      return onRequest({ request, env, ctx, params: { route } });
    }
    return env.ASSETS.fetch(request);
  },
};
