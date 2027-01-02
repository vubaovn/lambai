/**
 * Làm Bài VB — Cloudflare Worker / Pages Functions API (v1.0-b1-d78)
 * - 100% Student flow + grading + storage on Cloudflare Edge + D1 (Zero Render dependency)
 * - Multi-Teacher accounts + Super Admin Governance & D1 Cleanup Center
 * - Auto-migrates existing D1 schema safely (adds `teachers` table & `exams.owner_id`)
 */

const APP_VERSION = "v1.0-b1-d78";
let _schemaReady = false;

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

function getEdgeCache() {
  try {
    return (typeof caches !== "undefined" && caches && caches.default) ? caches.default : null;
  } catch (_) {
    return null;
  }
}

function makeExamCacheKey(request, code) {
  const u = new URL(request.url);
  return new Request(`${u.origin}/api/exams/${encodeURIComponent(code)}?_v=d77`, { method: "GET" });
}

async function purgeExamCache(request, code) {
  const cache = getEdgeCache();
  if (!cache || !code) return;
  try {
    await cache.delete(makeExamCacheKey(request, String(code).trim().toLowerCase()));
  } catch (_) {}
}

function nowIso() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

function randomHex(byteLen) {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function hashPassword(password, salt) {
  const s = salt || randomHex(8);
  const h = await sha256Hex(`${s}:${password}`);
  return `${s}$${h}`;
}

async function verifyPassword(password, stored) {
  if (!stored || !stored.includes("$")) return false;
  const [salt, hash] = stored.split("$", 2);
  const check = await sha256Hex(`${salt}:${password}`);
  return check.length === hash.length && check === hash;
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

async function makeToken(env, role, username) {
  const { secret } = getSecrets(env);
  const ts = String(Math.floor(Date.now() / 1000));
  const payload = `${ts}:${role}:${username}`;
  const sig = await hmacSha256Hex(secret, payload);
  return `${payload}.${sig}`;
}

async function verifyAuth(request, env) {
  const auth = request.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) return null;
  const raw = auth.slice(7).trim();
  const dot = raw.lastIndexOf(".");
  if (dot <= 0) return null;
  const payload = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  const { secret } = getSecrets(env);
  const expected = await hmacSha256Hex(secret, payload);
  if (sig.length !== expected.length || sig !== expected) return null;

  // Support both new "ts:role:username" and legacy "ts" tokens
  const parts = payload.split(":");
  const ts = Number(parts[0]);
  if (!Number.isFinite(ts)) return null;
  if (Math.floor(Date.now() / 1000) - ts > 86400 * 7) return null;
  const role = parts[1] || "super";
  const username = parts[2] || "admin";
  return { role, username };
}

function slugifySubject(name) {
  const s = String(name || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return s || `mon-${randomHex(3)}`;
}

const DEFAULT_SUBJECTS = [
  "Toán",
  "Ngữ văn",
  "Tiếng Anh",
  "Vật lí",
  "Hóa học",
  "Lịch sử",
  "Địa lí",
  "Sinh học",
  "GDKT&PL",
  "Tin học",
  "Công nghệ",
  "Âm nhạc",
];

function fmtVnShort(isoStr) {
  const ms = Date.parse(isoStr || "");
  if (Number.isNaN(ms)) return String(isoStr || "");
  const d = new Date(ms + 7 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

function normIsoOrEmpty(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const ms = Date.parse(s);
  if (Number.isNaN(ms)) return "";
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function checkExamSchedule(ex, graceSec = 0) {
  const nowMs = Date.now();
  if (ex.open_at) {
    const openMs = Date.parse(ex.open_at);
    if (!Number.isNaN(openMs) && nowMs < openMs) {
      return `Đề thi chưa đến giờ mở (mở từ ${fmtVnShort(ex.open_at)}).`;
    }
  }
  if (ex.close_at) {
    const closeMs = Date.parse(ex.close_at);
    if (!Number.isNaN(closeMs) && nowMs > closeMs + graceSec * 1000) {
      return `Đề thi đã hết giờ làm bài (đóng lúc ${fmtVnShort(ex.close_at)}).`;
    }
  }
  return "";
}

async function ensureSchema(db) {
  if (_schemaReady) return;
  // Fast path: 1 single D1 round-trip on warm/migrated databases (cuts cold start from 24 queries -> 1 query)
  try {
    const ver = await db.prepare("SELECT v FROM app_meta WHERE k = 'schema_v77'").first();
    if (ver && ver.v === "1") {
      _schemaReady = true;
      return;
    }
  } catch (_) {}

  await db.batch([
    db.prepare(
      `CREATE TABLE IF NOT EXISTS exams (
        code TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        subject TEXT NOT NULL DEFAULT '',
        grade TEXT NOT NULL DEFAULT '',
        max_attempts INTEGER NOT NULL DEFAULT 0,
        shuffle_questions INTEGER NOT NULL DEFAULT 0,
        open_at TEXT NOT NULL DEFAULT '',
        close_at TEXT NOT NULL DEFAULT '',
        owner_id TEXT NOT NULL DEFAULT 'admin',
        shared_with_json TEXT NOT NULL DEFAULT '[]',
        duration_min INTEGER NOT NULL DEFAULT 60,
        result_mode TEXT NOT NULL DEFAULT 'immediate',
        scoring_json TEXT NOT NULL,
        exam_data_json TEXT NOT NULL,
        answer_key_json TEXT NOT NULL,
        solutions_json TEXT NOT NULL DEFAULT '{}',
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS submissions (
        id TEXT PRIMARY KEY,
        exam_code TEXT NOT NULL,
        student_name TEXT NOT NULL,
        student_class TEXT NOT NULL DEFAULT '',
        student_sbd TEXT NOT NULL DEFAULT '',
        answers_json TEXT NOT NULL,
        grading_json TEXT NOT NULL,
        score_total REAL NOT NULL DEFAULT 0,
        score_p1 REAL NOT NULL DEFAULT 0,
        score_p2 REAL NOT NULL DEFAULT 0,
        score_p3 REAL NOT NULL DEFAULT 0,
        duration_sec INTEGER NOT NULL DEFAULT 0,
        submitted_at TEXT NOT NULL
      )`
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS teachers (
        username TEXT PRIMARY KEY,
        full_name TEXT NOT NULL,
        subject TEXT NOT NULL DEFAULT '',
        pass_hash TEXT NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        last_login_at TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL DEFAULT '',
        email TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT ''
      )`
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS subjects (
        slug TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        sort_order INTEGER NOT NULL DEFAULT 999,
        created_at TEXT NOT NULL
      )`
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS app_meta (
        k TEXT PRIMARY KEY,
        v TEXT NOT NULL
      )`
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS exam_attachments (
        exam_code TEXT PRIMARY KEY,
        filename TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL DEFAULT 0,
        chunk_count INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      )`
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS exam_attachment_chunks (
        exam_code TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        data_b64 TEXT NOT NULL,
        PRIMARY KEY (exam_code, chunk_index)
      )`
    ),
  ]);

  const alters = [
    "ALTER TABLE subjects ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 999",
    "ALTER TABLE exams ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'admin'",
    "ALTER TABLE exams ADD COLUMN subject TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE exams ADD COLUMN grade TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE exams ADD COLUMN max_attempts INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE exams ADD COLUMN shuffle_questions INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE exams ADD COLUMN open_at TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE exams ADD COLUMN close_at TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE exams ADD COLUMN shared_with_json TEXT NOT NULL DEFAULT '[]'",
    "ALTER TABLE teachers ADD COLUMN last_login_at TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE teachers ADD COLUMN phone TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE teachers ADD COLUMN email TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE teachers ADD COLUMN note TEXT NOT NULL DEFAULT ''",
  ];
  for (const sql of alters) {
    try { await db.prepare(sql).run(); } catch (_) {}
  }

  try {
    await db.batch([
      db.prepare("CREATE INDEX IF NOT EXISTS idx_sub_exam ON submissions(exam_code, submitted_at DESC)"),
      db.prepare("CREATE INDEX IF NOT EXISTS idx_sub_exam_sbd ON submissions(exam_code, LOWER(TRIM(student_sbd)))"),
      db.prepare("CREATE INDEX IF NOT EXISTS idx_sub_exam_name_class ON submissions(exam_code, LOWER(TRIM(student_name)), LOWER(TRIM(student_class)))"),
      db.prepare("CREATE INDEX IF NOT EXISTS idx_exams_owner_created ON exams(owner_id, created_at DESC)"),
      db.prepare("CREATE INDEX IF NOT EXISTS idx_exams_subject ON exams(LOWER(TRIM(subject)))"),
    ]);
  } catch (_) {}

  // Sync canonical 1..12 subject order ONCE
  try {
    const ordered = await db.prepare("SELECT v FROM app_meta WHERE k = 'subjects_order_v2'").first();
    if (!ordered) {
      const now = nowIso();
      for (let i = 0; i < DEFAULT_SUBJECTS.length; i++) {
        const sName = DEFAULT_SUBJECTS[i];
        const sSlug = slugifySubject(sName);
        const ord = i + 1;
        const hit = await db.prepare(
          "SELECT slug FROM subjects WHERE slug = ? OR LOWER(TRIM(name)) = LOWER(TRIM(?))"
        ).bind(sSlug, sName).first();
        if (hit) {
          await db.prepare("UPDATE subjects SET sort_order = ? WHERE slug = ?").bind(ord, hit.slug).run();
        } else {
          await db.prepare(
            "INSERT OR IGNORE INTO subjects (slug, name, sort_order, created_at) VALUES (?, ?, ?, ?)"
          ).bind(sSlug, sName, ord, now).run();
        }
      }
      await db.prepare("INSERT OR REPLACE INTO app_meta (k, v) VALUES ('subjects_seeded_v1', '1')").run();
      await db.prepare("INSERT OR REPLACE INTO app_meta (k, v) VALUES ('subjects_order_v2', '1')").run();
    }
    await db.prepare("INSERT OR REPLACE INTO app_meta (k, v) VALUES ('schema_v77', '1')").run();
  } catch (_) {}
  _schemaReady = true;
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

function round2(n) { return Math.round(n * 100) / 100; }
function round4(n) { return Math.round(n * 10000) / 10000; }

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
        part: 1, number: q.number, chosen, correct, is_correct: isOk,
        score: round4(pts), max_score: round4(p1Pts),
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
      const p2Abs = Array.isArray(scoring.p2_pts_by_correct) ? scoring.p2_pts_by_correct : null;
      const scaleIdx = Math.min(correctCnt, (p2Abs ? p2Abs.length : p2Scale.length) - 1);
      const pts = p2Abs ? Number(p2Abs[scaleIdx] || 0) : p2Pts * Number(p2Scale[scaleIdx] || 0);
      const qMaxPts = p2Abs ? Number(p2Abs[p2Abs.length - 1] || p2Pts) : p2Pts;
      scoreP2 += pts;
      details[qid] = {
        part: 2, number: q.number, items: subRes,
        correct_count: correctCnt, total_items: keys.length,
        is_correct: keys.length > 0 && correctCnt === keys.length,
        score: round4(pts), max_score: round4(qMaxPts),
      };
    } else if (q.part === 3) {
      const correct = String((key.part3 && key.part3[qid]) || "").trim();
      const chosen = String((studentAnswers.part3 && studentAnswers.part3[qid]) || "").trim();
      const isOk = Boolean(correct && normShortAnswer(chosen) === normShortAnswer(correct));
      const pts = isOk ? p3Pts : 0;
      scoreP3 += pts;
      details[qid] = {
        part: 3, number: q.number, chosen, correct, is_correct: isOk,
        score: round4(pts), max_score: round4(p3Pts),
      };
    }
  }

  scoreP1 = round2(scoreP1);
  scoreP2 = round2(scoreP2);
  scoreP3 = round2(scoreP3);
  return {
    score_total: round2(scoreP1 + scoreP2 + scoreP3),
    score_p1: scoreP1, score_p2: scoreP2, score_p3: scoreP3,
    max_score: scoring.max_score ?? 10.0,
    details,
  };
}

function hydrateExam(row) {
  if (!row) return null;
  return {
    code: row.code,
    title: row.title,
    subject: row.subject || "",
    grade: row.grade || "",
    max_attempts: Number(row.max_attempts || 0),
    shuffle_questions: Boolean(row.shuffle_questions),
    open_at: row.open_at || "",
    close_at: row.close_at || "",
    owner_id: row.owner_id || "admin",
    shared_with: parseSharedWith(row.shared_with_json),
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
    answers: row.answers_json ? JSON.parse(row.answers_json) : undefined,
    grading: JSON.parse(row.grading_json),
    score_total: row.score_total,
    score_p1: row.score_p1,
    score_p2: row.score_p2,
    score_p3: row.score_p3,
    duration_sec: row.duration_sec,
    submitted_at: row.submitted_at,
  };
}

const ESSAY_MAX_BYTES = 10 * 1024 * 1024;
const ESSAY_CHUNK_B64 = 400000;
const ESSAY_EXT_MIME = {
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".doc": "application/msword",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

function bytesToBase64(bytes) {
  let bin = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(bin);
}

function base64ToBytes(b64) {
  const clean = String(b64 || "").replace(/\s+/g, "");
  if (!clean) return new Uint8Array(0);
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function resolveEssayMime(filename, fallbackMime) {
  const low = String(filename || "").trim().toLowerCase();
  const dot = low.lastIndexOf(".");
  const ext = dot >= 0 ? low.slice(dot) : "";
  if (!ESSAY_EXT_MIME[ext]) return null;
  return ESSAY_EXT_MIME[ext] || fallbackMime || "application/octet-stream";
}

async function getExamAttachmentMeta(db, code) {
  const row = await db.prepare(
    "SELECT exam_code, filename, mime_type, size_bytes, chunk_count, updated_at FROM exam_attachments WHERE exam_code = ?"
  ).bind(code).first();
  if (!row) return null;
  return {
    filename: row.filename,
    mime_type: row.mime_type,
    size_bytes: Number(row.size_bytes || 0),
    updated_at: row.updated_at || "",
  };
}

async function deleteExamAttachment(db, code) {
  await db.prepare("DELETE FROM exam_attachment_chunks WHERE exam_code = ?").bind(code).run();
  await db.prepare("DELETE FROM exam_attachments WHERE exam_code = ?").bind(code).run();
}

function formatStudentResult(ex, sub, essayAtt = null, includeQuestions = true) {
  const mode = ex.result_mode;
  const base = {
    submission_id: sub.id,
    exam_code: ex.code,
    exam_title: ex.title,
    exam_subject: ex.subject || "",
    exam_grade: ex.grade || "",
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
  if (includeQuestions) {
    base.questions = (ex.exam_data && ex.exam_data.questions) || [];
  }
  base.solutions = ex.solutions || {};
  if (essayAtt && essayAtt.filename) {
    base.essay_key = {
      filename: essayAtt.filename,
      mime_type: essayAtt.mime_type,
      size_bytes: essayAtt.size_bytes,
      url: `/api/exams/${encodeURIComponent(ex.code)}/essay-key?sub=${encodeURIComponent(sub.id)}`,
    };
  }
  return base;
}

function csvCell(v) {
  const s = String(v == null ? "" : v);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function normOwner(val) {
  return String(val || "admin").trim().toLowerCase();
}

function parseSharedWith(val) {
  let arr = [];
  if (Array.isArray(val)) arr = val;
  else if (typeof val === "string" && val.trim()) {
    try { const parsed = JSON.parse(val); if (Array.isArray(parsed)) arr = parsed; } catch {}
  }
  const seen = new Set();
  const out = [];
  for (const x of arr) {
    const u = String(x || "").trim().toLowerCase();
    if (u && u !== "admin" && !seen.has(u)) { seen.add(u); out.push(u); }
  }
  return out;
}

function canManageExam(user, ex) {
  return user.role === "super" || normOwner(ex.owner_id) === normOwner(user.username);
}

function canViewExam(user, ex) {
  if (canManageExam(user, ex)) return true;
  const shared = parseSharedWith(ex.shared_with !== undefined ? ex.shared_with : ex.shared_with_json);
  return shared.includes(normOwner(user.username));
}

export async function onRequest(context) {
  const { request, env, params } = context;
  const method = request.method.toUpperCase();
  const segments = Array.isArray(params.route) ? params.route : params.route ? [params.route] : [];
  const path = "/" + segments.join("/");

  if (method === "GET" && path === "/health") {
    const { pin } = getSecrets(env);
    return jsonResp({
      status: "ok",
      version: APP_VERSION,
      runtime: "cloudflare_worker_d1",
      storage: env.DB ? "cloudflare_d1" : "missing_d1_binding",
      default_pin_warning: pin === "123456",
    });
  }

  if (!env.DB) {
    return errResp("Chưa gắn Cloudflare D1 Binding tên 'DB'.", 500);
  }
  await ensureSchema(env.DB);

  // --- Login (Super Admin via PIN OR Teacher via username + password) ---
  if (method === "POST" && path === "/admin/login") {
    const body = await request.json().catch(() => ({}));
    const username = String(body.username || "").trim().toLowerCase();
    const password = String(body.password || "").trim();
    const pin = String(body.pin || "").trim();

    if (username && password) {
      const t = await env.DB.prepare("SELECT * FROM teachers WHERE username = ?").bind(username).first();
      if (!t || !(await verifyPassword(password, t.pass_hash))) {
        return errResp("Sai tên đăng nhập hoặc mật khẩu giáo viên.", 401);
      }
      if (!t.is_active) {
        return errResp("Tài khoản giáo viên này đang bị tạm khóa. Liên hệ Quản trị tối cao.", 403);
      }
      const loginAt = nowIso();
      await env.DB.prepare("UPDATE teachers SET last_login_at = ? WHERE username = ?").bind(loginAt, t.username).run();
      return jsonResp({
        token: await makeToken(env, "teacher", t.username),
        role: "teacher",
        username: t.username,
        full_name: t.full_name,
        subject: t.subject || "",
        storage: "cloudflare_d1",
        version: APP_VERSION,
      });
    }

    const { pin: expectedPin } = getSecrets(env);
    if (!pin || pin !== expectedPin) {
      return errResp("Sai mã PIN Quản trị tối cao.", 401);
    }
    return jsonResp({
      token: await makeToken(env, "super", "admin"),
      role: "super",
      username: "admin",
      full_name: "Quản trị tối cao",
      storage: "cloudflare_d1",
      version: APP_VERSION,
    });
  }

  // --- Public Student Routes ---
  if (method === "GET" && segments.length === 2 && segments[0] === "exams") {
    const code = decodeURIComponent(segments[1]).trim().toLowerCase();
    const cache = getEdgeCache();
    const cacheKey = cache ? makeExamCacheKey(request, code) : null;
    if (cache && cacheKey) {
      const cached = await cache.match(cacheKey);
      if (cached) return cached;
    }
    const row = await env.DB.prepare(
      `SELECT code, title, subject, grade, duration_min, result_mode, scoring_json,
              max_attempts, shuffle_questions, open_at, close_at, is_active, exam_data_json
       FROM exams WHERE code = ?`
    ).bind(code).first();
    if (!row) return errResp("Không tìm thấy đề thi. Vui lòng kiểm tra lại đường link.", 404);
    if (!row.is_active) return errResp("Đề thi này hiện đang tạm đóng.", 403);
    const schedErr = checkExamSchedule(row, 0);
    if (schedErr) return errResp(schedErr, 403);

    const examData = JSON.parse(row.exam_data_json || "{}");
    const payloadStr = JSON.stringify({
      code: row.code, title: row.title, subject: row.subject || "", grade: row.grade || "",
      duration_min: row.duration_min, result_mode: row.result_mode,
      scoring: JSON.parse(row.scoring_json || "{}"),
      max_attempts: Number(row.max_attempts || 0), shuffle_questions: Boolean(row.shuffle_questions),
      open_at: row.open_at || "", close_at: row.close_at || "",
      parts_meta: examData.parts_meta || {},
      questions: examData.questions || [],
    });

    // Safe Edge TTL: 30s (shortened automatically if close_at is approaching)
    let ttlSec = 30;
    if (row.close_at) {
      const secToClose = Math.floor((Date.parse(row.close_at) - Date.now()) / 1000);
      if (Number.isFinite(secToClose)) ttlSec = Math.max(0, Math.min(30, secToClose - 3));
    }
    const resp = new Response(payloadStr, {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": ttlSec >= 5 ? `public, max-age=${ttlSec}` : "no-store",
      },
    });
    if (cache && cacheKey && ttlSec >= 5) {
      const putPromise = cache.put(cacheKey, resp.clone()).catch(() => {});
      if (context.waitUntil) context.waitUntil(putPromise);
      else if (context.ctx && context.ctx.waitUntil) context.ctx.waitUntil(putPromise);
    }
    return resp;
  }

  if (method === "POST" && segments.length === 3 && segments[0] === "exams" && segments[2] === "submit") {
    const code = decodeURIComponent(segments[1]).trim().toLowerCase();
    const ex = hydrateExam(await env.DB.prepare("SELECT * FROM exams WHERE code = ?").bind(code).first());
    if (!ex) return errResp("Không tìm thấy đề thi.", 404);
    if (!ex.is_active) return errResp("Đề thi đã đóng, không thể nộp bài.", 403);
    const schedErr = checkExamSchedule(ex, 90);
    if (schedErr) return errResp(schedErr, 403);

    const body = await request.json().catch(() => ({}));
    const stuName = String(body.student_name || "").trim();
    if (!stuName) return errResp("Vui lòng nhập Họ và tên.", 400);
    const stuClass = String(body.student_class || "").trim().slice(0, 60);
    const stuSbd = String(body.student_sbd || "").trim().slice(0, 40);

    if (ex.max_attempts === 1) {
      let dupSub = null;
      if (stuSbd) {
        dupSub = await env.DB.prepare(
          "SELECT id FROM submissions WHERE exam_code = ? AND LOWER(TRIM(student_sbd)) = LOWER(TRIM(?)) LIMIT 1"
        ).bind(ex.code, stuSbd).first();
      }
      if (!dupSub) {
        dupSub = await env.DB.prepare(
          "SELECT id FROM submissions WHERE exam_code = ? AND LOWER(TRIM(student_name)) = LOWER(TRIM(?)) AND LOWER(TRIM(student_class)) = LOWER(TRIM(?)) LIMIT 1"
        ).bind(ex.code, stuName, stuClass).first();
      }
      if (dupSub) {
        return errResp("Học sinh này đã nộp bài cho đề này (đề chỉ cho phép nộp 1 lần). Liên hệ giáo viên nếu cần hỗ trợ.", 409);
      }
    }
    const durSec = Math.max(0, parseInt(body.duration_sec, 10) || 0);
    const answers = body.answers || { part1: {}, part2: {}, part3: {} };

    const grading = gradeSubmission(ex, answers);
    const subRecord = {
      id: randomHex(5), exam_code: ex.code,
      student_name: stuName.slice(0, 120), student_class: stuClass, student_sbd: stuSbd,
      answers, grading,
      score_total: grading.score_total, score_p1: grading.score_p1,
      score_p2: grading.score_p2, score_p3: grading.score_p3,
      duration_sec: durSec, submitted_at: nowIso(),
    };

    await env.DB.prepare(
      `INSERT INTO submissions (
        id, exam_code, student_name, student_class, student_sbd,
        answers_json, grading_json, score_total, score_p1, score_p2, score_p3,
        duration_sec, submitted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      subRecord.id, subRecord.exam_code, subRecord.student_name, subRecord.student_class, subRecord.student_sbd,
      JSON.stringify(subRecord.answers), JSON.stringify(subRecord.grading),
      subRecord.score_total, subRecord.score_p1, subRecord.score_p2, subRecord.score_p3,
      subRecord.duration_sec, subRecord.submitted_at
    ).run();

    const essayAtt = ex.result_mode === "immediate" ? await getExamAttachmentMeta(env.DB, code) : null;
    const includeQuestions = !Boolean(body.omit_questions);
    return jsonResp(formatStudentResult(ex, subRecord, essayAtt, includeQuestions));
  }

  if (method === "GET" && segments.length === 4 && segments[0] === "exams" && segments[2] === "submissions") {
    const code = decodeURIComponent(segments[1]).trim().toLowerCase();
    const subId = decodeURIComponent(segments[3]).trim().toLowerCase();
    const ex = hydrateExam(await env.DB.prepare("SELECT * FROM exams WHERE code = ?").bind(code).first());
    const sub = hydrateSub(await env.DB.prepare("SELECT * FROM submissions WHERE id = ?").bind(subId).first());
    if (!ex || !sub || sub.exam_code !== ex.code) return errResp("Không tìm thấy phiếu kết quả.", 404);
    const essayAtt = await getExamAttachmentMeta(env.DB, code);
    return jsonResp(formatStudentResult(ex, sub, essayAtt));
  }

  // GET /api/exams/:code/essay-key — download/open essay answer file
  if (method === "GET" && segments.length === 3 && segments[0] === "exams" && segments[2] === "essay-key") {
    const code = decodeURIComponent(segments[1]).trim().toLowerCase();
    const ex = hydrateExam(await env.DB.prepare("SELECT * FROM exams WHERE code = ?").bind(code).first());
    if (!ex) return errResp("Không tìm thấy mã đề.", 404);
    const urlObj = new URL(request.url);
    const qTok = (urlObj.searchParams.get("token") || "").trim();
    const authReq = qTok
      ? new Request(request.url, { headers: { Authorization: `Bearer ${qTok}` } })
      : request;
    const staffUser = await verifyAuth(authReq, env);
    let allowed = Boolean(staffUser && canViewExam(staffUser, ex));
    if (!allowed) {
      const subId = (urlObj.searchParams.get("sub") || "").trim().toLowerCase();
      if (!subId) return errResp("Cần nộp bài trước khi xem Đáp án Tự luận.", 403);
      if (ex.result_mode !== "immediate") return errResp("Giáo viên hiện đang ẩn đáp án chi tiết của đề này.", 403);
      const subRow = await env.DB.prepare("SELECT id, exam_code FROM submissions WHERE id = ?").bind(subId).first();
      if (!subRow || subRow.exam_code !== ex.code) return errResp("Không tìm thấy bài nộp hợp lệ.", 403);
      allowed = true;
    }
    const meta = await getExamAttachmentMeta(env.DB, code);
    if (!meta) return errResp("Đề này chưa đính kèm file Đáp án Tự luận.", 404);
    const { results: chunks } = await env.DB.prepare(
      "SELECT data_b64 FROM exam_attachment_chunks WHERE exam_code = ? ORDER BY chunk_index ASC"
    ).bind(code).all();
    const fullB64 = (chunks || []).map((c) => c.data_b64 || "").join("");
    const rawBytes = base64ToBytes(fullB64);
    const safeName = encodeURIComponent(meta.filename).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
    const asciiName = String(meta.filename || "dap-an-tu-luan")
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .replace(/[đĐ]/g, "d")
      .replace(/[^A-Za-z0-9._-]+/g, "_")
      .replace(/^_+|_+$/g, "") || "dap-an-tu-luan";
    return new Response(rawBytes, {
      status: 200,
      headers: {
        "Content-Type": meta.mime_type || "application/octet-stream",
        "Content-Disposition": `inline; filename="${asciiName}"; filename*=UTF-8''${safeName}`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  // --- Authenticated Teacher & Super Admin Routes ---
  if (segments[0] === "admin" || segments[0] === "super") {
    const user = await verifyAuth(request, env);
    if (!user) return errResp("Chưa đăng nhập hoặc phiên đã hết hạn.", 401);

    // === SUPER ADMIN ONLY ROUTES ===
    if (segments[0] === "super") {
      if (user.role !== "super") return errResp("Chức năng này chỉ dành cho Quản trị tối cao.", 403);

      // GET /api/super/stats — D1 usage & heaviest exams
      if (method === "GET" && segments[1] === "stats") {
        const tCount = await env.DB.prepare("SELECT COUNT(*) AS c FROM teachers").first();
        const eStat = await env.DB.prepare(
          "SELECT COUNT(*) AS c, COALESCE(SUM(LENGTH(exam_data_json) + LENGTH(answer_key_json) + LENGTH(solutions_json)), 0) AS bytes FROM exams"
        ).first();
        const sStat = await env.DB.prepare(
          "SELECT COUNT(*) AS c, COALESCE(SUM(LENGTH(answers_json) + LENGTH(grading_json)), 0) AS bytes FROM submissions"
        ).first();
        const orphan = await env.DB.prepare(
          "SELECT COUNT(*) AS c FROM submissions WHERE exam_code NOT IN (SELECT code FROM exams)"
        ).first();
        const { results: heavyExams } = await env.DB.prepare(
          `SELECT e.code, e.title, e.subject, e.owner_id, e.created_at,
                  (LENGTH(e.exam_data_json) + LENGTH(e.answer_key_json) + LENGTH(e.solutions_json)) AS exam_bytes,
                  (SELECT COUNT(*) FROM submissions s WHERE s.exam_code = e.code) AS sub_count,
                  (SELECT COALESCE(SUM(LENGTH(s.answers_json) + LENGTH(s.grading_json)), 0) FROM submissions s WHERE s.exam_code = e.code) AS sub_bytes
           FROM exams e
           ORDER BY (exam_bytes + sub_bytes) DESC
           LIMIT 20`
        ).all();

        const totalBytes = (eStat?.bytes || 0) + (sStat?.bytes || 0);
        return jsonResp({
          teacher_count: tCount?.c || 0,
          exam_count: eStat?.c || 0,
          submission_count: sStat?.c || 0,
          orphan_submissions: orphan?.c || 0,
          exam_bytes: eStat?.bytes || 0,
          submission_bytes: sStat?.bytes || 0,
          total_bytes: totalBytes,
          quota_bytes: 5 * 1024 * 1024 * 1024,
          heavy_exams: heavyExams || [],
        });
      }

      // GET /api/super/subjects — list all subjects in canonical sort_order with exam counts
      if (method === "GET" && segments.length === 2 && segments[1] === "subjects") {
        const { results } = await env.DB.prepare(
          `SELECT s.slug, s.name, s.sort_order, s.created_at,
                  (SELECT COUNT(*) FROM exams e WHERE LOWER(TRIM(e.subject)) = LOWER(TRIM(s.name))) AS exam_count
           FROM subjects s ORDER BY s.sort_order ASC, s.name COLLATE NOCASE ASC`
        ).all();
        return jsonResp({ subjects: results || [] });
      }

      // POST /api/super/subjects — create a new subject at the end (Super Admin ONLY)
      if (method === "POST" && segments.length === 2 && segments[1] === "subjects") {
        const body = await request.json().catch(() => ({}));
        const name = String(body.name || "").trim().replace(/\s+/g, " ").slice(0, 80);
        if (!name) return errResp("Vui lòng nhập tên môn học.", 400);
        const slug = slugifySubject(name);
        const dup = await env.DB.prepare(
          "SELECT slug, name FROM subjects WHERE slug = ? OR LOWER(TRIM(name)) = LOWER(TRIM(?))"
        ).bind(slug, name).first();
        if (dup) return errResp(`Môn học "${dup.name}" đã tồn tại.`, 409);
        const maxRow = await env.DB.prepare("SELECT COALESCE(MAX(sort_order), 0) AS m FROM subjects").first();
        const nextOrd = Number(maxRow?.m || 0) + 1;
        const now = nowIso();
        await env.DB.prepare("INSERT INTO subjects (slug, name, sort_order, created_at) VALUES (?, ?, ?, ?)")
          .bind(slug, name, nextOrd, now).run();
        return jsonResp({ status: "created", slug, name, sort_order: nextOrd, created_at: now });
      }

      // POST /api/super/subjects/reorder — bulk drag-and-drop reorder in one request (Super Admin ONLY)
      if (method === "POST" && segments.length === 3 && segments[1] === "subjects" && segments[2] === "reorder") {
        const body = await request.json().catch(() => ({}));
        const reqSlugs = Array.isArray(body.slugs)
          ? body.slugs.map((s) => String(s || "").trim().toLowerCase()).filter(Boolean)
          : [];
        if (!reqSlugs.length) return errResp("Danh sách thứ tự môn học không hợp lệ.", 400);

        const { results: allRows } = await env.DB.prepare(
          "SELECT slug FROM subjects ORDER BY sort_order ASC, name COLLATE NOCASE ASC"
        ).all();
        const existingSlugs = (allRows || []).map((r) => r.slug);
        const existingSet = new Set(existingSlugs);

        const ordered = [];
        const seen = new Set();
        for (const s of reqSlugs) {
          if (existingSet.has(s) && !seen.has(s)) {
            seen.add(s);
            ordered.push(s);
          }
        }
        for (const s of existingSlugs) {
          if (!seen.has(s)) {
            seen.add(s);
            ordered.push(s);
          }
        }

        const stmts = ordered.map((slug, idx) =>
          env.DB.prepare("UPDATE subjects SET sort_order = ? WHERE slug = ?").bind(idx + 1, slug)
        );
        if (stmts.length) {
          if (typeof env.DB.batch === "function") {
            await env.DB.batch(stmts);
          } else {
            for (const st of stmts) await st.run();
          }
        }
        return jsonResp({ status: "reordered", slugs: ordered });
      }

      // PATCH /api/super/subjects/:slug — reorder (move: up/down) OR rename & sync exams/teachers (Super Admin ONLY)
      if (method === "PATCH" && segments.length === 3 && segments[1] === "subjects") {
        const oldSlug = decodeURIComponent(segments[2]).trim().toLowerCase();
        const existingSubj = await env.DB.prepare(
          "SELECT slug, name, sort_order, created_at FROM subjects WHERE slug = ?"
        ).bind(oldSlug).first();
        if (!existingSubj) return errResp("Không tìm thấy môn học.", 404);
        const body = await request.json().catch(() => ({}));

        if (body.move === "up" || body.move === "down") {
          const { results: allRows } = await env.DB.prepare(
            "SELECT slug FROM subjects ORDER BY sort_order ASC, name COLLATE NOCASE ASC"
          ).all();
          const slugs = (allRows || []).map((r) => r.slug);
          const idx = slugs.indexOf(oldSlug);
          if (idx >= 0) {
            const targetIdx = body.move === "up" ? idx - 1 : idx + 1;
            if (targetIdx >= 0 && targetIdx < slugs.length) {
              const tmp = slugs[idx];
              slugs[idx] = slugs[targetIdx];
              slugs[targetIdx] = tmp;
              for (let k = 0; k < slugs.length; k++) {
                await env.DB.prepare("UPDATE subjects SET sort_order = ? WHERE slug = ?")
                  .bind(k + 1, slugs[k]).run();
              }
            }
          }
          return jsonResp({ status: "reordered", slug: oldSlug, move: body.move });
        }

        const newName = String(body.name || "").trim().replace(/\s+/g, " ").slice(0, 80);
        if (!newName) return errResp("Vui lòng nhập tên môn học mới.", 400);
        const newSlug = slugifySubject(newName);
        const dup = await env.DB.prepare(
          "SELECT slug, name FROM subjects WHERE (slug = ? OR LOWER(TRIM(name)) = LOWER(TRIM(?))) AND slug != ?"
        ).bind(newSlug, newName, oldSlug).first();
        if (dup) return errResp(`Môn học "${dup.name}" đã tồn tại.`, 409);

        if (newSlug === oldSlug) {
          await env.DB.prepare("UPDATE subjects SET name = ? WHERE slug = ?").bind(newName, oldSlug).run();
        } else {
          await env.DB.prepare("INSERT INTO subjects (slug, name, sort_order, created_at) VALUES (?, ?, ?, ?)")
            .bind(newSlug, newName, existingSubj.sort_order ?? 999, existingSubj.created_at || nowIso()).run();
          await env.DB.prepare("DELETE FROM subjects WHERE slug = ?").bind(oldSlug).run();
        }
        await env.DB.prepare(
          "UPDATE exams SET subject = ? WHERE LOWER(TRIM(subject)) = LOWER(TRIM(?))"
        ).bind(newName, existingSubj.name).run();
        await env.DB.prepare(
          "UPDATE teachers SET subject = ? WHERE LOWER(TRIM(subject)) = LOWER(TRIM(?))"
        ).bind(newName, existingSubj.name).run();
        return jsonResp({ status: "updated", old_slug: oldSlug, slug: newSlug, old_name: existingSubj.name, name: newName });
      }

      // DELETE /api/super/subjects/:slug — remove subject from master list (keeps existing exams intact)
      if (method === "DELETE" && segments.length === 3 && segments[1] === "subjects") {
        const slug = decodeURIComponent(segments[2]).trim().toLowerCase();
        const existingSubj = await env.DB.prepare("SELECT slug, name FROM subjects WHERE slug = ?").bind(slug).first();
        if (!existingSubj) return errResp("Không tìm thấy môn học cần xóa.", 404);
        await env.DB.prepare("DELETE FROM subjects WHERE slug = ?").bind(slug).run();
        return jsonResp({ status: "deleted", slug, name: existingSubj.name });
      }

      // GET /api/super/teachers
      if (method === "GET" && segments.length === 2 && segments[1] === "teachers") {
        const { results } = await env.DB.prepare(
          `SELECT t.username, t.full_name, t.subject, t.phone, t.email, t.note, t.is_active, t.created_at, t.last_login_at,
                  (SELECT COUNT(*) FROM exams e WHERE e.owner_id = t.username) AS exam_count
           FROM teachers t ORDER BY t.created_at DESC`
        ).all();
        return jsonResp({ teachers: results || [] });
      }

      // POST /api/super/teachers — create teacher
      if (method === "POST" && segments.length === 2 && segments[1] === "teachers") {
        const body = await request.json().catch(() => ({}));
        const uname = String(body.username || "").trim().toLowerCase().replace(/[^a-z0-9._-]/g, "");
        const fullName = String(body.full_name || "").trim();
        const subject = String(body.subject || "").trim();
        const password = String(body.password || "").trim();
        if (uname.length < 3 || uname === "admin") {
          return errResp("Tên đăng nhập tối thiểu 3 ký tự (chữ thường/số) và không trùng 'admin'.", 400);
        }
        if (!fullName || password.length < 4) {
          return errResp("Vui lòng nhập Họ tên giáo viên và mật khẩu tối thiểu 4 ký tự.", 400);
        }
        const exists = await env.DB.prepare("SELECT username FROM teachers WHERE username = ?").bind(uname).first();
        if (exists) return errResp("Tên đăng nhập giáo viên đã tồn tại.", 409);

        const passHash = await hashPassword(password);
        await env.DB.prepare(
          "INSERT INTO teachers (username, full_name, subject, pass_hash, is_active, created_at) VALUES (?, ?, ?, ?, 1, ?)"
        ).bind(uname, fullName, subject, passHash, nowIso()).run();
        return jsonResp({ status: "created", username: uname });
      }

      // PATCH /api/super/teachers/:username — rename username, toggle active, edit info, or reset password
      if (method === "PATCH" && segments.length === 3 && segments[1] === "teachers") {
        const uname = decodeURIComponent(segments[2]).trim().toLowerCase();
        const t = await env.DB.prepare("SELECT * FROM teachers WHERE username = ?").bind(uname).first();
        if (!t) return errResp("Không tìm thấy tài khoản giáo viên.", 404);
        const body = await request.json().catch(() => ({}));
        const newActive = typeof body.is_active === "boolean" ? (body.is_active ? 1 : 0) : t.is_active;
        const newName = body.full_name !== undefined && String(body.full_name).trim() ? String(body.full_name).trim() : t.full_name;
        const newSubj = body.subject !== undefined ? String(body.subject).trim() : (t.subject || "");
        const newPhone = body.phone !== undefined ? String(body.phone).trim().slice(0, 32) : (t.phone || "");
        const newEmail = body.email !== undefined ? String(body.email).trim().slice(0, 120) : (t.email || "");
        const newNote = body.note !== undefined ? String(body.note).trim().slice(0, 240) : (t.note || "");
        let newHash = t.pass_hash;
        if (body.password !== undefined) {
          const pw = String(body.password || "").trim();
          if (pw.length > 0 && pw.length < 4) {
            return errResp("Mật khẩu mới phải có tối thiểu 4 ký tự (hoặc để trống để giữ nguyên mật khẩu cũ).", 400);
          }
          if (pw.length >= 4) {
            newHash = await hashPassword(pw);
          }
        }
        let finalUname = uname;
        if (body.new_username !== undefined) {
          const candidate = String(body.new_username || "").trim().toLowerCase().replace(/[^a-z0-9._-]/g, "");
          if (candidate.length < 3 || candidate === "admin") {
            return errResp("Tên đăng nhập mới tối thiểu 3 ký tự (chữ thường/số, không dấu) và không trùng 'admin'.", 400);
          }
          if (candidate !== uname) {
            const dup = await env.DB.prepare("SELECT username FROM teachers WHERE username = ?").bind(candidate).first();
            if (dup) return errResp(`Tên đăng nhập "${candidate}" đã tồn tại.`, 409);
            finalUname = candidate;
          }
        }
        if (finalUname !== uname) {
          await env.DB.prepare(
            "UPDATE teachers SET username = ?, full_name = ?, subject = ?, phone = ?, email = ?, note = ?, pass_hash = ?, is_active = ? WHERE username = ?"
          ).bind(finalUname, newName, newSubj, newPhone, newEmail, newNote, newHash, newActive, uname).run();
          await env.DB.prepare(
            "UPDATE exams SET owner_id = ? WHERE LOWER(TRIM(owner_id)) = ?"
          ).bind(finalUname, uname).run();
          const { results: sharedRows } = await env.DB.prepare(
            "SELECT code, shared_with_json FROM exams WHERE shared_with_json LIKE ?"
          ).bind(`%${uname}%`).all();
          const updStmts = [];
          for (const row of (sharedRows || [])) {
            const arr = parseSharedWith(row.shared_with_json);
            if (arr.includes(uname)) {
              const nextArr = parseSharedWith(arr.map((u) => (u === uname ? finalUname : u)));
              updStmts.push(
                env.DB.prepare("UPDATE exams SET shared_with_json = ? WHERE code = ?")
                  .bind(JSON.stringify(nextArr), row.code)
              );
            }
          }
          if (updStmts.length) await env.DB.batch(updStmts);
        } else {
          await env.DB.prepare(
            "UPDATE teachers SET full_name = ?, subject = ?, phone = ?, email = ?, note = ?, pass_hash = ?, is_active = ? WHERE username = ?"
          ).bind(newName, newSubj, newPhone, newEmail, newNote, newHash, newActive, uname).run();
        }
        return jsonResp({ status: "updated", username: finalUname, old_username: uname });
      }

      // DELETE /api/super/teachers/:username
      if (method === "DELETE" && segments.length === 3 && segments[1] === "teachers") {
        const uname = decodeURIComponent(segments[2]).trim().toLowerCase();
        await env.DB.prepare("UPDATE exams SET owner_id = 'admin' WHERE LOWER(TRIM(owner_id)) = ?").bind(uname).run();
        await env.DB.prepare("DELETE FROM teachers WHERE LOWER(TRIM(username)) = ?").bind(uname).run();
        return jsonResp({ status: "deleted", username: uname });
      }

      // DELETE /api/super/submissions/:subId (Super Admin ONLY — teachers cannot delete student submissions)
      if (method === "DELETE" && segments.length === 3 && segments[1] === "submissions") {
        const subId = decodeURIComponent(segments[2]).trim().toLowerCase();
        const existingSub = await env.DB.prepare("SELECT id, exam_code, student_name FROM submissions WHERE id = ?").bind(subId).first();
        if (!existingSub) return errResp("Không tìm thấy bài làm cần xóa.", 404);
        await env.DB.prepare("DELETE FROM submissions WHERE id = ?").bind(subId).run();
        return jsonResp({ status: "deleted", id: subId, exam_code: existingSub.exam_code, student_name: existingSub.student_name });
      }

      // POST /api/super/cleanup — safe D1 cleanup actions
      if (method === "POST" && segments[1] === "cleanup") {
        const body = await request.json().catch(() => ({}));
        const action = String(body.action || "");
        const days = Math.max(1, parseInt(body.days, 10) || 90);
        const cutoff = new Date(Date.now() - days * 86400 * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");

        if (action === "old_submissions") {
          const res = await env.DB.prepare("DELETE FROM submissions WHERE submitted_at < ?").bind(cutoff).run();
          return jsonResp({ status: "ok", deleted: res.meta?.changes || 0, message: `Đã dọn ${res.meta?.changes || 0} bài nộp cũ hơn ${days} ngày.` });
        }
        if (action === "empty_old_exams") {
          const res = await env.DB.prepare(
            "DELETE FROM exams WHERE created_at < ? AND code NOT IN (SELECT DISTINCT exam_code FROM submissions)"
          ).bind(cutoff).run();
          await env.DB.prepare("DELETE FROM exam_attachment_chunks WHERE exam_code NOT IN (SELECT code FROM exams)").run();
          await env.DB.prepare("DELETE FROM exam_attachments WHERE exam_code NOT IN (SELECT code FROM exams)").run();
          return jsonResp({ status: "ok", deleted: res.meta?.changes || 0, message: `Đã dọn ${res.meta?.changes || 0} đề nháp (0 bài nộp) cũ hơn ${days} ngày.` });
        }
        if (action === "old_exams_and_subs") {
          const r1 = await env.DB.prepare(
            "DELETE FROM submissions WHERE exam_code IN (SELECT code FROM exams WHERE created_at < ?)"
          ).bind(cutoff).run();
          const r2 = await env.DB.prepare("DELETE FROM exams WHERE created_at < ?").bind(cutoff).run();
          await env.DB.prepare("DELETE FROM exam_attachment_chunks WHERE exam_code NOT IN (SELECT code FROM exams)").run();
          await env.DB.prepare("DELETE FROM exam_attachments WHERE exam_code NOT IN (SELECT code FROM exams)").run();
          return jsonResp({
            status: "ok",
            deleted: (r1.meta?.changes || 0) + (r2.meta?.changes || 0),
            message: `Đã dọn ${r2.meta?.changes || 0} đề và ${r1.meta?.changes || 0} bài nộp cũ hơn ${days} ngày.`,
          });
        }
        if (action === "orphan_submissions") {
          const res = await env.DB.prepare(
            "DELETE FROM submissions WHERE exam_code NOT IN (SELECT code FROM exams)"
          ).run();
          return jsonResp({ status: "ok", deleted: res.meta?.changes || 0, message: `Đã dọn ${res.meta?.changes || 0} bài nộp mồ côi.` });
        }
        if (action === "clear_exam_submissions" && body.exam_code) {
          const ec = String(body.exam_code).trim().toLowerCase();
          const res = await env.DB.prepare("DELETE FROM submissions WHERE exam_code = ?").bind(ec).run();
          return jsonResp({ status: "ok", deleted: res.meta?.changes || 0, message: `Đã dọn ${res.meta?.changes || 0} bài nộp của đề ${ec} (vẫn giữ nguyên đề gốc).` });
        }
        return errResp("Lệnh dọn dẹp không hợp lệ.", 400);
      }

      // GET /api/super/backup.json — full system metadata & scores backup before cleanup
      if (method === "GET" && segments[1] === "backup.json") {
        const { results: subjects } = await env.DB.prepare("SELECT slug, name, sort_order, created_at FROM subjects ORDER BY sort_order ASC, name COLLATE NOCASE ASC").all();
        const { results: teachers } = await env.DB.prepare("SELECT username, full_name, subject, is_active, created_at FROM teachers").all();
        const { results: exams } = await env.DB.prepare("SELECT code, title, subject, grade, max_attempts, shuffle_questions, open_at, close_at, owner_id, duration_min, result_mode, scoring_json, created_at FROM exams").all();
        const { results: subs } = await env.DB.prepare("SELECT id, exam_code, student_name, student_class, student_sbd, score_total, score_p1, score_p2, score_p3, duration_sec, submitted_at FROM submissions").all();
        const payload = JSON.stringify({
          exported_at: nowIso(),
          version: APP_VERSION,
          subjects: subjects || [],
          teachers: teachers || [],
          exams: exams || [],
          submissions: subs || [],
        }, null, 2);
        return new Response(payload, {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Disposition": `attachment; filename="lambai_backup_${nowIso().slice(0, 10)}.json"`,
          },
        });
      }

      return errResp("Không tìm thấy endpoint Quản trị tối cao.", 404);
    }

    // === TEACHER & SUPER ADMIN EXAM ROUTES (/api/admin/...) ===
    if (method === "POST" && segments.length === 2 && segments[1] === "change-password") {
      if (user.role !== "teacher") {
        return errResp("Tài khoản Quản trị tối cao đổi mã PIN trong cấu hình biến môi trường Cloudflare.", 400);
      }
      const body = await request.json().catch(() => ({}));
      const oldPass = String(body.old_password || "").trim();
      const newPass = String(body.new_password || "").trim();
      if (!oldPass || newPass.length < 4) {
        return errResp("Vui lòng nhập mật khẩu hiện tại và mật khẩu mới (tối thiểu 4 ký tự).", 400);
      }
      const tRow = await env.DB.prepare("SELECT username, pass_hash FROM teachers WHERE LOWER(TRIM(username)) = ?")
        .bind(normOwner(user.username)).first();
      if (!tRow) return errResp("Không tìm thấy tài khoản giáo viên.", 404);
      if (!(await verifyPassword(oldPass, tRow.pass_hash))) {
        return errResp("Mật khẩu hiện tại không đúng.", 400);
      }
      const newHash = await hashPassword(newPass);
      await env.DB.prepare("UPDATE teachers SET pass_hash = ? WHERE username = ?")
        .bind(newHash, tRow.username).run();
      return jsonResp({ status: "ok", message: "Đã đổi mật khẩu thành công." });
    }

    if (method === "GET" && segments.length === 2 && segments[1] === "subjects") {
      const { results } = await env.DB.prepare(
        "SELECT slug, name, sort_order, created_at FROM subjects ORDER BY sort_order ASC, name COLLATE NOCASE ASC"
      ).all();
      let teacherSubject = "";
      if (user.role === "teacher") {
        const tRow = await env.DB.prepare("SELECT subject FROM teachers WHERE LOWER(TRIM(username)) = ?")
          .bind(normOwner(user.username)).first();
        teacherSubject = (tRow && tRow.subject) || "";
      }
      return jsonResp({ subjects: results || [], teacher_subject: teacherSubject });
    }
    if (method === "GET" && segments.length === 2 && segments[1] === "exams") {
      const uname = normOwner(user.username);
      const sql = user.role === "super"
        ? `SELECT e.code, e.title, e.subject, e.grade, e.max_attempts, e.shuffle_questions, e.open_at, e.close_at,
                  e.owner_id, e.shared_with_json, e.duration_min, e.result_mode, e.is_active,
                  e.scoring_json, e.created_at, e.updated_at,
                  COALESCE(sc.submission_count, 0) AS submission_count,
                  a.filename AS essay_filename, a.mime_type AS essay_mime, a.size_bytes AS essay_size
           FROM exams e
           LEFT JOIN (SELECT exam_code, COUNT(*) AS submission_count FROM submissions GROUP BY exam_code) sc ON sc.exam_code = e.code
           LEFT JOIN exam_attachments a ON a.exam_code = e.code
           ORDER BY e.created_at DESC`
        : `SELECT e.code, e.title, e.subject, e.grade, e.max_attempts, e.shuffle_questions, e.open_at, e.close_at,
                  e.owner_id, e.shared_with_json, e.duration_min, e.result_mode, e.is_active,
                  e.scoring_json, e.created_at, e.updated_at,
                  COALESCE(sc.submission_count, 0) AS submission_count,
                  a.filename AS essay_filename, a.mime_type AS essay_mime, a.size_bytes AS essay_size
           FROM exams e
           LEFT JOIN (SELECT exam_code, COUNT(*) AS submission_count FROM submissions GROUP BY exam_code) sc ON sc.exam_code = e.code
           LEFT JOIN exam_attachments a ON a.exam_code = e.code
           WHERE LOWER(TRIM(e.owner_id)) = ? OR LOWER(COALESCE(e.shared_with_json, '[]')) LIKE ?
           ORDER BY e.created_at DESC`;
      const stmt = env.DB.prepare(sql);
      const { results } = user.role === "super"
        ? await stmt.all()
        : await stmt.bind(uname, `%"${uname}"%`).all();
      const exams = (results || [])
        .filter((r) => user.role === "super" || canViewExam(user, r))
        .map((r) => {
          const own = r.owner_id || "admin";
          const shared = parseSharedWith(r.shared_with_json);
          const isOwner = user.role === "super" || normOwner(own) === uname;
          return {
            code: r.code, title: r.title, subject: r.subject || "", grade: r.grade || "",
            max_attempts: Number(r.max_attempts || 0), shuffle_questions: Boolean(r.shuffle_questions),
            open_at: r.open_at || "", close_at: r.close_at || "",
            owner_id: own,
            shared_with: shared,
            is_shared: user.role !== "super" && !isOwner,
            can_manage: true,
            can_delete: isOwner,
            duration_min: r.duration_min, result_mode: r.result_mode,
            is_active: Boolean(r.is_active), scoring: JSON.parse(r.scoring_json),
            submission_count: r.submission_count || 0,
            essay_key: r.essay_filename ? { filename: r.essay_filename, mime_type: r.essay_mime || "", size_bytes: Number(r.essay_size || 0) } : null,
            created_at: r.created_at, updated_at: r.updated_at,
          };
        });
      return jsonResp({ exams, storage: "cloudflare_d1", role: user.role, username: user.username });
    }

    if (method === "POST" && segments.length === 2 && segments[1] === "exams") {
      const body = await request.json().catch(() => ({}));
      let code = String(body.code || "").trim().replace(/[^a-zA-Z0-9_-]/g, "").toLowerCase();
      if (code.length < 3) code = randomHex(3);
      const existing = await env.DB.prepare("SELECT owner_id FROM exams WHERE code = ?").bind(code).first();
      if (existing && user.role !== "super" && normOwner(existing.owner_id) !== normOwner(user.username)) {
        return errResp("Mã đề này đã thuộc về giáo viên khác. Vui lòng chọn mã đề khác.", 403);
      }

      const title = String(body.title || "Đề thi").trim().slice(0, 200);
      const subject = String(body.subject || "").trim().slice(0, 80);
      const grade = String(body.grade || "").trim().slice(0, 20);
      const maxAttempts = Number(body.max_attempts) === 1 ? 1 : 0;
      const shuffleQuestions = body.shuffle_questions ? 1 : 0;
      const openAt = normIsoOrEmpty(body.open_at);
      const closeAt = normIsoOrEmpty(body.close_at);
      if (openAt && closeAt && Date.parse(closeAt) <= Date.parse(openAt)) {
        return errResp("Giờ đóng đề phải sau giờ mở đề.", 400);
      }
      const durationMin = Math.min(360, Math.max(1, parseInt(body.duration_min, 10) || 60));
      const resultMode = ["immediate", "score_only", "locked"].includes(body.result_mode) ? body.result_mode : "immediate";
      const now = nowIso();
      const ownerId = existing ? normOwner(existing.owner_id) : normOwner(user.username);

      await env.DB.prepare(
        `INSERT INTO exams (
          code, title, subject, grade, max_attempts, shuffle_questions, open_at, close_at,
          owner_id, duration_min, result_mode,
          scoring_json, exam_data_json, answer_key_json, solutions_json,
          is_active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
        ON CONFLICT(code) DO UPDATE SET
          title = excluded.title,
          subject = excluded.subject,
          grade = excluded.grade,
          max_attempts = excluded.max_attempts,
          shuffle_questions = excluded.shuffle_questions,
          open_at = excluded.open_at,
          close_at = excluded.close_at,
          duration_min = excluded.duration_min,
          result_mode = excluded.result_mode,
          scoring_json = excluded.scoring_json,
          exam_data_json = excluded.exam_data_json,
          answer_key_json = excluded.answer_key_json,
          solutions_json = excluded.solutions_json,
          updated_at = excluded.updated_at`
      ).bind(
        code, title, subject, grade, maxAttempts, shuffleQuestions, openAt, closeAt,
        ownerId, durationMin, resultMode,
        JSON.stringify(body.scoring || {}), JSON.stringify(body.exam_data || {}),
        JSON.stringify(body.answer_key || {}), JSON.stringify(body.solutions || {}),
        now, now
      ).run();

      await purgeExamCache(request, code);
      return jsonResp({
        code, title, subject, grade, max_attempts: maxAttempts,
        shuffle_questions: Boolean(shuffleQuestions), open_at: openAt, close_at: closeAt,
        owner_id: ownerId, updated_at: now,
        student_url: `https://lambai.chamthi.io.vn/?de=${encodeURIComponent(code)}`,
      });
    }

    if (method === "PATCH" && segments.length === 3 && segments[1] === "exams") {
      const code = decodeURIComponent(segments[2]).trim().toLowerCase();
      const exRow = await env.DB.prepare(
        `SELECT code, title, subject, grade, max_attempts, shuffle_questions, open_at, close_at,
                owner_id, shared_with_json, duration_min, result_mode, is_active, answer_key_json
         FROM exams WHERE code = ?`
      ).bind(code).first();
      if (!exRow) return errResp("Không tìm thấy mã đề.", 404);
      if (!canViewExam(user, exRow)) return errResp("Bạn không có quyền sửa đề này.", 403);
      const body = await request.json().catch(() => ({}));
      const newTitle = body.title !== undefined && String(body.title).trim() ? String(body.title).trim().slice(0, 200) : exRow.title;
      const newMode = ["immediate", "score_only", "locked"].includes(body.result_mode) ? body.result_mode : exRow.result_mode;
      const newActive = typeof body.is_active === "boolean" ? (body.is_active ? 1 : 0) : exRow.is_active;
      const newDur = body.duration_min ? Math.min(360, Math.max(1, parseInt(body.duration_min, 10))) : exRow.duration_min;
      const newSubj = body.subject !== undefined ? String(body.subject || "").trim().slice(0, 80) : (exRow.subject || "");
      const newGrade = body.grade !== undefined ? String(body.grade || "").trim().slice(0, 20) : (exRow.grade || "");
      const newMaxAtt = body.max_attempts !== undefined ? (Number(body.max_attempts) === 1 ? 1 : 0) : Number(exRow.max_attempts || 0);
      const newShuf = body.shuffle_questions !== undefined ? (body.shuffle_questions ? 1 : 0) : Number(exRow.shuffle_questions || 0);
      const newOpenAt = body.open_at !== undefined ? normIsoOrEmpty(body.open_at) : (exRow.open_at || "");
      const newCloseAt = body.close_at !== undefined ? normIsoOrEmpty(body.close_at) : (exRow.close_at || "");
      if (newOpenAt && newCloseAt && Date.parse(newCloseAt) <= Date.parse(newOpenAt)) {
        return errResp("Giờ đóng đề phải sau giờ mở đề.", 400);
      }
      let newOwner = exRow.owner_id || "admin";
      let newSharedArr = parseSharedWith(exRow.shared_with_json);
      if (user.role === "super") {
        if (body.owner_id !== undefined) {
          const cand = normOwner(body.owner_id);
          if (cand !== "admin") {
            const tExists = await env.DB.prepare("SELECT username FROM teachers WHERE LOWER(TRIM(username)) = ?").bind(cand).first();
            if (!tExists) return errResp(`Không tìm thấy giáo viên '${cand}'.`, 400);
            newOwner = tExists.username;
          } else {
            newOwner = "admin";
          }
        }
        if (body.shared_with !== undefined) {
          const rawList = parseSharedWith(body.shared_with).filter((u) => u !== normOwner(newOwner));
          if (rawList.length) {
            const { results: allT } = await env.DB.prepare("SELECT username FROM teachers").all();
            const validSet = new Set((allT || []).map((t) => normOwner(t.username)));
            newSharedArr = rawList.filter((u) => validSet.has(u));
          } else {
            newSharedArr = [];
          }
        } else {
          newSharedArr = newSharedArr.filter((u) => u !== normOwner(newOwner));
        }
      }
      const newSharedJson = JSON.stringify(newSharedArr);
      const hasNewAk = body.answer_key && typeof body.answer_key === "object" && !Array.isArray(body.answer_key);
      const newAkJson = hasNewAk ? JSON.stringify({
        part1: (body.answer_key.part1 && typeof body.answer_key.part1 === "object") ? body.answer_key.part1 : {},
        part2: (body.answer_key.part2 && typeof body.answer_key.part2 === "object") ? body.answer_key.part2 : {},
        part3: (body.answer_key.part3 && typeof body.answer_key.part3 === "object") ? body.answer_key.part3 : {},
      }) : exRow.answer_key_json;
      await env.DB.prepare(
        `UPDATE exams
         SET title = ?, result_mode = ?, is_active = ?, duration_min = ?, subject = ?,
             grade = ?, max_attempts = ?, shuffle_questions = ?, open_at = ?, close_at = ?,
             owner_id = ?, shared_with_json = ?, answer_key_json = ?, updated_at = ?
         WHERE code = ?`
      ).bind(newTitle, newMode, newActive, newDur, newSubj, newGrade, newMaxAtt, newShuf, newOpenAt, newCloseAt, newOwner, newSharedJson, newAkJson, nowIso(), code).run();
      let regradedCount = 0;
      if (hasNewAk) {
        const heavyRow = await env.DB.prepare(
          "SELECT scoring_json, exam_data_json, solutions_json FROM exams WHERE code = ?"
        ).bind(code).first();
        const updatedEx = hydrateExam({ ...exRow, ...(heavyRow || {}), answer_key_json: newAkJson });
        const { results: subs } = await env.DB.prepare(
          "SELECT id, answers_json FROM submissions WHERE exam_code = ?"
        ).bind(code).all();
        const stmts = [];
        for (const s of (subs || [])) {
          let ans = {};
          try { ans = JSON.parse(s.answers_json || "{}"); } catch {}
          const g = gradeSubmission(updatedEx, ans);
          stmts.push(
            env.DB.prepare("UPDATE submissions SET grading_json = ?, score_total = ?, score_p1 = ?, score_p2 = ?, score_p3 = ? WHERE id = ?")
              .bind(JSON.stringify(g), g.score_total, g.score_p1, g.score_p2, g.score_p3, s.id)
          );
          regradedCount++;
        }
        if (stmts.length) {
          for (let i = 0; i < stmts.length; i += 50) {
            await env.DB.batch(stmts.slice(i, i + 50));
          }
        }
      }
      await purgeExamCache(request, code);
      return jsonResp({
        status: "updated", code, regraded_count: regradedCount,
        is_active: Boolean(newActive), duration_min: newDur,
        title: newTitle, subject: newSubj, grade: newGrade,
        result_mode: newMode, max_attempts: newMaxAtt,
        shuffle_questions: Boolean(newShuf), open_at: newOpenAt, close_at: newCloseAt,
        owner_id: newOwner, shared_with: newSharedArr,
      });
    }

    if (method === "DELETE" && segments.length === 3 && segments[1] === "exams") {
      const code = decodeURIComponent(segments[2]).trim().toLowerCase();
      const exRow = await env.DB.prepare("SELECT owner_id FROM exams WHERE code = ?").bind(code).first();
      if (!exRow) return errResp("Không tìm thấy mã đề.", 404);
      if (!canManageExam(user, exRow)) return errResp("Bạn không có quyền xóa đề này.", 403);
      if (user.role !== "super") {
        const subCntRow = await env.DB.prepare("SELECT COUNT(*) AS cnt FROM submissions WHERE exam_code = ?").bind(code).first();
        if ((subCntRow?.cnt || 0) > 0) {
          return errResp("Đề đã có bài làm của học sinh, chỉ Quản trị mới được phép xóa. Giáo viên chỉ có thể bấm Khóa đề.", 403);
        }
      }
      const delStmts = [
        env.DB.prepare("DELETE FROM exam_attachment_chunks WHERE exam_code = ?").bind(code),
        env.DB.prepare("DELETE FROM exam_attachments WHERE exam_code = ?").bind(code),
        env.DB.prepare("DELETE FROM submissions WHERE exam_code = ?").bind(code),
        env.DB.prepare("DELETE FROM exams WHERE code = ?").bind(code),
      ];
      if (typeof env.DB.batch === "function") {
        await env.DB.batch(delStmts);
      } else {
        for (const st of delStmts) await st.run();
      }
      await purgeExamCache(request, code);
      return jsonResp({ status: "deleted", code });
    }

    // POST /api/admin/exams/:code/essay-key — upload or replace essay answer file (.pdf, .docx, .doc, image <= 10 MB)
    if (method === "POST" && segments.length === 4 && segments[1] === "exams" && segments[3] === "essay-key") {
      const code = decodeURIComponent(segments[2]).trim().toLowerCase();
      const exRow = await env.DB.prepare("SELECT owner_id, shared_with_json FROM exams WHERE code = ?").bind(code).first();
      if (!exRow) return errResp("Không tìm thấy mã đề.", 404);
      if (!canViewExam(user, exRow)) return errResp("Bạn không có quyền tải đáp án cho đề này.", 403);
      let filename = "";
      let mimeType = "";
      let rawBytes = null;
      const ctype = (request.headers.get("Content-Type") || "").toLowerCase();
      if (ctype.includes("multipart/form-data")) {
        const fd = await request.formData();
        const f = fd.get("file");
        if (!f || typeof f === "string") return errResp("Vui lòng chọn file Đáp án Tự luận.", 400);
        filename = String(f.name || "dap-an-tu-luan.pdf").trim().slice(0, 180);
        rawBytes = new Uint8Array(await f.arrayBuffer());
        mimeType = resolveEssayMime(filename, f.type);
      } else {
        const body = await request.json().catch(() => ({}));
        filename = String(body.filename || "").trim().slice(0, 180);
        mimeType = resolveEssayMime(filename, body.mime_type);
        if (body.data_b64) rawBytes = base64ToBytes(String(body.data_b64));
      }
      if (!mimeType) return errResp("Định dạng file không hỗ trợ. Chỉ nhận .PDF, .DOCX, .DOC hoặc ảnh (.PNG, .JPG, .WEBP).", 400);
      if (!rawBytes || !rawBytes.length) return errResp("File Đáp án Tự luận rỗng.", 400);
      if (rawBytes.length > ESSAY_MAX_BYTES) return errResp("File Đáp án Tự luận vượt quá giới hạn 10 MB.", 400);

      const fullB64 = bytesToBase64(rawBytes);
      const chunks = [];
      for (let i = 0; i < fullB64.length; i += ESSAY_CHUNK_B64) {
        chunks.push(fullB64.slice(i, i + ESSAY_CHUNK_B64));
      }
      await deleteExamAttachment(env.DB, code);
      const now = nowIso();
      await env.DB.prepare(
        "INSERT INTO exam_attachments (exam_code, filename, mime_type, size_bytes, chunk_count, updated_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).bind(code, filename, mimeType, rawBytes.length, chunks.length, now).run();
      for (let i = 0; i < chunks.length; i += 20) {
        const batch = chunks.slice(i, i + 20).map((c, j) =>
          env.DB.prepare("INSERT INTO exam_attachment_chunks (exam_code, chunk_index, data_b64) VALUES (?, ?, ?)")
            .bind(code, i + j, c)
        );
        await env.DB.batch(batch);
      }
      return jsonResp({ status: "uploaded", exam_code: code, filename, mime_type: mimeType, size_bytes: rawBytes.length });
    }

    // DELETE /api/admin/exams/:code/essay-key — remove essay answer file
    if (method === "DELETE" && segments.length === 4 && segments[1] === "exams" && segments[3] === "essay-key") {
      const code = decodeURIComponent(segments[2]).trim().toLowerCase();
      const exRow = await env.DB.prepare("SELECT owner_id, shared_with_json FROM exams WHERE code = ?").bind(code).first();
      if (!exRow) return errResp("Không tìm thấy mã đề.", 404);
      if (!canViewExam(user, exRow)) return errResp("Bạn không có quyền xóa đáp án của đề này.", 403);
      await deleteExamAttachment(env.DB, code);
      return jsonResp({ status: "deleted", exam_code: code });
    }

    if (method === "GET" && segments.length === 4 && segments[1] === "exams" && segments[3] === "results") {
      const code = decodeURIComponent(segments[2]).trim().toLowerCase();
      const urlObj = new URL(request.url);
      const viewMode = (urlObj.searchParams.get("view") || "").trim().toLowerCase();

      // Selective columns: omit heavy solutions_json when not needed (view=ak or view=results)
      const examCols = (viewMode === "ak" || viewMode === "results")
        ? `code, title, subject, grade, max_attempts, shuffle_questions, open_at, close_at,
           owner_id, shared_with_json, duration_min, result_mode, is_active,
           scoring_json, exam_data_json, answer_key_json`
        : `*`;
      const exRow = await env.DB.prepare(`SELECT ${examCols} FROM exams WHERE code = ?`).bind(code).first();
      const ex = hydrateExam(exRow);
      if (!ex) return errResp("Không tìm thấy mã đề.", 404);
      if (!canViewExam(user, ex)) return errResp("Bạn không có quyền xem kết quả đề này.", 403);

      const questions = (ex.exam_data && ex.exam_data.questions) || [];
      const examMeta = {
        code: ex.code, title: ex.title, subject: ex.subject || "", grade: ex.grade || "",
        max_attempts: ex.max_attempts || 0, shuffle_questions: Boolean(ex.shuffle_questions),
        open_at: ex.open_at || "", close_at: ex.close_at || "", owner_id: ex.owner_id,
        duration_min: ex.duration_min, result_mode: ex.result_mode,
        is_active: ex.is_active, scoring: ex.scoring,
      };

      // Mode 1: view=content (Xem đề & LG / lazy-load đề chi tiết) -> 0 queries to submissions!
      if (viewMode === "content") {
        return jsonResp({
          exam: { ...examMeta, questions, answer_key: ex.answer_key, solutions: ex.solutions, has_content: true },
        });
      }

      // Mode 2: view=ak (Sửa ĐA) -> slim questions (~2 KB) + COUNT(*) only, no solutions or submissions list!
      if (viewMode === "ak") {
        const cntRow = await env.DB.prepare(
          "SELECT COUNT(*) AS cnt FROM submissions WHERE exam_code = ?"
        ).bind(code).first();
        const slimQs = questions.map((q) => {
          const item = { id: q.id, part: q.part, number: q.number };
          if (q.part === 2 && q.options) {
            const opts = {};
            for (const k of ["a", "b", "c", "d"]) {
              if (q.options[k] !== undefined) opts[k] = "";
            }
            item.options = opts;
          }
          return item;
        });
        return jsonResp({
          exam: { ...examMeta, questions: slimQs, answer_key: ex.answer_key, has_content: false },
          submission_count: Number(cntRow?.cnt || 0),
        });
      }

      const { results } = await env.DB.prepare(
        `SELECT id, exam_code, student_name, student_class, student_sbd,
                grading_json, score_total, score_p1, score_p2, score_p3, duration_sec, submitted_at
         FROM submissions WHERE exam_code = ? ORDER BY submitted_at DESC`
      ).bind(code).all();
      const classFilter = (urlObj.searchParams.get("class") || "").trim();
      const sortMode = (urlObj.searchParams.get("sort") || "time_desc").trim();
      let subs = (results || []).map(hydrateSub);
      if (classFilter === "__none__") {
        subs = subs.filter((s) => !String(s.student_class || "").trim());
      } else if (classFilter) {
        subs = subs.filter((s) => String(s.student_class || "").trim().toLowerCase() === classFilter.toLowerCase());
      }
      if (sortMode === "score_desc") {
        subs.sort((a, b) => (b.score_total - a.score_total) || String(a.student_name).localeCompare(String(b.student_name), "vi"));
      } else if (sortMode === "score_asc") {
        subs.sort((a, b) => (a.score_total - b.score_total) || String(a.student_name).localeCompare(String(b.student_name), "vi"));
      } else if (sortMode === "name_asc") {
        subs.sort((a, b) => String(a.student_name).localeCompare(String(b.student_name), "vi"));
      } else if (sortMode === "class_asc") {
        subs.sort((a, b) => String(a.student_class || "").localeCompare(String(b.student_class || ""), "vi") || String(a.student_name).localeCompare(String(b.student_name), "vi"));
      }

      const qStats = questions.map((q) => {
        let correctCnt = 0;
        for (const s of subs) {
          if (s.grading && s.grading.details && s.grading.details[q.id] && s.grading.details[q.id].is_correct) {
            correctCnt += 1;
          }
        }
        const total = subs.length;
        return {
          id: q.id, part: q.part, number: q.number,
          correct_count: correctCnt, wrong_count: total - correctCnt,
          accuracy_pct: total ? Math.round((correctCnt / total) * 1000) / 10 : 0,
        };
      });

      // Mode 3: view=results (Xem KQ / Thống kê) -> omit heavy stem_html/options/solutions (~99% smaller payload!)
      if (viewMode === "results") {
        const slimQs = questions.map((q) => ({ id: q.id, part: q.part, number: q.number }));
        return jsonResp({
          exam: { ...examMeta, questions: slimQs, answer_key: ex.answer_key, solutions: null, has_content: false },
          submissions: subs,
          question_stats: qStats,
        });
      }

      return jsonResp({
        exam: {
          ...examMeta,
          questions, answer_key: ex.answer_key, solutions: ex.solutions, has_content: true,
        },
        submissions: subs,
        question_stats: qStats,
      });
    }

    if (method === "GET" && segments.length === 5 && segments[1] === "exams" && segments[3] === "submissions") {
      const code = decodeURIComponent(segments[2]).trim().toLowerCase();
      const subId = decodeURIComponent(segments[4]).trim().toLowerCase();
      const ex = hydrateExam(await env.DB.prepare("SELECT * FROM exams WHERE code = ?").bind(code).first());
      const sub = hydrateSub(await env.DB.prepare("SELECT * FROM submissions WHERE id = ?").bind(subId).first());
      if (!ex || !sub || sub.exam_code !== ex.code) return errResp("Không tìm thấy phiếu kết quả.", 404);
      if (!canViewExam(user, ex)) return errResp("Bạn không có quyền xem bài nộp này.", 403);
      return jsonResp(formatStudentResult({ ...ex, result_mode: "immediate" }, sub));
    }

    if (method === "GET" && segments.length === 4 && segments[1] === "exams" && segments[3] === "export.csv") {
      const code = decodeURIComponent(segments[2]).trim().toLowerCase();
      const ex = hydrateExam(await env.DB.prepare("SELECT * FROM exams WHERE code = ?").bind(code).first());
      if (!ex) return errResp("Không tìm thấy mã đề.", 404);
      if (!canViewExam(user, ex)) return errResp("Bạn không có quyền xuất điểm đề này.", 403);
      const { results } = await env.DB.prepare(
        "SELECT * FROM submissions WHERE exam_code = ? ORDER BY submitted_at DESC"
      ).bind(code).all();
      const subs = (results || []).map(hydrateSub);
      const questions = (ex.exam_data && ex.exam_data.questions) || [];

      const fmtVnTime = (isoStr) => {
        const ms = Date.parse(isoStr);
        if (Number.isNaN(ms)) return String(isoStr || "");
        const d = new Date(ms + 7 * 3600 * 1000);
        const pad = (n) => String(n).padStart(2, "0");
        return `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
      };
      const fmtDur = (sec) => {
        const t = Math.max(0, parseInt(sec, 10) || 0);
        const h = Math.floor(t / 3600);
        const m = Math.floor((t % 3600) / 60);
        const s0 = t % 60;
        const pad = (n) => String(n).padStart(2, "0");
        if (h > 0) return `${h}g ${pad(m)}p ${pad(s0)}s`;
        if (m > 0) return `${m}p ${pad(s0)}s`;
        return `${s0}s`;
      };
      const header = ["STT", "Họ và tên", "Lớp", "SBD", "Môn", "Khối", "Tổng điểm", "Phần I", "Phần II", "Phần III", "Bắt đầu", "Kết thúc", "Tổng thời gian"];
      for (const q of questions) header.push(`P${q.part}-C${q.number}`);

      const lines = [header.map(csvCell).join(",")];
      subs.forEach((s, idx) => {
        const endMs = Date.parse(s.submitted_at);
        const startIso = Number.isNaN(endMs) ? "" : new Date(endMs - Math.max(0, parseInt(s.duration_sec, 10) || 0) * 1000).toISOString();
        const row = [
          idx + 1, s.student_name, s.student_class, s.student_sbd, ex.subject || "", ex.grade || "",
          s.score_total, s.score_p1, s.score_p2, s.score_p3,
          startIso ? fmtVnTime(startIso) : "", fmtVnTime(s.submitted_at), fmtDur(s.duration_sec),
        ];
        for (const q of questions) {
          const d = (s.grading && s.grading.details && s.grading.details[q.id]) || {};
          if (q.part === 2) row.push(`${d.correct_count || 0}/${d.total_items || 4}`);
          else row.push(d.is_correct ? "Đ" : "S");
        }
        lines.push(row.map(csvCell).join(","));
      });

      return new Response("\uFEFF" + lines.join("\r\n"), {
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
