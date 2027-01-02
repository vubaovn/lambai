/**
 * Làm Bài VB — Cloudflare Edge API Client (v1.0-b1-d78)
 * 100% Cloudflare Pages + D1 + CDN (không dùng Render backend riêng, không cần thẻ thanh toán).
 */
(function (global) {
  "use strict";

  const isLocal = (location.hostname === "localhost" || location.hostname === "127.0.0.1");
  const EDGE_BASE = (localStorage.getItem("lambai_edge_override") || (isLocal ? "http://127.0.0.1:8000" : "")).replace(/\/+$/, "");

  function fetchWithTimeout(url, opts, timeoutMs) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const merged = Object.assign({}, opts || {}, { signal: ctrl.signal });
    return fetch(url, merged).finally(() => clearTimeout(timer));
  }

  async function apiRequest(path, opts) {
    const url = `${EDGE_BASE}${path}`;
    const timeoutMs = (opts && opts.timeoutMs) || 20000;
    const reqOpts = Object.assign({}, opts || {});
    delete reqOpts.timeoutMs;
    const resp = await fetchWithTimeout(url, reqOpts, timeoutMs);
    if (!resp.ok) {
      let msg = "Không thể kết nối hệ thống. Vui lòng thử lại.";
      try {
        const j = await resp.json();
        if (j && j.detail) msg = j.detail;
      } catch (_) {}
      const err = new Error(msg);
      err.status = resp.status;
      throw err;
    }
    return resp;
  }

  // Nhãn phiên bản & menu di động 2 tầng do CDN cdn.chamthi.io.vn/shell/vb-shell.v1.js điều khiển tập trung 100%.
  function initVersionPill() {}
  function initEcoNav() {}

  function _renderMathNode(el) {
    if (!el || el.dataset.rendered === "1") return;
    try {
      global.katex.render(el.dataset.tex || "", el, { throwOnError: false, displayMode: false });
      el.dataset.rendered = "1";
    } catch (_) {}
  }

  function renderMathIn(container, opts) {
    if (!container || typeof global.katex === "undefined") return;
    const nodes = container.querySelectorAll(".lb-math[data-tex]:not([data-rendered='1'])");
    if (!nodes.length) return;
    const sync = Boolean(opts && opts.sync);
    if (sync || nodes.length <= 30 || typeof global.requestAnimationFrame !== "function") {
      for (let i = 0; i < nodes.length; i++) _renderMathNode(nodes[i]);
      return;
    }
    // Render first 25 formulas immediately (zero flicker above the fold), then chunk 30/frame to stay 60fps
    const FIRST_BATCH = 25;
    const CHUNK = 30;
    let idx = 0;
    for (; idx < FIRST_BATCH && idx < nodes.length; idx++) _renderMathNode(nodes[idx]);
    const step = () => {
      const end = Math.min(idx + CHUNK, nodes.length);
      for (; idx < end; idx++) _renderMathNode(nodes[idx]);
      if (idx < nodes.length) global.requestAnimationFrame(step);
    };
    global.requestAnimationFrame(step);
  }

  if (typeof global.addEventListener === "function") {
    global.addEventListener("beforeprint", () => {
      if (typeof document !== "undefined") renderMathIn(document.body, { sync: true });
    });
  }

  global.LambaiAPI = {
    edgeUrl: (p) => `${EDGE_BASE}${p}`,
    EDGE_BASE,
    apiRequest,
    initVersionPill,
    initEcoNav,
    renderMathIn,
  };
})(window);
