/**
 * Làm Bài VB — API Client (Option A Render Free wake/poll/resume standard)
 * Synced with TRONDE VB rules:
 * - 10-minute _lastServerOkAt warm window skips /api/health
 * - GET /api/health (75s cap) wakes cold Render Free instance
 * - Never blindly retry large POST 4x on 4G: on 502/503/504/timeout, re-wake once and retry POST at most once
 */
(function (global) {
  "use strict";

  const DEFAULT_API = (location.hostname === "localhost" || location.hostname === "127.0.0.1")
    ? "http://127.0.0.1:8000"
    : "https://lambai-api.onrender.com";

  const API_BASE = (localStorage.getItem("lambai_api_override") || DEFAULT_API).replace(/\/+$/, "");
  const WARM_WINDOW_MS = 10 * 60 * 1000;
  let _lastServerOkAt = 0;
  let _wakePromise = null;

  function fetchWithTimeout(url, opts, timeoutMs) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const merged = Object.assign({}, opts || {}, { signal: ctrl.signal });
    return fetch(url, merged).finally(() => clearTimeout(timer));
  }

  async function ensureServerAwake(onStatus) {
    if (Date.now() - _lastServerOkAt < WARM_WINDOW_MS) {
      return true;
    }
    if (_wakePromise) return _wakePromise;

    _wakePromise = (async () => {
      if (typeof onStatus === "function") {
        onStatus("Đang kết nối máy chủ chấm bài (có thể mất 20–40 giây nếu máy chủ vừa nghỉ)...");
      }
      const deadline = Date.now() + 75000;
      let delay = 2000;
      while (Date.now() < deadline) {
        try {
          const resp = await fetchWithTimeout(`${API_BASE}/api/health`, { method: "GET" }, 12000);
          if (resp.ok) {
            _lastServerOkAt = Date.now();
            return true;
          }
        } catch (_) {
          // wait and retry lightweight health ping
        }
        await new Promise((r) => setTimeout(r, delay));
        delay = Math.min(delay + 2000, 6000);
      }
      throw new Error("Máy chủ phản hồi chậm. Vui lòng thử lại sau vài giây.");
    })().finally(() => {
      _wakePromise = null;
    });

    return _wakePromise;
  }

  async function apiRequest(path, opts, onStatus) {
    await ensureServerAwake(onStatus);
    const url = `${API_BASE}${path}`;
    const timeoutMs = (opts && opts.timeoutMs) || 35000;
    const reqOpts = Object.assign({}, opts || {});
    delete reqOpts.timeoutMs;

    async function doFetch() {
      const resp = await fetchWithTimeout(url, reqOpts, timeoutMs);
      if (resp.status === 502 || resp.status === 503 || resp.status === 504) {
        const err = new Error("SERVER_WAKING");
        err.transient = true;
        throw err;
      }
      if (!resp.ok) {
        let msg = `Lỗi máy chủ (${resp.status})`;
        try {
          const j = await resp.json();
          if (j && j.detail) msg = j.detail;
        } catch (_) {}
        const err = new Error(msg);
        err.status = resp.status;
        throw err;
      }
      _lastServerOkAt = Date.now();
      return resp;
    }

    try {
      return await doFetch();
    } catch (err) {
      if (err && (err.transient || err.name === "AbortError")) {
        _lastServerOkAt = 0;
        await ensureServerAwake(onStatus);
        return await doFetch();
      }
      throw err;
    }
  }

  // Ecosystem hidden #versionPill (triple-click within 700ms reveals v-b-d for 5s)
  function initVersionPill(label, versionTag) {
    const pill = document.getElementById("versionPill");
    const txt = document.getElementById("versionPillText");
    if (!pill || !txt) return;
    txt.textContent = label;
    let clicks = 0;
    let clickTimer = null;
    let hideTimer = null;
    pill.addEventListener("click", () => {
      clicks += 1;
      clearTimeout(clickTimer);
      if (clicks >= 3) {
        clicks = 0;
        txt.textContent = versionTag;
        clearTimeout(hideTimer);
        hideTimer = setTimeout(() => { txt.textContent = label; }, 5000);
      } else {
        clickTimer = setTimeout(() => { clicks = 0; }, 700);
      }
    });
  }

  function renderMathIn(container) {
    if (!container || typeof global.katex === "undefined") return;
    const nodes = container.querySelectorAll(".lb-math[data-tex]");
    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i];
      if (el.dataset.rendered === "1") continue;
      try {
        global.katex.render(el.dataset.tex, el, { throwOnError: false, displayMode: false });
        el.dataset.rendered = "1";
      } catch (_) {}
    }
  }

  global.LambaiAPI = {
    API_BASE,
    ensureServerAwake,
    apiRequest,
    initVersionPill,
    renderMathIn,
  };
})(window);
