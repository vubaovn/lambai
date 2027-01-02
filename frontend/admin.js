(function () {
  "use strict";

  const API = window.LambaiAPI;
  API.initVersionPill("LÀM BÀI", "v1.0-b1-d78");
  API.initEcoNav();

  const TOKEN_KEY = "lambai_admin_token_v1";
  const ROLE_KEY = "lambai_admin_role_v1";
  const USER_KEY = "lambai_admin_user_v1";
  function readStoredAuth(key) {
    return localStorage.getItem(key) || sessionStorage.getItem(key) || "";
  }
  function persistAuth(token, role, user, remember) {
    const target = remember ? localStorage : sessionStorage;
    const other = remember ? sessionStorage : localStorage;
    [TOKEN_KEY, ROLE_KEY, USER_KEY].forEach((k) => other.removeItem(k));
    target.setItem(TOKEN_KEY, token);
    target.setItem(ROLE_KEY, role);
    target.setItem(USER_KEY, user);
  }
  function updateStoredField(key, val) {
    if (localStorage.getItem(TOKEN_KEY)) localStorage.setItem(key, val);
    else sessionStorage.setItem(key, val);
  }
  function clearStoredAuth() {
    [TOKEN_KEY, ROLE_KEY, USER_KEY].forEach((k) => {
      localStorage.removeItem(k);
      sessionStorage.removeItem(k);
    });
  }

  let authToken = readStoredAuth(TOKEN_KEY);
  let authRole = readStoredAuth(ROLE_KEY);
  let authUser = readStoredAuth(USER_KEY);
  let loginMode = "teacher";
  let parsedExam = null;
  let activeResults = null;
  let activeModalSub = null;
  let allSubjects = [];
  let teacherDefaultSubject = "";
  let cachedExams = [];
  let editingExamCode = "";
  let cachedTeachers = [];
  let editingTeacherUsername = "";
  let statsScrollTopSaved = 0;
  let activeStatsRows = [];
  const RESULTS_CACHE_TTL_MS = 15000;
  const examResultsCache = new Map();
  const examContentCache = new Map();

  function invalidateExamCaches(code) {
    if (!code) {
      examResultsCache.clear();
      examContentCache.clear();
      return;
    }
    const key = String(code).trim().toLowerCase();
    examResultsCache.delete(key);
    examContentCache.delete(key);
  }

  async function withBtnBusy(btn, busyText, fn) {
    if (!btn) return await fn();
    if (btn.dataset.vbBusy === "1") return;
    btn.dataset.vbBusy = "1";
    const origHtml = btn.innerHTML;
    const origDisabled = btn.disabled;
    btn.disabled = true;
    if (busyText) btn.textContent = busyText;
    try {
      return await fn();
    } finally {
      btn.dataset.vbBusy = "";
      if (document.body.contains(btn)) {
        btn.disabled = origDisabled;
        btn.innerHTML = origHtml;
      }
    }
  }

  async function fetchExamResults(code, forceRefresh) {
    const key = String(code || "").trim().toLowerCase();
    const cached = !forceRefresh && examResultsCache.get(key);
    if (cached && (Date.now() - cached.fetchedAt) < RESULTS_CACHE_TTL_MS) {
      return cached.data;
    }
    const resp = await API.apiRequest(`/api/admin/exams/${encodeURIComponent(code)}/results?view=results`, {
      method: "GET",
      headers: authHeaders(),
    }, (s) => setBanner(s, "info"));
    const data = await resp.json();
    // If full content was already cached in this session, merge it immediately
    const c = examContentCache.get(key);
    if (c && c.exam && data && data.exam) {
      data.exam.questions = c.exam.questions;
      data.exam.solutions = c.exam.solutions;
      data.exam.has_content = true;
    }
    examResultsCache.set(key, { data, fetchedAt: Date.now() });
    return data;
  }

  async function fetchExamContent(code, forceRefresh) {
    const key = String(code || "").trim().toLowerCase();
    const cached = !forceRefresh && examContentCache.get(key);
    if (cached && cached.exam) return cached;
    const resp = await API.apiRequest(`/api/admin/exams/${encodeURIComponent(code)}/results?view=content`, {
      method: "GET",
      headers: authHeaders(),
    });
    const data = await resp.json();
    if (data && data.exam) {
      examContentCache.set(key, data);
      const rCached = examResultsCache.get(key);
      if (rCached && rCached.data && rCached.data.exam) {
        rCached.data.exam.questions = data.exam.questions;
        rCached.data.exam.solutions = data.exam.solutions;
        rCached.data.exam.has_content = true;
      }
    }
    return data;
  }

  async function ensureExamContentLoaded(code) {
    if (activeResults && activeResults.exam && activeResults.exam.has_content && activeResults.exam.code === code) {
      return activeResults.exam;
    }
    const data = await fetchExamContent(code, false);
    if (data && data.exam && activeResults && activeResults.exam && activeResults.exam.code === code) {
      activeResults.exam.questions = data.exam.questions;
      activeResults.exam.solutions = data.exam.solutions;
      activeResults.exam.answer_key = data.exam.answer_key || activeResults.exam.answer_key;
      activeResults.exam.has_content = true;
    }
    return (data && data.exam) || (activeResults && activeResults.exam);
  }

  const els = {
    banner: document.getElementById("adminBanner"),
    viewLogin: document.getElementById("viewLogin"),
    viewDashboard: document.getElementById("viewDashboard"),
    loginModeSuper: document.getElementById("loginModeSuper"),
    loginModeTeacher: document.getElementById("loginModeTeacher"),
    loginBoxSuper: document.getElementById("loginBoxSuper"),
    loginBoxTeacher: document.getElementById("loginBoxTeacher"),
    inputPin: document.getElementById("inputPin"),
    inputUser: document.getElementById("inputUser"),
    inputPass: document.getElementById("inputPass"),
    btnLogin: document.getElementById("btnLogin"),
    btnChangePass: document.getElementById("btnChangePass"),
    btnLogout: document.getElementById("btnLogout"),
    userRoleBadge: document.getElementById("userRoleBadge"),
    storageBadge: document.getElementById("storageBadge"),
    tabBtnUpload: document.getElementById("tabBtnUpload"),
    tabBtnManage: document.getElementById("tabBtnManage"),
    tabBtnSuper: document.getElementById("tabBtnSuper"),
    tabUpload: document.getElementById("tabUpload"),
    tabManage: document.getElementById("tabManage"),
    tabSuper: document.getElementById("tabSuper"),
    btnSuperRefresh: document.getElementById("btnSuperRefresh"),
    btnSuperBackup: document.getElementById("btnSuperBackup"),
    superStatsGrid: document.getElementById("superStatsGrid"),
    sNewName: document.getElementById("sNewName"),
    btnCreateSubject: document.getElementById("btnCreateSubject"),
    subjectChipList: document.getElementById("subjectChipList"),
    subjectCountBadge: document.getElementById("subjectCountBadge"),
    subjectDatalist: document.getElementById("subjectDatalist"),
    tNewUser: document.getElementById("tNewUser"),
    tNewName: document.getElementById("tNewName"),
    tNewSubj: document.getElementById("tNewSubj"),
    tNewPass: document.getElementById("tNewPass"),
    btnCreateTeacher: document.getElementById("btnCreateTeacher"),
    teacherListBody: document.getElementById("teacherListBody"),
    teacherEditModal: document.getElementById("teacherEditModal"),
    teacherEditModalTitle: document.getElementById("teacherEditModalTitle"),
    teUsername: document.getElementById("teUsername"),
    tePassword: document.getElementById("tePassword"),
    teFullName: document.getElementById("teFullName"),
    teSubject: document.getElementById("teSubject"),
    tePhone: document.getElementById("tePhone"),
    teEmail: document.getElementById("teEmail"),
    teNote: document.getElementById("teNote"),
    teActive: document.getElementById("teActive"),
    teMetaInfo: document.getElementById("teMetaInfo"),
    teEditMsg: document.getElementById("teEditMsg"),
    btnCloseTeacherEdit: document.getElementById("btnCloseTeacherEdit"),
    btnCancelTeacherEdit: document.getElementById("btnCancelTeacherEdit"),
    btnSaveTeacherEdit: document.getElementById("btnSaveTeacherEdit"),
    cleanDays: document.getElementById("cleanDays"),
    heavyExamsBody: document.getElementById("heavyExamsBody"),
    inputDocx: document.getElementById("inputDocx"),
    btnParseDocx: document.getElementById("btnParseDocx"),
    parsedBox: document.getElementById("parsedBox"),
    parsedSummary: document.getElementById("parsedSummary"),
    uploadMtBlock: document.getElementById("uploadMtBlock"),
    parsedMtWarn: document.getElementById("parsedMtWarn"),
    cfgTitle: document.getElementById("cfgTitle"),
    cfgSubject: document.getElementById("cfgSubject"),
    cfgGrade: document.getElementById("cfgGrade"),
    cfgCode: document.getElementById("cfgCode"),
    cfgDuration: document.getElementById("cfgDuration"),
    cfgResultMode: document.getElementById("cfgResultMode"),
    cfgMaxAttempts: document.getElementById("cfgMaxAttempts"),
    cfgShuffleQ: document.getElementById("cfgShuffleQ"),
    cfgOpenAt: document.getElementById("cfgOpenAt"),
    cfgCloseAt: document.getElementById("cfgCloseAt"),
    cfgN1: document.getElementById("cfgN1"),
    cfgN2: document.getElementById("cfgN2"),
    cfgN3: document.getElementById("cfgN3"),
    cfgP1: document.getElementById("cfgP1"),
    cfgP2_1: document.getElementById("cfgP2_1"),
    cfgP2_2: document.getElementById("cfgP2_2"),
    cfgP2_3: document.getElementById("cfgP2_3"),
    cfgP2_4: document.getElementById("cfgP2_4"),
    cfgP3: document.getElementById("cfgP3"),
    sumP1Label: document.getElementById("sumP1Label"),
    sumP2Label: document.getElementById("sumP2Label"),
    sumP3Label: document.getElementById("sumP3Label"),
    sumTotalLabel: document.getElementById("sumTotalLabel"),
    keyPreviewWrap: document.getElementById("keyPreviewWrap"),
    keyPreviewBox: document.getElementById("keyPreviewBox"),
    keyBoxTitle: document.getElementById("keyBoxTitle"),
    keyStatusBadge: document.getElementById("keyStatusBadge"),
    btnToggleKeyBox: document.getElementById("btnToggleKeyBox"),
    btnExpandKeyBox: document.getElementById("btnExpandKeyBox"),
    btnPublishExam: document.getElementById("btnPublishExam"),
    publishedLinkBox: document.getElementById("publishedLinkBox"),
    filterExamSearch: document.getElementById("filterExamSearch"),
    filterExamGrade: document.getElementById("filterExamGrade"),
    filterExamOwner: document.getElementById("filterExamOwner"),
    filterExamSubject: document.getElementById("filterExamSubject"),
    btnRefreshExams: document.getElementById("btnRefreshExams"),
    thOwnerCol: document.getElementById("thOwnerCol"),
    examListBody: document.getElementById("examListBody"),
    resultsPanel: document.getElementById("resultsPanel"),
    resultsModalBody: document.getElementById("resultsModalBody"),
    btnCloseResultsModal: document.getElementById("btnCloseResultsModal"),
    btnCloseResultsModalBottom: document.getElementById("btnCloseResultsModalBottom"),
    btnResultsScrollTop: document.getElementById("btnResultsScrollTop"),
    statsModal: document.getElementById("statsModal"),
    statsModalTitle: document.getElementById("statsModalTitle"),
    statsModalBody: document.getElementById("statsModalBody"),
    statsOverviewPane: document.getElementById("statsOverviewPane"),
    statsQuestionPane: document.getElementById("statsQuestionPane"),
    filterStatsClass: document.getElementById("filterStatsClass"),
    btnCloseStatsModal: document.getElementById("btnCloseStatsModal"),
    btnCloseStatsModalBottom: document.getElementById("btnCloseStatsModalBottom"),
    btnStatsScrollTop: document.getElementById("btnStatsScrollTop"),
    resExamTitle: document.getElementById("resExamTitle"),
    resStatsGrid: document.getElementById("resStatsGrid"),
    filterResultClass: document.getElementById("filterResultClass"),
    sortResultBy: document.getElementById("sortResultBy"),
    resFilterInfo: document.getElementById("resFilterInfo"),
    btnExportXlsx: document.getElementById("btnExportXlsx"),
    btnPrintAll: document.getElementById("btnPrintAll"),
    submissionsBody: document.getElementById("submissionsBody"),
    qStatsBody: document.getElementById("qStatsBody"),
    printSheetsContainer: document.getElementById("printSheetsContainer"),
    subModal: document.getElementById("subModal"),
    subModalPanel: document.getElementById("subModalPanel"),
    subModalTitle: document.getElementById("subModalTitle"),
    subModalBody: document.getElementById("subModalBody"),
    btnPrintSingleSub: document.getElementById("btnPrintSingleSub"),
    btnCloseModal: document.getElementById("btnCloseModal"),
    btnCloseModalBottom: document.getElementById("btnCloseModalBottom"),
    btnModalScrollTop: document.getElementById("btnModalScrollTop"),
    passModal: document.getElementById("passModal"),
    pwOld: document.getElementById("pwOld"),
    pwNew: document.getElementById("pwNew"),
    pwConfirm: document.getElementById("pwConfirm"),
    pwMsg: document.getElementById("pwMsg"),
    btnClosePassModal: document.getElementById("btnClosePassModal"),
    btnCancelPassModal: document.getElementById("btnCancelPassModal"),
    btnSavePassModal: document.getElementById("btnSavePassModal"),
    examEditModal: document.getElementById("examEditModal"),
    editExamTitle: document.getElementById("editExamTitle"),
    editExamSubject: document.getElementById("editExamSubject"),
    editExamGrade: document.getElementById("editExamGrade"),
    editExamMaxAttempts: document.getElementById("editExamMaxAttempts"),
    editExamShuffleQ: document.getElementById("editExamShuffleQ"),
    editExamOpenAt: document.getElementById("editExamOpenAt"),
    editExamCloseAt: document.getElementById("editExamCloseAt"),
    editExamMsg: document.getElementById("editExamMsg"),
    btnCloseExamEdit: document.getElementById("btnCloseExamEdit"),
    btnCancelExamEdit: document.getElementById("btnCancelExamEdit"),
    btnClearExamSchedule: document.getElementById("btnClearExamSchedule"),
    btnSaveExamEdit: document.getElementById("btnSaveExamEdit"),
  };

  function _friendlyErrorMsg(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    if (/\b(is not defined|Cannot read properties|Cannot set properties|Unexpected token|Failed to fetch|NetworkError|Load failed|AbortError|JSON\.parse)\b/i.test(s)) {
      return "Có lỗi xử lý hoặc mất kết nối tạm thời trên trình duyệt. Vui lòng nhấn Ctrl + F5 để tải lại trang và thử lại.";
    }
    return s;
  }

  function setBanner(msg, type) {
    const cleanMsg = type === "err" ? _friendlyErrorMsg(msg) : msg;
    if (!cleanMsg) {
      els.banner.classList.add("hidden");
      return;
    }
    els.banner.className = `lb-banner lb-banner-${type || "info"} no-print`;
    els.banner.textContent = cleanMsg;
  }

  function escapeHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function authHeaders(extra) {
    return Object.assign({ Authorization: `Bearer ${authToken}` }, extra || {});
  }

  let _balTimer = 0;
  let _balRaf = 0;
  function refreshBalancedBars() {
    const bars = document.querySelectorAll(".lb-balanced-bar");
    if (!bars.length) return;
    const isMobile = (window.innerWidth || document.documentElement.clientWidth || 0) <= 768;
    const hasEngine = !!(window.VBLayoutEngine && typeof window.VBLayoutEngine.fitBalancedWrap === "function");
    bars.forEach((bar) => {
      if (!isMobile || !hasEngine) {
        bar.removeAttribute("data-vb-single-row");
        bar.style.removeProperty("--vb-scale");
        Array.from(bar.children).forEach((ch) => {
          ch.style.flex = "";
          ch.style.width = "";
          ch.style.whiteSpace = "";
        });
        return;
      }
      if (bar.offsetParent === null) return;
      window.VBLayoutEngine.fitBalancedWrap(bar);
    });
  }
  function scheduleBalancedBars(immediate) {
    clearTimeout(_balTimer);
    _balTimer = setTimeout(() => {
      if (_balRaf) cancelAnimationFrame(_balRaf);
      _balRaf = requestAnimationFrame(() => {
        _balRaf = 0;
        refreshBalancedBars();
      });
    }, immediate ? 0 : 120);
  }

  function applyRoleUI() {
    const isSuper = authRole === "super";
    els.tabBtnSuper.classList.toggle("hidden", !isSuper);
    if (els.btnChangePass) els.btnChangePass.classList.toggle("hidden", isSuper);
    if (els.storageBadge) els.storageBadge.classList.toggle("hidden", !isSuper || !els.storageBadge.textContent.trim());
    if (els.thOwnerCol) els.thOwnerCol.classList.toggle("hidden", !isSuper);
    if (els.filterExamOwner) els.filterExamOwner.classList.toggle("hidden", !isSuper);
    els.userRoleBadge.textContent = isSuper ? "Quản trị tối cao" : `Giáo viên: ${authUser || ""}`;
    scheduleBalancedBars(true);
  }

  function syncBodyModalLock() {
    const modals = [
      els.resultsPanel,
      els.statsModal,
      els.subModal,
      els.passModal,
      els.teacherEditModal,
      els.examEditModal,
      document.getElementById("akEditModal"),
      document.getElementById("assignExamModal"),
    ];
    const anyOpen = modals.some((m) => m && !m.classList.contains("hidden"));
    document.body.classList.toggle("lb-modal-open", anyOpen);
  }

  function resetSessionState() {
    cachedExams = [];
    activeResults = null;
    invalidateExamCaches();
    activeModalSub = null;
    parsedExam = null;
    allSubjects = [];
    teacherDefaultSubject = "";
    editingExamCode = "";
    cachedTeachers = [];
    editingTeacherUsername = "";
    akEditState = null;
    assignExamState = null;
    if (els.examListBody) els.examListBody.innerHTML = "";
    if (els.resultsPanel) els.resultsPanel.classList.add("hidden");
    if (els.filterExamSearch) els.filterExamSearch.value = "";
    if (els.filterExamGrade) els.filterExamGrade.value = "";
    if (els.filterExamSubject) els.filterExamSubject.value = "";
    if (els.filterExamOwner) els.filterExamOwner.value = "";
    if (els.teacherListBody) els.teacherListBody.innerHTML = "";
    if (els.heavyExamBody) els.heavyExamBody.innerHTML = "";
    ["statsModal", "subModal", "passModal", "teacherEditModal", "examEditModal", "akEditModal", "assignExamModal"].forEach((id) => {
      const m = document.getElementById(id);
      if (m) m.classList.add("hidden");
    });
    syncBodyModalLock();
    switchTab("upload");
  }

  function localInputToIso(val) {
    const s = String(val || "").trim();
    if (!s) return "";
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) return "";
    return d.toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  function isoToLocalInput(isoStr) {
    const ms = Date.parse(isoStr || "");
    if (Number.isNaN(ms)) return "";
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function fmtShortSched(isoStr) {
    const ms = Date.parse(isoStr || "");
    if (Number.isNaN(ms)) return "";
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function findBestSubjectMatch(rawText) {
    const t = String(rawText || "").trim().toLowerCase();
    if (!t || !allSubjects.length) return "";
    const exact = allSubjects.find((s) => s.name.toLowerCase() === t);
    if (exact) return exact.name;
    const prefix = allSubjects.find((s) => t.startsWith(s.name.toLowerCase()) || s.name.toLowerCase().startsWith(t));
    return prefix ? prefix.name : "";
  }

  function syncSubjectControls() {
    const names = allSubjects.map((s) => s.name);
    if (els.cfgSubject) {
      const prev = els.cfgSubject.value;
      els.cfgSubject.innerHTML = `<option value="">— Chọn môn học —</option>` +
        names.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join("");
      if (prev && names.includes(prev)) {
        els.cfgSubject.value = prev;
      } else {
        const autoMatch = findBestSubjectMatch(teacherDefaultSubject);
        if (autoMatch) els.cfgSubject.value = autoMatch;
      }
    }
    if (els.filterExamSubject) {
      const prevF = els.filterExamSubject.value;
      const extraFromExams = cachedExams.map((e) => e.subject).filter((x) => x && !names.includes(x));
      const allFilterNames = Array.from(new Set(names.concat(extraFromExams)));
      els.filterExamSubject.innerHTML = `<option value="">Tất cả môn</option>` +
        allFilterNames.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join("") +
        `<option value="__none__">Chưa gắn môn</option>`;
      if (prevF) els.filterExamSubject.value = prevF;
    }
    if (els.editExamSubject) {
      const prevE = els.editExamSubject.value;
      els.editExamSubject.innerHTML = `<option value="">— Chọn môn học —</option>` +
        names.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join("");
      if (prevE) els.editExamSubject.value = prevE;
    }
    if (els.subjectDatalist) {
      els.subjectDatalist.innerHTML = names.map((n) => `<option value="${escapeHtml(n)}"></option>`).join("");
    }
  }

  async function loadSubjects() {
    if (!authToken) return;
    try {
      const resp = await API.apiRequest("/api/admin/subjects", { method: "GET", headers: authHeaders() });
      const data = await resp.json();
      allSubjects = data.subjects || [];
      if (data.teacher_subject) teacherDefaultSubject = data.teacher_subject;
      syncSubjectControls();
    } catch (_) {}
  }

  function switchTab(name) {
    els.tabUpload.classList.toggle("hidden", name !== "upload");
    els.tabManage.classList.toggle("hidden", name !== "manage");
    els.tabSuper.classList.toggle("hidden", name !== "super");
    els.tabBtnUpload.classList.toggle("lb-btn-primary", name === "upload");
    els.tabBtnManage.classList.toggle("lb-btn-primary", name === "manage");
    els.tabBtnSuper.classList.toggle("lb-btn-primary", name === "super");
    if (name === "manage") loadExams();
    if (name === "super") loadSuperPanel();
    scheduleBalancedBars(true);
  }

  function setLoginMode(mode) {
    loginMode = mode;
    const isSup = mode === "super";
    els.loginBoxSuper.classList.toggle("hidden", !isSup);
    els.loginBoxTeacher.classList.toggle("hidden", isSup);
    els.loginModeSuper.classList.toggle("lb-btn-primary", isSup);
    els.loginModeTeacher.classList.toggle("lb-btn-primary", !isSup);
  }

  async function doLogin() {
    let payload = {};
    if (loginMode === "super") {
      const pin = els.inputPin.value.trim();
      if (!pin) return;
      payload = { pin };
    } else {
      const username = els.inputUser.value.trim();
      const password = els.inputPass.value.trim();
      if (!username || !password) return;
      payload = { username, password };
    }
    setBanner("Đang đăng nhập...", "info");
    try {
      const resp = await API.apiRequest("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await resp.json();
      resetSessionState();
      authToken = data.token;
      authRole = data.role || "teacher";
      authUser = data.username || "";
      const chkRem = document.getElementById("chkRememberLogin");
      const remember = !chkRem || !!chkRem.checked;
      persistAuth(authToken, authRole, authUser, remember);
      updateStorageBadge(data.storage);
      applyRoleUI();
      setBanner("", "info");
      if (data.subject) teacherDefaultSubject = data.subject;
      els.viewLogin.classList.add("hidden");
      els.viewDashboard.classList.remove("hidden");
      scheduleBalancedBars(true);
      loadSubjects();
    } catch (err) {
      setBanner(err.message, "err");
    }
  }

  function updateStorageBadge(mode) {
    if (!els.storageBadge) return;
    if (authRole !== "super") {
      els.storageBadge.classList.add("hidden");
      return;
    }
    if (mode === "cloudflare_d1") {
      els.storageBadge.className = "lb-badge lb-badge-ok";
      els.storageBadge.textContent = "Lưu trữ: Cloudflare D1";
    } else {
      els.storageBadge.className = "lb-badge lb-badge-warn";
      els.storageBadge.textContent = "Lưu trữ: SQLite tạm";
    }
  }

  async function countMathTypeInDocxBuffer(buf) {
    const u8 = new Uint8Array(buf);
    const dv = new DataView(buf);
    // Tìm End of Central Directory (EOCD: 0x06054b50) của tệp ZIP (.docx)
    const minPos = Math.max(0, u8.length - 65557);
    let eocd = -1;
    for (let i = u8.length - 22; i >= minPos; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) return 0;

    const totalEntries = dv.getUint16(eocd + 10, true);
    let pos = dv.getUint32(eocd + 16, true);
    const dec = new TextDecoder("utf-8");
    let oleCount = 0;
    let docEntry = null;

    for (let k = 0; k < totalEntries && pos + 46 <= u8.length; k++) {
      if (dv.getUint32(pos, true) !== 0x02014b50) break;
      const method = dv.getUint16(pos + 10, true);
      const compSize = dv.getUint32(pos + 20, true);
      const nameLen = dv.getUint16(pos + 28, true);
      const extraLen = dv.getUint16(pos + 30, true);
      const commentLen = dv.getUint16(pos + 32, true);
      const localOffset = dv.getUint32(pos + 42, true);
      const name = dec.decode(u8.subarray(pos + 46, pos + 46 + nameLen));

      if (/^word\/embeddings\/.*\.bin$/i.test(name)) oleCount += 1;
      if (name === "word/document.xml") docEntry = { method, compSize, localOffset };
      pos += 46 + nameLen + extraLen + commentLen;
    }

    // Ưu tiên đếm chính xác thẻ Equation.DSMT / MathType trong word/document.xml nếu trình duyệt hỗ trợ DecompressionStream
    let xmlMtCount = 0;
    if (docEntry && docEntry.localOffset + 30 <= u8.length && dv.getUint32(docEntry.localOffset, true) === 0x04034b50) {
      const lNameLen = dv.getUint16(docEntry.localOffset + 26, true);
      const lExtraLen = dv.getUint16(docEntry.localOffset + 28, true);
      const dataStart = docEntry.localOffset + 30 + lNameLen + lExtraLen;
      const rawSlice = u8.subarray(dataStart, dataStart + docEntry.compSize);
      try {
        let xmlText = "";
        if (docEntry.method === 0) {
          xmlText = dec.decode(rawSlice);
        } else if (docEntry.method === 8 && typeof DecompressionStream !== "undefined") {
          const ds = new DecompressionStream("deflate-raw");
          const outBuf = await new Response(new Blob([rawSlice]).stream().pipeThrough(ds)).arrayBuffer();
          xmlText = dec.decode(new Uint8Array(outBuf));
        }
        if (xmlText) {
          const m = xmlText.match(/Equation\.DSMT|Equation\.3|MathType/gi);
          if (m) xmlMtCount = m.length;
        }
      } catch (_) {}
    }

    return xmlMtCount > 0 ? xmlMtCount : oleCount;
  }

  async function checkMathTypeWarning(file) {
    if (!els.parsedMtWarn) return;
    els.parsedMtWarn.classList.add("hidden");
    els.parsedMtWarn.innerHTML = "";
    if (!file) return;
    try {
      const mtCount = await countMathTypeInDocxBuffer(await file.arrayBuffer());
      if (mtCount > 0) {
        els.parsedMtWarn.innerHTML =
          `<strong>Phát hiện ${mtCount} công thức MathType:</strong> Hệ thống sẽ tự động chuyển sang công thức web khi bấm Phân tích đề (thầy cô nhớ soát nhanh bản xem trước ở Bước 2).`;
        els.parsedMtWarn.classList.remove("hidden");
      }
    } catch (_) {}
  }

  function hideMtBlock() {
    if (els.uploadMtBlock) {
      els.uploadMtBlock.classList.add("hidden");
      els.uploadMtBlock.innerHTML = "";
    }
  }

  async function parseDocx() {
    const f = els.inputDocx.files && els.inputDocx.files[0];
    if (!f) {
      setBanner("Vui lòng chọn tệp đề thi Word (.docx) hoặc LaTeX (.tex / .zip) trước.", "warn");
      return;
    }
    hideMtBlock();
    if (els.parsedMtWarn) {
      els.parsedMtWarn.classList.add("hidden");
      els.parsedMtWarn.innerHTML = "";
    }
    const lowerName = String(f.name || "").toLowerCase();
    const isLatexInput = lowerName.endsWith(".tex") || lowerName.endsWith(".zip");
    setBanner(isLatexInput ? "Đang phân tích đề thi LaTeX..." : "Đang kiểm tra công thức và phân tích đề thi...", "info");
    els.btnParseDocx.disabled = true;
    try {
      const ab = await f.arrayBuffer();
      if (isLatexInput) {
        if (!window.VBTexParser || typeof window.VBTexParser.parseTexToLambaiPayload !== "function") {
          throw new Error("Chưa tải được bộ đọc đề LaTeX. Vui lòng nhấn Ctrl + F5 để tải lại trang.");
        }
        parsedExam = await window.VBTexParser.parseTexToLambaiPayload(ab, f.name, {
          tikzRendererUrl: "https://tronde-tex-api.onrender.com/api/render-tikz",
          onTikzProgress: (n) => setBanner(`Đang biên dịch ${n} hình vẽ TikZ sang ảnh...`, "info"),
        });
        setBanner("", "info");
        renderParsedPreview();
        return;
      }
      const mtInfo = (window.VBExamParser && typeof window.VBExamParser.inspectMathType === "function")
        ? await window.VBExamParser.inspectMathType(ab)
        : { count: await countMathTypeInDocxBuffer(ab) };
      const mtCount = mtInfo.count || 0;
      let workBuf = ab;
      let mtConvSummary = null;
      if (mtCount > 0) {
        if (window.VBMathType && typeof window.VBMathType.convertDocxMathTypeToOmmlBuffer === "function" && typeof window.JSZip !== "undefined") {
          setBanner(`Đang tự động chuyển ${mtCount} công thức MathType sang công thức web...`, "info");
          const conv = await window.VBMathType.convertDocxMathTypeToOmmlBuffer(ab, window.JSZip);
          workBuf = conv.buffer || ab;
          mtConvSummary = conv;
          if (conv.converted === 0 && conv.failed > 0) {
            parsedExam = null;
            if (els.parsedBox) els.parsedBox.classList.add("hidden");
            setBanner("", "info");
            if (els.uploadMtBlock) {
              els.uploadMtBlock.innerHTML =
                `<strong>Không thể tự động giải mã ${conv.failed} công thức MathType cũ trong tệp Word:</strong> Thầy cô vui lòng chuyển sang <strong>Word Equation (EQ)</strong> trong Word (MathType → Convert Equations) hoặc qua công cụ: ` +
                `<a class="lb-eq-tip-link" href="https://tronde.chamthi.io.vn/tools/mathtype-equation" target="_blank" rel="noopener">Chuyển MathType → Equation ↗</a>`;
              els.uploadMtBlock.classList.remove("hidden");
            }
            return;
          }
        } else {
          parsedExam = null;
          if (els.parsedBox) els.parsedBox.classList.add("hidden");
          setBanner("", "info");
          if (els.uploadMtBlock) {
            els.uploadMtBlock.innerHTML =
              `<strong>Phát hiện ${mtCount} công thức MathType (chưa nạp được bộ chuyển đổi từ CDN):</strong> Vui lòng bấm Ctrl + F5 để thử lại hoặc chuyển sang <strong>Word Equation (EQ)</strong> tại: ` +
              `<a class="lb-eq-tip-link" href="https://tronde.chamthi.io.vn/tools/mathtype-equation" target="_blank" rel="noopener">Chuyển MathType → Equation ↗</a>`;
            els.uploadMtBlock.classList.remove("hidden");
          }
          return;
        }
      }

      // Phân tích 100% trực tiếp trên trình duyệt bằng lõi CDN VBExamParser + VBOmmlHtml (tức thì < 1s, không cần Render backend)
      if (!window.VBExamParser || !window.VBOmmlHtml || typeof window.JSZip === "undefined") {
        throw new Error("Chưa tải được bộ đọc đề Word từ CDN. Vui lòng nhấn Ctrl + F5 để tải lại trang và thử lại.");
      }
      const ast = await window.VBExamParser.parseDocx(workBuf, { flattenNumbering: true });
      const payload = await window.VBOmmlHtml.examAstToLambaiPayload(ast, f.name);
      if (!payload || !payload.counts || payload.counts.total === 0) {
        throw new Error("Không tìm thấy câu hỏi hợp lệ trong tệp Word (.docx). Vui lòng kiểm tra cấu trúc đề (Câu 1., A. B. C. D., PHẦN I/II/III).");
      }
      parsedExam = payload;
      setBanner("", "info");
      renderParsedPreview();
      if (mtConvSummary && mtConvSummary.converted > 0 && els.parsedMtWarn) {
        if (mtConvSummary.failed > 0) {
          els.parsedMtWarn.innerHTML =
            `<strong>Đã tự động chuyển ${mtConvSummary.converted}/${mtConvSummary.converted + mtConvSummary.failed} công thức MathType sang công thức web</strong> (còn ${mtConvSummary.failed} công thức cũ chưa đọc được — thầy cô nhớ kiểm tra kỹ ở bản xem trước bên dưới hoặc dùng ` +
            `<a class="lb-eq-tip-link" href="https://tronde.chamthi.io.vn/tools/mathtype-equation" target="_blank" rel="noopener">Chuyển MathType → Equation ↗</a>).`;
        } else {
          els.parsedMtWarn.innerHTML =
            `<strong>Đã tự động chuyển ${mtConvSummary.converted} công thức MathType sang công thức web:</strong> Thầy cô soát nhanh bản xem trước bên dưới trước khi lưu đề nhé.`;
        }
        els.parsedMtWarn.classList.remove("hidden");
      }
    } catch (err) {
      const rawMsg = (err && err.message) ? String(err.message) : "";
      const isRawJsErr = err instanceof ReferenceError || err instanceof TypeError || err instanceof SyntaxError || /\b(is not defined|Cannot read properties|Unexpected token|Failed to fetch)\b/i.test(rawMsg);
      const uiMsg = isRawJsErr
        ? "Có lỗi xử lý trên trình duyệt khi đọc đề thi. Vui lòng nhấn Ctrl + F5 để tải lại trang và thử lại."
        : (rawMsg || "Không thể đọc tệp đề thi. Vui lòng kiểm tra lại định dạng .docx.");
      setBanner(uiMsg, "err");
    } finally {
      els.btnParseDocx.disabled = false;
    }
  }

  function updateScorePreview() {
    if (!parsedExam) return;
    const n1 = parsedExam.counts.part1;
    const n2 = parsedExam.counts.part2;
    const n3 = parsedExam.counts.part3;
    const p1 = parseFloat(els.cfgP1.value) || 0;
    const d4 = parseFloat(els.cfgP2_4.value) || 0;
    const p3 = parseFloat(els.cfgP3.value) || 0;
    const t1 = Math.round(n1 * p1 * 100) / 100;
    const t2 = Math.round(n2 * d4 * 100) / 100;
    const t3 = Math.round(n3 * p3 * 100) / 100;
    const total = Math.round((t1 + t2 + t3) * 100) / 100;
    els.sumP1Label.textContent = `${n1} x ${p1} = ${t1} điểm`;
    els.sumP2Label.textContent = `${n2} x ${d4} = ${t2} điểm`;
    els.sumP3Label.textContent = `${n3} x ${p3} = ${t3} điểm`;
    els.sumTotalLabel.textContent = total;
  }

  [els.cfgP1, els.cfgP2_1, els.cfgP2_2, els.cfgP2_3, els.cfgP2_4, els.cfgP3].forEach((inp) => {
    if (inp) inp.addEventListener("input", updateScorePreview);
  });

  function renderParsedPreview() {
    if (!parsedExam || !parsedExam.counts || !parsedExam.scoring) {
      els.parsedBox.classList.add("hidden");
      setBanner("Dữ liệu đề thi trả về chưa đầy đủ. Vui lòng kiểm tra lại tệp .docx và thử lại.", "err");
      return;
    }
    els.publishedLinkBox.classList.add("hidden");
    const c = parsedExam.counts;
    const sc = parsedExam.scoring;
    const solCount = Object.keys(parsedExam.solutions || {}).length;
    const warns = Array.isArray(parsedExam.warnings) ? parsedExam.warnings : [];
    const warnHtml = warns.length
      ? `<div class="lb-parse-warnings"><strong><i class="fas fa-exclamation-triangle"></i> Lưu ý định dạng đề (${warns.length}):</strong><ul>` +
        warns.map((w) => `<li>${escapeHtml(w)}</li>`).join("") +
        `</ul></div>`
      : ``;
    els.parsedSummary.innerHTML =
      `Đã đọc thành công <b>${c.total}</b> câu (Phần I: ${c.part1}, Phần II: ${c.part2}, Phần III: ${c.part3}) · ` +
      `${parsedExam.stats.omml_count} công thức toán · ${parsedExam.stats.media_count} hình ảnh · ` +
      `Lời giải: <b>${solCount}/${c.total}</b> câu · Tổng điểm: <b>${sc.max_score}</b>` +
      (solCount > 0 ? ` <button type="button" id="btnTogglePreviewSol" class="lb-btn lb-btn-sm" style="margin-left:6px;">Xem trước lời giải</button>` : ``) +
      warnHtml +
      `<div id="previewSolBox" class="lb-preview-sol-box hidden"></div>`;
    const tBtn = document.getElementById("btnTogglePreviewSol");
    if (tBtn) {
      tBtn.addEventListener("click", () => {
        const box = document.getElementById("previewSolBox");
        if (!box) return;
        const willShow = box.classList.contains("hidden");
        if (willShow && !box.dataset.loaded) {
          const qs = parsedExam.questions || [];
          const sols = parsedExam.solutions || {};
          let h = "";
          for (let i = 0; i < qs.length; i++) {
            const q = qs[i];
            if (!sols[q.id]) continue;
            h += `<div class="lb-q-item"><div class="lb-q-num">Phần ${q.part} — Câu ${q.number}</div><div class="lb-sol-preview-content">${sols[q.id]}</div></div>`;
          }
          box.innerHTML = h || `<div style="color:var(--lb-muted);font-size:13px;">Đề này không có lời giải tách riêng.</div>`;
          box.dataset.loaded = "1";
          if (API && API.renderMathIn) API.renderMathIn(box);
        }
        box.classList.toggle("hidden", !willShow);
        tBtn.textContent = willShow ? "Ẩn lời giải" : "Xem trước lời giải";
      });
    }
    els.cfgTitle.value = parsedExam.title || "";
    if (els.cfgSubject && !els.cfgSubject.value && allSubjects.length) {
      const titleLow = String(parsedExam.title || "").toLowerCase();
      const matchedFromTitle = allSubjects.find((s) => titleLow.includes(s.name.toLowerCase()));
      const autoSubj = (matchedFromTitle && matchedFromTitle.name) || findBestSubjectMatch(teacherDefaultSubject);
      if (autoSubj) els.cfgSubject.value = autoSubj;
    }
    if (els.cfgGrade && !els.cfgGrade.value) {
      const gm = String(parsedExam.title || "").match(/(?:khối|lớp|toán|văn|anh|lí|lý|hóa|sử|địa|sinh|tin)\s*(10|11|12)\b/i);
      if (gm) els.cfgGrade.value = gm[1];
    }
    els.cfgN1.value = c.part1;
    els.cfgN2.value = c.part2;
    els.cfgN3.value = c.part3;
    els.cfgP1.value = sc.p1_per_q;
    const p2Max = sc.p2_per_q || 1;
    els.cfgP2_1.value = Math.round(p2Max * 0.1 * 100) / 100;
    els.cfgP2_2.value = Math.round(p2Max * 0.25 * 100) / 100;
    els.cfgP2_3.value = Math.round(p2Max * 0.5 * 100) / 100;
    els.cfgP2_4.value = Math.round(p2Max * 1.0 * 100) / 100;
    els.cfgP3.value = sc.p3_per_q;
    updateScorePreview();

    renderKeyEditorBox();
    els.parsedBox.classList.remove("hidden");
  }

  function countParsedKeyStatus() {
    if (!parsedExam) return { total: 0, filled: 0, missing: 0 };
    const qs = parsedExam.questions || [];
    const key = parsedExam.answer_key || { part1: {}, part2: {}, part3: {} };
    let filled = 0;
    for (let i = 0; i < qs.length; i++) {
      const q = qs[i];
      if (q.part === 1) {
        if (String((key.part1 && key.part1[q.id]) || "").trim()) filled += 1;
      } else if (q.part === 2) {
        const m = (key.part2 && key.part2[q.id]) || {};
        const subs = ["a", "b", "c", "d"].filter((k) => q.options && q.options[k] !== undefined);
        if (subs.length > 0 && subs.every((k) => typeof m[k] === "boolean")) filled += 1;
      } else {
        if (String((key.part3 && key.part3[q.id]) || "").trim()) filled += 1;
      }
    }
    return { total: qs.length, filled, missing: Math.max(0, qs.length - filled) };
  }

  function updateKeyStatusUI() {
    const st = countParsedKeyStatus();
    if (els.keyStatusBadge) {
      els.keyStatusBadge.classList.remove("hidden");
      if (st.missing === 0) {
        els.keyStatusBadge.className = "lb-badge lb-badge-ok";
        els.keyStatusBadge.textContent = `Đủ ${st.filled}/${st.total} đáp án`;
      } else {
        els.keyStatusBadge.className = "lb-badge lb-badge-err";
        els.keyStatusBadge.textContent = `Thiếu ${st.missing}/${st.total} đáp án`;
      }
    }
    if (els.keyBoxTitle) {
      els.keyBoxTitle.textContent = `Bảng đáp án đã tự nhận diện (sửa nhanh tại chỗ)`;
    }
  }

  function setKeyBoxOpen(isOpen) {
    if (!els.keyPreviewBox) return;
    els.keyPreviewBox.classList.toggle("hidden", !isOpen);
    if (els.btnExpandKeyBox) els.btnExpandKeyBox.classList.toggle("hidden", !isOpen);
    if (els.btnToggleKeyBox) {
      els.btnToggleKeyBox.setAttribute("aria-expanded", isOpen ? "true" : "false");
      els.btnToggleKeyBox.textContent = isOpen ? "Thu gọn" : "Mở xem đáp án";
    }
  }

  function renderKeyEditorBox() {
    if (!parsedExam || !els.keyPreviewBox) return;
    const qs = parsedExam.questions || [];
    const key = parsedExam.answer_key || { part1: {}, part2: {}, part3: {} };
    const p1 = qs.filter((q) => q.part === 1);
    const p2 = qs.filter((q) => q.part === 2);
    const p3 = qs.filter((q) => q.part === 3);

    let html = "";
    if (p1.length) {
      html += `<div class="lb-key-sec-title">Phần I — Trắc nghiệm nhiều lựa chọn (${p1.length} câu)</div>`;
      html += `<div class="lb-key-grid-p1">` + p1.map((q) => {
        const val = String((key.part1 && key.part1[q.id]) || "").trim();
        const miss = !val ? " is-missing" : "";
        return `<div class="lb-key-cell${miss}" data-key-cell="${q.id}">` +
          `<span class="lb-key-q">C${q.number}</span>` +
          `<select class="lb-key-sel" data-edit-p1="${q.id}" aria-label="Đáp án Phần 1 Câu ${q.number}">` +
          ["", "A", "B", "C", "D"].map((o) => `<option value="${o}"${o === val ? " selected" : ""}>${o || "—"}</option>`).join("") +
          `</select></div>`;
      }).join("") + `</div>`;
    }

    if (p2.length) {
      html += `<div class="lb-key-sec-title">Phần II — Trắc nghiệm Đúng / Sai (${p2.length} câu)</div>`;
      html += `<div class="lb-key-grid-p2">` + p2.map((q) => {
        const m = (key.part2 && key.part2[q.id]) || {};
        const subs = ["a", "b", "c", "d"].filter((k) => q.options && q.options[k] !== undefined);
        const miss = !(subs.length > 0 && subs.every((k) => typeof m[k] === "boolean")) ? " is-missing" : "";
        const itemsHtml = subs.map((k) => {
          const isT = Boolean(m[k]);
          return `<label class="lb-key-sub"><span>${k})</span><select class="lb-key-sel-sm" data-edit-p2="${q.id}" data-sub="${k}"><option value="true"${isT ? " selected" : ""}>Đ</option><option value="false"${!isT ? " selected" : ""}>S</option></select></label>`;
        }).join("");
        return `<div class="lb-key-cell lb-key-cell-p2${miss}" data-key-cell="${q.id}">` +
          `<span class="lb-key-q">C${q.number}</span>` +
          `<div class="lb-key-sub-row">${itemsHtml}</div></div>`;
      }).join("") + `</div>`;
    }

    if (p3.length) {
      html += `<div class="lb-key-sec-title">Phần III — Trả lời ngắn (${p3.length} câu)</div>`;
      html += `<div class="lb-key-grid-p3">` + p3.map((q) => {
        const raw = String((key.part3 && key.part3[q.id]) || "").trim();
        const miss = !raw ? " is-missing" : "";
        return `<div class="lb-key-cell lb-key-cell-p3${miss}" data-key-cell="${q.id}">` +
          `<span class="lb-key-q">C${q.number}</span>` +
          `<input class="lb-key-inp" type="text" data-edit-p3="${q.id}" value="${escapeHtml(raw)}" placeholder="Đáp số">` +
          `</div>`;
      }).join("") + `</div>`;
    }

    els.keyPreviewBox.innerHTML = html || `<div style="font-size:13px;color:var(--lb-muted);">Không có câu hỏi nào để hiển thị đáp án.</div>`;
    els.keyPreviewBox.classList.remove("is-expanded");
    if (els.btnExpandKeyBox) els.btnExpandKeyBox.textContent = "Mở rộng hộp";

    updateKeyStatusUI();
    // Luôn mở sẵn trong hộp cuộn gọn để GV kiểm tra/sửa ngay mà không kéo dài trang
    setKeyBoxOpen(true);
  }

  async function publishExam() {
    if (!parsedExam) return;
    const n1 = parsedExam.counts.part1;
    const n2 = parsedExam.counts.part2;
    const n3 = parsedExam.counts.part3;
    const p1 = parseFloat(els.cfgP1.value) || 0;
    const d1 = parseFloat(els.cfgP2_1.value) || 0;
    const d2 = parseFloat(els.cfgP2_2.value) || 0;
    const d3 = parseFloat(els.cfgP2_3.value) || 0;
    const d4 = parseFloat(els.cfgP2_4.value) || 0;
    const p3 = parseFloat(els.cfgP3.value) || 0;
    const scoring = {
      p1_per_q: p1,
      p2_per_q: d4,
      p2_pts_by_correct: [0, d1, d2, d3, d4],
      p2_scale: d4 > 0 ? [0, d1 / d4, d2 / d4, d3 / d4, 1] : [0, 0.1, 0.25, 0.5, 1],
      p3_per_q: p3,
      max_score: Math.round((n1 * p1 + n2 * d4 + n3 * p3) * 100) / 100,
    };

    els.btnPublishExam.disabled = true;
    setBanner("Đang lưu đề và tạo link học sinh...", "info");
    try {
      const resp = await API.apiRequest("/api/admin/exams", {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          code: els.cfgCode.value.trim() || null,
          title: els.cfgTitle.value.trim() || parsedExam.title,
          subject: els.cfgSubject ? els.cfgSubject.value.trim() : "",
          grade: els.cfgGrade ? els.cfgGrade.value.trim() : "",
          max_attempts: (els.cfgMaxAttempts && els.cfgMaxAttempts.checked) ? 1 : 0,
          shuffle_questions: Boolean(els.cfgShuffleQ && els.cfgShuffleQ.checked),
          open_at: els.cfgOpenAt ? localInputToIso(els.cfgOpenAt.value) : "",
          close_at: els.cfgCloseAt ? localInputToIso(els.cfgCloseAt.value) : "",
          duration_min: parseInt(els.cfgDuration.value, 10) || 60,
          result_mode: els.cfgResultMode.value,
          scoring,
          exam_data: {
            parts_meta: parsedExam.parts_meta,
            questions: parsedExam.questions,
          },
          answer_key: parsedExam.answer_key,
          solutions: parsedExam.solutions || {},
        }),
      }, (s) => setBanner(s, "info"));
      const saved = await resp.json();
      const essayInput = document.getElementById("essayKeyFileInput");
      let essayNote = "";
      if (essayInput && essayInput.files && essayInput.files[0]) {
        setBanner("Đang tải file Đáp án Tự luận lên hệ thống...", "info");
        const fd = new FormData();
        fd.append("file", essayInput.files[0]);
        const upResp = await API.apiRequest(`/api/admin/exams/${encodeURIComponent(saved.code)}/essay-key`, {
          method: "POST",
          headers: authHeaders(),
          body: fd,
        });
        const upData = await upResp.json();
        essayNote = ` · Đã đính kèm ĐA Tự luận: <strong>${escapeHtml(upData.filename || essayInput.files[0].name)}</strong>`;
        essayInput.value = "";
        const clrBtn = document.getElementById("btnClearEssayKey");
        if (clrBtn) clrBtn.classList.add("hidden");
      }
      setBanner("", "info");
      els.publishedLinkBox.classList.remove("hidden");
      const subjTxt = (saved.subject ? ` (Môn: <strong>${escapeHtml(saved.subject)}</strong>)` : "") + essayNote;
      els.publishedLinkBox.innerHTML = `<div class="lb-between"><span>Đã tạo đề thành công${subjTxt}! Link gửi học sinh: <a href="${escapeHtml(saved.student_url)}" target="_blank" rel="noopener"><strong>${escapeHtml(saved.student_url)}</strong></a></span>` +
        `<button type="button" class="lb-btn lb-btn-sm" data-copy="${escapeHtml(saved.student_url)}">Sao chép link</button></div>`;
    } catch (err) {
      setBanner(err.message, "err");
    } finally {
      els.btnPublishExam.disabled = false;
    }
  }

  async function loadExams() {
    setBanner("Đang tải danh sách đề...", "info");
    try {
      if (!allSubjects.length) await loadSubjects();
      const resp = await API.apiRequest("/api/admin/exams", {
        method: "GET",
        headers: authHeaders(),
      }, (s) => setBanner(s, "info"));
      const data = await resp.json();
      if (data.role) {
        authRole = data.role;
        updateStoredField(ROLE_KEY, authRole);
      }
      if (data.username) {
        authUser = data.username;
        updateStoredField(USER_KEY, authUser);
      }
      applyRoleUI();
      updateStorageBadge(data.storage);
      setBanner("", "info");
      cachedExams = data.exams || [];
      if (els.filterExamOwner && authRole === "super") {
        const prevOwner = els.filterExamOwner.value || "";
        const owners = Array.from(new Set(cachedExams.map((e) => e.owner_id || "admin"))).sort();
        els.filterExamOwner.innerHTML =
          `<option value="">Tất cả giáo viên</option>` +
          owners.map((o) => `<option value="${escapeHtml(o)}"${o === prevOwner ? " selected" : ""}>${escapeHtml(o)}</option>`).join("");
      }
      syncSubjectControls();
      renderExamList(cachedExams);
    } catch (err) {
      setBanner(err.message, "err");
    }
  }

  function renderExamList(exams) {
    const isSuper = authRole === "super";
    const filterOwner = isSuper && els.filterExamOwner ? els.filterExamOwner.value : "";
    const filterSubj = els.filterExamSubject ? els.filterExamSubject.value : "";
    const filterGrade = els.filterExamGrade ? els.filterExamGrade.value : "";
    const qText = (els.filterExamSearch ? els.filterExamSearch.value : "").trim().toLowerCase();
    const list = (exams || []).filter((ex) => {
      if (filterOwner && (ex.owner_id || "admin") !== filterOwner) return false;
      if (filterSubj === "__none__" && ex.subject) return false;
      if (filterSubj && filterSubj !== "__none__" && (ex.subject || "") !== filterSubj) return false;
      if (filterGrade && (ex.grade || "") !== filterGrade) return false;
      if (qText) {
        const hay = `${ex.code || ""} ${ex.title || ""} ${ex.subject || ""} ${ex.grade || ""} ${ex.owner_id || ""}`.toLowerCase();
        if (!hay.includes(qText)) return false;
      }
      return true;
    });
    if (!list.length) {
      const hasFilter = Boolean(filterSubj || filterGrade || qText);
      const emptyMsg = hasFilter
        ? "Không có đề nào khớp bộ lọc / từ khóa đang chọn."
        : "Chưa có đề nào. Hãy chuyển sang mục 1 để tải đề thi Word lên.";
      els.examListBody.innerHTML = `<tr><td colspan="${isSuper ? 8 : 7}" style="color:var(--lb-muted);">${emptyMsg}</td></tr>`;
      return;
    }
    const subjNames = allSubjects.map((s) => s.name);
    els.examListBody.innerHTML = list.map((ex) => {
      const link = `https://lambai.chamthi.io.vn/?de=${encodeURIComponent(ex.code)}`;
      const isAct = ex.is_active !== false;
      const statusBadge = isAct
        ? `<span class="lb-badge lb-badge-ok">Đang mở</span>`
        : `<span class="lb-badge lb-badge-err">Đã khóa</span>`;
      const curSubj = ex.subject || "";
      const optsList = curSubj && !subjNames.includes(curSubj) ? [curSubj].concat(subjNames) : subjNames;
      const flags = [];
      if (ex.grade) flags.push(`<span class="lb-mini-tag">Khối ${escapeHtml(ex.grade)}</span>`);
      if (Number(ex.max_attempts) === 1) flags.push(`<span class="lb-mini-tag lb-mini-warn">1 lần</span>`);
      if (ex.shuffle_questions) flags.push(`<span class="lb-mini-tag lb-mini-teal">Đảo câu</span>`);
      const canManage = true;
      const canDelete = isSuper || (!ex.is_shared && (ex.submission_count || 0) === 0);
      const sharedList = Array.isArray(ex.shared_with) ? ex.shared_with : [];
      if (ex.is_shared) flags.push(`<span class="lb-shared-pill" title="Đề được chia sẻ từ ${escapeHtml(ex.owner_id || "admin")}">Chia sẻ</span>`);
      if (ex.essay_key && ex.essay_key.filename) flags.push(`<span class="lb-mini-tag lb-mini-teal" title="Có file Đáp án Tự luận: ${escapeHtml(ex.essay_key.filename)}"><i class="fas fa-file-signature"></i> ĐA Tự luận</span>`);
      if (ex.open_at || ex.close_at) {
        const scTxt = `${ex.open_at ? fmtShortSched(ex.open_at) : "..."} → ${ex.close_at ? fmtShortSched(ex.close_at) : "..."}`;
        flags.push(`<span class="lb-mini-tag" title="Lịch mở/đóng đề"><i class="fas fa-clock"></i> ${escapeHtml(scTxt)}</span>`);
      }
      const subjSelectHtml = `<div class="lb-exam-subj-row">` +
        (canManage
          ? `<select class="lb-subj-inline" data-subj-code="${escapeHtml(ex.code)}" title="Chọn hoặc đổi môn học">` +
            `<option value="">— Chưa chọn môn —</option>` +
            optsList.map((n) => `<option value="${escapeHtml(n)}"${n === curSubj ? " selected" : ""}>${escapeHtml(n)}</option>`).join("") +
            `</select>`
          : (curSubj ? `<span class="lb-subj-tag">${escapeHtml(curSubj)}</span>` : "")) +
        flags.join("") +
        `</div>`;
      const ownerCellHtml = isSuper
        ? `<td><div class="lb-owner-cell">` +
          `<div class="lb-owner-top"><span>${escapeHtml(ex.owner_id || "admin")}</span>` +
          (sharedList.length ? `<span class="lb-shared-pill" title="Đã chia sẻ cho: ${escapeHtml(sharedList.join(", "))}">+${sharedList.length} GV</span>` : "") +
          `</div>` +
          `<button type="button" class="lb-btn lb-btn-sm lb-btn-assign" data-assign-code="${escapeHtml(ex.code)}" title="Chuyển chủ sở hữu hoặc chia sẻ đề cho giáo viên khác"><i class="fas fa-user-shield"></i> Phân quyền</button>` +
          `</div></td>`
        : "";
      const durCellHtml = canManage
        ? `<td><div class="lb-dur-group">` +
          `<input type="number" min="1" max="360" value="${ex.duration_min || 60}" class="lb-input lb-dur-input" data-dur-input="${escapeHtml(ex.code)}" title="Thời gian làm bài (phút)">` +
          `<button type="button" class="lb-btn lb-btn-sm" data-dur-add="${escapeHtml(ex.code)}" data-add="5" title="Gia hạn thêm 5 phút">+5p</button>` +
          `<button type="button" class="lb-btn lb-btn-sm" data-dur-add="${escapeHtml(ex.code)}" data-add="10" title="Gia hạn thêm 10 phút">+10p</button>` +
          `<button type="button" class="lb-btn lb-btn-sm" data-dur-save="${escapeHtml(ex.code)}" title="Lưu thời gian làm bài">Lưu</button>` +
          `</div></td>`
        : `<td><span>${ex.duration_min || 60} phút</span></td>`;
      const modeLabels = { immediate: "Xem ngay + Đáp án", score_only: "Chỉ báo điểm", locked: "Khóa kết quả" };
      const modeCellHtml = canManage
        ? `<td><select class="lb-select lb-mode-select" data-mode-code="${escapeHtml(ex.code)}">` +
          `<option value="immediate"${ex.result_mode === "immediate" ? " selected" : ""}>Xem ngay + Đáp án</option>` +
          `<option value="score_only"${ex.result_mode === "score_only" ? " selected" : ""}>Chỉ báo điểm</option>` +
          `<option value="locked"${ex.result_mode === "locked" ? " selected" : ""}>Khóa kết quả</option>` +
          `</select></td>`
        : `<td><span class="lb-help">${escapeHtml(modeLabels[ex.result_mode] || ex.result_mode || "")}</span></td>`;
      return `<tr>` +
        `<td><strong>${escapeHtml(ex.code)}</strong></td>` +
        `<td><div class="lb-exam-title-line"><strong>${escapeHtml(ex.title)}</strong>` +
          (canManage ? `<button type="button" class="lb-inline-edit-btn" data-edit-exam="${escapeHtml(ex.code)}" title="Sửa tên, khối, môn, lịch mở/đóng"><i class="fas fa-pen"></i></button>` : "") +
        `</div>${subjSelectHtml}</td>` +
        ownerCellHtml +
        durCellHtml +
        `<td><span class="lb-badge lb-badge-ok">${ex.submission_count} bài</span></td>` +
        modeCellHtml +
        `<td>${statusBadge}</td>` +
        `<td><div class="lb-row">` +
        `<button type="button" class="lb-btn lb-btn-primary lb-btn-sm" data-view-res="${escapeHtml(ex.code)}">Xem KQ</button>` +
        `<button type="button" class="lb-btn lb-btn-sm" data-view-stats="${escapeHtml(ex.code)}">Thống kê</button>` +
        `<button type="button" class="lb-btn lb-btn-sm" data-preview-code="${escapeHtml(ex.code)}">Xem đề &amp; LG</button>` +
        (canManage ? `<button type="button" class="lb-btn lb-btn-sm" data-edit-ak-code="${escapeHtml(ex.code)}" title="Sửa đáp án và tự động chấm lại bài đã nộp">Sửa ĐA</button>` : "") +
        (canManage ? `<button type="button" class="lb-btn lb-btn-sm" data-toggle-code="${escapeHtml(ex.code)}" data-active="${isAct ? "1" : "0"}">${isAct ? "Khóa đề" : "Mở đề"}</button>` : "") +
        `<button type="button" class="lb-btn lb-btn-sm" data-copy="${escapeHtml(link)}">Copy link</button>` +
        (canDelete ? `<button type="button" class="lb-btn lb-btn-danger-solid lb-btn-sm" data-del-code="${escapeHtml(ex.code)}" title="Cảnh báo: Xóa vĩnh viễn đề thi và toàn bộ dữ liệu liên quan">XÓA</button>` : "") +
        `</div></td></tr>`;
    }).join("");
  }

  async function openExamResults(code, forceRefresh) {
    try {
      const key = String(code || "").trim().toLowerCase();
      if (forceRefresh || !examResultsCache.has(key)) setBanner("Đang tải bảng điểm...", "info");
      activeResults = await fetchExamResults(code, Boolean(forceRefresh));
      setBanner("", "info");
      renderResultsPanel();
    } catch (err) {
      setBanner(err.message, "err");
    }
  }

  async function openExamStats(code, forceRefresh) {
    try {
      const key = String(code || "").trim().toLowerCase();
      if (forceRefresh || !examResultsCache.has(key)) setBanner("Đang tải thống kê...", "info");
      activeResults = await fetchExamResults(code, Boolean(forceRefresh));
      setBanner("", "info");
      renderStatsModal();
    } catch (err) {
      setBanner(err.message, "err");
    }
  }

  function formatDateTimeVN(isoStr) {
    if (!isoStr) return "—";
    const ms = Date.parse(isoStr);
    if (Number.isNaN(ms)) return String(isoStr).replace("T", " ").replace("Z", "");
    const d = new Date(ms + 7 * 3600 * 1000);
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  }

  function getStartedIso(submittedIso, durationSec) {
    const ms = Date.parse(submittedIso);
    if (Number.isNaN(ms)) return "";
    const durMs = Math.max(0, parseInt(durationSec, 10) || 0) * 1000;
    return new Date(ms - durMs).toISOString();
  }

  function formatDurationVN(sec) {
    const total = Math.max(0, parseInt(sec, 10) || 0);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n) => String(n).padStart(2, "0");
    if (h > 0) return `${h}g ${pad(m)}p ${pad(s)}s`;
    if (m > 0) return `${m}p ${pad(s)}s`;
    return `${s}s`;
  }

  function getFilteredSortedSubmissions() {
    if (!activeResults) return [];
    const all = activeResults.submissions || [];
    const clsVal = els.filterResultClass ? els.filterResultClass.value : "";
    const sortVal = els.sortResultBy ? els.sortResultBy.value : "time_desc";
    let arr = all.filter((s) => {
      if (!clsVal) return true;
      const sc = String(s.student_class || "").trim();
      if (clsVal === "__none__") return !sc;
      return sc.toLowerCase() === clsVal.toLowerCase();
    });
    if (sortVal === "score_desc") {
      arr.sort((a, b) => (b.score_total - a.score_total) || String(a.student_name).localeCompare(String(b.student_name), "vi"));
    } else if (sortVal === "score_asc") {
      arr.sort((a, b) => (a.score_total - b.score_total) || String(a.student_name).localeCompare(String(b.student_name), "vi"));
    } else if (sortVal === "name_asc") {
      arr.sort((a, b) => String(a.student_name).localeCompare(String(b.student_name), "vi"));
    } else if (sortVal === "class_asc") {
      arr.sort((a, b) => String(a.student_class || "").localeCompare(String(b.student_class || ""), "vi") || String(a.student_name).localeCompare(String(b.student_name), "vi"));
    }
    return arr;
  }

  function renderFilteredSubmissionsAndStats() {
    if (!activeResults) return;
    const { exam, submissions: allSubs } = activeResults;
    const filtered = getFilteredSortedSubmissions();
    const maxS = Number((exam.scoring && exam.scoring.max_score) || 10);

    if (els.resFilterInfo) {
      els.resFilterInfo.textContent = filtered.length === allSubs.length
        ? `Hiển thị ${filtered.length} bài nộp`
        : `Đang lọc: ${filtered.length}/${allSubs.length} bài nộp`;
    }

    if (els.resStatsGrid) {
      if (!filtered.length) {
        els.resStatsGrid.innerHTML =
          `<div class="lb-stat-box"><div class="lb-stat-lbl">ĐIỂM TRUNG BÌNH</div><div class="lb-stat-val">—</div></div>` +
          `<div class="lb-stat-box"><div class="lb-stat-lbl">CAO NHẤT</div><div class="lb-stat-val">—</div></div>` +
          `<div class="lb-stat-box"><div class="lb-stat-lbl">THẤP NHẤT</div><div class="lb-stat-val">—</div></div>` +
          `<div class="lb-stat-box"><div class="lb-stat-lbl">ĐẠT ≥50% / ≥80%</div><div class="lb-stat-val">0 / 0</div></div>`;
      } else {
        const scores = filtered.map((s) => Number(s.score_total || 0));
        const avg = (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(2);
        const hi = Math.max(...scores);
        const lo = Math.min(...scores);
        const t50 = maxS * 0.5;
        const t80 = maxS * 0.8;
        const c50 = scores.filter((v) => v >= t50).length;
        const c80 = scores.filter((v) => v >= t80).length;
        const fmtPt = (n) => Number(Number(n).toFixed(2));
        const lbl50 = maxS === 10 ? "ĐẠT ≥5 / ≥8" : `ĐẠT ≥${fmtPt(t50)} / ≥${fmtPt(t80)}`;
        els.resStatsGrid.innerHTML =
          `<div class="lb-stat-box"><div class="lb-stat-lbl">ĐIỂM TRUNG BÌNH</div><div class="lb-stat-val" style="color:var(--lb-primary);">${avg}</div></div>` +
          `<div class="lb-stat-box"><div class="lb-stat-lbl">CAO NHẤT</div><div class="lb-stat-val" style="color:var(--lb-ok);">${hi}</div></div>` +
          `<div class="lb-stat-box"><div class="lb-stat-lbl">THẤP NHẤT</div><div class="lb-stat-val" style="color:var(--lb-err);">${lo}</div></div>` +
          `<div class="lb-stat-box"><div class="lb-stat-lbl">${lbl50}</div><div class="lb-stat-val" style="color:var(--lb-accent);">${c50} / ${c80}</div></div>`;
      }
    }

    if (!filtered.length) {
      els.submissionsBody.innerHTML = `<tr><td colspan="10" style="color:var(--lb-muted);">Không có bài nộp nào phù hợp.</td></tr>`;
    } else {
      els.submissionsBody.innerHTML = filtered.map((s, idx) => {
        const startText = formatDateTimeVN(getStartedIso(s.submitted_at, s.duration_sec));
        const endText = formatDateTimeVN(s.submitted_at);
        const durText = formatDurationVN(s.duration_sec);
        return `<tr>` +
        `<td>${idx + 1}</td>` +
        `<td><strong>${escapeHtml(s.student_name)}</strong></td>` +
        `<td>${escapeHtml(s.student_class)}</td>` +
        `<td>${escapeHtml(s.student_sbd)}</td>` +
        `<td><strong>${s.score_total}</strong> / ${exam.scoring.max_score}</td>` +
        `<td>${s.score_p1} / ${s.score_p2} / ${s.score_p3}</td>` +
        `<td style="font-size:12px;white-space:nowrap;">${escapeHtml(startText)}</td>` +
        `<td style="font-size:12px;white-space:nowrap;">${escapeHtml(endText)}</td>` +
        `<td style="font-size:12px;white-space:nowrap;font-weight:700;">${escapeHtml(durText)}</td>` +
        `<td><div class="lb-row">` +
        `<button type="button" class="lb-btn lb-btn-primary lb-btn-sm" data-inspect-sub="${escapeHtml(s.id)}">Xem bài</button>` +
        `<a class="lb-btn lb-btn-sm" style="text-decoration:none;" href="./?de=${encodeURIComponent(exam.code)}&kq=${encodeURIComponent(s.id)}&gv=1" target="_blank" rel="noopener">Mở trang</a>` +
        `<button type="button" class="lb-btn lb-btn-sm" data-copy="https://lambai.chamthi.io.vn/?de=${encodeURIComponent(exam.code)}&kq=${encodeURIComponent(s.id)}">Copy link HS</button>` +
        (authRole === "super" ? `<button type="button" class="lb-btn lb-btn-danger-solid lb-btn-sm" data-del-sub="${escapeHtml(s.id)}" data-del-sub-name="${escapeHtml(s.student_name)}" title="Cảnh báo: Xóa vĩnh viễn bài làm của học sinh">XÓA</button>` : "") +
        `</div></td>` +
        `</tr>`;
      }).join("");
    }
  }

  function populateClassFilterSelect(selEl, submissions) {
    if (!selEl) return;
    const prevC = selEl.value;
    const clsMap = new Map();
    let hasEmpty = false;
    for (const s of (submissions || [])) {
      const c = String(s.student_class || "").trim();
      if (!c) { hasEmpty = true; continue; }
      const k = c.toLowerCase();
      if (!clsMap.has(k)) clsMap.set(k, c);
    }
    const clsArr = Array.from(clsMap.values()).sort((a, b) => a.localeCompare(b, "vi"));
    selEl.innerHTML = `<option value="">Tất cả lớp (${(submissions || []).length})</option>` +
      clsArr.map((c) => `<option value="${escapeHtml(c)}">Lớp ${escapeHtml(c)}</option>`).join("") +
      (hasEmpty ? `<option value="__none__">Chưa ghi lớp</option>` : "");
    if (prevC && Array.from(selEl.options).some((o) => o.value === prevC)) {
      selEl.value = prevC;
    } else {
      selEl.value = "";
    }
  }

  function renderResultsPanel() {
    const { exam, submissions } = activeResults;
    els.resultsPanel.classList.remove("hidden");
    syncBodyModalLock();
    if (els.resultsModalBody) els.resultsModalBody.scrollTop = 0;
    const tagParts = [exam.subject, exam.grade ? `Khối ${exam.grade}` : ""].filter(Boolean);
    els.resExamTitle.textContent = `Kết quả: ${tagParts.length ? "[" + tagParts.join(" · ") + "] " : ""}${exam.title} (${submissions.length} bài nộp)`;
    populateClassFilterSelect(els.filterResultClass, submissions);
    renderFilteredSubmissionsAndStats();
  }

  function renderStatsContent() {
    if (!activeResults) return;
    const { exam, submissions: allSubs, question_stats } = activeResults;
    const clsVal = els.filterStatsClass ? els.filterStatsClass.value : "";
    const filtered = (allSubs || []).filter((s) => {
      if (!clsVal) return true;
      const sc = String(s.student_class || "").trim();
      if (clsVal === "__none__") return !sc;
      return sc.toLowerCase() === clsVal.toLowerCase();
    });
    const maxS = Number((exam.scoring && exam.scoring.max_score) || 10);

    if (els.resStatsGrid) {
      if (!filtered.length) {
        els.resStatsGrid.innerHTML =
          `<div class="lb-stat-box"><div class="lb-stat-lbl">ĐIỂM TRUNG BÌNH</div><div class="lb-stat-val">—</div></div>` +
          `<div class="lb-stat-box"><div class="lb-stat-lbl">CAO NHẤT</div><div class="lb-stat-val">—</div></div>` +
          `<div class="lb-stat-box"><div class="lb-stat-lbl">THẤP NHẤT</div><div class="lb-stat-val">—</div></div>` +
          `<div class="lb-stat-box"><div class="lb-stat-lbl">ĐẠT ≥50% / ≥80%</div><div class="lb-stat-val">0 / 0</div></div>`;
      } else {
        const scores = filtered.map((s) => Number(s.score_total || 0));
        const avg = (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(2);
        const hi = Math.max(...scores);
        const lo = Math.min(...scores);
        const t50 = maxS * 0.5;
        const t80 = maxS * 0.8;
        const c50 = scores.filter((v) => v >= t50).length;
        const c80 = scores.filter((v) => v >= t80).length;
        const fmtPt = (n) => Number(Number(n).toFixed(2));
        const lbl50 = maxS === 10 ? "ĐẠT ≥5 / ≥8" : `ĐẠT ≥${fmtPt(t50)} / ≥${fmtPt(t80)}`;
        els.resStatsGrid.innerHTML =
          `<div class="lb-stat-box"><div class="lb-stat-lbl">ĐIỂM TRUNG BÌNH</div><div class="lb-stat-val" style="color:var(--lb-primary);">${avg}</div></div>` +
          `<div class="lb-stat-box"><div class="lb-stat-lbl">CAO NHẤT</div><div class="lb-stat-val" style="color:var(--lb-ok);">${hi}</div></div>` +
          `<div class="lb-stat-box"><div class="lb-stat-lbl">THẤP NHẤT</div><div class="lb-stat-val" style="color:var(--lb-err);">${lo}</div></div>` +
          `<div class="lb-stat-box"><div class="lb-stat-lbl">${lbl50}</div><div class="lb-stat-val">${c50} / ${c80}</div></div>`;
      }
    }

    const qs = (exam.questions || []);
    let statsRows = [];
    if (!clsVal && Array.isArray(question_stats) && question_stats.length) {
      statsRows = question_stats;
    } else {
      const total = filtered.length;
      statsRows = qs.map((q) => {
        let correctCnt = 0;
        for (const s of filtered) {
          if (s.grading && s.grading.details && s.grading.details[q.id] && s.grading.details[q.id].is_correct) {
            correctCnt += 1;
          }
        }
        return {
          id: q.id, part: q.part, number: q.number,
          correct_count: correctCnt, wrong_count: total - correctCnt,
          accuracy_pct: total ? Math.round((correctCnt / total) * 1000) / 10 : 0,
        };
      });
    }

    activeStatsRows = statsRows;
    if (els.statsOverviewPane) els.statsOverviewPane.classList.remove("hidden");
    if (els.statsQuestionPane) { els.statsQuestionPane.classList.add("hidden"); els.statsQuestionPane.innerHTML = ""; }
    if (els.qStatsBody) {
      els.qStatsBody.innerHTML = statsRows.map((st) => {
        const cls = st.accuracy_pct >= 70 ? "lb-badge-ok" : st.accuracy_pct >= 40 ? "lb-badge-warn" : "lb-badge-err";
        return `<tr data-stat-qid="${escapeHtml(st.id)}" style="cursor:pointer;" title="Bấm để xem nội dung Phần ${st.part} — Câu ${st.number}">` +
          `<td><button type="button" data-stat-qid="${escapeHtml(st.id)}" style="background:none;border:none;padding:0;font:inherit;font-weight:700;color:var(--lb-primary);cursor:pointer;text-decoration:underline;text-underline-offset:2px;">Phần ${st.part} — Câu ${st.number}</button></td>` +
          `<td>${st.correct_count}</td>` +
          `<td>${st.wrong_count}</td>` +
          `<td><span class="lb-badge ${cls}">${st.accuracy_pct}%</span></td>` +
          `</tr>`;
      }).join("");
    }
  }

  function renderStatsModal() {
    const { exam, submissions } = activeResults;
    if (!els.statsModal) return;
    els.statsModal.classList.remove("hidden");
    syncBodyModalLock();
    if (els.statsModalBody) els.statsModalBody.scrollTop = 0;
    const tagParts = [exam.subject, exam.grade ? `Khối ${exam.grade}` : ""].filter(Boolean);
    if (els.statsModalTitle) {
      els.statsModalTitle.textContent = `Thống kê: ${tagParts.length ? "[" + tagParts.join(" · ") + "] " : ""}${exam.title} (${submissions.length} bài nộp)`;
    }
    populateClassFilterSelect(els.filterStatsClass, submissions);
    renderStatsContent();
  }

  function backToStatsOverview() {
    if (els.statsQuestionPane) { els.statsQuestionPane.classList.add("hidden"); els.statsQuestionPane.innerHTML = ""; }
    if (els.statsOverviewPane) els.statsOverviewPane.classList.remove("hidden");
    if (els.statsModalBody) els.statsModalBody.scrollTop = statsScrollTopSaved || 0;
  }

  async function openStatsQuestionDetail(qid, preserveSavedScroll) {
    if (!activeResults || !els.statsQuestionPane || !els.statsOverviewPane) return;
    if (!activeResults.exam.has_content) {
      if (!preserveSavedScroll && els.statsModalBody && !els.statsOverviewPane.classList.contains("hidden")) {
        statsScrollTopSaved = els.statsModalBody.scrollTop || 0;
      }
      els.statsQuestionPane.innerHTML = `<div class="lb-banner lb-banner-info">Đang tải nội dung câu hỏi &amp; lời giải...</div>`;
      els.statsOverviewPane.classList.add("hidden");
      els.statsQuestionPane.classList.remove("hidden");
      try {
        await ensureExamContentLoaded(activeResults.exam.code);
      } catch (err) {
        els.statsQuestionPane.innerHTML = `<div class="lb-banner lb-banner-err">${escapeHtml(err.message || "Không tải được nội dung câu hỏi.")}</div>`;
        return;
      }
    }
    const { exam, submissions: allSubs } = activeResults;
    const qs = exam.questions || [];
    const q = qs.find((item) => item.id === qid);
    if (!q) return;
    if (!preserveSavedScroll && els.statsModalBody && !els.statsOverviewPane.classList.contains("hidden")) {
      statsScrollTopSaved = els.statsModalBody.scrollTop || 0;
    }

    const clsVal = els.filterStatsClass ? els.filterStatsClass.value : "";
    const filtered = (allSubs || []).filter((s) => {
      if (!clsVal) return true;
      const sc = String(s.student_class || "").trim();
      if (clsVal === "__none__") return !sc;
      return sc.toLowerCase() === clsVal.toLowerCase();
    });
    const idx = activeStatsRows.findIndex((r) => r.id === qid);
    const st = idx >= 0 ? activeStatsRows[idx] : { correct_count: 0, wrong_count: 0, accuracy_pct: 0 };
    const prevId = idx > 0 ? activeStatsRows[idx - 1].id : "";
    const nextId = idx >= 0 && idx < activeStatsRows.length - 1 ? activeStatsRows[idx + 1].id : "";

    const ak = exam.answer_key || {};
    const sols = exam.solutions || {};
    let keyTxt = "";
    if (q.part === 1) keyTxt = (ak.part1 && ak.part1[q.id]) || "—";
    else if (q.part === 2) {
      const m = (ak.part2 && ak.part2[q.id]) || {};
      keyTxt = ["a", "b", "c", "d"].map((k) => `${k}:${m[k] === true ? "Đ" : m[k] === false ? "S" : "—"}`).join(", ");
    } else keyTxt = (ak.part3 && ak.part3[q.id]) || "—";

    const accCls = st.accuracy_pct >= 70 ? "lb-badge-ok" : st.accuracy_pct >= 40 ? "lb-badge-warn" : "lb-badge-err";
    let html = `<div class="lb-between" style="margin-bottom:10px;gap:8px;flex-wrap:wrap;">` +
      `<div class="lb-row">` +
      `<button type="button" class="lb-btn lb-btn-primary lb-btn-sm" data-stats-back="1"><i class="fas fa-arrow-left"></i> Quay lại bảng thống kê</button>` +
      (prevId ? `<button type="button" class="lb-btn lb-btn-sm" data-stat-nav="${escapeHtml(prevId)}">← Câu trước</button>` : "") +
      (nextId ? `<button type="button" class="lb-btn lb-btn-sm" data-stat-nav="${escapeHtml(nextId)}">Câu sau →</button>` : "") +
      `</div>` +
      `<div class="lb-row" style="font-size:13px;">` +
      `<span>Đúng: <strong style="color:var(--lb-ok);">${st.correct_count}</strong> · Sai: <strong style="color:var(--lb-err);">${st.wrong_count}</strong></span>` +
      `<span class="lb-badge ${accCls}">${st.accuracy_pct}% đúng</span>` +
      `</div></div>`;

    html += `<article class="lb-q-item">`;
    html += `<div class="lb-between lb-q-head"><span class="lb-q-num">Phần ${q.part} — Câu ${q.number}</span><span class="lb-badge lb-badge-ok">Đáp án: ${escapeHtml(String(keyTxt))}</span></div>`;
    html += `<div class="lb-q-stem">${q.stem_html}</div>`;

    if (q.part === 1 && q.options) {
      const corr = String((ak.part1 && ak.part1[q.id]) || "").trim().toUpperCase();
      const counts = { A: 0, B: 0, C: 0, D: 0, "": 0 };
      for (const s of filtered) {
        const d = s.grading && s.grading.details && s.grading.details[q.id];
        const ch = d && d.chosen ? String(d.chosen).trim().toUpperCase() : "";
        if (counts[ch] !== undefined) counts[ch] += 1;
        else counts[""] += 1;
      }
      html += `<div class="lb-opts-p1">`;
      ["A", "B", "C", "D"].forEach((letter) => {
        if (q.options[letter] !== undefined) {
          const isCorr = letter === corr;
          const cnt = counts[letter] || 0;
          html += `<div class="lb-opt-btn${isCorr ? " correct" : ""}" style="cursor:default;justify-content:space-between;align-items:center;">` +
            `<div style="display:flex;gap:6px;align-items:baseline;"><span class="lb-opt-tag">${letter}.</span><span>${q.options[letter]}</span></div>` +
            `<span class="lb-badge ${isCorr ? "lb-badge-ok" : ""}" style="flex-shrink:0;margin-left:8px;">${cnt} HS</span>` +
            `</div>`;
        }
      });
      html += `</div>`;
      if (counts[""] > 0) {
        html += `<div style="margin-top:6px;font-size:12.5px;color:var(--lb-muted);">Bỏ trống: <strong>${counts[""]} HS</strong></div>`;
      }
    } else if (q.part === 2 && q.options) {
      const m = (ak.part2 && ak.part2[q.id]) || {};
      ["a", "b", "c", "d"].forEach((letter) => {
        if (q.options[letter] !== undefined) {
          const val = m[letter];
          let okCnt = 0;
          for (const s of filtered) {
            const it = s.grading && s.grading.details && s.grading.details[q.id] && s.grading.details[q.id].items && s.grading.details[q.id].items[letter];
            if (it && it.is_correct) okCnt += 1;
          }
          const b = val === true
            ? `<span class="lb-badge lb-badge-ok">Đúng (${okCnt}/${filtered.length} HS)</span>`
            : val === false
              ? `<span class="lb-badge lb-badge-err">Sai (${okCnt}/${filtered.length} HS)</span>`
              : `<span class="lb-badge">—</span>`;
          html += `<div class="lb-tf-row"><div><strong>${letter})</strong> ${q.options[letter]}</div><div>${b}</div></div>`;
        }
      });
    } else if (q.part === 3) {
      const corr3 = (ak.part3 && ak.part3[q.id]) || "—";
      html += `<div style="margin-top:6px;font-size:13.5px;">Đáp án trả lời ngắn: <strong style="color:var(--lb-ok);">${escapeHtml(String(corr3))}</strong></div>`;
    }

    if (sols[q.id]) {
      html += `<details open class="lb-sol-box"><summary class="lb-sol-summary">Lời giải chi tiết</summary><div class="lb-sol-body">${sols[q.id]}</div></details>`;
    }
    html += `</article>`;

    els.statsQuestionPane.innerHTML = html;
    els.statsOverviewPane.classList.add("hidden");
    els.statsQuestionPane.classList.remove("hidden");
    if (API && API.renderMathIn) API.renderMathIn(els.statsQuestionPane);
    if (els.statsModalBody) els.statsModalBody.scrollTop = 0;
  }

  function buildStudentSheetHtml(exam, sub) {
    const det = sub.grading.details || {};
    let html = `<div class="lb-print-page">`;
    html += `<h3 style="margin:0 0 6px;">PHIẾU KẾT QUẢ BÀI LÀM${exam.subject ? " — MÔN " + escapeHtml(exam.subject).toUpperCase() : ""} — ${escapeHtml(exam.title)}</h3>`;
    const _st = formatDateTimeVN(getStartedIso(sub.submitted_at, sub.duration_sec));
    const _et = formatDateTimeVN(sub.submitted_at);
    const _dt = formatDurationVN(sub.duration_sec);
    html += `<div style="font-size:12px;color:#475569;margin-bottom:6px;">Bắt đầu: <b>${escapeHtml(_st)}</b> · Kết thúc: <b>${escapeHtml(_et)}</b> · Tổng thời gian: <b>${escapeHtml(_dt)}</b></div>`;
    html += `<div style="font-size:14px;margin-bottom:8px;">Học sinh: <strong>${escapeHtml(sub.student_name)}</strong>` +
      (sub.student_class ? ` · Lớp: <strong>${escapeHtml(sub.student_class)}</strong>` : "") +
      (sub.student_sbd ? ` · SBD: <strong>${escapeHtml(sub.student_sbd)}</strong>` : "") +
      ` · Tổng điểm: <strong style="color:var(--lb-primary);font-size:16px;">${sub.score_total} / ${exam.scoring.max_score}</strong>` +
      ` (P.I: ${sub.score_p1} · P.II: ${sub.score_p2} · P.III: ${sub.score_p3})</div>`;

    html += `<table class="lb-table"><thead><tr><th>Câu</th><th>Bài làm của HS</th><th>Đáp án đúng</th><th>Kết quả</th><th>Điểm</th></tr></thead><tbody>`;
    for (const q of exam.questions) {
      const d = det[q.id] || {};
      let chosenTxt = "";
      let corrTxt = "";
      if (q.part === 2) {
        const items = d.items || {};
        chosenTxt = Object.keys(items).map((k) => `${k}:${items[k].chosen === true ? "Đ" : items[k].chosen === false ? "S" : "—"}`).join(" ");
        corrTxt = Object.keys(items).map((k) => `${k}:${items[k].correct ? "Đ" : "S"}`).join(" ");
      } else {
        chosenTxt = d.chosen || "Bỏ trống";
        corrTxt = d.correct || "";
      }
      const badge = d.is_correct
        ? `<span class="lb-badge lb-badge-ok">Đúng</span>`
        : `<span class="lb-badge lb-badge-err">Sai</span>`;
      html += `<tr><td>P${q.part}-C${q.number}</td><td>${escapeHtml(chosenTxt)}</td><td><strong>${escapeHtml(corrTxt)}</strong></td><td>${badge}</td><td>${d.score || 0}</td></tr>`;
    }
    html += `</tbody></table></div>`;
    return html;
  }

  function buildFullStudentReviewHtml(exam, sub) {
    const det = (sub.grading && sub.grading.details) || {};
    const sols = exam.solutions || {};
    const shareUrl = `https://lambai.chamthi.io.vn/?de=${encodeURIComponent(exam.code)}&kq=${encodeURIComponent(sub.id)}`;
    const qsList = exam.questions || [];
    const isQWrong = (q, d) => {
      if (!d || !d.is_correct) return true;
      if (q.part === 2) {
        const items = d.items || {};
        for (const l of ["a", "b", "c", "d"]) {
          if (q.options && q.options[l] !== undefined && !(items[l] && items[l].is_correct)) return true;
        }
      }
      return false;
    };
    let wrongCount = 0;
    for (const q of qsList) {
      if (isQWrong(q, det[q.id] || {})) wrongCount++;
    }

    let html = `<div class="lb-modal-summary">` +
      `<div class="lb-between lb-modal-sum-row">` +
      `<div>${exam.subject ? `<span class="lb-subj-tag">${escapeHtml(exam.subject)}</span> ` : ""}<strong>${escapeHtml(sub.student_name)}</strong>${sub.student_class ? " · Lớp " + escapeHtml(sub.student_class) : ""}${sub.student_sbd ? " · SBD " + escapeHtml(sub.student_sbd) : ""}` +
      ` · Tổng: <strong style="color:var(--lb-primary);">${sub.score_total}/${exam.scoring.max_score}đ</strong> (P.I: ${sub.score_p1} · P.II: ${sub.score_p2} · P.III: ${sub.score_p3})</div>` +
      `<div class="lb-row lb-modal-sum-actions">` +
      `<label class="lb-wrong-chip">` +
      `<input type="checkbox" id="chkOnlyWrongModal" />` +
      `<span>Chỉ hiện câu sai (${wrongCount}/${qsList.length})</span>` +
      `</label>` +
      `<button type="button" class="lb-btn lb-btn-sm" data-copy="${escapeHtml(shareUrl)}">Copy link gửi HS</button>` +
      `</div></div></div>` +
      `<div id="modalNoWrongMsg" class="lb-banner lb-banner-ok hidden" style="margin-bottom:10px;">Học sinh làm đúng 100%, không có câu sai nào.</div>`;

    for (const q of qsList) {
      const d = det[q.id] || {};
      const wrongFlag = isQWrong(q, d);
      const cls = d.is_correct ? "is-ok" : "is-err";
      const badge = d.is_correct
        ? `<span class="lb-badge lb-badge-ok">Đúng (+${d.score}đ)</span>`
        : `<span class="lb-badge lb-badge-err">Sai (+${d.score || 0}/${d.max_score || 0}đ)</span>`;
      html += `<article class="lb-q-item ${cls}" data-wrong="${wrongFlag ? "1" : "0"}">`;
      html += `<div class="lb-between lb-q-head"><span class="lb-q-num">Phần ${q.part} — Câu ${q.number}</span>${badge}</div>`;
      html += `<div class="lb-q-stem">${q.stem_html}</div>`;
      if (q.part === 1) {
        html += `<div class="lb-opts-p1">`;
        ["A", "B", "C", "D"].forEach((letter) => {
          if (q.options && q.options[letter] !== undefined) {
            let st = "";
            if (letter === d.correct) st = " correct";
            else if (letter === d.chosen && letter !== d.correct) st = " wrong";
            html += `<div class="lb-opt-btn${st}" style="cursor:default;"><span class="lb-opt-tag">${letter}.</span><span>${q.options[letter]}</span></div>`;
          }
        });
        html += `</div><div style="margin-top:6px;font-size:13px;">HS chọn: <strong>${escapeHtml(d.chosen || "Bỏ trống")}</strong> · Đáp án đúng: <strong style="color:var(--lb-ok);">${escapeHtml(d.correct)}</strong></div>`;
      } else if (q.part === 2) {
        const items = d.items || {};
        ["a", "b", "c", "d"].forEach((letter) => {
          if (q.options && q.options[letter] !== undefined) {
            const it = items[letter] || {};
            const chTxt = it.chosen === true ? "Đ" : it.chosen === false ? "S" : "—";
            const coTxt = it.correct ? "Đ" : "S";
            const b = it.is_correct
              ? `<span class="lb-badge lb-badge-ok">Đúng (${coTxt})</span>`
              : `<span class="lb-badge lb-badge-err">Chọn ${chTxt} · Đáp án ${coTxt}</span>`;
            html += `<div class="lb-tf-row"><div><strong>${letter})</strong> ${q.options[letter]}</div><div>${b}</div></div>`;
          }
        });
      } else if (q.part === 3) {
        html += `<div style="font-size:14px;">HS điền: <strong>${escapeHtml(d.chosen || "Bỏ trống")}</strong> · Đáp án đúng: <strong style="color:var(--lb-ok);">${escapeHtml(d.correct)}</strong></div>`;
      }
      if (sols[q.id]) {
        html += `<details class="lb-sol-box"><summary class="lb-sol-summary">Xem lời giải chi tiết</summary><div class="lb-sol-body">${sols[q.id]}</div></details>`;
      }
      html += `</article>`;
    }
    return html;
  }

  async function inspectSubmission(subId) {
    if (!activeResults) return;
    const sub = activeResults.submissions.find((s) => s.id === subId);
    if (!sub) return;
    activeModalSub = sub;
    els.btnPrintSingleSub.classList.remove("hidden");
    els.subModalTitle.textContent = `Bài làm: ${sub.student_name} (${sub.score_total}/${activeResults.exam.scoring.max_score}đ)`;
    if (!activeResults.exam.has_content) {
      els.subModalBody.innerHTML = `<div class="lb-banner lb-banner-info">Đang tải chi tiết đề &amp; lời giải bài làm...</div>`;
      els.subModal.classList.remove("hidden");
      syncBodyModalLock();
      try {
        await ensureExamContentLoaded(activeResults.exam.code);
      } catch (err) {
        els.subModalBody.innerHTML = `<div class="lb-banner lb-banner-err">${escapeHtml(err.message || "Không tải được chi tiết bài làm.")}</div>`;
        return;
      }
    }
    els.subModalBody.innerHTML = buildFullStudentReviewHtml(activeResults.exam, sub);
    els.subModal.classList.remove("hidden");
    syncBodyModalLock();
    if (els.subModalBody) els.subModalBody.scrollTop = 0;
    API.renderMathIn(els.subModalBody);
    const chkModal = document.getElementById("chkOnlyWrongModal");
    if (chkModal) {
      chkModal.addEventListener("change", () => {
        const onlyWrong = chkModal.checked;
        const cards = els.subModalBody.querySelectorAll("article.lb-q-item");
        let shown = 0;
        for (let k = 0; k < cards.length; k++) {
          const hide = onlyWrong && cards[k].dataset.wrong !== "1";
          cards[k].classList.toggle("hidden", hide);
          if (!hide) shown++;
        }
        const noWrongEl = document.getElementById("modalNoWrongMsg");
        if (noWrongEl) noWrongEl.classList.toggle("hidden", !(onlyWrong && shown === 0));
      });
    }
  }

  async function downloadExcel() {
    if (!activeResults) return;
    const code = activeResults.exam.code;
    setBanner("Đang tải bảng điểm Excel...", "info");
    try {
      const qs = new URLSearchParams();
      const clsVal = els.filterResultClass ? els.filterResultClass.value : "";
      const sortVal = els.sortResultBy ? els.sortResultBy.value : "time_desc";
      if (clsVal) qs.set("class", clsVal);
      if (sortVal) qs.set("sort", sortVal);
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      const resp = await API.apiRequest(`/api/admin/exams/${encodeURIComponent(code)}/export.csv${suffix}`, {
        method: "GET",
        headers: authHeaders(),
        timeoutMs: 60000,
      }, (s) => setBanner(s, "info"));
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const clsSuffix = clsVal && clsVal !== "__none__" ? `_${clsVal.replace(/[^a-zA-Z0-9_-]/g, "")}` : "";
      a.download = `ket_qua_${code}${clsSuffix}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      setBanner("", "info");
    } catch (err) {
      setBanner(err.message, "err");
    }
  }

  // Event listeners & delegation
  els.btnLogin.addEventListener("click", doLogin);
  els.inputPin.addEventListener("keydown", (e) => { if (e.key === "Enter") doLogin(); });
  els.btnLogout.addEventListener("click", () => {
    authToken = "";
    authRole = "";
    authUser = "";
    clearStoredAuth();
    resetSessionState();
    els.viewDashboard.classList.add("hidden");
    els.viewLogin.classList.remove("hidden");
    setLoginMode("teacher");
  });
  els.tabBtnUpload.addEventListener("click", () => switchTab("upload"));
  els.tabBtnManage.addEventListener("click", () => switchTab("manage"));
  els.btnParseDocx.addEventListener("click", parseDocx);
  if (els.inputDocx) els.inputDocx.addEventListener("change", hideMtBlock);
  els.btnPublishExam.addEventListener("click", publishExam);
  els.btnRefreshExams.addEventListener("click", () => { invalidateExamCaches(); loadExams(); });
  els.btnExportXlsx.addEventListener("click", downloadExcel);
  function closeResultsModal() {
    if (els.resultsPanel) els.resultsPanel.classList.add("hidden");
    syncBodyModalLock();
  }
  function closeStatsModal() {
    if (els.statsModal) els.statsModal.classList.add("hidden");
    syncBodyModalLock();
  }
  function closeSubModal() {
    els.subModal.classList.add("hidden");
    syncBodyModalLock();
  }
  function closePassModal() {
    if (els.passModal) els.passModal.classList.add("hidden");
    syncBodyModalLock();
  }
  function closeTeacherEditModal() {
    if (els.teacherEditModal) els.teacherEditModal.classList.add("hidden");
    editingTeacherUsername = "";
    syncBodyModalLock();
  }
  function openTeacherEditModal(username) {
    const t = cachedTeachers.find((x) => x.username === username);
    if (!t || !els.teacherEditModal) return;
    editingTeacherUsername = t.username;
    if (els.teacherEditModalTitle) els.teacherEditModalTitle.innerHTML = `<i class="fas fa-user-edit"></i> Đổi thông tin: ${escapeHtml(t.username)}`;
    if (els.teUsername) els.teUsername.value = t.username || "";
    if (els.tePassword) els.tePassword.value = "";
    if (els.teFullName) els.teFullName.value = t.full_name || "";
    if (els.teSubject) els.teSubject.value = t.subject || "";
    if (els.tePhone) els.tePhone.value = t.phone || "";
    if (els.teEmail) els.teEmail.value = t.email || "";
    if (els.teNote) els.teNote.value = t.note || "";
    if (els.teActive) els.teActive.value = t.is_active ? "1" : "0";
    if (els.teMetaInfo) {
      const createdTxt = t.created_at ? formatDateTimeVN(t.created_at) : "—";
      const lastTxt = t.last_login_at ? formatDateTimeVN(t.last_login_at) : "Chưa đăng nhập";
      els.teMetaInfo.innerHTML = `Ngày tạo: <strong>${escapeHtml(createdTxt)}</strong> · Đăng nhập gần nhất: <strong>${escapeHtml(lastTxt)}</strong> · Số đề: <strong>${t.exam_count || 0}</strong>`;
    }
    if (els.teEditMsg) { els.teEditMsg.className = "lb-banner hidden"; els.teEditMsg.textContent = ""; }
    els.teacherEditModal.classList.remove("hidden");
    syncBodyModalLock();
    if (els.teUsername) els.teUsername.focus();
  }
  async function saveTeacherEdit() {
    if (!editingTeacherUsername) return;
    const setTeMsg = (msg, kind) => {
      if (!els.teEditMsg) return;
      if (!msg) { els.teEditMsg.className = "lb-banner hidden"; els.teEditMsg.textContent = ""; return; }
      els.teEditMsg.className = `lb-banner lb-banner-${kind || "err"}`;
      els.teEditMsg.textContent = msg;
    };
    const rawU = (els.teUsername ? els.teUsername.value : "").trim().toLowerCase().replace(/[^a-z0-9._-]/g, "");
    const pw = (els.tePassword ? els.tePassword.value : "").trim();
    const fullName = (els.teFullName ? els.teFullName.value : "").trim();
    const subject = (els.teSubject ? els.teSubject.value : "").trim();
    const phone = (els.tePhone ? els.tePhone.value : "").trim();
    const email = (els.teEmail ? els.teEmail.value : "").trim();
    const note = (els.teNote ? els.teNote.value : "").trim();
    const isActive = els.teActive ? els.teActive.value === "1" : true;
    if (rawU.length < 3 || rawU === "admin") {
      setTeMsg("Tên đăng nhập tối thiểu 3 ký tự (chữ thường/số, không dấu) và không trùng 'admin'.", "err");
      return;
    }
    if (!fullName) {
      setTeMsg("Vui lòng nhập Họ và tên giáo viên.", "err");
      return;
    }
    if (pw.length > 0 && pw.length < 4) {
      setTeMsg("Mật khẩu mới tối thiểu 4 ký tự (hoặc để trống để giữ nguyên mật khẩu cũ).", "err");
      return;
    }
    const payload = {
      new_username: rawU,
      full_name: fullName,
      subject,
      phone,
      email,
      note,
      is_active: isActive,
    };
    if (pw.length >= 4) payload.password = pw;
    if (els.btnSaveTeacherEdit) els.btnSaveTeacherEdit.disabled = true;
    try {
      const resp = await API.apiRequest(`/api/super/teachers/${encodeURIComponent(editingTeacherUsername)}`, {
        method: "PATCH",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify(payload),
      });
      const r = await resp.json();
      const oldU = editingTeacherUsername;
      closeTeacherEditModal();
      const renamedNote = r.username && r.username !== oldU ? ` (đổi tên ĐN "${oldU}" → "${r.username}" & đồng bộ đề)` : "";
      const pwNote = pw.length >= 4 ? " · đã đổi mật khẩu" : "";
      setBanner(`Đã cập nhật thông tin giáo viên "${r.username || oldU}"${renamedNote}${pwNote}.`, "ok");
      loadSuperPanel();
      loadExams();
    } catch (err) {
      setTeMsg(err.message || "Không thể lưu thông tin giáo viên.", "err");
    } finally {
      if (els.btnSaveTeacherEdit) els.btnSaveTeacherEdit.disabled = false;
    }
  }
  function closeExamEditModal() {
    if (els.examEditModal) els.examEditModal.classList.add("hidden");
    editingExamCode = "";
    syncBodyModalLock();
  }
  function printSingleSub() {
    if (!activeResults || !activeModalSub) return;
    els.printSheetsContainer.innerHTML = buildStudentSheetHtml(activeResults.exam, activeModalSub);
    closeSubModal();
    window.print();
  }
  els.btnCloseModal.addEventListener("click", closeSubModal);
  if (els.btnCloseModalBottom) els.btnCloseModalBottom.addEventListener("click", closeSubModal);
  if (els.btnModalScrollTop) {
    els.btnModalScrollTop.addEventListener("click", () => {
      if (els.subModalBody) els.subModalBody.scrollTo({ top: 0, behavior: "smooth" });
    });
  }
  if (els.btnCloseResultsModal) els.btnCloseResultsModal.addEventListener("click", closeResultsModal);
  if (els.btnCloseResultsModalBottom) els.btnCloseResultsModalBottom.addEventListener("click", closeResultsModal);
  if (els.btnResultsScrollTop) {
    els.btnResultsScrollTop.addEventListener("click", () => {
      if (els.resultsModalBody) els.resultsModalBody.scrollTo({ top: 0, behavior: "smooth" });
    });
  }
  if (els.resultsPanel) {
    els.resultsPanel.addEventListener("click", (ev) => {
      if (ev.target === els.resultsPanel) closeResultsModal();
    });
  }
  if (els.btnCloseStatsModal) els.btnCloseStatsModal.addEventListener("click", closeStatsModal);
  if (els.btnCloseStatsModalBottom) els.btnCloseStatsModalBottom.addEventListener("click", closeStatsModal);
  if (els.btnStatsScrollTop) {
    els.btnStatsScrollTop.addEventListener("click", () => {
      if (els.statsModalBody) els.statsModalBody.scrollTo({ top: 0, behavior: "smooth" });
    });
  }
  if (els.statsModal) {
    els.statsModal.addEventListener("click", (ev) => {
      if (ev.target === els.statsModal) { closeStatsModal(); return; }
      const backBtn = ev.target.closest("[data-stats-back]");
      if (backBtn) { backToStatsOverview(); return; }
      const navBtn = ev.target.closest("[data-stat-nav]");
      if (navBtn) { openStatsQuestionDetail(navBtn.dataset.statNav, true); return; }
      const qEl = ev.target.closest("[data-stat-qid]");
      if (qEl) { openStatsQuestionDetail(qEl.dataset.statQid, false); return; }
    });
  }
  if (els.filterStatsClass) {
    els.filterStatsClass.addEventListener("change", renderStatsContent);
  }
  if (els.btnCloseTeacherEdit) els.btnCloseTeacherEdit.addEventListener("click", closeTeacherEditModal);
  if (els.btnCancelTeacherEdit) els.btnCancelTeacherEdit.addEventListener("click", closeTeacherEditModal);
  if (els.btnSaveTeacherEdit) els.btnSaveTeacherEdit.addEventListener("click", saveTeacherEdit);
  if (els.teacherEditModal) {
    els.teacherEditModal.addEventListener("click", (ev) => {
      if (ev.target === els.teacherEditModal) closeTeacherEditModal();
    });
  }
  els.subModal.addEventListener("click", (ev) => {
    if (ev.target === els.subModal) closeSubModal();
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      if (els.subModal && !els.subModal.classList.contains("hidden")) { closeSubModal(); return; }
      if (els.passModal && !els.passModal.classList.contains("hidden")) { closePassModal(); return; }
      if (els.teacherEditModal && !els.teacherEditModal.classList.contains("hidden")) { closeTeacherEditModal(); return; }
      if (els.examEditModal && !els.examEditModal.classList.contains("hidden")) { closeExamEditModal(); return; }
      const akM = document.getElementById("akEditModal");
      if (akM && !akM.classList.contains("hidden")) { closeAkEditModal(); return; }
      const asM = document.getElementById("assignExamModal");
      if (asM && !asM.classList.contains("hidden")) { closeAssignExamModal(); return; }
      if (els.statsModal && !els.statsModal.classList.contains("hidden")) {
        if (els.statsQuestionPane && !els.statsQuestionPane.classList.contains("hidden")) { backToStatsOverview(); return; }
        closeStatsModal(); return;
      }
      if (els.resultsPanel && !els.resultsPanel.classList.contains("hidden")) { closeResultsModal(); return; }
    }
  });

  els.btnPrintAll.addEventListener("click", () => {
    const list = getFilteredSortedSubmissions();
    if (!activeResults || !list.length) return;
    els.printSheetsContainer.innerHTML = list.map((s) => buildStudentSheetHtml(activeResults.exam, s)).join("");
    API.renderMathIn(els.printSheetsContainer, { sync: true });
    window.print();
  });

  els.btnPrintSingleSub.addEventListener("click", printSingleSub);

  function handleKeyEditEvent(ev) {
    if (!parsedExam) return;
    const p1 = ev.target.closest("[data-edit-p1]");
    if (p1) {
      parsedExam.answer_key.part1[p1.dataset.editP1] = p1.value;
      const cell = p1.closest("[data-key-cell]");
      if (cell) cell.classList.toggle("is-missing", !p1.value.trim());
      updateKeyStatusUI();
      return;
    }
    const p2 = ev.target.closest("[data-edit-p2]");
    if (p2) {
      if (!parsedExam.answer_key.part2[p2.dataset.editP2]) parsedExam.answer_key.part2[p2.dataset.editP2] = {};
      parsedExam.answer_key.part2[p2.dataset.editP2][p2.dataset.sub] = (p2.value === "true");
      const cell = p2.closest("[data-key-cell]");
      if (cell) cell.classList.remove("is-missing");
      updateKeyStatusUI();
      return;
    }
    const p3 = ev.target.closest("[data-edit-p3]");
    if (p3) {
      const val = p3.value.trim();
      parsedExam.answer_key.part3[p3.dataset.editP3] = val;
      const cell = p3.closest("[data-key-cell]");
      if (cell) cell.classList.toggle("is-missing", !val);
      updateKeyStatusUI();
    }
  }
  els.keyPreviewBox.addEventListener("change", handleKeyEditEvent);
  els.keyPreviewBox.addEventListener("input", (ev) => {
    if (ev.target.closest("[data-edit-p3]")) handleKeyEditEvent(ev);
  });

  if (els.btnToggleKeyBox) {
    els.btnToggleKeyBox.addEventListener("click", () => {
      const isCurrentlyHidden = els.keyPreviewBox && els.keyPreviewBox.classList.contains("hidden");
      setKeyBoxOpen(Boolean(isCurrentlyHidden));
    });
  }
  if (els.btnExpandKeyBox) {
    els.btnExpandKeyBox.addEventListener("click", () => {
      if (!els.keyPreviewBox) return;
      const exp = els.keyPreviewBox.classList.toggle("is-expanded");
      els.btnExpandKeyBox.textContent = exp ? "Thu nhỏ hộp" : "Mở rộng hộp";
    });
  }

  document.addEventListener("click", async (ev) => {
    const copyBtn = ev.target.closest("[data-copy]");
    if (copyBtn) {
      const txt = copyBtn.dataset.copy;
      try {
        await navigator.clipboard.writeText(txt);
        const old = copyBtn.textContent;
        copyBtn.textContent = "Đã copy!";
        setTimeout(() => { copyBtn.textContent = old; }, 1500);
      } catch (_) { prompt("Sao chép link:", txt); }
      return;
    }
    const durAddBtn = ev.target.closest("[data-dur-add]");
    if (durAddBtn) {
      const code = durAddBtn.dataset.durAdd;
      const delta = parseInt(durAddBtn.dataset.add, 10) || 5;
      const inp = els.examListBody.querySelector(`[data-dur-input="${code}"]`);
      const nextMin = Math.min(360, Math.max(1, (parseInt(inp && inp.value, 10) || 60) + delta));
      await withBtnBusy(durAddBtn, "...", async () => {
        try {
          await API.apiRequest(`/api/admin/exams/${encodeURIComponent(code)}`, {
            method: "PATCH",
            headers: authHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({ duration_min: nextMin }),
          });
          const item = cachedExams.find((x) => x.code === code);
          if (item) item.duration_min = nextMin;
          if (inp) inp.value = String(nextMin);
          invalidateExamCaches(code);
          setBanner(`Đã gia hạn thêm ${delta} phút cho đề ${code} (hiện ${nextMin} phút).`, "ok");
        } catch (err) { setBanner(err.message || "Không thể gia hạn thời gian.", "err"); }
      });
      return;
    }

    const durSaveBtn = ev.target.closest("[data-dur-save]");
    if (durSaveBtn) {
      const code = durSaveBtn.dataset.durSave;
      const inp = els.examListBody.querySelector(`[data-dur-input="${code}"]`);
      const nextMin = Math.min(360, Math.max(1, parseInt(inp && inp.value, 10) || 60));
      await withBtnBusy(durSaveBtn, "...", async () => {
        try {
          await API.apiRequest(`/api/admin/exams/${encodeURIComponent(code)}`, {
            method: "PATCH",
            headers: authHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({ duration_min: nextMin }),
          });
          const item = cachedExams.find((x) => x.code === code);
          if (item) item.duration_min = nextMin;
          if (inp) inp.value = String(nextMin);
          invalidateExamCaches(code);
          setBanner(`Đã cập nhật thời gian đề ${code} thành ${nextMin} phút.`, "ok");
        } catch (err) { setBanner(err.message || "Không thể cập nhật thời gian.", "err"); }
      });
      return;
    }

    const toggleBtn = ev.target.closest("[data-toggle-code]");
    if (toggleBtn) {
      const code = toggleBtn.dataset.toggleCode;
      const nextActive = toggleBtn.dataset.active !== "1";
      await withBtnBusy(toggleBtn, nextActive ? "Đang mở..." : "Đang khóa...", async () => {
        try {
          await API.apiRequest(`/api/admin/exams/${encodeURIComponent(code)}`, {
            method: "PATCH",
            headers: authHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({ is_active: nextActive }),
          });
          const item = cachedExams.find((x) => x.code === code);
          if (item) item.is_active = nextActive;
          invalidateExamCaches(code);
          renderExamList(cachedExams);
          setBanner(nextActive ? `Đã mở lại phòng thi ${code}.` : `Đã khóa phòng thi ${code} (chặn vào thi & nộp muộn).`, "ok");
        } catch (err) { setBanner(err.message || "Không thể đổi trạng thái phòng thi.", "err"); }
      });
      return;
    }

    const editAkBtn = ev.target.closest("[data-edit-ak-code]");
    if (editAkBtn) {
      await withBtnBusy(editAkBtn, "Đang mở...", () => openAkEditModal(editAkBtn.dataset.editAkCode));
      return;
    }

    const assignBtn = ev.target.closest("[data-assign-code]");
    if (assignBtn) {
      openAssignExamModal(assignBtn.dataset.assignCode);
      return;
    }

    const previewBtn = ev.target.closest("[data-preview-code]");
    if (previewBtn) {
      const code = previewBtn.dataset.previewCode;
      await withBtnBusy(previewBtn, "Đang tải...", async () => {
        try {
          const data = await fetchExamContent(code, false);
          const ex = (data && data.exam) || {};
          const qs = ex.questions || [];
          const sols = ex.solutions || {};
          const ak = ex.answer_key || {};
          activeModalSub = null;
          els.btnPrintSingleSub.classList.add("hidden");
          els.subModalTitle.textContent = `Đề & Lời giải — ${ex.title || code} (${ex.code || code})`;
          let html = `<div class="lb-modal-meta">${ex.subject ? `<span class="lb-subj-tag">${escapeHtml(ex.subject)}</span> · ` : ""}Thời gian: <b>${ex.duration_min} phút</b> · Tổng: <b>${qs.length} câu</b> · Lời giải: <b>${Object.keys(sols).length}/${qs.length} câu</b></div>`;
          for (let i = 0; i < qs.length; i++) {
            const q = qs[i];
            let keyTxt = "";
            if (q.part === 1) keyTxt = (ak.part1 && ak.part1[q.id]) || "—";
            else if (q.part === 2) {
              const m = (ak.part2 && ak.part2[q.id]) || {};
              keyTxt = ["a", "b", "c", "d"].map((k) => `${k}:${m[k] === true ? "Đ" : m[k] === false ? "S" : "—"}`).join(", ");
            } else keyTxt = (ak.part3 && ak.part3[q.id]) || "—";
            html += `<article class="lb-q-item">`;
            html += `<div class="lb-between lb-q-head"><span class="lb-q-num">Phần ${q.part} — Câu ${q.number}</span><span class="lb-badge lb-badge-ok">Đáp án: ${escapeHtml(String(keyTxt))}</span></div>`;
            html += `<div class="lb-q-stem">${q.stem_html}</div>`;
            if (q.part === 1 && q.options) {
              const corr = String((ak.part1 && ak.part1[q.id]) || "").trim().toUpperCase();
              html += `<div class="lb-opts-p1">`;
              ["A", "B", "C", "D"].forEach((letter) => {
                if (q.options[letter] !== undefined) {
                  const st = letter === corr ? " correct" : "";
                  html += `<div class="lb-opt-btn${st}" style="cursor:default;"><span class="lb-opt-tag">${letter}.</span><span>${q.options[letter]}</span></div>`;
                }
              });
              html += `</div>`;
            } else if (q.part === 2 && q.options) {
              const m = (ak.part2 && ak.part2[q.id]) || {};
              ["a", "b", "c", "d"].forEach((letter) => {
                if (q.options[letter] !== undefined) {
                  const val = m[letter];
                  const b = val === true
                    ? `<span class="lb-badge lb-badge-ok">Đúng</span>`
                    : val === false
                      ? `<span class="lb-badge lb-badge-err">Sai</span>`
                      : `<span class="lb-badge">—</span>`;
                  html += `<div class="lb-tf-row"><div><strong>${letter})</strong> ${q.options[letter]}</div><div>${b}</div></div>`;
                }
              });
            } else if (q.part === 3) {
              const corr3 = (ak.part3 && ak.part3[q.id]) || "—";
              html += `<div style="margin-top:6px;font-size:13.5px;">Đáp án trả lời ngắn: <strong style="color:var(--lb-ok);">${escapeHtml(String(corr3))}</strong></div>`;
            }
            if (sols[q.id]) {
              html += `<details open class="lb-sol-box"><summary class="lb-sol-summary">Lời giải chi tiết</summary><div class="lb-sol-body">${sols[q.id]}</div></details>`;
            }
            html += `</article>`;
          }
          els.subModalBody.innerHTML = html;
          els.subModal.classList.remove("hidden");
          syncBodyModalLock();
          if (els.subModalBody) els.subModalBody.scrollTop = 0;
          if (API && API.renderMathIn) API.renderMathIn(els.subModalBody);
          setBanner("", "info");
        } catch (err) { setBanner(err.message || "Không tải được đề & lời giải.", "err"); }
      });
      return;
    }

    const viewBtn = ev.target.closest("[data-view-res]");
    if (viewBtn) {
      await withBtnBusy(viewBtn, "Đang tải...", () => openExamResults(viewBtn.dataset.viewRes));
      return;
    }
    const statsBtn = ev.target.closest("[data-view-stats]");
    if (statsBtn) {
      await withBtnBusy(statsBtn, "Đang tải...", () => openExamStats(statsBtn.dataset.viewStats));
      return;
    }
    const insBtn = ev.target.closest("[data-inspect-sub]");
    if (insBtn) {
      await withBtnBusy(insBtn, "Đang mở...", () => inspectSubmission(insBtn.dataset.inspectSub));
      return;
    }
    const delSubBtn = ev.target.closest("[data-del-sub]");
    if (delSubBtn) {
      if (authRole !== "super") {
        setBanner("Chỉ Quản trị mới được phép xóa kết quả bài làm của học sinh.", "err");
        return;
      }
      const subId = delSubBtn.dataset.delSub;
      const stuName = delSubBtn.dataset.delSubName || subId;
      if (!confirm(`Xóa kết quả bài làm của học sinh "${stuName}"? Thao tác này không thể hoàn tác.`)) return;
      await withBtnBusy(delSubBtn, "...", async () => {
        try {
          await API.apiRequest(`/api/super/submissions/${encodeURIComponent(subId)}`, { method: "DELETE", headers: authHeaders() });
          setBanner(`Đã xóa bài làm của học sinh "${stuName}".`, "ok");
          if (activeResults && activeResults.exam) {
            invalidateExamCaches(activeResults.exam.code);
            await openExamResults(activeResults.exam.code, true);
          }
          loadExams();
        } catch (err) { setBanner(err.message, "err"); }
      });
      return;
    }

    const delBtn = ev.target.closest("[data-del-code]");
    if (delBtn) {
      const code = delBtn.dataset.delCode;
      const msg = authRole === "super"
        ? `Xóa đề ${code} và toàn bộ bài nộp của học sinh?`
        : `Xóa đề nháp ${code} (chưa có bài nộp)?`;
      if (!confirm(msg)) return;
      await withBtnBusy(delBtn, "Đang xóa...", async () => {
        try {
          await API.apiRequest(`/api/admin/exams/${encodeURIComponent(code)}`, { method: "DELETE", headers: authHeaders() });
          invalidateExamCaches(code);
          cachedExams = cachedExams.filter((x) => x.code !== code);
          renderExamList(cachedExams);
          setBanner(`Đã xóa đề ${code}.`, "ok");
        } catch (err) { setBanner(err.message, "err"); }
      });
    }
  });

  if (els.filterExamOwner) els.filterExamOwner.addEventListener("change", () => renderExamList(cachedExams));
  if (els.filterExamSubject) els.filterExamSubject.addEventListener("change", () => renderExamList(cachedExams));
  if (els.filterExamGrade) els.filterExamGrade.addEventListener("change", () => renderExamList(cachedExams));
  if (els.filterExamSearch) els.filterExamSearch.addEventListener("input", () => renderExamList(cachedExams));
  if (els.filterResultClass) els.filterResultClass.addEventListener("change", renderFilteredSubmissionsAndStats);
  if (els.sortResultBy) els.sortResultBy.addEventListener("change", renderFilteredSubmissionsAndStats);

  els.examListBody.addEventListener("change", async (ev) => {
    const subjSel = ev.target.closest("[data-subj-code]");
    if (subjSel) {
      const code = subjSel.dataset.subjCode;
      const newSubj = subjSel.value;
      try {
        await API.apiRequest(`/api/admin/exams/${encodeURIComponent(code)}`, {
          method: "PATCH",
          headers: authHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ subject: newSubj }),
        });
        const hit = cachedExams.find((x) => x.code === code);
        if (hit) hit.subject = newSubj;
        setBanner(newSubj ? `Đã gắn môn "${newSubj}" cho đề ${code}.` : `Đã bỏ chọn môn cho đề ${code}.`, "ok");
      } catch (err) { setBanner(err.message, "err"); }
      return;
    }
    const sel = ev.target.closest("[data-mode-code]");
    if (!sel) return;
    try {
      await API.apiRequest(`/api/admin/exams/${encodeURIComponent(sel.dataset.modeCode)}`, {
        method: "PATCH",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ result_mode: sel.value }),
      });
      setBanner(`Đã cập nhật chế độ xem kết quả cho đề ${sel.dataset.modeCode}.`, "ok");
    } catch (err) { setBanner(err.message, "err"); }
  });


  function fmtKB(bytes) {
    const b = Number(bytes || 0);
    if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} MB`;
    return `${(b / 1024).toFixed(1)} KB`;
  }

  async function loadSuperPanel() {
    if (authRole !== "super") return;
    setBanner("Đang tải dữ liệu Quản trị tối cao...", "info");
    try {
      const [rStats, rTeachers, rSubjects] = await Promise.all([
        API.apiRequest("/api/super/stats", { method: "GET", headers: authHeaders() }),
        API.apiRequest("/api/super/teachers", { method: "GET", headers: authHeaders() }),
        API.apiRequest("/api/super/subjects", { method: "GET", headers: authHeaders() }),
      ]);
      const st = await rStats.json();
      const tc = await rTeachers.json();
      const sb = await rSubjects.json();
      allSubjects = sb.subjects || [];
      syncSubjectControls();
      renderSubjectChips(allSubjects);
      setBanner("", "info");

      const pct = ((st.total_bytes / st.quota_bytes) * 100).toFixed(3);
      els.superStatsGrid.innerHTML =
        `<div class="lb-stat-box"><div style="font-size:12px;color:var(--lb-muted);">GIÁO VIÊN</div><div style="font-size:22px;font-weight:800;color:var(--lb-primary);">${st.teacher_count}</div></div>` +
        `<div class="lb-stat-box"><div style="font-size:12px;color:var(--lb-muted);">TỔNG SỐ ĐỀ</div><div style="font-size:22px;font-weight:800;">${st.exam_count}</div></div>` +
        `<div class="lb-stat-box"><div style="font-size:12px;color:var(--lb-muted);">TỔNG BÀI NỘP</div><div style="font-size:22px;font-weight:800;">${st.submission_count}</div></div>` +
        `<div class="lb-stat-box"><div style="font-size:12px;color:var(--lb-muted);">DUNG LƯỢNG D1</div><div style="font-size:18px;font-weight:800;color:var(--lb-accent);">${fmtKB(st.total_bytes)} / 5 GB (${pct}%)</div></div>`;

      const list = tc.teachers || [];
      cachedTeachers = list;
      if (!list.length) {
        els.teacherListBody.innerHTML = `<tr><td colspan="7" style="color:var(--lb-muted);">Chưa có tài khoản giáo viên nào. Hãy tạo tài khoản ở khung trên.</td></tr>`;
      } else {
        els.teacherListBody.innerHTML = list.map((t) => {
          const lastLoginTxt = t.last_login_at
            ? `<span style="font-size:12px;white-space:nowrap;">${escapeHtml(formatDateTimeVN(t.last_login_at))}</span>`
            : `<span style="font-size:12px;color:var(--lb-muted);font-style:italic;">Chưa đăng nhập</span>`;
          const subLine = [t.phone, t.note].filter(Boolean).map((x) => escapeHtml(x)).join(" · ");
          return `<tr>` +
            `<td><code>${escapeHtml(t.username)}</code></td>` +
            `<td><strong>${escapeHtml(t.full_name)}</strong>${subLine ? `<div style="font-size:11.5px;color:var(--lb-muted);">${subLine}</div>` : ""}</td>` +
            `<td>${escapeHtml(t.subject || "—")}</td>` +
            `<td>${t.exam_count || 0}</td>` +
            `<td>${t.is_active ? '<span class="lb-badge lb-badge-ok">Đang mở</span>' : '<span class="lb-badge lb-badge-err">Đã khóa</span>'}</td>` +
            `<td>${lastLoginTxt}</td>` +
            `<td><div class="lb-row">` +
            `<button type="button" class="lb-btn lb-btn-primary lb-btn-sm" data-t-edit="${escapeHtml(t.username)}" title="Đổi tên đăng nhập, mật khẩu, họ tên, môn, liên hệ...">Đổi thông tin</button>` +
            `<button type="button" class="lb-btn lb-btn-sm" data-t-toggle="${escapeHtml(t.username)}" data-active="${t.is_active ? '1' : '0'}">${t.is_active ? "Khóa" : "Mở"}</button>` +
            `<button type="button" class="lb-btn lb-btn-danger-solid lb-btn-sm" data-t-del="${escapeHtml(t.username)}" title="Cảnh báo: Xóa tài khoản giáo viên này">XÓA</button>` +
            `</div></td></tr>`;
        }).join("");
      }

      const heavy = st.heavy_exams || [];
      if (!heavy.length) {
        els.heavyExamsBody.innerHTML = `<tr><td colspan="6" style="color:var(--lb-muted);">Chưa có đề nào trong hệ thống.</td></tr>`;
      } else {
        els.heavyExamsBody.innerHTML = heavy.map((h) => `<tr>` +
          `<td><code>${escapeHtml(h.code)}</code></td>` +
          `<td><strong>${escapeHtml(h.title)}</strong>${h.subject ? ` <span class="lb-subj-tag">${escapeHtml(h.subject)}</span>` : ""}</td>` +
          `<td><code>${escapeHtml(h.owner_id || "admin")}</code></td>` +
          `<td>${fmtKB(h.exam_bytes)}</td>` +
          `<td>${h.sub_count} bài (${fmtKB(h.sub_bytes)})</td>` +
          `<td><div class="lb-row">` +
          `<button type="button" class="lb-btn lb-btn-sm" data-clear-subs="${escapeHtml(h.code)}">Dọn bài nộp</button>` +
          `<button type="button" class="lb-btn lb-btn-danger lb-btn-sm" data-del-code="${escapeHtml(h.code)}">Xóa đề</button>` +
          `</div></td></tr>`).join("");
      }
    } catch (err) {
      setBanner(err.message, "err");
    }
  }

  function refreshSubjectOrderNumbers() {
    if (!els.subjectChipList) return;
    const chips = els.subjectChipList.querySelectorAll(".lb-subject-chip");
    for (let i = 0; i < chips.length; i++) {
      const ord = chips[i].querySelector(".lb-subject-ord");
      if (ord) ord.textContent = `${i + 1}.`;
    }
  }

  function renderSubjectChips(list) {
    if (els.subjectCountBadge) els.subjectCountBadge.textContent = `${list.length} môn`;
    if (!els.subjectChipList) return;
    if (!list.length) {
      els.subjectChipList.innerHTML = `<span style="font-size:13px;color:var(--lb-muted);">Chưa có môn học nào. Hãy nhập tên môn ở ô trên để thêm.</span>`;
      return;
    }
    els.subjectChipList.innerHTML = list.map((s, idx) =>
      `<span class="lb-subject-chip" data-s-slug="${escapeHtml(s.slug)}">` +
        `<span class="lb-subject-grip" title="Giữ và kéo để đổi thứ tự" aria-hidden="true"><i class="fas fa-grip-vertical"></i></span>` +
        `<small class="lb-subject-ord">${idx + 1}.</small>` +
        `<span class="lb-subject-name">${escapeHtml(s.name)}</span>` +
        (s.exam_count ? `<small class="lb-subject-cnt">${s.exam_count}</small>` : "") +
        `<button type="button" class="lb-subject-edit" data-s-edit="${escapeHtml(s.slug)}" data-s-name="${escapeHtml(s.name)}" title="Đổi tên môn ${escapeHtml(s.name)}" aria-label="Đổi tên môn ${escapeHtml(s.name)}"><i class="fas fa-pen"></i></button>` +
        `<button type="button" class="lb-subject-del" data-s-del="${escapeHtml(s.slug)}" data-s-name="${escapeHtml(s.name)}" title="Xóa môn ${escapeHtml(s.name)}" aria-label="Xóa môn ${escapeHtml(s.name)}">&times;</button>` +
      `</span>`
    ).join("");
  }

  let _savingSubjectOrder = false;
  async function saveSubjectOrderFromDom(initialSlugs) {
    if (!els.subjectChipList || _savingSubjectOrder) return;
    const newSlugs = Array.from(els.subjectChipList.querySelectorAll(".lb-subject-chip"))
      .map((el) => el.dataset.sSlug)
      .filter(Boolean);
    if (!newSlugs.length) return;
    const unchanged = newSlugs.length === initialSlugs.length && newSlugs.every((s, i) => s === initialSlugs[i]);
    if (unchanged) return;

    // Cập nhật ngay trên bộ nhớ & các ô chọn để giao diện mượt tức thì
    const bySlug = new Map(allSubjects.map((s) => [s.slug, s]));
    const reordered = [];
    newSlugs.forEach((sl, i) => {
      const item = bySlug.get(sl);
      if (item) reordered.push(Object.assign({}, item, { sort_order: i + 1 }));
    });
    if (reordered.length === allSubjects.length) {
      allSubjects = reordered;
      syncSubjectControls();
    }

    _savingSubjectOrder = true;
    try {
      await API.apiRequest("/api/super/subjects/reorder", {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ slugs: newSlugs }),
      });
      setBanner("Đã lưu thứ tự môn học mới.", "ok");
    } catch (err) {
      setBanner(err.message || "Không thể lưu thứ tự môn học.", "err");
      loadSuperPanel();
    } finally {
      _savingSubjectOrder = false;
    }
  }

  // Kéo thả sắp xếp chip môn học (chuột PC giữ kéo bất kỳ đâu trên chip; điện thoại kéo nút ⋮⋮ hoặc giữ nhẹ 220ms)
  function initSubjectChipDrag() {
    const container = els.subjectChipList;
    if (!container || container.dataset.dragReady === "1") return;
    container.dataset.dragReady = "1";

    let dragState = null;

    function placeGhost(x, y) {
      if (!dragState || !dragState.ghost) return;
      const gx = Math.round(x - dragState.offsetX);
      const gy = Math.round(y - dragState.offsetY);
      dragState.ghost.style.transform = `translate3d(${gx}px, ${gy}px, 0)`;
    }

    function reorderUnderPointer(clientX, clientY) {
      if (!dragState || !dragState.chip) return;
      const dragging = dragState.chip;
      const chips = Array.from(container.querySelectorAll(".lb-subject-chip"));
      if (chips.length < 2) return;

      let target = null;
      let insertAfter = false;

      // 1. Ưu tiên chip đang nằm trực tiếp dưới con trỏ
      for (let i = 0; i < chips.length; i++) {
        const el = chips[i];
        if (el === dragging) continue;
        const r = el.getBoundingClientRect();
        if (clientX >= r.left - 4 && clientX <= r.right + 4 && clientY >= r.top - 4 && clientY <= r.bottom + 4) {
          target = el;
          insertAfter = clientX > (r.left + r.width / 2);
          break;
        }
      }

      // 2. Nếu trỏ ra khoảng trống đầu/cuối cùng hàng ngang
      if (!target) {
        let bestDist = Infinity;
        for (let i = 0; i < chips.length; i++) {
          const el = chips[i];
          if (el === dragging) continue;
          const r = el.getBoundingClientRect();
          if (clientY >= r.top - 8 && clientY <= r.bottom + 8) {
            const cx = r.left + r.width / 2;
            const d = Math.abs(clientX - cx);
            if (d < bestDist) {
              bestDist = d;
              target = el;
              insertAfter = clientX > cx;
            }
          }
        }
      }

      if (!target) return;
      const refNode = insertAfter ? target.nextSibling : target;
      if (refNode !== dragging && target !== dragging) {
        if (refNode) container.insertBefore(dragging, refNode);
        else container.appendChild(dragging);
        refreshSubjectOrderNumbers();
      }
    }

    function beginDrag(ev) {
      if (!dragState || dragState.active) return;
      const chip = dragState.chip;
      const rect = chip.getBoundingClientRect();
      dragState.active = true;
      dragState.offsetX = ev.clientX - rect.left;
      dragState.offsetY = ev.clientY - rect.top;

      const ghost = chip.cloneNode(true);
      ghost.classList.add("lb-subject-ghost");
      ghost.style.width = `${Math.ceil(rect.width)}px`;
      document.body.appendChild(ghost);
      dragState.ghost = ghost;

      chip.classList.add("is-dragging");
      container.classList.add("is-sorting");
      placeGhost(ev.clientX, ev.clientY);
    }

    function onMove(ev) {
      if (!dragState || ev.pointerId !== dragState.pointerId) return;
      const dx = ev.clientX - dragState.startX;
      const dy = ev.clientY - dragState.startY;
      const dist = Math.hypot(dx, dy);

      if (!dragState.active) {
        if (dragState.isTouchHold) {
          if (dist > 8) {
            cleanup(false);
          }
          return;
        }
        if (dist < 4) return;
        beginDrag(ev);
      }

      if (ev.cancelable) ev.preventDefault();
      placeGhost(ev.clientX, ev.clientY);
      reorderUnderPointer(ev.clientX, ev.clientY);
    }

    function cleanup(shouldSave) {
      if (!dragState) return;
      const st = dragState;
      dragState = null;
      if (st.holdTimer) clearTimeout(st.holdTimer);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onCancel);
      if (st.ghost && st.ghost.parentNode) st.ghost.parentNode.removeChild(st.ghost);
      if (st.chip) st.chip.classList.remove("is-dragging");
      container.classList.remove("is-sorting");
      refreshSubjectOrderNumbers();
      if (shouldSave && st.active) {
        saveSubjectOrderFromDom(st.initialSlugs);
      }
    }

    function onEnd(ev) {
      if (!dragState || ev.pointerId !== dragState.pointerId) return;
      cleanup(true);
    }

    function onCancel(ev) {
      if (!dragState || ev.pointerId !== dragState.pointerId) return;
      cleanup(false);
    }

    container.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0 && ev.pointerType === "mouse") return;
      if (ev.target.closest("button")) return;
      const chip = ev.target.closest(".lb-subject-chip");
      if (!chip || !container.contains(chip)) return;

      const isGrip = Boolean(ev.target.closest(".lb-subject-grip"));
      const isMouse = ev.pointerType === "mouse";
      if (!isMouse && !isGrip && ev.pointerType !== "touch" && ev.pointerType !== "pen") return;

      const initialSlugs = Array.from(container.querySelectorAll(".lb-subject-chip"))
        .map((el) => el.dataset.sSlug)
        .filter(Boolean);
      if (initialSlugs.length < 2) return;

      if (isMouse || isGrip) {
        if (ev.cancelable) ev.preventDefault();
      }

      dragState = {
        pointerId: ev.pointerId,
        chip,
        ghost: null,
        active: false,
        startX: ev.clientX,
        startY: ev.clientY,
        offsetX: 0,
        offsetY: 0,
        initialSlugs,
        isTouchHold: !isMouse && !isGrip,
        holdTimer: null,
      };

      if (dragState.isTouchHold) {
        const snapEv = { clientX: ev.clientX, clientY: ev.clientY };
        dragState.holdTimer = setTimeout(() => {
          if (dragState && !dragState.active) {
            beginDrag(snapEv);
          }
        }, 220);
      }

      window.addEventListener("pointermove", onMove, { passive: false });
      window.addEventListener("pointerup", onEnd);
      window.addEventListener("pointercancel", onCancel);
    });
  }

  async function createSubject() {
    if (!els.sNewName) return;
    const name = els.sNewName.value.trim();
    if (!name) {
      setBanner("Vui lòng nhập tên môn học cần thêm.", "warn");
      els.sNewName.focus();
      return;
    }
    try {
      await API.apiRequest("/api/super/subjects", {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ name }),
      });
      els.sNewName.value = "";
      setBanner(`Đã thêm môn học "${name}".`, "ok");
      loadSuperPanel();
    } catch (err) {
      setBanner(err.message, "err");
    }
  }

  async function createTeacher() {
    const username = els.tNewUser.value.trim();
    const full_name = els.tNewName.value.trim();
    const subject = els.tNewSubj.value.trim();
    const password = els.tNewPass.value.trim();
    if (!username || !full_name || !password) {
      setBanner("Vui lòng điền Tên đăng nhập, Họ tên và Mật khẩu giáo viên.", "warn");
      return;
    }
    try {
      await API.apiRequest("/api/super/teachers", {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ username, full_name, subject, password }),
      });
      els.tNewUser.value = "";
      els.tNewName.value = "";
      els.tNewSubj.value = "";
      els.tNewPass.value = "";
      setBanner(`Đã tạo tài khoản giáo viên "${username}".`, "ok");
      loadSuperPanel();
    } catch (err) {
      setBanner(err.message, "err");
    }
  }

  async function downloadBackup() {
    setBanner("Đang tạo bản sao lưu JSON toàn hệ thống...", "info");
    try {
      const resp = await API.apiRequest("/api/super/backup.json", { method: "GET", headers: authHeaders(), timeoutMs: 60000 });
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `lambai_backup_${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setBanner("Đã tải xong bản sao lưu JSON.", "ok");
    } catch (err) {
      setBanner(err.message, "err");
    }
  }

  els.loginModeSuper.addEventListener("click", () => setLoginMode("super"));
  els.loginModeTeacher.addEventListener("click", () => setLoginMode("teacher"));
  els.inputUser.addEventListener("keydown", (e) => { if (e.key === "Enter") { if (els.inputPass.value.trim()) doLogin(); else els.inputPass.focus(); } });
  els.inputPass.addEventListener("keydown", (e) => { if (e.key === "Enter") doLogin(); });
  els.tabBtnSuper.addEventListener("click", () => switchTab("super"));
  els.btnSuperRefresh.addEventListener("click", loadSuperPanel);
  els.btnSuperBackup.addEventListener("click", downloadBackup);
  if (els.btnCreateSubject) els.btnCreateSubject.addEventListener("click", createSubject);
  initSubjectChipDrag();
  if (els.sNewName) els.sNewName.addEventListener("keydown", (e) => { if (e.key === "Enter") createSubject(); });
  els.btnCreateTeacher.addEventListener("click", createTeacher);

  document.addEventListener("click", async (ev) => {
    const editExBtn = ev.target.closest("[data-edit-exam]");
    if (editExBtn) {
      const code = editExBtn.dataset.editExam;
      const ex = cachedExams.find((x) => x.code === code);
      if (!ex || !els.examEditModal) return;
      editingExamCode = code;
      syncSubjectControls();
      els.editExamTitle.value = ex.title || "";
      if (ex.subject && !Array.from(els.editExamSubject.options).some((o) => o.value === ex.subject)) {
        const opt = document.createElement("option");
        opt.value = ex.subject;
        opt.textContent = ex.subject;
        els.editExamSubject.appendChild(opt);
      }
      els.editExamSubject.value = ex.subject || "";
      els.editExamGrade.value = ex.grade || "";
      els.editExamMaxAttempts.checked = Number(ex.max_attempts) === 1;
      els.editExamShuffleQ.checked = Boolean(ex.shuffle_questions);
      els.editExamOpenAt.value = isoToLocalInput(ex.open_at);
      els.editExamCloseAt.value = isoToLocalInput(ex.close_at);
      if (els.editExamMsg) els.editExamMsg.classList.add("hidden");
      const curEssayEl = document.getElementById("editExamEssayKeyCurrent");
      const editEssayInp = document.getElementById("editExamEssayKeyFile");
      if (editEssayInp) editEssayInp.value = "";
      if (curEssayEl) {
        if (ex.essay_key && ex.essay_key.filename) {
          const previewHref = API.edgeUrl(`/api/exams/${encodeURIComponent(ex.code)}/essay-key?token=${encodeURIComponent(authToken)}`);
          const kb = Math.max(1, Math.round((ex.essay_key.size_bytes || 0) / 1024));
          curEssayEl.innerHTML = `<div class="lb-row"><span>Hiện có: <strong>${escapeHtml(ex.essay_key.filename)}</strong> (${kb} KB)</span>` +
            `<a class="lb-btn lb-btn-sm" href="${escapeHtml(previewHref)}" target="_blank" rel="noopener">Mở xem</a>` +
            `<button type="button" class="lb-btn lb-btn-danger lb-btn-sm" id="btnDelEditEssayKey">Xóa file</button></div>`;
          const delBtn = document.getElementById("btnDelEditEssayKey");
          if (delBtn) {
            delBtn.addEventListener("click", async () => {
              if (!confirm("Xóa file Đáp án Tự luận của đề này?")) return;
              delBtn.disabled = true;
              try {
                await API.apiRequest(`/api/admin/exams/${encodeURIComponent(ex.code)}/essay-key`, {
                  method: "DELETE",
                  headers: authHeaders(),
                });
                ex.essay_key = null;
                curEssayEl.textContent = "Đã xóa file Đáp án Tự luận.";
                await loadExams();
              } catch (e) {
                alert(e.message || "Không xóa được file.");
                delBtn.disabled = false;
              }
            });
          }
        } else {
          curEssayEl.textContent = "Chưa đính kèm file Đáp án Tự luận (chọn file bên dưới rồi bấm Lưu thay đổi).";
        }
      }
      els.examEditModal.classList.remove("hidden");
      syncBodyModalLock();
      els.editExamTitle.focus();
      return;
    }
    const sEdit = ev.target.closest("[data-s-edit]");
    if (sEdit) {
      const slug = sEdit.dataset.sEdit;
      const oldName = sEdit.dataset.sName || "";
      const nextName = prompt(`Nhập tên mới cho môn "${oldName}" (các đề đang gắn môn này sẽ tự cập nhật theo):`, oldName);
      if (!nextName || !nextName.trim() || nextName.trim() === oldName) return;
      try {
        await API.apiRequest(`/api/super/subjects/${encodeURIComponent(slug)}`, {
          method: "PATCH",
          headers: authHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ name: nextName.trim() }),
        });
        setBanner(`Đã đổi tên môn "${oldName}" thành "${nextName.trim()}" và đồng bộ các đề liên quan.`, "ok");
        loadSuperPanel();
      } catch (err) { setBanner(err.message, "err"); }
      return;
    }
    const sDel = ev.target.closest("[data-s-del]");
    if (sDel) {
      const slug = sDel.dataset.sDel;
      const sName = sDel.dataset.sName || slug;
      if (!confirm(`Xóa môn "${sName}" khỏi danh sách? (Các đề cũ đã tạo vẫn giữ nguyên tên môn)`)) return;
      try {
        await API.apiRequest(`/api/super/subjects/${encodeURIComponent(slug)}`, { method: "DELETE", headers: authHeaders() });
        setBanner(`Đã xóa môn "${sName}".`, "ok");
        loadSuperPanel();
      } catch (err) { setBanner(err.message, "err"); }
      return;
    }
    const tEdit = ev.target.closest("[data-t-edit]");
    if (tEdit) {
      openTeacherEditModal(tEdit.dataset.tEdit);
      return;
    }
    const tTog = ev.target.closest("[data-t-toggle]");
    if (tTog) {
      const u = tTog.dataset.tToggle;
      const isAct = tTog.dataset.active === "1";
      try {
        await API.apiRequest(`/api/super/teachers/${encodeURIComponent(u)}`, {
          method: "PATCH",
          headers: authHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ is_active: !isAct }),
        });
        loadSuperPanel();
      } catch (err) { setBanner(err.message, "err"); }
      return;
    }
    const tRes = ev.target.closest("[data-t-reset]");
    if (tRes) {
      const u = tRes.dataset.tReset;
      const np = prompt(`Nhập mật khẩu mới cho giáo viên "${u}" (tối thiểu 4 ký tự):`);
      if (!np || np.trim().length < 4) return;
      try {
        await API.apiRequest(`/api/super/teachers/${encodeURIComponent(u)}`, {
          method: "PATCH",
          headers: authHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ password: np.trim() }),
        });
        setBanner(`Đã đổi mật khẩu cho giáo viên "${u}".`, "ok");
      } catch (err) { setBanner(err.message, "err"); }
      return;
    }
    const tDel = ev.target.closest("[data-t-del]");
    if (tDel) {
      const u = tDel.dataset.tDel;
      if (!confirm(`Xóa tài khoản giáo viên "${u}"? (Các đề đã tạo vẫn được giữ lại để Quản trị tối cao xử lý)`)) return;
      try {
        await API.apiRequest(`/api/super/teachers/${encodeURIComponent(u)}`, { method: "DELETE", headers: authHeaders() });
        loadSuperPanel();
      } catch (err) { setBanner(err.message, "err"); }
      return;
    }
    const cBtn = ev.target.closest("[data-clean]");
    if (cBtn) {
      const action = cBtn.dataset.clean;
      const days = parseInt(els.cleanDays.value, 10) || 90;
      if (!confirm(`Xác nhận thực hiện dọn dẹp (${cBtn.textContent.trim()} — mốc ${days} ngày)? Dữ liệu đã xóa không thể khôi phục.`)) return;
      try {
        const resp = await API.apiRequest("/api/super/cleanup", {
          method: "POST",
          headers: authHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ action, days }),
        });
        const r = await resp.json();
        setBanner(r.message, "ok");
        loadSuperPanel();
      } catch (err) { setBanner(err.message, "err"); }
      return;
    }
    const csBtn = ev.target.closest("[data-clear-subs]");
    if (csBtn) {
      const code = csBtn.dataset.clearSubs;
      if (!confirm(`Xóa toàn bộ bài nộp của đề "${code}" (vẫn giữ nguyên đề gốc)?`)) return;
      try {
        const resp = await API.apiRequest("/api/super/cleanup", {
          method: "POST",
          headers: authHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ action: "clear_exam_submissions", exam_code: code }),
        });
        const r = await resp.json();
        setBanner(r.message, "ok");
        loadSuperPanel();
      } catch (err) { setBanner(err.message, "err"); }
    }
  });

  // Teacher self-change password modal
  if (els.btnChangePass && els.passModal) {
    els.btnChangePass.addEventListener("click", () => {
      els.pwOld.value = "";
      els.pwNew.value = "";
      els.pwConfirm.value = "";
      els.pwMsg.classList.add("hidden");
      els.passModal.classList.remove("hidden");
      syncBodyModalLock();
      els.pwOld.focus();
    });
    els.btnClosePassModal.addEventListener("click", closePassModal);
    els.btnCancelPassModal.addEventListener("click", closePassModal);
    els.passModal.addEventListener("click", (ev) => { if (ev.target === els.passModal) closePassModal(); });
    const submitPwChange = async () => {
      const oldP = els.pwOld.value.trim();
      const newP = els.pwNew.value.trim();
      const cfmP = els.pwConfirm.value.trim();
      const showPwErr = (m) => { els.pwMsg.className = "lb-banner lb-banner-err"; els.pwMsg.textContent = m; };
      if (!oldP) { showPwErr("Vui lòng nhập mật khẩu hiện tại."); els.pwOld.focus(); return; }
      if (newP.length < 4) { showPwErr("Mật khẩu mới tối thiểu 4 ký tự."); els.pwNew.focus(); return; }
      if (newP !== cfmP) { showPwErr("Mật khẩu xác nhận không khớp."); els.pwConfirm.focus(); return; }
      els.btnSavePassModal.disabled = true;
      try {
        await API.apiRequest("/api/admin/change-password", {
          method: "POST",
          headers: authHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({ old_password: oldP, new_password: newP }),
        });
        closePassModal();
        setBanner("Đã đổi mật khẩu tài khoản thành công.", "ok");
      } catch (err) {
        showPwErr(err.message || "Không thể đổi mật khẩu.");
      } finally {
        els.btnSavePassModal.disabled = false;
      }
    };
    els.btnSavePassModal.addEventListener("click", submitPwChange);
    els.pwConfirm.addEventListener("keydown", (e) => { if (e.key === "Enter") submitPwChange(); });
  }

  // Quick edit exam settings modal
  if (els.examEditModal) {
    els.btnCloseExamEdit.addEventListener("click", closeExamEditModal);
    els.btnCancelExamEdit.addEventListener("click", closeExamEditModal);
    els.examEditModal.addEventListener("click", (ev) => { if (ev.target === els.examEditModal) closeExamEditModal(); });
    els.btnClearExamSchedule.addEventListener("click", () => {
      els.editExamOpenAt.value = "";
      els.editExamCloseAt.value = "";
    });
    els.btnSaveExamEdit.addEventListener("click", async () => {
      if (!editingExamCode) return;
      const title = els.editExamTitle.value.trim();
      const showExErr = (m) => { els.editExamMsg.className = "lb-banner lb-banner-err"; els.editExamMsg.textContent = m; };
      if (!title) { showExErr("Tên đề thi không được để trống."); els.editExamTitle.focus(); return; }
      const openIso = localInputToIso(els.editExamOpenAt.value);
      const closeIso = localInputToIso(els.editExamCloseAt.value);
      if (openIso && closeIso && Date.parse(closeIso) <= Date.parse(openIso)) {
        showExErr("Giờ đóng đề phải sau giờ mở đề.");
        return;
      }
      els.btnSaveExamEdit.disabled = true;
      try {
        await API.apiRequest(`/api/admin/exams/${encodeURIComponent(editingExamCode)}`, {
          method: "PATCH",
          headers: authHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            title,
            subject: els.editExamSubject.value.trim(),
            grade: els.editExamGrade.value.trim(),
            max_attempts: els.editExamMaxAttempts.checked ? 1 : 0,
            shuffle_questions: els.editExamShuffleQ.checked,
            open_at: openIso,
            close_at: closeIso,
          }),
        });
        const savedCode = editingExamCode;
        const editEssayInp = document.getElementById("editExamEssayKeyFile");
        if (editEssayInp && editEssayInp.files && editEssayInp.files[0]) {
          const fd = new FormData();
          fd.append("file", editEssayInp.files[0]);
          await API.apiRequest(`/api/admin/exams/${encodeURIComponent(savedCode)}/essay-key`, {
            method: "POST",
            headers: authHeaders(),
            body: fd,
          });
          editEssayInp.value = "";
        }
        closeExamEditModal();
        setBanner(`Đã lưu cập nhật cho đề ${savedCode}.`, "ok");
        await loadExams();
      } catch (err) {
        showExErr(err.message || "Không thể lưu thay đổi.");
      } finally {
        els.btnSaveExamEdit.disabled = false;
      }
    });
  }

  if (authToken) {
    applyRoleUI();
    els.viewLogin.classList.add("hidden");
    els.viewDashboard.classList.remove("hidden");
    scheduleBalancedBars(true);
    loadSubjects();
  } else {
    setLoginMode("teacher");
  }

  window.addEventListener("storage", (ev) => {
    if (ev.key === TOKEN_KEY && !ev.newValue && authToken) {
      authToken = ""; authRole = ""; authUser = "";
      els.viewDashboard.classList.add("hidden");
      els.viewLogin.classList.remove("hidden");
      setBanner("Phiên đăng nhập đã được đăng xuất ở tab khác.", "info");
    }
  });
  window.addEventListener("resize", () => scheduleBalancedBars(false), { passive: true });
  window.addEventListener("orientationchange", () => setTimeout(() => scheduleBalancedBars(true), 120), { passive: true });
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => scheduleBalancedBars(true));
  }

  let akEditState = null;

  function closeAkEditModal() {
    const m = document.getElementById("akEditModal");
    if (m) m.classList.add("hidden");
    akEditState = null;
    syncBodyModalLock();
  }

  function renderAkEditGrid() {
    const box = document.getElementById("akEditContainer");
    if (!box || !akEditState) return;
    const qs = akEditState.questions || [];
    const key = akEditState.answer_key || { part1: {}, part2: {}, part3: {} };
    const p1 = qs.filter((q) => q.part === 1);
    const p2 = qs.filter((q) => q.part === 2);
    const p3 = qs.filter((q) => q.part === 3);
    let html = "";
    if (p1.length) {
      html += `<div class="lb-key-sec-title">Phần I — Trắc nghiệm nhiều lựa chọn (${p1.length} câu)</div><div class="lb-key-grid-p1">`;
      html += p1.map((q) => {
        const val = String((key.part1 && key.part1[q.id]) || "").trim();
        const miss = !val ? " is-missing" : "";
        return `<div class="lb-key-cell${miss}" data-ak-cell="${q.id}">` +
          `<span class="lb-key-q">C${q.number}</span>` +
          `<select class="lb-key-sel" data-ak-p1="${q.id}" aria-label="Đáp án Phần 1 Câu ${q.number}">` +
          ["", "A", "B", "C", "D"].map((o) => `<option value="${o}"${o === val ? " selected" : ""}>${o || "—"}</option>`).join("") +
          `</select></div>`;
      }).join("") + `</div>`;
    }
    if (p2.length) {
      html += `<div class="lb-key-sec-title">Phần II — Trắc nghiệm Đúng / Sai (${p2.length} câu)</div><div class="lb-key-grid-p2">`;
      html += p2.map((q) => {
        const m = (key.part2 && key.part2[q.id]) || {};
        const subs = ["a", "b", "c", "d"].filter((k) => q.options && q.options[k] !== undefined);
        const miss = !(subs.length > 0 && subs.every((k) => typeof m[k] === "boolean")) ? " is-missing" : "";
        const itemsHtml = subs.map((k) => {
          const isT = Boolean(m[k]);
          return `<label class="lb-key-sub"><span>${k})</span><select class="lb-key-sel-sm" data-ak-p2="${q.id}" data-sub="${k}"><option value="true"${isT ? " selected" : ""}>Đ</option><option value="false"${!isT ? " selected" : ""}>S</option></select></label>`;
        }).join("");
        return `<div class="lb-key-cell lb-key-cell-p2${miss}" data-ak-cell="${q.id}">` +
          `<span class="lb-key-q">C${q.number}</span><div class="lb-key-sub-row">${itemsHtml}</div></div>`;
      }).join("") + `</div>`;
    }
    if (p3.length) {
      html += `<div class="lb-key-sec-title">Phần III — Trả lời ngắn (${p3.length} câu)</div><div class="lb-key-grid-p3">`;
      html += p3.map((q) => {
        const raw = String((key.part3 && key.part3[q.id]) || "").trim();
        const miss = !raw ? " is-missing" : "";
        return `<div class="lb-key-cell lb-key-cell-p3${miss}" data-ak-cell="${q.id}">` +
          `<span class="lb-key-q">C${q.number}</span>` +
          `<input class="lb-key-inp" type="text" data-ak-p3="${q.id}" value="${escapeHtml(raw)}" placeholder="Đáp số"></div>`;
      }).join("") + `</div>`;
    }
    box.innerHTML = html || `<div style="font-size:13px;color:var(--lb-muted);">Đề này chưa có câu hỏi nào.</div>`;
  }

  async function openAkEditModal(code) {
    try {
      const resp = await API.apiRequest(`/api/admin/exams/${encodeURIComponent(code)}/results?view=ak`, {
        method: "GET",
        headers: authHeaders(),
      });
      const data = await resp.json();
      const ex = data.exam || {};
      const subsCount = Number(data.submission_count != null ? data.submission_count : (data.submissions || []).length);
      const ak = ex.answer_key || {};
      akEditState = {
        code: ex.code || code,
        title: ex.title || code,
        questions: ex.questions || [],
        subsCount,
        answer_key: {
          part1: Object.assign({}, ak.part1 || {}),
          part2: JSON.parse(JSON.stringify(ak.part2 || {})),
          part3: Object.assign({}, ak.part3 || {}),
        },
      };
      // Ensure part2 defaults to boolean for every existing option so saving is consistent
      akEditState.questions.filter((q) => q.part === 2).forEach((q) => {
        if (!akEditState.answer_key.part2[q.id]) akEditState.answer_key.part2[q.id] = {};
        ["a", "b", "c", "d"].filter((k) => q.options && q.options[k] !== undefined).forEach((k) => {
          if (typeof akEditState.answer_key.part2[q.id][k] !== "boolean") {
            akEditState.answer_key.part2[q.id][k] = false;
          }
        });
      });
      const titleEl = document.getElementById("akEditTitle");
      const metaEl = document.getElementById("akEditMeta");
      const banEl = document.getElementById("akEditBanner");
      if (titleEl) titleEl.innerHTML = `<i class="fas fa-check-double"></i> Sửa đáp án — ${escapeHtml(akEditState.title)} (${escapeHtml(akEditState.code)})`;
      if (metaEl) metaEl.innerHTML = `Tổng: <b>${akEditState.questions.length} câu</b> · Bài đã nộp: <b>${subsCount} bài</b> — Khi lưu, hệ thống tự động cập nhật đáp án${subsCount > 0 ? " và <b>chấm lại toàn bộ " + subsCount + " bài đã nộp</b>" : ""}.`;
      if (banEl) { banEl.classList.add("hidden"); banEl.textContent = ""; }
      renderAkEditGrid();
      const modal = document.getElementById("akEditModal");
      if (modal) modal.classList.remove("hidden");
      syncBodyModalLock();
      setBanner("", "info");
    } catch (err) {
      setBanner(err.message || "Không tải được đáp án đề thi.", "err");
    }
  }

  async function saveAkEditModal() {
    if (!akEditState) return;
    const btn = document.getElementById("btnSaveAkEdit");
    const banEl = document.getElementById("akEditBanner");
    if (btn) btn.disabled = true;
    try {
      const resp = await API.apiRequest(`/api/admin/exams/${encodeURIComponent(akEditState.code)}`, {
        method: "PATCH",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ answer_key: akEditState.answer_key }),
      });
      const data = await resp.json();
      const regraded = Number(data.regraded_count || 0);
      const savedCode = akEditState.code;
      invalidateExamCaches(savedCode);
      closeAkEditModal();
      setBanner(
        regraded > 0
          ? `Đã lưu đáp án mới cho mã đề ${savedCode} và tự động chấm lại ${regraded} bài nộp.`
          : `Đã lưu đáp án mới cho mã đề ${savedCode}.`,
        "ok"
      );
      if (activeResults && activeResults.exam && activeResults.exam.code === savedCode) {
        openExamResults(savedCode, true);
      }
      loadExams();
    } catch (err) {
      if (banEl) {
        banEl.textContent = err.message || "Không lưu được đáp án.";
        banEl.className = "lb-banner lb-banner-err";
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  (function bindAkEditModalEvents() {
    const btnClose = document.getElementById("btnCloseAkEdit");
    const btnCancel = document.getElementById("btnCancelAkEdit");
    const btnSave = document.getElementById("btnSaveAkEdit");
    const box = document.getElementById("akEditContainer");
    const modal = document.getElementById("akEditModal");
    if (btnClose) btnClose.addEventListener("click", closeAkEditModal);
    if (btnCancel) btnCancel.addEventListener("click", closeAkEditModal);
    if (btnSave) btnSave.addEventListener("click", saveAkEditModal);
    if (modal) {
      modal.addEventListener("click", (e) => { if (e.target === modal) closeAkEditModal(); });
    }
    if (box) {
      box.addEventListener("change", (e) => {
        if (!akEditState) return;
        const p1 = e.target.closest("[data-ak-p1]");
        if (p1) {
          const qid = p1.dataset.akP1;
          akEditState.answer_key.part1[qid] = p1.value;
          const cell = p1.closest("[data-ak-cell]");
          if (cell) cell.classList.toggle("is-missing", !p1.value);
          return;
        }
        const p2 = e.target.closest("[data-ak-p2]");
        if (p2) {
          const qid = p2.dataset.akP2;
          const sub = p2.dataset.sub;
          if (!akEditState.answer_key.part2[qid]) akEditState.answer_key.part2[qid] = {};
          akEditState.answer_key.part2[qid][sub] = p2.value === "true";
          const cell = p2.closest("[data-ak-cell]");
          if (cell) cell.classList.remove("is-missing");
        }
      });
      box.addEventListener("input", (e) => {
        if (!akEditState) return;
        const p3 = e.target.closest("[data-ak-p3]");
        if (p3) {
          const qid = p3.dataset.akP3;
          akEditState.answer_key.part3[qid] = p3.value.trim();
          const cell = p3.closest("[data-ak-cell]");
          if (cell) cell.classList.toggle("is-missing", !p3.value.trim());
        }
      });
    }
  })();


  // ==========================================================
  // PHÂN QUYỀN ĐỀ THI CHO GIÁO VIÊN (CHỈ QUẢN TRỊ TỐI CAO)
  // ==========================================================
  let assignExamState = null;

  function renderAssignTeacherList() {
    if (!assignExamState) return;
    const listEl = document.getElementById("assignTeacherList");
    const ownerSel = document.getElementById("assignOwnerSelect");
    const searchEl = document.getElementById("assignTeacherSearch");
    if (!listEl) return;
    const curOwner = (ownerSel ? ownerSel.value : assignExamState.owner_id || "admin").trim().toLowerCase();
    const q = (searchEl ? searchEl.value : "").trim().toLowerCase();
    const teachers = (assignExamState.teachers || []).filter((t) => {
      const u = String(t.username || "").trim().toLowerCase();
      if (!u || u === curOwner) return false;
      if (!q) return true;
      return `${u} ${t.full_name || ""} ${t.subject || ""}`.toLowerCase().includes(q);
    });
    if (!teachers.length) {
      listEl.innerHTML = `<div class="lb-help">Không có giáo viên nào khác để chia sẻ. Hãy tạo tài khoản giáo viên ở tab Quản trị tối cao.</div>`;
      return;
    }
    listEl.innerHTML = teachers.map((t) => {
      const u = String(t.username || "").trim().toLowerCase();
      const checked = assignExamState.sharedSet.has(u) ? " checked" : "";
      const inactive = t.is_active === 0 || t.is_active === false ? " (đang khóa)" : "";
      return `<label class="lb-assign-item">` +
        `<input type="checkbox" data-assign-teacher="${escapeHtml(u)}"${checked}>` +
        `<span><strong>${escapeHtml(t.full_name || u)}</strong> (<code>${escapeHtml(u)}</code>)${escapeHtml(inactive)}</span>` +
        (t.subject ? `<span class="lb-assign-meta">${escapeHtml(t.subject)}</span>` : "") +
        `</label>`;
    }).join("");
  }

  async function openAssignExamModal(code) {
    if (authRole !== "super") return;
    const modal = document.getElementById("assignExamModal");
    const codeEl = document.getElementById("assignExamCode");
    const nameEl = document.getElementById("assignExamName");
    const ownerSel = document.getElementById("assignOwnerSelect");
    const searchEl = document.getElementById("assignTeacherSearch");
    const listEl = document.getElementById("assignTeacherList");
    const msgEl = document.getElementById("assignExamMsg");
    if (!modal || !ownerSel) return;

    const ex = (cachedExams || []).find((e) => e.code === code);
    if (!ex) return;

    if (msgEl) { msgEl.className = "lb-banner hidden"; msgEl.textContent = ""; }
    if (codeEl) codeEl.textContent = ex.code;
    if (nameEl) nameEl.textContent = ex.title || "";
    if (searchEl) searchEl.value = "";
    ownerSel.innerHTML = `<option value="admin">Đang tải danh sách giáo viên...</option>`;
    if (listEl) listEl.innerHTML = `<div class="lb-help">Đang tải danh sách giáo viên...</div>`;

    // Show modal immediately so click always responds instantly
    modal.classList.remove("hidden");
    const mBody = modal.querySelector(".lb-modal-body");
    if (mBody) mBody.scrollTop = 0;
    syncBodyModalLock();

    let teachers = [];
    try {
      const resp = await API.apiRequest("/api/super/teachers", { method: "GET", headers: authHeaders() });
      const data = await resp.json();
      teachers = data.teachers || [];
    } catch (err) {
      if (msgEl) {
        msgEl.className = "lb-banner lb-banner-err";
        msgEl.textContent = "Không tải được danh sách giáo viên: " + (err.message || err);
      }
      if (listEl) listEl.innerHTML = `<div class="lb-help">Không thể tải danh sách giáo viên.</div>`;
      return;
    }

    const curOwner = String(ex.owner_id || "admin").trim().toLowerCase();
    const sharedSet = new Set((ex.shared_with || []).map((u) => String(u).trim().toLowerCase()).filter((u) => u && u !== curOwner && u !== "admin"));
    assignExamState = { code: ex.code, title: ex.title || "", owner_id: curOwner, sharedSet, teachers };

    ownerSel.innerHTML =
      `<option value="admin"${curOwner === "admin" ? " selected" : ""}>admin — Quản trị tối cao</option>` +
      teachers.map((t) => {
        const u = String(t.username || "").trim().toLowerCase();
        const label = `${t.full_name || u} (${u})${t.subject ? " — " + t.subject : ""}`;
        return `<option value="${escapeHtml(u)}"${curOwner === u ? " selected" : ""}>${escapeHtml(label)}</option>`;
      }).join("");

    renderAssignTeacherList();
  }

  function closeAssignExamModal() {
    const modal = document.getElementById("assignExamModal");
    if (modal) modal.classList.add("hidden");
    syncBodyModalLock();
    assignExamState = null;
  }

  async function saveAssignExamModal() {
    if (!assignExamState || authRole !== "super") return;
    const ownerSel = document.getElementById("assignOwnerSelect");
    const msgEl = document.getElementById("assignExamMsg");
    const btn = document.getElementById("btnSaveAssignExam");
    const newOwner = (ownerSel ? ownerSel.value : "admin").trim().toLowerCase() || "admin";
    const sharedWith = Array.from(assignExamState.sharedSet).filter((u) => u && u !== newOwner && u !== "admin");
    if (btn) { btn.disabled = true; btn.textContent = "Đang lưu..."; }
    try {
      await API.apiRequest(`/api/admin/exams/${encodeURIComponent(assignExamState.code)}`, {
        method: "PATCH",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({ owner_id: newOwner, shared_with: sharedWith }),
      });
      const sharedTxt = sharedWith.length ? ` · Chia sẻ thêm cho ${sharedWith.length} giáo viên` : "";
      setBanner(`Đã cập nhật phân quyền đề ${assignExamState.code}: chủ sở hữu ${newOwner}${sharedTxt}.`, "ok");
      closeAssignExamModal();
      await loadExams();
    } catch (err) {
      if (msgEl) { msgEl.className = "lb-banner lb-banner-err"; msgEl.textContent = err.message || "Lỗi lưu phân quyền."; }
    } finally {
      if (btn) { btn.disabled = false; btn.innerHTML = `<i class="fas fa-user-shield"></i> Lưu phân quyền`; }
    }
  }

  (function bindAssignExamModal() {
    const modal = document.getElementById("assignExamModal");
    const btnClose = document.getElementById("btnCloseAssignExam");
    const btnCancel = document.getElementById("btnCancelAssignExam");
    const btnSave = document.getElementById("btnSaveAssignExam");
    const ownerSel = document.getElementById("assignOwnerSelect");
    const searchEl = document.getElementById("assignTeacherSearch");
    const listEl = document.getElementById("assignTeacherList");
    const btnAll = document.getElementById("btnAssignSelectAll");
    const btnClear = document.getElementById("btnAssignClearAll");
    if (btnClose) btnClose.addEventListener("click", closeAssignExamModal);
    if (btnCancel) btnCancel.addEventListener("click", closeAssignExamModal);
    if (btnSave) btnSave.addEventListener("click", saveAssignExamModal);
    if (modal) modal.addEventListener("click", (e) => { if (e.target === modal) closeAssignExamModal(); });
    if (ownerSel) {
      ownerSel.addEventListener("change", () => {
        if (!assignExamState) return;
        assignExamState.owner_id = ownerSel.value;
        assignExamState.sharedSet.delete(ownerSel.value);
        renderAssignTeacherList();
      });
    }
    if (searchEl) searchEl.addEventListener("input", renderAssignTeacherList);
    if (listEl) {
      listEl.addEventListener("change", (e) => {
        if (!assignExamState) return;
        const cb = e.target.closest("[data-assign-teacher]");
        if (!cb) return;
        const u = cb.dataset.assignTeacher;
        if (cb.checked) assignExamState.sharedSet.add(u);
        else assignExamState.sharedSet.delete(u);
      });
    }
    if (btnAll) {
      btnAll.addEventListener("click", () => {
        if (!assignExamState) return;
        const curOwner = (ownerSel ? ownerSel.value : assignExamState.owner_id || "admin").trim().toLowerCase();
        for (const t of (assignExamState.teachers || [])) {
          const u = String(t.username || "").trim().toLowerCase();
          if (u && u !== curOwner && u !== "admin") assignExamState.sharedSet.add(u);
        }
        renderAssignTeacherList();
      });
    }
    if (btnClear) {
      btnClear.addEventListener("click", () => {
        if (!assignExamState) return;
        assignExamState.sharedSet.clear();
        renderAssignTeacherList();
      });
    }
  })();


  (function bindEssayKeyInput() {
    const inp = document.getElementById("essayKeyFileInput");
    const clr = document.getElementById("btnClearEssayKey");
    if (!inp || !clr) return;
    inp.addEventListener("change", () => {
      clr.classList.toggle("hidden", !(inp.files && inp.files[0]));
    });
    clr.addEventListener("click", () => {
      inp.value = "";
      clr.classList.add("hidden");
    });
  })();

})();
