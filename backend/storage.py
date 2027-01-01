"""
Dual-mode persistent storage for Làm Bài VB (lambai-vb-api):
  1. Production (Cloudflare D1 REST API): auto-enabled when CF_ACCOUNT_ID,
     CF_D1_DATABASE_ID, and CF_API_TOKEN are set in Render Environment Variables.
     Survives all Render Free restarts and redeploys at $0 cost.
  2. Local / Quick-Test Fallback (SQLite): used automatically when Cloudflare
     env vars are not configured yet.
"""
from __future__ import annotations

import json
import os
import sqlite3
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

import httpx


SCHEMA_STATEMENTS = [
    """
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
        owner_id TEXT NOT NULL DEFAULT 'admin',
        shared_with_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )
    """,
    """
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
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_sub_exam ON submissions(exam_code, submitted_at DESC)",
    """
    CREATE TABLE IF NOT EXISTS exam_attachments (
        exam_code TEXT PRIMARY KEY,
        filename TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL DEFAULT 0,
        chunk_count INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS exam_attachment_chunks (
        exam_code TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        data_b64 TEXT NOT NULL,
        PRIMARY KEY (exam_code, chunk_index)
    )
    """,
]


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class Storage:
    def __init__(self) -> None:
        self.cf_account = os.getenv("CF_ACCOUNT_ID", "").strip()
        self.cf_db_id = os.getenv("CF_D1_DATABASE_ID", "").strip()
        self.cf_token = os.getenv("CF_API_TOKEN", "").strip()
        self.use_d1 = bool(self.cf_account and self.cf_db_id and self.cf_token)
        self.sqlite_path = os.getenv("SQLITE_PATH", os.path.join(os.path.dirname(__file__), "lambai_local.db"))
        self.mode = "cloudflare_d1" if self.use_d1 else "sqlite_local"
        self._init_schema()

    def _d1_query(self, sql: str, params: Optional[List[Any]] = None) -> List[Dict[str, Any]]:
        url = (
            f"https://api.cloudflare.com/client/v4/accounts/{self.cf_account}"
            f"/d1/database/{self.cf_db_id}/query"
        )
        headers = {
            "Authorization": f"Bearer {self.cf_token}",
            "Content-Type": "application/json",
        }
        payload: Dict[str, Any] = {"sql": sql}
        if params:
            payload["params"] = params
        with httpx.Client(timeout=20.0) as client:
            resp = client.post(url, headers=headers, json=payload)
            resp.raise_for_status()
            data = resp.json()
        if not data.get("success"):
            raise RuntimeError(f"Cloudflare D1 error: {data.get('errors')}")
        res = data.get("result") or []
        if res and isinstance(res, list):
            return res[0].get("results") or []
        return []

    def _sqlite_query(self, sql: str, params: Optional[List[Any]] = None, fetch: bool = True) -> List[Dict[str, Any]]:
        conn = sqlite3.connect(self.sqlite_path)
        conn.row_factory = sqlite3.Row
        try:
            cur = conn.execute(sql, params or [])
            rows = [dict(r) for r in cur.fetchall()] if fetch else []
            conn.commit()
            return rows
        finally:
            conn.close()

    def _exec(self, sql: str, params: Optional[List[Any]] = None, fetch: bool = True) -> List[Dict[str, Any]]:
        if self.use_d1:
            return self._d1_query(sql, params)
        return self._sqlite_query(sql, params, fetch=fetch)

    def _init_schema(self) -> None:
        for stmt in SCHEMA_STATEMENTS:
            self._exec(stmt.strip(), fetch=False)

    # --- Exams ---
    def save_exam(
        self,
        code: str,
        title: str,
        duration_min: int,
        result_mode: str,
        scoring: Dict[str, Any],
        exam_data: Dict[str, Any],
        answer_key: Dict[str, Any],
        solutions: Dict[str, Any],
    ) -> Dict[str, Any]:
        now = _now_iso()
        self._exec(
            """
            INSERT INTO exams (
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
                updated_at = excluded.updated_at
            """,
            [
                code,
                title,
                duration_min,
                result_mode,
                json.dumps(scoring, ensure_ascii=False),
                json.dumps(exam_data, ensure_ascii=False),
                json.dumps(answer_key, ensure_ascii=False),
                json.dumps(solutions, ensure_ascii=False),
                now,
                now,
            ],
            fetch=False,
        )
        return {"code": code, "title": title, "updated_at": now}

    def list_exams(self) -> List[Dict[str, Any]]:
        rows = self._exec(
            """
            SELECT e.code, e.title, e.duration_min, e.result_mode, e.is_active,
                   e.owner_id, e.shared_with_json,
                   e.scoring_json, e.created_at, e.updated_at,
                   (SELECT COUNT(*) FROM submissions s WHERE s.exam_code = e.code) AS submission_count,
                   a.filename AS essay_filename, a.mime_type AS essay_mime, a.size_bytes AS essay_size
            FROM exams e
            LEFT JOIN exam_attachments a ON a.exam_code = e.code
            ORDER BY e.created_at DESC
            """
        )
        out = []
        for r in rows:
            out.append({
                "code": r["code"],
                "title": r["title"],
                "duration_min": r["duration_min"],
                "result_mode": r["result_mode"],
                "is_active": bool(r["is_active"]),
                "owner_id": r.get("owner_id") or "admin",
                "shared_with": json.loads(r.get("shared_with_json") or "[]"),
                "scoring": json.loads(r["scoring_json"]),
                "submission_count": r.get("submission_count", 0),
                "essay_key": ({"filename": r["essay_filename"], "mime_type": r.get("essay_mime") or "", "size_bytes": int(r.get("essay_size") or 0)} if r.get("essay_filename") else None),
                "created_at": r["created_at"],
                "updated_at": r["updated_at"],
            })
        return out

    def get_exam(self, code: str) -> Optional[Dict[str, Any]]:
        rows = self._exec("SELECT * FROM exams WHERE code = ?", [code])
        if not rows:
            return None
        r = rows[0]
        return {
            "code": r["code"],
            "title": r["title"],
            "duration_min": r["duration_min"],
            "result_mode": r["result_mode"],
            "is_active": bool(r["is_active"]),
            "owner_id": r.get("owner_id") or "admin",
            "shared_with": json.loads(r.get("shared_with_json") or "[]"),
            "scoring": json.loads(r["scoring_json"]),
            "exam_data": json.loads(r["exam_data_json"]),
            "answer_key": json.loads(r["answer_key_json"]),
            "solutions": json.loads(r["solutions_json"] or "{}"),
            "created_at": r["created_at"],
            "updated_at": r["updated_at"],
        }

    def update_exam_settings(
        self,
        code: str,
        result_mode: Optional[str] = None,
        is_active: Optional[bool] = None,
        duration_min: Optional[int] = None,
    ) -> bool:
        ex = self.get_exam(code)
        if not ex:
            return False
        new_mode = result_mode if result_mode is not None else ex["result_mode"]
        new_active = int(is_active) if is_active is not None else int(ex["is_active"])
        new_dur = duration_min if duration_min is not None else ex["duration_min"]
        self._exec(
            "UPDATE exams SET result_mode = ?, is_active = ?, duration_min = ?, updated_at = ? WHERE code = ?",
            [new_mode, new_active, new_dur, _now_iso(), code],
            fetch=False,
        )
        return True


    def update_exam_answer_key(self, code: str, answer_key: Dict[str, Any]) -> bool:
        ex = self.get_exam(code)
        if not ex:
            return False
        ak_clean = {
            "part1": answer_key.get("part1") if isinstance(answer_key.get("part1"), dict) else {},
            "part2": answer_key.get("part2") if isinstance(answer_key.get("part2"), dict) else {},
            "part3": answer_key.get("part3") if isinstance(answer_key.get("part3"), dict) else {},
        }
        self._exec(
            "UPDATE exams SET answer_key_json = ?, updated_at = ? WHERE code = ?",
            [json.dumps(ak_clean, ensure_ascii=False), _now_iso(), code],
            fetch=False,
        )
        return True

    def update_exam_permissions(self, code: str, owner_id: Optional[str] = None, shared_with: Optional[List[str]] = None) -> None:
        sets = []
        params: List[Any] = []
        if owner_id is not None:
            sets.append("owner_id = ?")
            params.append(str(owner_id).strip().lower() or "admin")
        if shared_with is not None:
            clean_shared = []
            seen = set()
            for u in shared_with:
                u2 = str(u or "").strip().lower()
                if u2 and u2 != "admin" and u2 not in seen:
                    seen.add(u2)
                    clean_shared.append(u2)
            sets.append("shared_with_json = ?")
            params.append(json.dumps(clean_shared, ensure_ascii=False))
        if not sets:
            return
        sets.append("updated_at = ?")
        params.extend([_now_iso(), code])
        self._exec(f"UPDATE exams SET {', '.join(sets)} WHERE code = ?", params, fetch=False)

    def update_submission_grade(self, sub_id: str, grading: Dict[str, Any]) -> None:
        self._exec(
            "UPDATE submissions SET grading_json = ?, score_total = ?, score_p1 = ?, score_p2 = ?, score_p3 = ? WHERE id = ?",
            [
                json.dumps(grading, ensure_ascii=False),
                grading["score_total"],
                grading["score_p1"],
                grading["score_p2"],
                grading["score_p3"],
                sub_id,
            ],
            fetch=False,
        )

    def save_exam_attachment(self, code: str, filename: str, mime_type: str, raw_bytes: bytes) -> Dict[str, Any]:
        import base64
        b64 = base64.b64encode(raw_bytes).decode("ascii")
        chunk_size = 400000
        chunks = [b64[i:i + chunk_size] for i in range(0, len(b64), chunk_size)] or [""]
        self.delete_exam_attachment(code)
        now = _now_iso()
        self._exec(
            "INSERT INTO exam_attachments (exam_code, filename, mime_type, size_bytes, chunk_count, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
            [code, filename, mime_type, len(raw_bytes), len(chunks), now],
            fetch=False,
        )
        for idx, ch in enumerate(chunks):
            self._exec(
                "INSERT INTO exam_attachment_chunks (exam_code, chunk_index, data_b64) VALUES (?, ?, ?)",
                [code, idx, ch],
                fetch=False,
            )
        return {"filename": filename, "mime_type": mime_type, "size_bytes": len(raw_bytes)}

    def get_exam_attachment_meta(self, code: str) -> Optional[Dict[str, Any]]:
        rows = self._exec(
            "SELECT exam_code, filename, mime_type, size_bytes, updated_at FROM exam_attachments WHERE exam_code = ?",
            [code],
        )
        if not rows:
            return None
        r = rows[0]
        return {
            "filename": r["filename"],
            "mime_type": r["mime_type"],
            "size_bytes": int(r.get("size_bytes") or 0),
            "updated_at": r.get("updated_at") or "",
        }

    def get_exam_attachment_bytes(self, code: str) -> Optional[tuple]:
        import base64
        meta = self.get_exam_attachment_meta(code)
        if not meta:
            return None
        rows = self._exec(
            "SELECT data_b64 FROM exam_attachment_chunks WHERE exam_code = ? ORDER BY chunk_index ASC",
            [code],
        )
        b64 = "".join(r.get("data_b64") or "" for r in rows)
        return meta, base64.b64decode(b64)

    def delete_exam_attachment(self, code: str) -> None:
        self._exec("DELETE FROM exam_attachment_chunks WHERE exam_code = ?", [code], fetch=False)
        self._exec("DELETE FROM exam_attachments WHERE exam_code = ?", [code], fetch=False)

    def delete_exam(self, code: str) -> None:
        self.delete_exam_attachment(code)
        self._exec("DELETE FROM submissions WHERE exam_code = ?", [code], fetch=False)
        self._exec("DELETE FROM exams WHERE code = ?", [code], fetch=False)

    # --- Submissions ---
    def save_submission(self, sub: Dict[str, Any]) -> None:
        self._exec(
            """
            INSERT INTO submissions (
                id, exam_code, student_name, student_class, student_sbd,
                answers_json, grading_json, score_total, score_p1, score_p2, score_p3,
                duration_sec, submitted_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                sub["id"],
                sub["exam_code"],
                sub["student_name"],
                sub["student_class"],
                sub["student_sbd"],
                json.dumps(sub["answers"], ensure_ascii=False),
                json.dumps(sub["grading"], ensure_ascii=False),
                sub["score_total"],
                sub["score_p1"],
                sub["score_p2"],
                sub["score_p3"],
                sub["duration_sec"],
                sub["submitted_at"],
            ],
            fetch=False,
        )

    def get_submission(self, sub_id: str) -> Optional[Dict[str, Any]]:
        rows = self._exec("SELECT * FROM submissions WHERE id = ?", [sub_id])
        if not rows:
            return None
        r = rows[0]
        return {
            "id": r["id"],
            "exam_code": r["exam_code"],
            "student_name": r["student_name"],
            "student_class": r["student_class"],
            "student_sbd": r["student_sbd"],
            "answers": json.loads(r["answers_json"]),
            "grading": json.loads(r["grading_json"]),
            "score_total": r["score_total"],
            "score_p1": r["score_p1"],
            "score_p2": r["score_p2"],
            "score_p3": r["score_p3"],
            "duration_sec": r["duration_sec"],
            "submitted_at": r["submitted_at"],
        }

    def list_submissions(self, exam_code: str) -> List[Dict[str, Any]]:
        rows = self._exec(
            "SELECT * FROM submissions WHERE exam_code = ? ORDER BY submitted_at DESC",
            [exam_code],
        )
        return [
            {
                "id": r["id"],
                "exam_code": r["exam_code"],
                "student_name": r["student_name"],
                "student_class": r["student_class"],
                "student_sbd": r["student_sbd"],
                "answers": json.loads(r["answers_json"]),
                "grading": json.loads(r["grading_json"]),
                "score_total": r["score_total"],
                "score_p1": r["score_p1"],
                "score_p2": r["score_p2"],
                "score_p3": r["score_p3"],
                "duration_sec": r["duration_sec"],
                "submitted_at": r["submitted_at"],
            }
            for r in rows
        ]
