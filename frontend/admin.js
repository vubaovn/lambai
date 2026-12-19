(function () {
  "use strict";

  const API = window.LambaiAPI;
  API.initVersionPill("LÀM BÀI VB", "v1.0-b1-d3");

  const TOKEN_KEY = "lambai_admin_token_v1";
  let authToken = sessionStorage.getItem(TOKEN_KEY) || "";
  let parsedExam = null;
  let activeResults = null;
  let activeModalSub = null;

  const els = {
    banner: document.getElementById("adminBanner"),
    viewLogin: document.getElementById("viewLogin"),
    viewDashboard: document.getElementById("viewDashboard"),
    inputPin: document.getElementById("inputPin"),
    btnLogin: document.getElementById("btnLogin"),
    btnLogout: document.getElementById("btnLogout"),
    storageBadge: document.getElementById("storageBadge"),
    tabBtnUpload: document.getElementById("tabBtnUpload"),
    tabBtnManage: document.getElementById("tabBtnManage"),
    tabUpload: document.getElementById("tabUpload"),
    tabManage: document.getElementById("tabManage"),
    inputDocx: document.getElementById("inputDocx"),
    btnParseDocx: document.getElementById("btnParseDocx"),
    parsedBox: document.getElementById("parsedBox"),
    parsedSummary: document.getElementById("parsedSummary"),
    cfgTitle: document.getElementById("cfgTitle"),
    cfgCode: document.getElementById("cfgCode"),
    cfgDuration: document.getElementById("cfgDuration"),
    cfgResultMode: document.getElementById("cfgResultMode"),
    cfgP1: document.getElementById("cfgP1"),
    cfgP2: document.getElementById("cfgP2"),
    cfgP3: document.getElementById("cfgP3"),
    keyPreviewBox: document.getElementById("keyPreviewBox"),
    btnPublishExam: document.getElementById("btnPublishExam"),
    publishedLinkBox: document.getElementById("publishedLinkBox"),
    btnRefreshExams: document.getElementById("btnRefreshExams"),
    examListBody: document.getElementById("examListBody"),
    resultsPanel: document.getElementById("resultsPanel"),
    resExamTitle: document.getElementById("resExamTitle"),
    btnExportXlsx: document.getElementById("btnExportXlsx"),
    btnPrintAll: document.getElementById("btnPrintAll"),
    submissionsBody: document.getElementById("submissionsBody"),
    qStatsBody: document.getElementById("qStatsBody"),
    printSheetsContainer: document.getElementById("printSheetsContainer"),
    subModal: document.getElementById("subModal"),
    subModalTitle: document.getElementById("subModalTitle"),
    subModalBody: document.getElementById("subModalBody"),
    btnPrintSingleSub: document.getElementById("btnPrintSingleSub"),
    btnCloseModal: document.getElementById("btnCloseModal"),
  };

  function setBanner(msg, type) {
    if (!msg) {
      els.banner.classList.add("hidden");
      return;
    }
    els.banner.className = `lb-banner lb-banner-${type || "info"} no-print`;
    els.banner.textContent = msg;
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

  function switchTab(name) {
    const isUp = name === "upload";
    els.tabUpload.classList.toggle("hidden", !isUp);
    els.tabManage.classList.toggle("hidden", isUp);
    els.tabBtnUpload.classList.toggle("lb-btn-primary", isUp);
    els.tabBtnManage.classList.toggle("lb-btn-primary", !isUp);
    if (!isUp) loadExams();
  }

  async function doLogin() {
    const pin = els.inputPin.value.trim();
    if (!pin) return;
    setBanner("Đang đăng nhập...", "info");
    try {
      const resp = await API.apiRequest("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin }),
      }, (s) => setBanner(s, "info"));
      const data = await resp.json();
      authToken = data.token;
      sessionStorage.setItem(TOKEN_KEY, authToken);
      updateStorageBadge(data.storage);
      setBanner("", "info");
      els.viewLogin.classList.add("hidden");
      els.viewDashboard.classList.remove("hidden");
    } catch (err) {
      setBanner(err.message, "err");
    }
  }

  function updateStorageBadge(mode) {
    if (mode === "cloudflare_d1") {
      els.storageBadge.className = "lb-badge lb-badge-ok";
      els.storageBadge.textContent = "Lưu trữ: Cloudflare D1";
    } else {
      els.storageBadge.className = "lb-badge lb-badge-warn";
      els.storageBadge.textContent = "Lưu trữ: SQLite tạm (nên nối Cloudflare D1)";
    }
  }

  async function parseDocx() {
    const f = els.inputDocx.files && els.inputDocx.files[0];
    if (!f) {
      setBanner("Vui lòng chọn tệp đề .docx trước.", "warn");
      return;
    }
    setBanner("Đang phân tích đề .docx chuẩn TRONDE...", "info");
    els.btnParseDocx.disabled = true;
    const fd = new FormData();
    fd.append("file", f);
    try {
      const resp = await API.parserRequest("/api/admin/exams/parse-docx", {
        method: "POST",
        headers: authHeaders(),
        body: fd,
        timeoutMs: 60000,
      }, (s) => setBanner(s, "info"));
      parsedExam = await resp.json();
      setBanner("", "info");
      renderParsedPreview();
    } catch (err) {
      setBanner(err.message, "err");
    } finally {
      els.btnParseDocx.disabled = false;
    }
  }

  function renderParsedPreview() {
    els.parsedBox.classList.remove("hidden");
    els.publishedLinkBox.classList.add("hidden");
    const c = parsedExam.counts;
    const sc = parsedExam.scoring;
    els.parsedSummary.textContent = `Đã đọc thành công ${c.total} câu (Phần I: ${c.part1}, Phần II: ${c.part2}, Phần III: ${c.part3}) · ${parsedExam.stats.omml_count} công thức OMML · ${parsedExam.stats.media_count} hình/WMF · Tổng điểm: ${sc.max_score}.`;
    els.cfgTitle.value = parsedExam.title || "";
    els.cfgP1.value = sc.p1_per_q;
    els.cfgP2.value = sc.p2_per_q;
    els.cfgP3.value = sc.p3_per_q;

    let html = `<table class="lb-table"><thead><tr><th>Phần</th><th>Câu</th><th>Đáp án nhận diện</th></tr></thead><tbody>`;
    const key = parsedExam.answer_key;
    for (const q of parsedExam.questions) {
      let ctrl = "";
      if (q.part === 1) {
        const val = key.part1[q.id] || "";
        ctrl = `<select class="lb-select" style="max-width:90px;" data-edit-p1="${q.id}">` +
          ["", "A", "B", "C", "D"].map((o) => `<option value="${o}"${o === val ? " selected" : ""}>${o || "—"}</option>`).join("") +
          `</select>`;
      } else if (q.part === 2) {
        const m = key.part2[q.id] || {};
        ctrl = `<div class="lb-row">` + ["a", "b", "c", "d"].filter((k) => q.options[k] !== undefined).map((k) => {
          const isT = Boolean(m[k]);
          return `<label style="font-size:13px;font-weight:600;">${k}) <select class="lb-select" style="width:62px;display:inline-block;" data-edit-p2="${q.id}" data-sub="${k}"><option value="true"${isT ? " selected" : ""}>Đ</option><option value="false"${!isT ? " selected" : ""}>S</option></select></label>`;
        }).join("") + `</div>`;
      } else {
        const val = escapeHtml(key.part3[q.id] || "");
        ctrl = `<input class="lb-input" style="max-width:160px;" data-edit-p3="${q.id}" value="${val}">`;
      }
      html += `<tr><td>Phần ${q.part}</td><td>Câu ${q.number}</td><td>${ctrl}</td></tr>`;
    }
    html += `</tbody></table>`;
    els.keyPreviewBox.innerHTML = html;
  }

  async function publishExam() {
    if (!parsedExam) return;
    const n1 = parsedExam.counts.part1;
    const n2 = parsedExam.counts.part2;
    const n3 = parsedExam.counts.part3;
    const p1 = parseFloat(els.cfgP1.value) || 0.25;
    const p2 = parseFloat(els.cfgP2.value) || 1.0;
    const p3 = parseFloat(els.cfgP3.value) || 0.5;
    const scoring = {
      p1_per_q: p1,
      p2_per_q: p2,
      p2_scale: [0.0, 0.1, 0.25, 0.5, 1.0],
      p3_per_q: p3,
      max_score: Math.round((n1 * p1 + n2 * p2 + n3 * p3) * 100) / 100,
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
      setBanner("", "info");
      els.publishedLinkBox.classList.remove("hidden");
      els.publishedLinkBox.innerHTML = `Đã tạo đề thành công! Link gửi học sinh: <a href="${escapeHtml(saved.student_url)}" target="_blank" rel="noopener"><strong>${escapeHtml(saved.student_url)}</strong></a> ` +
        `<button type="button" class="lb-btn lb-btn-sm" data-copy="${escapeHtml(saved.student_url)}" style="margin-left:8px;">Sao chép link</button>`;
    } catch (err) {
      setBanner(err.message, "err");
    } finally {
      els.btnPublishExam.disabled = false;
    }
  }

  async function loadExams() {
    setBanner("Đang tải danh sách đề...", "info");
    try {
      const resp = await API.apiRequest("/api/admin/exams", {
        method: "GET",
        headers: authHeaders(),
      }, (s) => setBanner(s, "info"));
      const data = await resp.json();
      updateStorageBadge(data.storage);
      setBanner("", "info");
      renderExamList(data.exams || []);
    } catch (err) {
      setBanner(err.message, "err");
    }
  }

  function renderExamList(exams) {
    if (!exams.length) {
      els.examListBody.innerHTML = `<tr><td colspan="5" style="color:var(--lb-muted);">Chưa có đề nào. Hãy chuyển sang tab 1 để tải đề .docx lên.</td></tr>`;
      return;
    }
    els.examListBody.innerHTML = exams.map((ex) => {
      const link = `https://lambai.chamthi.io.vn/?de=${encodeURIComponent(ex.code)}`;
      return `<tr>` +
        `<td><code>${escapeHtml(ex.code)}</code></td>` +
        `<td><strong>${escapeHtml(ex.title)}</strong></td>` +
        `<td><span class="lb-badge lb-badge-ok">${ex.submission_count} bài</span></td>` +
        `<td><select class="lb-select" style="min-width:170px;" data-mode-code="${escapeHtml(ex.code)}">` +
        `<option value="immediate"${ex.result_mode === "immediate" ? " selected" : ""}>Xem ngay + Đáp án</option>` +
        `<option value="score_only"${ex.result_mode === "score_only" ? " selected" : ""}>Chỉ báo điểm</option>` +
        `<option value="locked"${ex.result_mode === "locked" ? " selected" : ""}>Khóa kết quả</option>` +
        `</select></td>` +
        `<td class="lb-row">` +
        `<button type="button" class="lb-btn lb-btn-primary lb-btn-sm" data-view-res="${escapeHtml(ex.code)}">Xem KQ</button>` +
        `<button type="button" class="lb-btn lb-btn-sm" data-copy="${escapeHtml(link)}">Copy link</button>` +
        `<button type="button" class="lb-btn lb-btn-danger lb-btn-sm" data-del-code="${escapeHtml(ex.code)}">Xóa</button>` +
        `</td></tr>`;
    }).join("");
  }

  async function openExamResults(code) {
    setBanner("Đang tải bảng điểm & thống kê...", "info");
    try {
      const resp = await API.apiRequest(`/api/admin/exams/${encodeURIComponent(code)}/results`, {
        method: "GET",
        headers: authHeaders(),
      }, (s) => setBanner(s, "info"));
      activeResults = await resp.json();
      setBanner("", "info");
      renderResultsPanel();
    } catch (err) {
      setBanner(err.message, "err");
    }
  }

  function renderResultsPanel() {
    const { exam, submissions, question_stats } = activeResults;
    els.resultsPanel.classList.remove("hidden");
    els.resExamTitle.textContent = `Kết quả: ${exam.title} (${submissions.length} bài nộp)`;

    if (!submissions.length) {
      els.submissionsBody.innerHTML = `<tr><td colspan="8" style="color:var(--lb-muted);">Chưa có học sinh nào nộp bài.</td></tr>`;
    } else {
      els.submissionsBody.innerHTML = submissions.map((s, idx) => `<tr>` +
        `<td>${idx + 1}</td>` +
        `<td><strong>${escapeHtml(s.student_name)}</strong></td>` +
        `<td>${escapeHtml(s.student_class)}</td>` +
        `<td>${escapeHtml(s.student_sbd)}</td>` +
        `<td><strong>${s.score_total}</strong> / ${exam.scoring.max_score}</td>` +
        `<td>${s.score_p1} / ${s.score_p2} / ${s.score_p3}</td>` +
        `<td style="font-size:12px;">${escapeHtml(s.submitted_at.replace("T", " ").replace("Z", ""))}</td>` +
        `<td><button type="button" class="lb-btn lb-btn-sm" data-inspect-sub="${escapeHtml(s.id)}">Xem đúng/sai</button></td>` +
        `</tr>`).join("");
    }

    els.qStatsBody.innerHTML = (question_stats || []).map((st) => {
      const cls = st.accuracy_pct >= 70 ? "lb-badge-ok" : st.accuracy_pct >= 40 ? "lb-badge-warn" : "lb-badge-err";
      return `<tr>` +
        `<td><strong>Phần ${st.part} — Câu ${st.number}</strong></td>` +
        `<td>${st.correct_count}</td>` +
        `<td>${st.wrong_count}</td>` +
        `<td><span class="lb-badge ${cls}">${st.accuracy_pct}%</span></td>` +
        `</tr>`;
    }).join("");
  }

  function buildStudentSheetHtml(exam, sub) {
    const det = sub.grading.details || {};
    let html = `<div class="lb-print-page" style="padding:12px 0;">`;
    html += `<h3 style="margin:0 0 6px;">PHIẾU KẾT QUẢ BÀI LÀM — ${escapeHtml(exam.title)}</h3>`;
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

  function inspectSubmission(subId) {
    if (!activeResults) return;
    const sub = activeResults.submissions.find((s) => s.id === subId);
    if (!sub) return;
    activeModalSub = sub;
    els.subModalTitle.textContent = `Bài làm: ${sub.student_name} (${sub.score_total}/${activeResults.exam.scoring.max_score}đ)`;
    els.subModalBody.innerHTML = buildStudentSheetHtml(activeResults.exam, sub);
    els.subModal.classList.remove("hidden");
  }

  async function downloadExcel() {
    if (!activeResults) return;
    const code = activeResults.exam.code;
    setBanner("Đang tải bảng điểm Excel (.csv)...", "info");
    try {
      const resp = await API.apiRequest(`/api/admin/exams/${encodeURIComponent(code)}/export.csv`, {
        method: "GET",
        headers: authHeaders(),
        timeoutMs: 60000,
      }, (s) => setBanner(s, "info"));
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `ket_qua_${code}.csv`;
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
    sessionStorage.removeItem(TOKEN_KEY);
    els.viewDashboard.classList.add("hidden");
    els.viewLogin.classList.remove("hidden");
  });
  els.tabBtnUpload.addEventListener("click", () => switchTab("upload"));
  els.tabBtnManage.addEventListener("click", () => switchTab("manage"));
  els.btnParseDocx.addEventListener("click", parseDocx);
  els.btnPublishExam.addEventListener("click", publishExam);
  els.btnRefreshExams.addEventListener("click", loadExams);
  els.btnExportXlsx.addEventListener("click", downloadExcel);
  els.btnCloseModal.addEventListener("click", () => els.subModal.classList.add("hidden"));

  els.btnPrintAll.addEventListener("click", () => {
    if (!activeResults || !activeResults.submissions.length) return;
    els.printSheetsContainer.innerHTML = activeResults.submissions.map((s) => buildStudentSheetHtml(activeResults.exam, s)).join("");
    window.print();
  });

  els.btnPrintSingleSub.addEventListener("click", () => {
    if (!activeResults || !activeModalSub) return;
    els.printSheetsContainer.innerHTML = buildStudentSheetHtml(activeResults.exam, activeModalSub);
    els.subModal.classList.add("hidden");
    window.print();
  });

  els.keyPreviewBox.addEventListener("change", (ev) => {
    if (!parsedExam) return;
    const p1 = ev.target.closest("[data-edit-p1]");
    if (p1) { parsedExam.answer_key.part1[p1.dataset.editP1] = p1.value; return; }
    const p2 = ev.target.closest("[data-edit-p2]");
    if (p2) {
      if (!parsedExam.answer_key.part2[p2.dataset.editP2]) parsedExam.answer_key.part2[p2.dataset.editP2] = {};
      parsedExam.answer_key.part2[p2.dataset.editP2][p2.dataset.sub] = (p2.value === "true");
      return;
    }
    const p3 = ev.target.closest("[data-edit-p3]");
    if (p3) { parsedExam.answer_key.part3[p3.dataset.editP3] = p3.value.trim(); }
  });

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
    const viewBtn = ev.target.closest("[data-view-res]");
    if (viewBtn) { openExamResults(viewBtn.dataset.viewRes); return; }
    const insBtn = ev.target.closest("[data-inspect-sub]");
    if (insBtn) { inspectSubmission(insBtn.dataset.inspectSub); return; }
    const delBtn = ev.target.closest("[data-del-code]");
    if (delBtn) {
      const code = delBtn.dataset.delCode;
      if (!confirm(`Xóa đề ${code} và toàn bộ bài nộp của học sinh?`)) return;
      try {
        await API.apiRequest(`/api/admin/exams/${encodeURIComponent(code)}`, { method: "DELETE", headers: authHeaders() });
        loadExams();
      } catch (err) { setBanner(err.message, "err"); }
    }
  });

  els.examListBody.addEventListener("change", async (ev) => {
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

  if (authToken) {
    els.viewLogin.classList.add("hidden");
    els.viewDashboard.classList.remove("hidden");
  }
})();
