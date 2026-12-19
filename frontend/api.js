/**
 * Làm Bài VB — Dual-Route API Client (v1.0-b1-d15)
 */
(function (global) {
  "use strict";

  const isLocal = (location.hostname === "localhost" || location.hostname === "127.0.0.1");
  const EDGE_BASE = (localStorage.getItem("lambai_edge_override") || (isLocal ? "http://127.0.0.1:8000" : "")).replace(/\/+$/, "");
  const PARSER_BASE = (localStorage.getItem("lambai_parser_override") || (isLocal ? "http://127.0.0.1:8000" : "https://lambai-vb-api.onrender.com")).replace(/\/+$/, "");

  const WARM_WINDOW_MS = 10 * 60 * 1000;
  let _lastParserOkAt = 0;
  let _wakePromise = null;

  function fetchWithTimeout(url, opts, timeoutMs) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const merged = Object.assign({}, opts || {}, { signal: ctrl.signal });
    return fetch(url, merged).finally(() => clearTimeout(timer));
  }

  // Wake parser server silently when teacher uploads a Word exam
  async function ensureParserAwake(onStatus) {
    if (Date.now() - _lastParserOkAt < WARM_WINDOW_MS) return true;
    if (_wakePromise) return _wakePromise;

    _wakePromise = (async () => {
      if (typeof onStatus === "function") {
        onStatus("Đang khởi động bộ xử lý đề thi, vui lòng chờ trong giây lát (tối đa 30–50 giây)...");
      }
      const deadline = Date.now() + 75000;
      let delay = 2000;
      while (Date.now() < deadline) {
        try {
          const resp = await fetchWithTimeout(`${PARSER_BASE}/api/health`, { method: "GET" }, 12000);
          if (resp.ok) {
            _lastParserOkAt = Date.now();
            return true;
          }
        } catch (_) {}
        await new Promise((r) => setTimeout(r, delay));
        delay = Math.min(delay + 2000, 6000);
      }
      throw new Error("Hệ thống đang bận xử lý. Vui lòng thử lại sau vài giây.");
    })().finally(() => {
      _wakePromise = null;
    });

    return _wakePromise;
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

  async function parserRequest(path, opts, onStatus) {
    await ensureParserAwake(onStatus);
    const url = `${PARSER_BASE}${path}`;
    const timeoutMs = (opts && opts.timeoutMs) || 60000;
    const reqOpts = Object.assign({}, opts || {});
    delete reqOpts.timeoutMs;

    async function doFetch() {
      const resp = await fetchWithTimeout(url, reqOpts, timeoutMs);
      if (resp.status === 502 || resp.status === 503 || resp.status === 504) {
        const err = new Error("PARSER_WAKING");
        err.transient = true;
        throw err;
      }
      if (!resp.ok) {
        let msg = "Không thể đọc tệp đề thi. Vui lòng kiểm tra lại định dạng tệp Word (.docx).";
        try {
          const j = await resp.json();
          if (j && j.detail) msg = j.detail;
        } catch (_) {}
        const err = new Error(msg);
        err.status = resp.status;
        throw err;
      }
      _lastParserOkAt = Date.now();
      return resp;
    }

    try {
      return await doFetch();
    } catch (err) {
      if (err && (err.transient || err.name === "AbortError")) {
        _lastParserOkAt = 0;
        await ensureParserAwake(onStatus);
        return await doFetch();
      }
      throw err;
    }
  }

  function initVersionPill(label, versionTag) {
    if (global.VB_APP_VERSION_CFG) return;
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

  // Chặn tuyệt đối popup mời tham gia nhóm Zalo (Zero-Idle-CPU: chỉ chạy 1 lần khi tải xong)
  function suppressZaloPopup() {
    const clean = () => {
      const nodes = document.querySelectorAll('[id*="zalo" i], [class*="zalo" i]');
      for (let i = 0; i < nodes.length; i++) {
        const el = nodes[i];
        if (!el || el.closest(".vb-topbar, .vb-footer, .vb-header")) continue;
        el.remove();
      }
    };
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", clean, { once: true });
    } else {
      clean();
    }
    window.addEventListener("load", clean, { once: true });
  }

  // Zero-Idle-CPU mobile drawer & 2-tier subpanels (khớp 1-1 với thanh điều hướng PC, không popup Zalo)
  function initEcoNav() {
    suppressZaloPopup();
    if (global.VB_APP_VERSION_CFG) return;
    const btn = document.getElementById("vbMobileToggleBtn");
    const drawer = document.getElementById("vb-mobile-drawer");
    if (!btn || !drawer) return;

    function closeAllSubpanels() {
      const subs = drawer.querySelectorAll(".vb-drawer-subpanel.open");
      for (let i = 0; i < subs.length; i++) subs[i].classList.remove("open");
      const toggles = drawer.querySelectorAll(".vb-drawer-sub-toggle[aria-expanded='true']");
      for (let i = 0; i < toggles.length; i++) toggles[i].setAttribute("aria-expanded", "false");
    }

    btn.addEventListener("click", () => {
      const isOpen = drawer.classList.toggle("open");
      btn.setAttribute("aria-expanded", String(isOpen));
      if (!isOpen) closeAllSubpanels();
    });

    drawer.addEventListener("click", (ev) => {
      const toggle = ev.target && ev.target.closest ? ev.target.closest(".vb-drawer-sub-toggle") : null;
      if (!toggle) return;
      const key = toggle.getAttribute("data-vb-sub");
      if (!key) return;
      const target = drawer.querySelector(`.vb-drawer-subpanel[data-vb-sub-for="${key}"]`);
      if (!target) return;
      const willOpen = !target.classList.contains("open");
      closeAllSubpanels();
      if (willOpen) {
        target.classList.add("open");
        toggle.setAttribute("aria-expanded", "true");
      }
    });

    let lastW = window.innerWidth;
    let rTimer = null;
    window.addEventListener("resize", () => {
      clearTimeout(rTimer);
      rTimer = setTimeout(() => {
        const w = window.innerWidth;
        if (w === lastW) return;
        lastW = w;
        if (w > 1120 && drawer.classList.contains("open")) {
          drawer.classList.remove("open");
          btn.setAttribute("aria-expanded", "false");
          closeAllSubpanels();
        }
      }, 120);
    }, { passive: true });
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
    EDGE_BASE,
    PARSER_BASE,
    apiRequest,
    parserRequest,
    initVersionPill,
    initEcoNav,
    renderMathIn,
  };
})(window);
