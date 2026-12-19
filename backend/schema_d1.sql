-- Schema cho Cloudflare D1 (Database: lambai_db)
-- Chạy lệnh: wrangler d1 execute lambai_db --remote --file=backend/schema_d1.sql

CREATE TABLE IF NOT EXISTS exams (
    code TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    duration_min INTEGER NOT NULL DEFAULT 60,
    result_mode TEXT NOT NULL DEFAULT 'immediate',
    scoring_json TEXT NOT NULL,
    exam_data_json TEXT NOT NULL,
    answer_key_json TEXT NOT NULL,
    solutions_json TEXT NOT NULL DEFAULT '{}',
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS submissions (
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
);

CREATE INDEX IF NOT EXISTS idx_sub_exam ON submissions(exam_code, submitted_at DESC);
