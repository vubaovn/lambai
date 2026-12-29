CREATE TABLE IF NOT EXISTS subjects (slug TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, sort_order INTEGER NOT NULL DEFAULT 999, created_at TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS app_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS teachers (username TEXT PRIMARY KEY, full_name TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '', pass_hash TEXT NOT NULL, is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS exams (code TEXT PRIMARY KEY, title TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '', grade TEXT NOT NULL DEFAULT '', max_attempts INTEGER NOT NULL DEFAULT 0, shuffle_questions INTEGER NOT NULL DEFAULT 0, open_at TEXT NOT NULL DEFAULT '', close_at TEXT NOT NULL DEFAULT '', owner_id TEXT NOT NULL DEFAULT 'admin', duration_min INTEGER NOT NULL DEFAULT 60, result_mode TEXT NOT NULL DEFAULT 'immediate', scoring_json TEXT NOT NULL, exam_data_json TEXT NOT NULL, answer_key_json TEXT NOT NULL, solutions_json TEXT NOT NULL DEFAULT '{}', is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS submissions (id TEXT PRIMARY KEY, exam_code TEXT NOT NULL, student_name TEXT NOT NULL, student_class TEXT NOT NULL DEFAULT '', student_sbd TEXT NOT NULL DEFAULT '', answers_json TEXT NOT NULL, grading_json TEXT NOT NULL, score_total REAL NOT NULL DEFAULT 0, score_p1 REAL NOT NULL DEFAULT 0, score_p2 REAL NOT NULL DEFAULT 0, score_p3 REAL NOT NULL DEFAULT 0, duration_sec INTEGER NOT NULL DEFAULT 0, submitted_at TEXT NOT NULL);

CREATE INDEX IF NOT EXISTS idx_sub_exam ON submissions(exam_code, submitted_at DESC);
