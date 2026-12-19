/**
 * Làm Bài VB — Cloudflare Pages Functions API (v1.0-b1-d6)
 * Handles 100% of Student Exam & Submission traffic + Teacher Exam/Result Management on Cloudflare Edge + D1.
 * Zero Render dependency for students (no cold starts, 24/7 availability).
 *
 * Required Cloudflare Pages Bindings & Env Vars:
 *   - D1 Database Binding: Variable name = DB (database: lambai_db)
 *   - Env Var: ADMIN_PIN (teacher login PIN)
 *   - Env Var: TOKEN_SECRET (shared with Render lambai-vb-api for parse-docx auth)
 */

const APP_VERSION = "v1.0-b1-d6";

function jsonResp(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function errResp(detail, status = 400) {
  return jsonResp({ detail }, status);
}

function nowIso() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

function randomHex(byteLen) {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function hmacSha256Hex(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

function getSecrets(env) {
  const pin = String(env.ADMIN_PIN || "123456").trim();
  const secret = String(env.TOKEN_SECRET || `lambai-secret-${pin}`).trim();
  return { pin, secret };
}

async function makeToken(env) {
  const { secret } = getSecrets(env);
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = await hmacSha256Hex(secret, ts);
  return `${ts}.${sig}`;
}

async function verifyAdmin(request, env) {
  const auth = request.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) return false;
  const raw = auth.slice(7).trim();
  const dot = raw.indexOf(".");
  if (dot <= 0) return false;
  const tsStr = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  const ts = Number(tsStr);
  if (!Number.isFinite(ts)) return false;
  if (Math.floor(Date.now() / 1000) - ts > 86400 * 7) return false;
  const { secret } = getSecrets(env);
  const expected = await hmacSha256Hex(secret, tsStr);
  return sig.length === expected.length && sig === expected;
}

function normShortAnswer(val) {
  const s = String(val == null ? "" : val).trim().replace(/\s+/g, "").replace(/,/g, ".");
  if (!s) return "";
  const num = Number(s);
  if (Number.isFinite(num) && s !== "") {
    if (Number.isInteger(num)) return String(num);
    return num.toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
  }
  return s.toLowerCase();
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

function gradeSubmission(exam, studentAnswers) {
  const scoring = exam.scoring || {};
  const key = exam.answer_key || {};
  const questions = (exam.exam_data && exam.exam_data.questions) || [];

  const p1Pts = Number(scoring.p1_per_q ?? 0.25);
  const p2Pts = Number(scoring.p2_per_q ?? 1.0);
  const p2Scale = Array.isArray(scoring.p2_scale) ? scoring.p2_scale : [0, 0.1, 0.25, 0.5, 1.0];
  const p3Pts = Number(scoring.p3_per_q ?? 0.5);

  let scoreP1 = 0;
  let scoreP2 = 0;
  let scoreP3 = 0;
  const details = {};

  for (const q of questions) {
    const qid = q.id;
    if (q.part === 1) {
      const correct = String((key.part1 && key.part1[qid]) || "").trim().toUpperCase();
      const chosen = String((studentAnswers.part1 && studentAnswers.part1[qid]) || "").trim().toUpperCase();
      const isOk = Boolean(correct && chosen === correct);
      const pts = isOk ? p1Pts : 0;
      scoreP1 += pts;
      details[qid] = {
        part: 1,
        number: q.number,
        chosen,
        correct,
        is_correct: isOk,
        score: round4(pts),
        max_score: round4(p1Pts),
      };
    } else if (q.part === 2) {
      const correctMap = (key.part2 && key.part2[qid]) || {};
      const chosenMap = (studentAnswers.part2 && studentAnswers.part2[qid]) || {};
      const subRes = {};
      let correctCnt = 0;
      const keys = Object.keys(correctMap);
      for (const k of keys) {
        const corrVal = Boolean(correctMap[k]);
        const hasChoice = Object.prototype.hasOwnProperty.call(chosenMap, k) && chosenMap[k] !== null && chosenMap[k] !== undefined;
        const chVal = hasChoice ? Boolean(chosenMap[k]) : null;
        const subOk = hasChoice && chVal === corrVal;
        if (subOk) correctCnt += 1;
        subRes[k] = { chosen: chVal, correct: corrVal, is_correct: subOk };
      }
      const scaleIdx = Math.min(correctCnt, p2Scale.length - 1);
      const pts = p2Pts * Number(p2Scale[scaleIdx] || 0);
      scoreP2 += pts;
      details[qid] = {
        part: 2,
        number: q.number,
        items: subRes,
        correct_count: correctCnt,
        total_items: keys.length,
        is_correct: keys.length > 0 && correctCnt === keys.length,
        score: round4(pts),
        max_score: round4(p2Pts),
      };
    } else if (q.part === 3) {
      const correct = String((key.part3 && key.part3[qid]) || "").trim();
      const chosen = String((studentAnswers.part3 && studentAnswers.part3[qid]) || "").trim();
      const isOk = Boolean(correct && normShortAnswer(chosen) === normShortAnswer(correct));
      const pts = isOk ? p3Pts : 0;
      scoreP3 += pts;
      details[qid] = {
        part: 3,
        number: q.number,
        chosen,
        correct,
        is_correct: isOk,
        score: round4(pts),
        max_score: round4(p3Pts),
      };
    }
  }

  scoreP1 = round2(scoreP1);
  scoreP2 = round2(scoreP2);
  scoreP3 = round2(scoreP3);
  return {
    score_total: round2(scoreP1 + scoreP2 + scoreP3),
    score_p1: scoreP1,
    score_p2: scoreP2,
    score_p3: scoreP3,
    max_score: scoring.max_score ?? 10.0,
    details,
  };
}

function hydrateExam(row) {
  if (!row) return null;
  return {
    code: row.code,
    title: row.title,
    duration_min: row.duration_min,
    result_mode: row.result_mode,
    is_active: Boolean(row.is_active),
    scoring: JSON.parse(row.scoring_json),
    exam_data: JSON.parse(row.exam_data_json),
    answer_key: JSON.parse(row.answer_key_json),
    solutions: JSON.parse(row.solutions_json || "{}"),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function hydrateSub(row) {
  if (!row) return null;
  return {
    id: row.id,
    exam_code: row.exam_code,
    student_name: row.student_name,
    student_class: row.student_class,
    student_sbd: row.student_sbd,
    answers: JSON.parse(row.answers_json),
    grading: JSON.parse(row.grading_json),
    score_total: row.score_total,
    score_p1: row.score_p1,
    score_p2: row.score_p2,
    score_p3: row.score_p3,
    duration_sec: row.duration_sec,
    submitted_at: row.submitted_at,
  };
}

function formatStudentResult(ex, sub) {
  const mode = ex.result_mode;
  const base = {
    submission_id: sub.id,
    exam_code: ex.code,
    exam_title: ex.title,
    student_name: sub.student_name,
    student_class: sub.student_class,
    student_sbd: sub.student_sbd,
    duration_sec: sub.duration_sec,
    submitted_at: sub.submitted_at,
    result_mode: mode,
    lookup_url: `https://lambai.chamthi.io.vn/?de=${encodeURIComponent(ex.code)}&kq=${encodeURIComponent(sub.id)}`,
  };
  if (mode === "locked") return base;
  base.score_total = sub.score_total;
  base.score_p1 = sub.score_p1;
  base.score_p2 = sub.score_p2;
  base.score_p3 = sub.score_p3;
  base.max_score = (ex.scoring && ex.scoring.max_score) || 10;
  if (mode === "score_only") return base;
  base.details = (sub.grading && sub.grading.details) || {};
  base.questions = (ex.exam_data && ex.exam_data.questions) || [];
  base.solutions = ex.solutions || {};
  return base;
}

function csvCell(v) {
  const s = String(v == null ? "" : v);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export async function onRequest(context) {
  const { request, env, params } = context;
  const method = request.method.toUpperCase();
  const segments = Array.isArray(params.route)
    ? params.route
    : params.route
      ? [params.route]
      : [];
  const path = "/" + segments.join("/");

  if (method === "GET" && path === "/health") {
    const { pin } = getSecrets(env);
    return jsonResp({
      status: "ok",
      version: APP_VERSION,
      runtime: "cloudflare_pages_d1",
      storage: env.DB ? "cloudflare_d1" : "missing_d1_binding",
      default_pin_warning: pin === "123456",
    });
  }

  if (!env.DB) {
    return errResp("Chưa gắn Cloudflare D1 Binding tên 'DB' trong Cloudflare Pages Settings → Bindings.", 500);
  }

  // Admin Login
  if (method === "POST" && path === "/admin/login") {
    const body = await request.json().catch(() => ({}));
    const { pin } = getSecrets(env);
    if (String(body.pin || "").trim() !== pin) {
      return errResp("Sai mã PIN quản trị.", 401);
    }
    return jsonResp({
      token: await makeToken(env),
      storage: "cloudflare_d1",
      version: APP_VERSION,
    });
  }

  // Student: GET /api/exams/:code
  if (method === "GET" && segments.length === 2 && segments[0] === "exams") {
    const code = decodeURIComponent(segments[1]).trim().toLowerCase();
    const row = await env.DB.prepare("SELECT * FROM exams WHERE code = ?").bind(code).first();
    const ex = hydrateExam(row);
    if (!ex) return errResp("Không tìm thấy đề thi. Vui lòng kiểm tra lại đường link.", 404);
    if (!ex.is_active) return errResp("Đề thi này hiện đang tạm đóng.", 403);
    return jsonResp({
      code: ex.code,
      title: ex.title,
      duration_min: ex.duration_min,
      result_mode: ex.result_mode,
      scoring: ex.scoring,
      parts_meta: (ex.exam_data && ex.exam_data.parts_meta) || {},
      questions: (ex.exam_data && ex.exam_data.questions) || [],
    });
  }

  // Student: POST /api/exams/:code/submit
  if (method === "POST" && segments.length === 3 && segments[0] === "exams" && segments[2] === "submit") {
    const code = decodeURIComponent(segments[1]).trim().toLowerCase();
    const row = await env.DB.prepare("SELECT * FROM exams WHERE code = ?").bind(code).first();
    const ex = hydrateExam(row);
    if (!ex) return errResp("Không tìm thấy đề thi.", 404);
    if (!ex.is_active) return errResp("Đề thi đã đóng, không thể nộp bài.", 403);

    const body = await request.json().catch(() => ({}));
    const stuName = String(body.student_name || "").trim();
    if (!stuName) return errResp("Vui lòng nhập Họ và tên.", 400);
    const stuClass = String(body.student_class || "").trim().slice(0, 60);
    const stuSbd = String(body.student_sbd || "").trim().slice(0, 40);
    const durSec = Math.max(0, parseInt(body.duration_sec, 10) || 0);
    const answers = body.answers || { part1: {}, part2: {}, part3: {} };

    const grading = gradeSubmission(ex, answers);
    const subId = randomHex(5);
    const subRecord = {
      id: subId,
      exam_code: ex.code,
      student_name: stuName.slice(0, 120),
      student_class: stuClass,
      student_sbd: stuSbd,
      answers,
      grading,
      score_total: grading.score_total,
      score_p1: grading.score_p1,
      score_p2: grading.score_p2,
      score_p3: grading.score_p3,
      duration_sec: durSec,
      submitted_at: nowIso(),
    };

    await env.DB.prepare(
      `INSERT INTO submissions (
        id, exam_code, student_name, student_class, student_sbd,
        answers_json, grading_json, score_total, score_p1, score_p2, score_p3,
        duration_sec, submitted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        subRecord.id,
        subRecord.exam_code,
        subRecord.student_name,
        subRecord.student_class,
        subRecord.student_sbd,
        JSON.stringify(subRecord.answers),
        JSON.stringify(subRecord.grading),
        subRecord.score_total,
        subRecord.score_p1,
        subRecord.score_p2,
        subRecord.score_p3,
        subRecord.duration_sec,
        subRecord.submitted_at
      )
      .run();

    return jsonResp(formatStudentResult(ex, subRecord));
  }

  // Student: GET /api/exams/:code/submissions/:subId
  if (method === "GET" && segments.length === 4 && segments[0] === "exams" && segments[2] === "submissions") {
    const code = decodeURIComponent(segments[1]).trim().toLowerCase();
    const subId = decodeURIComponent(segments[3]).trim().toLowerCase();
    const exRow = await env.DB.prepare("SELECT * FROM exams WHERE code = ?").bind(code).first();
    const subRow = await env.DB.prepare("SELECT * FROM submissions WHERE id = ?").bind(subId).first();
    const ex = hydrateExam(exRow);
    const sub = hydrateSub(subRow);
    if (!ex || !sub || sub.exam_code !== ex.code) {
      return errResp("Không tìm thấy phiếu kết quả.", 404);
    }
    return jsonResp(formatStudentResult(ex, sub));
  }

  // --- Protected Admin Routes ---
  if (segments[0] === "admin") {
    const ok = await verifyAdmin(request, env);
    if (!ok) return errResp("Chưa đăng nhập hoặc phiên đăng nhập đã hết hạn.", 401);

    // GET /api/admin/exams
    if (method === "GET" && segments.length === 2 && segments[1] === "exams") {
      const { results } = await env.DB.prepare(
        `SELECT e.code, e.title, e.duration_min, e.result_mode, e.is_active,
                e.scoring_json, e.created_at, e.updated_at,
                (SELECT COUNT(*) FROM submissions s WHERE s.exam_code = e.code) AS submission_count
         FROM exams e ORDER BY e.created_at DESC`
      ).all();
      const exams = (results || []).map((r) => ({
        code: r.code,
        title: r.title,
        duration_min: r.duration_min,
        result_mode: r.result_mode,
        is_active: Boolean(r.is_active),
        scoring: JSON.parse(r.scoring_json),
        submission_count: r.submission_count || 0,
        created_at: r.created_at,
        updated_at: r.updated_at,
      }));
      return jsonResp({ exams, storage: "cloudflare_d1" });
    }

    // POST /api/admin/exams
    if (method === "POST" && segments.length === 2 && segments[1] === "exams") {
      const body = await request.json().catch(() => ({}));
      let code = String(body.code || "").trim().replace(/[^a-zA-Z0-9_-]/g, "").toLowerCase();
      if (code.length < 3) code = randomHex(3);
      const title = String(body.title || "Đề thi").trim();
      const durationMin = Math.min(360, Math.max(1, parseInt(body.duration_min, 10) || 60));
      const resultMode = ["immediate", "score_only", "locked"].includes(body.result_mode)
        ? body.result_mode
        : "immediate";
      const now = nowIso();

      await env.DB.prepare(
        `INSERT INTO exams (
          code, title, duration_min, result_mode,
          scoring_json, exam_data_json, answer_key_json, solutions_json,
          is_active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
        ON CONFLICT(code) DO UPDATE SET
          title = excluded.title,
          duration_min = excluded.duration_min,
          result_mode = excluded.result_mode,
          scoring_json = excluded.scoring_json,
          exam_data_json = excluded.exam_data_json,
          answer_key_json = excluded.answer_key_json,
          solutions_json = excluded.solutions_json,
          updated_at = excluded.updated_at`
      )
        .bind(
          code,
          title,
          durationMin,
          resultMode,
          JSON.stringify(body.scoring || {}),
          JSON.stringify(body.exam_data || {}),
          JSON.stringify(body.answer_key || {}),
          JSON.stringify(body.solutions || {}),
          now,
          now
        )
        .run();

      return jsonResp({
        code,
        title,
        updated_at: now,
        student_url: `https://lambai.chamthi.io.vn/?de=${encodeURIComponent(code)}`,
      });
    }

    // PATCH /api/admin/exams/:code
    if (method === "PATCH" && segments.length === 3 && segments[1] === "exams") {
      const code = decodeURIComponent(segments[2]).trim().toLowerCase();
      const exRow = await env.DB.prepare("SELECT * FROM exams WHERE code = ?").bind(code).first();
      if (!exRow) return errResp("Không tìm thấy mã đề.", 404);
      const body = await request.json().catch(() => ({}));
      const newMode = ["immediate", "score_only", "locked"].includes(body.result_mode)
        ? body.result_mode
        : exRow.result_mode;
      const newActive = typeof body.is_active === "boolean" ? (body.is_active ? 1 : 0) : exRow.is_active;
      const newDur = body.duration_min ? Math.min(360, Math.max(1, parseInt(body.duration_min, 10))) : exRow.duration_min;
      await env.DB.prepare(
        "UPDATE exams SET result_mode = ?, is_active = ?, duration_min = ?, updated_at = ? WHERE code = ?"
      )
        .bind(newMode, newActive, newDur, nowIso(), code)
        .run();
      return jsonResp({ status: "updated", code });
    }

    // DELETE /api/admin/exams/:code
    if (method === "DELETE" && segments.length === 3 && segments[1] === "exams") {
      const code = decodeURIComponent(segments[2]).trim().toLowerCase();
      await env.DB.prepare("DELETE FROM submissions WHERE exam_code = ?").bind(code).run();
      await env.DB.prepare("DELETE FROM exams WHERE code = ?").bind(code).run();
      return jsonResp({ status: "deleted", code });
    }

    // GET /api/admin/exams/:code/results
    if (method === "GET" && segments.length === 4 && segments[1] === "exams" && segments[3] === "results") {
      const code = decodeURIComponent(segments[2]).trim().toLowerCase();
      const ex = hydrateExam(await env.DB.prepare("SELECT * FROM exams WHERE code = ?").bind(code).first());
      if (!ex) return errResp("Không tìm thấy mã đề.", 404);
      const { results } = await env.DB.prepare(
        "SELECT * FROM submissions WHERE exam_code = ? ORDER BY submitted_at DESC"
      )
        .bind(code)
        .all();
      const subs = (results || []).map(hydrateSub);
      const questions = (ex.exam_data && ex.exam_data.questions) || [];

      const qStats = questions.map((q) => {
        let correctCnt = 0;
        for (const s of subs) {
          if (s.grading && s.grading.details && s.grading.details[q.id] && s.grading.details[q.id].is_correct) {
            correctCnt += 1;
          }
        }
        const total = subs.length;
        return {
          id: q.id,
          part: q.part,
          number: q.number,
          correct_count: correctCnt,
          wrong_count: total - correctCnt,
          accuracy_pct: total ? Math.round((correctCnt / total) * 1000) / 10 : 0,
        };
      });

      return jsonResp({
        exam: {
          code: ex.code,
          title: ex.title,
          duration_min: ex.duration_min,
          result_mode: ex.result_mode,
          is_active: ex.is_active,
          scoring: ex.scoring,
          questions,
          answer_key: ex.answer_key,
          solutions: ex.solutions,
        },
        submissions: subs,
        question_stats: qStats,
      });
    }

    // GET /api/admin/exams/:code/export.csv (UTF-8 BOM Excel-compatible, zero Render needed)
    if (method === "GET" && segments.length === 4 && segments[1] === "exams" && segments[3] === "export.csv") {
      const code = decodeURIComponent(segments[2]).trim().toLowerCase();
      const ex = hydrateExam(await env.DB.prepare("SELECT * FROM exams WHERE code = ?").bind(code).first());
      if (!ex) return errResp("Không tìm thấy mã đề.", 404);
      const { results } = await env.DB.prepare(
        "SELECT * FROM submissions WHERE exam_code = ? ORDER BY submitted_at DESC"
      )
        .bind(code)
        .all();
      const subs = (results || []).map(hydrateSub);
      const questions = (ex.exam_data && ex.exam_data.questions) || [];

      const header = ["STT", "Họ và tên", "Lớp", "SBD", "Tổng điểm", "Phần I", "Phần II", "Phần III", "Thời gian (giây)", "Nộp lúc"];
      for (const q of questions) header.push(`P${q.part}-C${q.number}`);

      const lines = [header.map(csvCell).join(",")];
      subs.forEach((s, idx) => {
        const row = [
          idx + 1,
          s.student_name,
          s.student_class,
          s.student_sbd,
          s.score_total,
          s.score_p1,
          s.score_p2,
          s.score_p3,
          s.duration_sec,
          s.submitted_at,
        ];
        for (const q of questions) {
          const d = (s.grading && s.grading.details && s.grading.details[q.id]) || {};
          if (q.part === 2) row.push(`${d.correct_count || 0}/${d.total_items || 4}`);
          else row.push(d.is_correct ? "Đ" : "S");
        }
        lines.push(row.map(csvCell).join(","));
      });

      const csvBody = "\uFEFF" + lines.join("\r\n");
      return new Response(csvBody, {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="ket_qua_${ex.code}.csv"`,
        },
      });
    }
  }

  return errResp("Không tìm thấy endpoint yêu cầu.", 404);
}
