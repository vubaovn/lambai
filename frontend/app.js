(function () {
  "use strict";

  const API = window.LambaiAPI;
  API.initVersionPill("LÀM BÀI", "v1.0-b1-d78");
  API.initEcoNav();

  const els = {
    banner: document.getElementById("statusBanner"),
    viewHome: document.getElementById("viewHome"),
    viewIntro: document.getElementById("viewIntro"),
    viewExam: document.getElementById("viewExam"),
    viewResult: document.getElementById("viewResult"),
    inputExamCode: document.getElementById("inputExamCode"),
    btnGoExam: document.getElementById("btnGoExam"),
    introTitle: document.getElementById("introTitle"),
    introMeta: document.getElementById("introMeta"),
    stuName: document.getElementById("stuName"),
    stuClass: document.getElementById("stuClass"),
    stuSbd: document.getElementById("stuSbd"),
    btnStartExam: document.getElementById("btnStartExam"),
    examTitleHeader: document.getElementById("examTitleHeader"),
    examStudentLabel: document.getElementById("examStudentLabel"),
    questionsContainer: document.getElementById("questionsContainer"),
    timerDisplay: document.getElementById("timerDisplay"),
    mobileTimerDisplay: document.getElementById("mobileTimerDisplay"),
    progressCount: document.getElementById("progressCount"),
    mobileProgressCount: document.getElementById("mobileProgressCount"),
    examSheetAside: document.getElementById("examSheetAside"),
    btnMobileJumpSheet: document.getElementById("btnMobileJumpSheet"),
    btnMobileSubmitExam: document.getElementById("btnMobileSubmitExam"),
    mobileBubbleDrawer: document.getElementById("mobileBubbleDrawer"),
    bubbleGrid: document.getElementById("bubbleGrid"),
    btnSubmitExam: document.getElementById("btnSubmitExam"),
    btnCopyLookup: document.getElementById("btnCopyLookup"),
    btnPrintResult: document.getElementById("btnPrintResult"),
    btnExitResultTop: document.getElementById("btnExitResultTop"),
    btnExitResultBottom: document.getElementById("btnExitResultBottom"),
    btnScrollResultTop: document.getElementById("btnScrollResultTop"),
    resultSummary: document.getElementById("resultSummary"),
    resultDetails: document.getElementById("resultDetails"),
  };

  let currentExam = null;
  let answers = { part1: {}, part2: {}, part3: {} };
  let startTs = 0;
  let endTs = 0;
  let isExamInProgress = false;
  let timerId = null;
  let remainingSec = 0;
  let lastLookupUrl = "";
  let bubbleMapDesktop = new Map();
  let bubbleMapMobile = new Map();
  let answeredSet = new Set();
  let saveDraftTimer = 0;

  function _friendlyErrorMsg(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    if (/\b(is not defined|Cannot read properties|Cannot set properties|Unexpected token|Failed to fetch|NetworkError|Load failed|AbortError|JSON\.parse)\b/i.test(s)) {
      return "Có lỗi xử lý hoặc mất kết nối tạm thời. Vui lòng tải lại trang và thử lại.";
    }
    return s;
  }

  function setBanner(msg, type) {
    const cleanMsg = type === "err" ? _friendlyErrorMsg(msg) : msg;
    if (!cleanMsg) {
      els.banner.classList.add("hidden");
      return;
    }
    els.banner.className = `lb-banner lb-banner-${type || "info"}`;
    els.banner.textContent = cleanMsg;
  }

  function setMobileBubbleDrawer(isOpen) {
    if (!els.mobileBubbleDrawer) return;
    els.mobileBubbleDrawer.classList.toggle("hidden", !isOpen);
    if (els.btnMobileJumpSheet) {
      els.btnMobileJumpSheet.setAttribute("aria-expanded", isOpen ? "true" : "false");
      els.btnMobileJumpSheet.classList.toggle("lb-btn-primary", isOpen);
    }
  }

  function showOnly(viewEl) {
    [els.viewHome, els.viewIntro, els.viewExam, els.viewResult].forEach((v) => v.classList.add("hidden"));
    viewEl.classList.remove("hidden");
    const inExam = viewEl === els.viewExam;
    isExamInProgress = inExam;
    document.documentElement.classList.toggle("lb-exam-active", inExam);
    document.body.classList.toggle("lb-exam-active", inExam);
    if (!inExam) setMobileBubbleDrawer(false);
  }

  function draftKey(code) {
    return `lambai_draft_v1_${code}`;
  }

  function saveDraft() {
    if (!currentExam) return;
    try {
      localStorage.setItem(draftKey(currentExam.code), JSON.stringify({
        answers,
        qOrder: (currentExam.questions || []).map((q) => q.id),
        stuName: els.stuName.value,
        stuClass: els.stuClass.value,
        stuSbd: els.stuSbd.value,
        inProgress: isExamInProgress,
        startedAt: startTs || 0,
        endAt: endTs || 0,
        savedAt: Date.now(),
      }));
    } catch (_) {}
  }

  function loadDraft(code) {
    try {
      const raw = localStorage.getItem(draftKey(code));
      if (!raw) return null;
      return JSON.parse(raw);
    } catch (_) {
      return null;
    }
  }

  function scheduleSaveDraft() {
    clearTimeout(saveDraftTimer);
    saveDraftTimer = setTimeout(() => {
      saveDraftTimer = 0;
      saveDraft();
    }, 250);
  }

  function clearDraft(code) {
    clearTimeout(saveDraftTimer);
    saveDraftTimer = 0;
    try { localStorage.removeItem(draftKey(code)); } catch (_) {}
  }

  function isQuestionAnswered(q) {
    if (q.part === 1) return Boolean(answers.part1[q.id]);
    if (q.part === 2) {
      const m = answers.part2[q.id] || {};
      const keys = Object.keys(q.options || {});
      return keys.length > 0 && keys.every((k) => typeof m[k] === "boolean");
    }
    if (q.part === 3) return Boolean((answers.part3[q.id] || "").trim());
    return false;
  }

  function updateProgress() {
    if (!currentExam) return;
    answeredSet.clear();
    const qs = currentExam.questions || [];
    for (let i = 0; i < qs.length; i++) {
      const q = qs[i];
      const ok = isQuestionAnswered(q);
      if (ok) answeredSet.add(q.id);
      const b = bubbleMapDesktop.get(q.id);
      if (b) b.classList.toggle("done", ok);
      const mb = bubbleMapMobile.get(q.id);
      if (mb) mb.classList.toggle("done", ok);
    }
    const progTxt = `${answeredSet.size}/${qs.length}`;
    els.progressCount.textContent = progTxt;
    if (els.mobileProgressCount) els.mobileProgressCount.textContent = progTxt;
  }

  function updateSingleQuestionProgress(qid) {
    if (!currentExam) return;
    const qs = currentExam.questions || [];
    const q = qs.find((item) => item.id === qid);
    if (!q) return updateProgress();
    const ok = isQuestionAnswered(q);
    if (ok) answeredSet.add(qid);
    else answeredSet.delete(qid);
    const b = bubbleMapDesktop.get(qid);
    if (b) b.classList.toggle("done", ok);
    const mb = bubbleMapMobile.get(qid);
    if (mb) mb.classList.toggle("done", ok);
    const progTxt = `${answeredSet.size}/${qs.length}`;
    els.progressCount.textContent = progTxt;
    if (els.mobileProgressCount) els.mobileProgressCount.textContent = progTxt;
  }

  function shuffleInPlace(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }

  function applyExamQuestionOrder(exam, savedOrder) {
    const orig = exam.questions || [];
    if (!exam.shuffle_questions || orig.length <= 1) return orig;
    const byId = new Map(orig.map((q) => [q.id, q]));
    if (Array.isArray(savedOrder) && savedOrder.length === orig.length && savedOrder.every((id) => byId.has(id))) {
      return savedOrder.map((id) => byId.get(id));
    }
    const p1 = shuffleInPlace(orig.filter((q) => q.part === 1));
    const p2 = shuffleInPlace(orig.filter((q) => q.part === 2));
    const p3 = shuffleInPlace(orig.filter((q) => q.part === 3));
    const rest = orig.filter((q) => q.part !== 1 && q.part !== 2 && q.part !== 3);
    return p1.concat(p2, p3, rest);
  }

  function renderExamBody() {
    const qs = currentExam.questions || [];
    const pMeta = currentExam.parts_meta || {};
    let html = "";
    let lastPart = 0;
    const partCounters = { 1: 0, 2: 0, 3: 0 };
    const dispNums = [];

    for (let i = 0; i < qs.length; i++) {
      const q = qs[i];
      partCounters[q.part] = (partCounters[q.part] || 0) + 1;
      const dNum = currentExam.shuffle_questions ? partCounters[q.part] : q.number;
      dispNums.push(dNum);
      if (q.part !== lastPart) {
        lastPart = q.part;
        const label = pMeta[String(q.part)] || `PHẦN ${q.part === 1 ? "I" : q.part === 2 ? "II" : "III"}`;
        html += `<div class="lb-part-header">${escapeHtml(label)}</div>`;
      }
      html += `<article class="lb-q-item" id="q_${q.id}" data-qid="${q.id}" data-part="${q.part}">`;
      html += `<div class="lb-q-stem"><span class="lb-q-num">Câu ${dNum}.</span> ${q.stem_html}</div>`;

      if (q.part === 1) {
        const chosen = answers.part1[q.id] || "";
        html += `<div class="lb-opts-p1">`;
        ["A", "B", "C", "D"].forEach((letter) => {
          if (q.options && q.options[letter] !== undefined) {
            const sel = chosen === letter ? " selected" : "";
            html += `<button type="button" class="lb-opt-btn${sel}" data-p1-qid="${q.id}" data-val="${letter}">` +
              `<span class="lb-opt-tag">${letter}.</span><span>${q.options[letter]}</span></button>`;
          }
        });
        html += `</div>`;
      } else if (q.part === 2) {
        const m = answers.part2[q.id] || {};
        ["a", "b", "c", "d"].forEach((letter) => {
          if (q.options && q.options[letter] !== undefined) {
            const v = m[letter];
            const tSel = v === true ? " selected" : "";
            const fSel = v === false ? " selected" : "";
            html += `<div class="lb-tf-row">` +
              `<div><strong>${letter})</strong> ${q.options[letter]}</div>` +
              `<div class="lb-tf-btns">` +
              `<button type="button" class="lb-tf-btn${tSel}" data-p2-qid="${q.id}" data-sub="${letter}" data-val="true">Đ</button>` +
              `<button type="button" class="lb-tf-btn${fSel}" data-p2-qid="${q.id}" data-sub="${letter}" data-val="false">S</button>` +
              `</div></div>`;
          }
        });
      } else if (q.part === 3) {
        const val = escapeHtml(answers.part3[q.id] || "");
        html += `<div class="lb-row"><label class="lb-label" style="margin:0;">Đáp án của em:</label>` +
          `<input type="text" class="lb-input lb-p3-input" data-p3-qid="${q.id}" value="${val}" placeholder="Nhập số (VD: 1,06)"></div>`;
      }
      html += `</article>`;
    }

    els.questionsContainer.innerHTML = html;

    let bHtml = "";
    for (let i = 0; i < qs.length; i++) {
      const q = qs[i];
      bHtml += `<button type="button" class="lb-bubble" data-jump="${q.id}">P${q.part}.${dispNums[i]}</button>`;
    }
    els.bubbleGrid.innerHTML = bHtml;
    bubbleMapDesktop = new Map();
    els.bubbleGrid.querySelectorAll("[data-jump]").forEach((el) => bubbleMapDesktop.set(el.dataset.jump, el));
    bubbleMapMobile = new Map();
    if (els.mobileBubbleDrawer) {
      els.mobileBubbleDrawer.innerHTML = `<div class="lb-bubble-grid">${bHtml}</div>`;
      els.mobileBubbleDrawer.querySelectorAll("[data-jump]").forEach((el) => bubbleMapMobile.set(el.dataset.jump, el));
    }
    updateProgress();
    renderMathSafe(els.questionsContainer);
  }

  function renderMathSafe(container) {
    if (typeof window.katex !== "undefined") {
      API.renderMathIn(container);
    } else {
      window.addEventListener("load", () => API.renderMathIn(container), { once: true });
    }
  }

  function startTimer(minutes, restoredStartTs, restoredEndTs) {
    clearInterval(timerId);
    const now = Date.now();
    if (restoredStartTs && restoredEndTs && restoredEndTs > restoredStartTs) {
      startTs = restoredStartTs;
      endTs = restoredEndTs;
    } else {
      let totalSec = Math.max(60, (minutes || 60) * 60);
      if (currentExam && currentExam.close_at) {
        const closeMs = Date.parse(currentExam.close_at);
        if (!Number.isNaN(closeMs)) {
          const secLeft = Math.floor((closeMs - now) / 1000);
          if (secLeft > 0 && secLeft < totalSec) totalSec = Math.max(15, secLeft);
        }
      }
      startTs = now;
      endTs = now + totalSec * 1000;
    }
    if (currentExam && currentExam.close_at) {
      const closeMs = Date.parse(currentExam.close_at);
      if (!Number.isNaN(closeMs) && closeMs < endTs) {
        endTs = closeMs;
      }
    }
    const tick = () => {
      remainingSec = Math.max(0, Math.ceil((endTs - Date.now()) / 1000));
      const m = Math.floor(remainingSec / 60);
      const s = remainingSec % 60;
      const tStr = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
      const isLow = remainingSec <= 300;
      els.timerDisplay.textContent = tStr;
      els.timerDisplay.classList.toggle("low", isLow);
      if (els.mobileTimerDisplay) {
        els.mobileTimerDisplay.textContent = tStr;
        els.mobileTimerDisplay.classList.toggle("low", isLow);
      }
      if (remainingSec <= 0) {
        clearInterval(timerId);
        submitExam(true);
      }
    };
    tick();
    timerId = setInterval(tick, 1000);
  }

  async function submitExam(auto) {
    if (!currentExam) return;
    if (!auto) {
      const qs = currentExam.questions || [];
      const unanswered = qs.filter((q) => !isQuestionAnswered(q)).length;
      const msg = unanswered > 0
        ? `Còn ${unanswered} câu chưa trả lời. Em có chắc chắn muốn nộp bài không?`
        : "Em xác nhận nộp bài ngay bây giờ?";
      if (!confirm(msg)) return;
    }

    clearInterval(timerId);
    saveDraft();
    els.btnSubmitExam.disabled = true;
    if (els.btnMobileSubmitExam) els.btnMobileSubmitExam.disabled = true;

    const durationSec = Math.max(1, Math.round((Date.now() - startTs) / 1000));
    // Giãn nhịp ngẫu nhiên 0-4.5s khi tự động nộp lúc hết giờ để tránh nghìn HS dồn ghi cùng 1 giây vào D1
    if (auto) {
      const jitterMs = Math.floor(Math.random() * 4500);
      setBanner("Hết giờ! Đang xếp hàng nộp bài an toàn...", "info");
      await new Promise((r) => setTimeout(r, jitterMs));
    } else {
      setBanner("Đang nộp bài và chấm điểm...", "info");
    }

    const payloadBody = JSON.stringify({
      student_name: els.stuName.value.trim(),
      student_class: els.stuClass.value.trim(),
      student_sbd: els.stuSbd.value.trim(),
      duration_sec: durationSec,
      answers,
      omit_questions: true,
    });

    const backoffMs = [0, 800, 1800, 3200];
    let lastErr = null;
    for (let attempt = 0; attempt < backoffMs.length; attempt++) {
      if (attempt > 0) {
        setBanner(`Hệ thống đang đông, tự động thử nộp lại (${attempt}/${backoffMs.length - 1})...`, "warn");
        await new Promise((r) => setTimeout(r, backoffMs[attempt]));
      }
      try {
        const resp = await API.apiRequest(`/api/exams/${encodeURIComponent(currentExam.code)}/submit`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: payloadBody,
          timeoutMs: 25000,
        });
        const data = await resp.json();
        if (!data.questions && currentExam && currentExam.questions) {
          data.questions = currentExam.questions;
        }
        isExamInProgress = false;
        clearDraft(currentExam.code);
        setBanner("", "info");
        renderResultView(data);
        const url = new URL(location.href);
        url.searchParams.set("de", data.exam_code);
        url.searchParams.set("kq", data.submission_id);
        history.replaceState(null, "", url.toString());
        return;
      } catch (err) {
        lastErr = err;
        // Không retry các lỗi nghiệp vụ 4xx (VD: 400 thiếu tên, 403 đã đóng, 409 đã nộp 1 lần)
        if (err && err.status >= 400 && err.status < 500 && err.status !== 429) break;
      }
    }
    els.btnSubmitExam.disabled = false;
    if (els.btnMobileSubmitExam) els.btnMobileSubmitExam.disabled = false;
    setBanner(`Không thể nộp bài: ${(lastErr && lastErr.message) || "Mạng bận"}. Bài làm vẫn được lưu an toàn trên máy, em hãy bấm Nộp bài lại.`, "err");
  }

  function renderResultView(res) {
    showOnly(els.viewResult);
    lastLookupUrl = res.lookup_url || location.href;

    let sumHtml = `<div class="lb-score-wrap">`;
    sumHtml += `<h3 style="margin-top:0;">${escapeHtml(res.exam_title)}</h3>`;
    sumHtml += `<div class="lb-row lb-score-meta">` +
      (res.exam_subject ? `<span class="lb-subj-tag">${escapeHtml(res.exam_subject)}</span>` : "") + (res.exam_grade ? `<span class="lb-mini-tag">Khối ${escapeHtml(res.exam_grade)}</span>` : "") +
      `<span><strong>Học sinh:</strong> ${escapeHtml(res.student_name)}</span>` +
      (res.student_class ? `<span><strong>Lớp:</strong> ${escapeHtml(res.student_class)}</span>` : "") +
      (res.student_sbd ? `<span><strong>SBD:</strong> ${escapeHtml(res.student_sbd)}</span>` : "") +
      `<span><strong>Mã tra cứu:</strong> <strong>${escapeHtml(res.submission_id)}</strong></span>` +
      `</div>`;

    if (res.result_mode === "locked") {
      sumHtml += `<div class="lb-banner lb-banner-ok" style="margin:8px 0 0;">Đã nộp bài thành công! Giáo viên hiện đang khóa xem điểm. Hãy lưu lại đường link tra cứu để xem kết quả khi giáo viên mở.</div>`;
      sumHtml += `</div>`;
      els.resultSummary.innerHTML = sumHtml;
      els.resultDetails.innerHTML = "";
      els.btnPrintResult.classList.add("hidden");
      const oldTog = document.getElementById("btnToggleAllSolutions");
      if (oldTog) oldTog.classList.add("hidden");
      return;
    }

    els.btnPrintResult.classList.remove("hidden");
    sumHtml += `<div class="lb-score-board">` +
      `<div class="lb-score-total"><div class="lb-score-lbl">TỔNG ĐIỂM</div><div class="lb-score-val-main">${res.score_total} / ${res.max_score}</div></div>` +
      `<div class="lb-score-parts">` +
        `<div class="lb-score-part"><div class="lb-score-lbl">PHẦN I</div><div class="lb-score-val">${res.score_p1}</div></div>` +
        `<div class="lb-score-part"><div class="lb-score-lbl">PHẦN II</div><div class="lb-score-val">${res.score_p2}</div></div>` +
        `<div class="lb-score-part"><div class="lb-score-lbl">PHẦN III</div><div class="lb-score-val">${res.score_p3}</div></div>` +
      `</div>` +
      `</div>`;

    if (res.result_mode === "score_only") {
      sumHtml += `<div class="lb-banner lb-banner-warn" style="margin:10px 0 0;">Giáo viên hiện đang ẩn đáp án chi tiết. Em lưu link tra cứu để xem lại từng câu đúng/sai khi giáo viên mở đáp án.</div>`;
      sumHtml += `</div>`;
      els.resultSummary.innerHTML = sumHtml;
      els.resultDetails.innerHTML = "";
      const oldTog = document.getElementById("btnToggleAllSolutions");
      if (oldTog) oldTog.classList.add("hidden");
      return;
    }

    if (res.essay_key && res.essay_key.url) {
      const essayHref = (API && typeof API.edgeUrl === "function") ? API.edgeUrl(res.essay_key.url) : res.essay_key.url;
      sumHtml += `<div class="lb-essay-key-bar no-print">` +
        `<div class="lb-essay-key-info"><i class="fas fa-file-signature"></i> <strong>Đáp án Tự luận:</strong> ${escapeHtml(res.essay_key.filename || "Tải file đáp án")}</div>` +
        `<a class="lb-btn lb-btn-primary lb-btn-sm" href="${escapeHtml(essayHref)}" target="_blank" rel="noopener noreferrer"><i class="fas fa-external-link-alt"></i> Xem Đáp án Tự luận</a>` +
        `</div>`;
    }
    sumHtml += `</div>`;
    els.resultSummary.innerHTML = sumHtml;

    // Detailed per-question breakdown
    const qs = res.questions || [];
    const det = res.details || {};
    const sols = res.solutions || {};
    const isQuestionWrong = (q, d) => {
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
    for (let i = 0; i < qs.length; i++) {
      if (isQuestionWrong(qs[i], det[qs[i].id] || {})) wrongCount++;
    }
    let dHtml = `<div class="lb-between lb-wrong-filter">` +
      `<label class="lb-wrong-label">` +
      `<input type="checkbox" id="chkOnlyWrongStudent" />` +
      `<span>Chỉ hiện câu sai (${wrongCount}/${qs.length} câu)</span>` +
      `</label>` +
      `<span class="lb-wrong-hint">Gồm câu chọn sai hoặc có ý sai</span>` +
      `</div>` +
      `<div id="studentNoWrongMsg" class="lb-banner lb-banner-ok hidden" style="margin-bottom:10px;">Chúc mừng! Bài làm không có câu sai nào.</div>`;

    for (let i = 0; i < qs.length; i++) {
      const q = qs[i];
      const d = det[q.id] || {};
      const wrongFlag = isQuestionWrong(q, d);
      const cls = d.is_correct ? "is-ok" : "is-err";
      const badge = d.is_correct
        ? `<span class="lb-badge lb-badge-ok">Đúng (+${d.score}đ)</span>`
        : `<span class="lb-badge lb-badge-err">Sai (+${d.score || 0}đ)</span>`;

      dHtml += `<article class="lb-q-item ${cls}" data-wrong="${wrongFlag ? "1" : "0"}">`;
      dHtml += `<div class="lb-between lb-q-head"><span class="lb-q-num">Phần ${q.part} — Câu ${q.number}</span>${badge}</div>`;
      dHtml += `<div class="lb-q-stem">${q.stem_html}</div>`;

      if (q.part === 1) {
        dHtml += `<div class="lb-opts-p1">`;
        ["A", "B", "C", "D"].forEach((letter) => {
          if (q.options && q.options[letter] !== undefined) {
            let st = "";
            if (letter === d.correct) st = " correct";
            else if (letter === d.chosen && letter !== d.correct) st = " wrong";
            dHtml += `<div class="lb-opt-btn${st}" style="cursor:default;"><span class="lb-opt-tag">${letter}.</span><span>${q.options[letter]}</span></div>`;
          }
        });
        dHtml += `</div>`;
        dHtml += `<div style="margin-top:6px;font-size:13px;">Em chọn: <strong>${escapeHtml(d.chosen || "Bỏ trống")}</strong> · Đáp án đúng: <strong style="color:var(--lb-ok);">${escapeHtml(d.correct)}</strong></div>`;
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
            dHtml += `<div class="lb-tf-row"><div><strong>${letter})</strong> ${q.options[letter]}</div><div>${b}</div></div>`;
          }
        });
      } else if (q.part === 3) {
        dHtml += `<div style="font-size:14px;">Em nhập: <strong>${escapeHtml(d.chosen || "Bỏ trống")}</strong> · Đáp án đúng: <strong style="color:var(--lb-ok);">${escapeHtml(d.correct)}</strong></div>`;
      }

      if (sols[q.id]) {
        dHtml += `<details class="lb-sol-box"><summary class="lb-sol-summary">Xem lời giải chi tiết</summary><div class="lb-sol-body">${sols[q.id]}</div></details>`;
      }
      dHtml += `</article>`;
    }

    els.resultDetails.innerHTML = dHtml;
    renderMathSafe(els.resultDetails);

    const chkWrongStu = document.getElementById("chkOnlyWrongStudent");
    if (chkWrongStu) {
      chkWrongStu.addEventListener("change", () => {
        const onlyWrong = chkWrongStu.checked;
        const cards = els.resultDetails.querySelectorAll("article.lb-q-item");
        let shown = 0;
        for (let k = 0; k < cards.length; k++) {
          const hide = onlyWrong && cards[k].dataset.wrong !== "1";
          cards[k].classList.toggle("hidden", hide);
          if (!hide) shown++;
        }
        const noWrongEl = document.getElementById("studentNoWrongMsg");
        if (noWrongEl) noWrongEl.classList.toggle("hidden", !(onlyWrong && shown === 0));
      });
    }

    const hasSol = Object.keys(sols).length > 0;
    let toggleAllBtn = document.getElementById("btnToggleAllSolutions");
    if (hasSol && !toggleAllBtn && els.btnPrintResult && els.btnPrintResult.parentNode) {
      toggleAllBtn = document.createElement("button");
      toggleAllBtn.id = "btnToggleAllSolutions";
      toggleAllBtn.type = "button";
      toggleAllBtn.className = "lb-btn lb-btn-sm";
      toggleAllBtn.textContent = "Mở tất cả lời giải";
      toggleAllBtn.addEventListener("click", () => {
        const details = els.resultDetails.querySelectorAll("details.lb-sol-box");
        if (!details.length) return;
        const anyClosed = Array.prototype.some.call(details, (d) => !d.open);
        for (let k = 0; k < details.length; k++) details[k].open = anyClosed;
        toggleAllBtn.textContent = anyClosed ? "Thu gọn tất cả lời giải" : "Mở tất cả lời giải";
      });
      els.btnPrintResult.parentNode.insertBefore(toggleAllBtn, els.btnPrintResult);
    }
    if (toggleAllBtn) {
      toggleAllBtn.classList.toggle("hidden", !hasSol);
      toggleAllBtn.textContent = "Mở tất cả lời giải";
    }
  }

  function escapeHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // Event delegation (Zero-Idle-CPU standard)
  els.questionsContainer.addEventListener("click", (ev) => {
    const p1Btn = ev.target.closest("[data-p1-qid]");
    if (p1Btn) {
      const qid = p1Btn.dataset.p1Qid;
      const val = p1Btn.dataset.val;
      answers.part1[qid] = val;
      const parent = p1Btn.parentElement;
      parent.querySelectorAll(".lb-opt-btn").forEach((b) => b.classList.toggle("selected", b === p1Btn));
      saveDraft();
      updateSingleQuestionProgress(qid);
      return;
    }
    const p2Btn = ev.target.closest("[data-p2-qid]");
    if (p2Btn) {
      const qid = p2Btn.dataset.p2Qid;
      const sub = p2Btn.dataset.sub;
      const val = p2Btn.dataset.val === "true";
      if (!answers.part2[qid]) answers.part2[qid] = {};
      answers.part2[qid][sub] = val;
      const parent = p2Btn.parentElement;
      parent.querySelectorAll(".lb-tf-btn").forEach((b) => b.classList.toggle("selected", b === p2Btn));
      saveDraft();
      updateSingleQuestionProgress(qid);
    }
  });

  els.questionsContainer.addEventListener("input", (ev) => {
    const inp = ev.target.closest("[data-p3-qid]");
    if (inp) {
      const qid = inp.dataset.p3Qid;
      answers.part3[qid] = inp.value;
      scheduleSaveDraft();
      updateSingleQuestionProgress(qid);
    }
  });

  els.bubbleGrid.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-jump]");
    if (!b) return;
    const target = document.getElementById(`q_${b.dataset.jump}`);
    if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
  });

  els.btnGoExam.addEventListener("click", () => {
    let raw = els.inputExamCode.value.trim();
    if (!raw) return;
    if (raw.includes("de=")) {
      try { raw = new URL(raw).searchParams.get("de") || raw; } catch (_) {}
    }
    location.search = `?de=${encodeURIComponent(raw)}`;
  });

  function enterExamView(restoredDraft) {
    els.examTitleHeader.textContent = currentExam.subject ? `[${currentExam.subject}] ${currentExam.title}` : currentExam.title;
    els.examStudentLabel.textContent = `${els.stuName.value.trim()}${els.stuClass.value.trim() ? " · Lớp " + els.stuClass.value.trim() : ""}`;
    showOnly(els.viewExam);
    renderExamBody();
    if (restoredDraft && restoredDraft.startedAt && restoredDraft.endAt) {
      startTimer(currentExam.duration_min, restoredDraft.startedAt, restoredDraft.endAt);
    } else {
      startTimer(currentExam.duration_min);
    }
    saveDraft();
  }

  window.addEventListener("beforeunload", (ev) => {
    if (isExamInProgress) {
      saveDraft();
      ev.preventDefault();
      ev.returnValue = "";
    }
  });
  window.addEventListener("pagehide", () => {
    if (isExamInProgress) saveDraft();
  });

  els.btnStartExam.addEventListener("click", () => {
    if (!els.stuName.value.trim()) {
      alert("Vui lòng nhập Họ và tên trước khi làm bài.");
      els.stuName.focus();
      return;
    }
    enterExamView(null);
  });

  els.btnSubmitExam.addEventListener("click", () => submitExam(false));
  if (els.btnMobileSubmitExam) els.btnMobileSubmitExam.addEventListener("click", () => submitExam(false));
  if (els.btnMobileJumpSheet) {
    els.btnMobileJumpSheet.addEventListener("click", () => {
      if (!els.mobileBubbleDrawer) {
        if (els.examSheetAside) els.examSheetAside.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }
      const willOpen = els.mobileBubbleDrawer.classList.contains("hidden");
      setMobileBubbleDrawer(willOpen);
    });
  }
  if (els.mobileBubbleDrawer) {
    els.mobileBubbleDrawer.addEventListener("click", (ev) => {
      const b = ev.target.closest("[data-jump]");
      if (!b) return;
      setMobileBubbleDrawer(false);
      const target = document.getElementById(`q_${b.dataset.jump}`);
      if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && els.mobileBubbleDrawer && !els.mobileBubbleDrawer.classList.contains("hidden")) {
      setMobileBubbleDrawer(false);
    }
  });
  function exitResultView() {
    const params = new URLSearchParams(location.search);
    if (params.get("gv") === "1") {
      if (window.opener && !window.opener.closed) {
        window.close();
        setTimeout(() => { location.href = "./admin.html"; }, 180);
      } else {
        location.href = "./admin.html";
      }
      return;
    }
    location.href = "./";
  }
  els.btnPrintResult.addEventListener("click", () => {
    API.renderMathIn(els.resultDetails, { sync: true });
    window.print();
  });
  if (els.btnExitResultTop) els.btnExitResultTop.addEventListener("click", exitResultView);
  if (els.btnExitResultBottom) els.btnExitResultBottom.addEventListener("click", exitResultView);
  if (els.btnScrollResultTop) {
    els.btnScrollResultTop.addEventListener("click", () => {
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  }
  els.btnCopyLookup.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(lastLookupUrl);
      els.btnCopyLookup.textContent = "Đã sao chép!";
      setTimeout(() => { els.btnCopyLookup.textContent = "Sao chép link xem kết quả"; }, 2000);
    } catch (_) {
      prompt("Sao chép link tra cứu kết quả:", lastLookupUrl);
    }
  });

  // Boot
  async function init() {
    const params = new URLSearchParams(location.search);
    const code = (params.get("de") || "").trim();
    const kq = (params.get("kq") || "").trim();

    if (!code) {
      showOnly(els.viewHome);
      return;
    }

    if (kq) {
      setBanner("Đang tải phiếu kết quả...", "info");
      const isGv = params.get("gv") === "1";
      const adminTok = sessionStorage.getItem("lambai_admin_token_v1") || "";
      const urlPath = (isGv && adminTok)
        ? `/api/admin/exams/${encodeURIComponent(code)}/submissions/${encodeURIComponent(kq)}`
        : `/api/exams/${encodeURIComponent(code)}/submissions/${encodeURIComponent(kq)}`;
      const opts = (isGv && adminTok)
        ? { method: "GET", headers: { Authorization: `Bearer ${adminTok}` } }
        : { method: "GET" };
      try {
        const resp = await API.apiRequest(urlPath, opts);
        const data = await resp.json();
        setBanner("", "info");
        renderResultView(data);
      } catch (err) {
        setBanner(err.message, "err");
        showOnly(els.viewHome);
      }
      return;
    }

    setBanner("Đang tải đề thi...", "info");
    try {
      const resp = await API.apiRequest(`/api/exams/${encodeURIComponent(code)}`, { method: "GET" }, (s) => setBanner(s, "info"));
      currentExam = await resp.json();
      setBanner("", "info");
      els.introTitle.textContent = currentExam.title;
      const qs = currentExam.questions || [];
      els.introMeta.innerHTML =
        (currentExam.subject ? `<span class="lb-subj-tag">${escapeHtml(currentExam.subject)}</span>` : "") +
        (currentExam.grade ? `<span class="lb-mini-tag">Khối ${escapeHtml(currentExam.grade)}</span>` : "") +
        `<span>Mã đề: <strong>${escapeHtml(currentExam.code)}</strong></span>` +
        `<span>· Thời gian: <strong>${currentExam.duration_min} phút</strong></span>` +
        `<span>· Số câu: <strong>${qs.length} câu</strong></span>` +
        `<span>· Thang điểm: <strong>${currentExam.scoring.max_score}</strong></span>` +
        (Number(currentExam.max_attempts) === 1 ? `<span class="lb-mini-tag lb-mini-warn">Chỉ nộp 1 lần</span>` : "");

      const draft = loadDraft(currentExam.code);
      const isFreshDraft = draft && (!draft.savedAt || (Date.now() - draft.savedAt) < 24 * 3600 * 1000);
      currentExam.questions = applyExamQuestionOrder(currentExam, isFreshDraft && draft.qOrder);
      if (isFreshDraft && draft.answers) {
        answers = draft.answers;
        if (draft.stuName) els.stuName.value = draft.stuName;
        if (draft.stuClass) els.stuClass.value = draft.stuClass;
        if (draft.stuSbd) els.stuSbd.value = draft.stuSbd;
      }
      if (isFreshDraft && draft.inProgress && draft.stuName && String(draft.stuName).trim()) {
        enterExamView(draft);
        setBanner("Đã tự động khôi phục toàn bộ bài đang làm và thời gian còn lại của em.", "ok");
        setTimeout(() => { if (isExamInProgress) setBanner("", "info"); }, 4500);
      } else {
        showOnly(els.viewIntro);
      }
    } catch (err) {
      setBanner(err.message, "err");
      showOnly(els.viewHome);
    }
  }

  init();
})();
