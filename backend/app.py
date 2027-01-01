"""
Làm Bài VB — Backend API (lambai-vb-api.onrender.com)
Version: v1.0-b1-d44
"""
from __future__ import annotations

import hashlib
import hmac
import io
import os
import re
import secrets
import time
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from fastapi import Depends, FastAPI, File, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response, StreamingResponse
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from pydantic import BaseModel, Field

from docx_parser import parse_tronde_docx
from storage import Storage

APP_VERSION = "v1.0-b1-d44"
ADMIN_PIN = os.getenv("ADMIN_PIN", "123456").strip()
TOKEN_SECRET = os.getenv("TOKEN_SECRET", f"lambai-secret-{ADMIN_PIN}").encode("utf-8")

ALLOWED_ORIGINS = [
    "https://lambai.chamthi.io.vn",
    "https://www.chamthi.io.vn",
    "https://chamthi.io.vn",
    "http://localhost:8000",
    "http://localhost:8080",
    "http://127.0.0.1:8000",
    "http://127.0.0.1:5500",
]
extra_origin = os.getenv("CANONICAL_ORIGIN", "").strip().rstrip("/")
if extra_origin and extra_origin not in ALLOWED_ORIGINS:
    ALLOWED_ORIGINS.append(extra_origin)

app = FastAPI(title="Làm Bài VB API", version=APP_VERSION)
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_origin_regex=r"^https://([a-z0-9-]+\.)?lambai\.pages\.dev$",
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization"],
)

store = Storage()


# --- Auth helpers (stateless HMAC token survives Render restarts) ---
def _make_token() -> str:
    ts = str(int(time.time()))
    sig = hmac.new(TOKEN_SECRET, ts.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{ts}.{sig}"


def _verify_token(authorization: Optional[str] = Header(default=None)) -> bool:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Chưa đăng nhập quản trị.")
    raw = authorization.split(" ", 1)[1].strip()
    if "." not in raw:
        raise HTTPException(status_code=401, detail="Phiên đăng nhập không hợp lệ.")
    payload, sig = raw.rsplit(".", 1)
    expected = hmac.new(TOKEN_SECRET, payload.encode("utf-8"), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, expected):
        raise HTTPException(status_code=401, detail="Phiên đăng nhập không hợp lệ.")
    ts_part = payload.split(":", 1)[0]
    try:
        age = time.time() - int(ts_part)
    except ValueError:
        raise HTTPException(status_code=401, detail="Phiên đăng nhập không hợp lệ.")
    if age > 86400 * 7:
        raise HTTPException(status_code=401, detail="Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.")
    return True


# --- Grading helpers ---
def _norm_short_answer(val: Any) -> str:
    s = str(val or "").strip().replace(" ", "").replace(",", ".")
    if not s:
        return ""
    try:
        num = float(s)
        if num == int(num):
            return str(int(num))
        return f"{num:.6f}".rstrip("0").rstrip(".")
    except ValueError:
        return s.lower()


def grade_submission(exam: Dict[str, Any], student_answers: Dict[str, Any]) -> Dict[str, Any]:
    scoring = exam["scoring"]
    key = exam["answer_key"]
    questions = exam["exam_data"]["questions"]

    p1_pts = float(scoring.get("p1_per_q", 0.25))
    p2_pts = float(scoring.get("p2_per_q", 1.0))
    p2_scale = scoring.get("p2_scale", [0.0, 0.1, 0.25, 0.5, 1.0])
    p3_pts = float(scoring.get("p3_per_q", 0.5))

    score_p1 = 0.0
    score_p2 = 0.0
    score_p3 = 0.0
    details: Dict[str, Any] = {}

    for q in questions:
        qid = q["id"]
        part = q["part"]
        if part == 1:
            correct = str(key.get("part1", {}).get(qid, "")).strip().upper()
            chosen = str(student_answers.get("part1", {}).get(qid, "")).strip().upper()
            is_ok = bool(correct and chosen == correct)
            pts = p1_pts if is_ok else 0.0
            score_p1 += pts
            details[qid] = {
                "part": 1,
                "number": q["number"],
                "chosen": chosen,
                "correct": correct,
                "is_correct": is_ok,
                "score": round(pts, 4),
                "max_score": round(p1_pts, 4),
            }
        elif part == 2:
            correct_map = key.get("part2", {}).get(qid, {})
            chosen_map = student_answers.get("part2", {}).get(qid, {})
            sub_res = {}
            correct_cnt = 0
            for sub_k, corr_val in correct_map.items():
                ch_val = chosen_map.get(sub_k, None)
                sub_ok = (ch_val is not None) and (bool(ch_val) == bool(corr_val))
                if sub_ok:
                    correct_cnt += 1
                sub_res[sub_k] = {
                    "chosen": ch_val,
                    "correct": bool(corr_val),
                    "is_correct": sub_ok,
                }
            p2_abs = scoring.get("p2_pts_by_correct")
            if isinstance(p2_abs, list) and len(p2_abs) >= 5:
                pts = float(p2_abs[min(correct_cnt, len(p2_abs) - 1)])
                q_max_pts = float(p2_abs[-1])
            else:
                scale_idx = min(correct_cnt, len(p2_scale) - 1)
                pts = p2_pts * float(p2_scale[scale_idx])
                q_max_pts = p2_pts
            score_p2 += pts
            details[qid] = {
                "part": 2,
                "number": q["number"],
                "items": sub_res,
                "correct_count": correct_cnt,
                "total_items": len(correct_map),
                "is_correct": (correct_cnt == len(correct_map) and len(correct_map) > 0),
                "score": round(pts, 4),
                "max_score": round(q_max_pts, 4),
            }
        elif part == 3:
            correct = str(key.get("part3", {}).get(qid, "")).strip()
            chosen = str(student_answers.get("part3", {}).get(qid, "")).strip()
            is_ok = bool(correct and _norm_short_answer(chosen) == _norm_short_answer(correct))
            pts = p3_pts if is_ok else 0.0
            score_p3 += pts
            details[qid] = {
                "part": 3,
                "number": q["number"],
                "chosen": chosen,
                "correct": correct,
                "is_correct": is_ok,
                "score": round(pts, 4),
                "max_score": round(p3_pts, 4),
            }

    score_p1 = round(score_p1, 2)
    score_p2 = round(score_p2, 2)
    score_p3 = round(score_p3, 2)
    score_total = round(score_p1 + score_p2 + score_p3, 2)
    return {
        "score_total": score_total,
        "score_p1": score_p1,
        "score_p2": score_p2,
        "score_p3": score_p3,
        "max_score": scoring.get("max_score", 10.0),
        "details": details,
    }


# --- Pydantic Schemas ---
class LoginReq(BaseModel):
    pin: str


class CreateExamReq(BaseModel):
    code: Optional[str] = None
    title: str
    duration_min: int = Field(default=60, ge=1, le=360)
    result_mode: str = Field(default="immediate", pattern="^(immediate|score_only|locked)$")
    scoring: Dict[str, Any]
    exam_data: Dict[str, Any]
    answer_key: Dict[str, Any]
    solutions: Dict[str, Any] = Field(default_factory=dict)


class UpdateExamReq(BaseModel):
    result_mode: Optional[str] = Field(default=None, pattern="^(immediate|score_only|locked)$")
    is_active: Optional[bool] = None
    duration_min: Optional[int] = Field(default=None, ge=1, le=360)
    answer_key: Optional[Dict[str, Any]] = None
    owner_id: Optional[str] = None
    shared_with: Optional[List[str]] = None


class SubmitReq(BaseModel):
    student_name: str = Field(min_length=1, max_length=120)
    student_class: str = Field(default="", max_length=60)
    student_sbd: str = Field(default="", max_length=40)
    duration_sec: int = Field(default=0, ge=0)
    answers: Dict[str, Any]


# --- Routes ---
@app.get("/api/health")
def health():
    return {
        "status": "ok",
        "version": APP_VERSION,
        "storage": store.mode,
        "default_pin_warning": (ADMIN_PIN == "123456"),
    }


@app.post("/api/admin/login")
def admin_login(req: LoginReq):
    if not hmac.compare_digest(req.pin.strip(), ADMIN_PIN):
        raise HTTPException(status_code=401, detail="Sai mã PIN quản trị.")
    return {"token": _make_token(), "storage": store.mode, "version": APP_VERSION}


@app.post("/api/admin/exams/parse-docx")
async def parse_docx_endpoint(
    file: UploadFile = File(...),
    _: bool = Depends(_verify_token),
):
    if not file.filename or not file.filename.lower().endswith(".docx"):
        raise HTTPException(status_code=400, detail="Vui lòng tải lên tệp Word định dạng .docx.")
    raw = await file.read()
    if len(raw) > 20 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Tệp .docx vượt quá giới hạn 20MB.")
    try:
        parsed = parse_tronde_docx(raw, file.filename)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Không thể đọc tệp .docx: {exc}")
    return parsed


@app.post("/api/admin/exams")
def create_or_update_exam(req: CreateExamReq, _: bool = Depends(_verify_token)):
    raw_code = (req.code or "").strip()
    if raw_code:
        code = re.sub(r"[^a-zA-Z0-9_-]", "", raw_code).lower()
    else:
        code = secrets.token_hex(3).lower()
    if len(code) < 3:
        code = secrets.token_hex(3).lower()

    saved = store.save_exam(
        code=code,
        title=req.title.strip(),
        duration_min=req.duration_min,
        result_mode=req.result_mode,
        scoring=req.scoring,
        exam_data=req.exam_data,
        answer_key=req.answer_key,
        solutions=req.solutions,
    )
    return {
        **saved,
        "student_url": f"https://lambai.chamthi.io.vn/?de={code}",
    }


@app.get("/api/admin/exams")
def list_exams(_: bool = Depends(_verify_token)):
    return {"exams": store.list_exams(), "storage": store.mode}


@app.patch("/api/admin/exams/{code}")
def patch_exam(code: str, req: UpdateExamReq, _: bool = Depends(_verify_token)):
    ok = store.update_exam_settings(
        code=code,
        result_mode=req.result_mode,
        is_active=req.is_active,
        duration_min=req.duration_min,
    )
    if not ok:
        raise HTTPException(status_code=404, detail="Không tìm thấy mã đề.")
    regraded_count = 0
    if req.answer_key is not None:
        store.update_exam_answer_key(code, req.answer_key)
        updated_ex = store.get_exam(code)
        if updated_ex:
            for sub in store.list_submissions(code):
                g = grade_submission(updated_ex, sub.get("answers") or {})
                store.update_submission_grade(sub["id"], g)
                regraded_count += 1
    if req.owner_id is not None or req.shared_with is not None:
        store.update_exam_permissions(code, owner_id=req.owner_id, shared_with=req.shared_with)
    ex_after = store.get_exam(code) or {}
    return {
        "status": "updated",
        "code": code,
        "regraded_count": regraded_count,
        "owner_id": ex_after.get("owner_id", "admin"),
        "shared_with": ex_after.get("shared_with", []),
    }


@app.delete("/api/admin/exams/{code}")
def delete_exam(code: str, _: bool = Depends(_verify_token)):
    store.delete_exam(code)
    return {"status": "deleted", "code": code}


_ESSAY_EXT_MIME = {
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".doc": "application/msword",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
}


@app.post("/api/admin/exams/{code}/essay-key")
async def upload_essay_key(code: str, file: UploadFile = File(...), _: bool = Depends(_verify_token)):
    ex = store.get_exam(code)
    if not ex:
        raise HTTPException(status_code=404, detail="Không tìm thấy mã đề.")
    fname = (file.filename or "dap-an-tu-luan.pdf").strip()[:180]
    ext = os.path.splitext(fname.lower())[1]
    mime = _ESSAY_EXT_MIME.get(ext)
    if not mime:
        raise HTTPException(status_code=400, detail="Chỉ hỗ trợ file .PDF, .DOCX, .DOC hoặc ảnh (.PNG, .JPG, .WEBP).")
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="File Đáp án Tự luận rỗng.")
    if len(raw) > 10 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="File Đáp án Tự luận vượt quá 10 MB.")
    meta = store.save_exam_attachment(code, fname, mime, raw)
    return {"status": "uploaded", "exam_code": code, **meta}


@app.delete("/api/admin/exams/{code}/essay-key")
def remove_essay_key(code: str, _: bool = Depends(_verify_token)):
    store.delete_exam_attachment(code)
    return {"status": "deleted", "exam_code": code}


@app.get("/api/exams/{code}/essay-key")
def download_essay_key(code: str, sub: str = "", token: str = "", authorization: Optional[str] = Header(default=None)):
    from urllib.parse import quote
    ex = store.get_exam(code)
    if not ex:
        raise HTTPException(status_code=404, detail="Không tìm thấy mã đề.")
    staff_ok = False
    auth_hdr = f"Bearer {token}" if token else (authorization or "")
    if auth_hdr.startswith("Bearer "):
        try:
            _verify_token(auth_hdr)
            staff_ok = True
        except Exception:
            staff_ok = False
    if not staff_ok:
        if not sub:
            raise HTTPException(status_code=403, detail="Cần nộp bài trước khi xem Đáp án Tự luận.")
        if ex.get("result_mode") != "immediate":
            raise HTTPException(status_code=403, detail="Giáo viên hiện đang ẩn đáp án chi tiết của đề này.")
        sub_obj = store.get_submission(sub)
        if not sub_obj or sub_obj.get("exam_code") != code:
            raise HTTPException(status_code=403, detail="Không tìm thấy bài nộp hợp lệ.")
    got = store.get_exam_attachment_bytes(code)
    if not got:
        raise HTTPException(status_code=404, detail="Đề này chưa đính kèm file Đáp án Tự luận.")
    meta, raw = got
    safe_name = quote(meta["filename"])
    return Response(
        content=raw,
        media_type=meta["mime_type"],
        headers={
            "Content-Disposition": f"inline; filename*=UTF-8''{safe_name}",
            "Cache-Control": "private, no-store",
        },
    )


@app.get("/api/exams/{code}")
def get_exam_for_student(code: str):
    ex = store.get_exam(code.strip().lower())
    if not ex:
        raise HTTPException(status_code=404, detail="Không tìm thấy đề thi. Vui lòng kiểm tra lại đường link.")
    if not ex["is_active"]:
        raise HTTPException(status_code=403, detail="Đề thi này hiện đang tạm đóng.")
    # NEVER expose answer_key or solutions here!
    return {
        "code": ex["code"],
        "title": ex["title"],
        "duration_min": ex["duration_min"],
        "result_mode": ex["result_mode"],
        "scoring": ex["scoring"],
        "parts_meta": ex["exam_data"].get("parts_meta", {}),
        "questions": ex["exam_data"].get("questions", []),
    }


@app.post("/api/exams/{code}/submit")
def submit_exam(code: str, req: SubmitReq):
    ex = store.get_exam(code.strip().lower())
    if not ex:
        raise HTTPException(status_code=404, detail="Không tìm thấy đề thi.")
    if not ex["is_active"]:
        raise HTTPException(status_code=403, detail="Đề thi đã đóng, không thể nộp bài.")

    grading = grade_submission(ex, req.answers)
    sub_id = secrets.token_hex(5).lower()
    sub_record = {
        "id": sub_id,
        "exam_code": ex["code"],
        "student_name": req.student_name.strip(),
        "student_class": req.student_class.strip(),
        "student_sbd": req.student_sbd.strip(),
        "answers": req.answers,
        "grading": grading,
        "score_total": grading["score_total"],
        "score_p1": grading["score_p1"],
        "score_p2": grading["score_p2"],
        "score_p3": grading["score_p3"],
        "duration_sec": req.duration_sec,
        "submitted_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    store.save_submission(sub_record)
    return _format_student_result(ex, sub_record)


def _format_student_result(ex: Dict[str, Any], sub: Dict[str, Any]) -> Dict[str, Any]:
    mode = ex["result_mode"]
    base = {
        "submission_id": sub["id"],
        "exam_code": ex["code"],
        "exam_title": ex["title"],
        "student_name": sub["student_name"],
        "student_class": sub["student_class"],
        "student_sbd": sub["student_sbd"],
        "duration_sec": sub["duration_sec"],
        "submitted_at": sub["submitted_at"],
        "result_mode": mode,
        "lookup_url": f"https://lambai.chamthi.io.vn/?de={ex['code']}&kq={sub['id']}",
    }
    if mode == "locked":
        return base
    base["score_total"] = sub["score_total"]
    base["score_p1"] = sub["score_p1"]
    base["score_p2"] = sub["score_p2"]
    base["score_p3"] = sub["score_p3"]
    base["max_score"] = ex["scoring"].get("max_score", 10.0)
    if mode == "score_only":
        return base
    # mode == "immediate": full breakdown + questions + solutions
    base["details"] = sub["grading"]["details"]
    base["questions"] = ex["exam_data"].get("questions", [])
    base["solutions"] = ex.get("solutions", {})
    att = store.get_exam_attachment_meta(ex["code"])
    if att:
        base["essay_key"] = {
            "filename": att["filename"],
            "mime_type": att["mime_type"],
            "size_bytes": att["size_bytes"],
            "url": f"/api/exams/{ex['code']}/essay-key?sub={sub['id']}",
        }
    return base


@app.get("/api/exams/{code}/submissions/{sub_id}")
def get_student_submission(code: str, sub_id: str):
    ex = store.get_exam(code.strip().lower())
    sub = store.get_submission(sub_id.strip().lower())
    if not ex or not sub or sub["exam_code"] != ex["code"]:
        raise HTTPException(status_code=404, detail="Không tìm thấy phiếu kết quả.")
    return _format_student_result(ex, sub)


@app.get("/api/admin/exams/{code}/results")
def get_admin_results(code: str, _: bool = Depends(_verify_token)):
    ex = store.get_exam(code.strip().lower())
    if not ex:
        raise HTTPException(status_code=404, detail="Không tìm thấy mã đề.")
    subs = store.list_submissions(ex["code"])
    questions = ex["exam_data"].get("questions", [])

    # Per-question accuracy statistics
    q_stats = []
    for q in questions:
        qid = q["id"]
        correct_cnt = 0
        for s in subs:
            d = s["grading"]["details"].get(qid, {})
            if d.get("is_correct"):
                correct_cnt += 1
        total_s = len(subs)
        q_stats.append({
            "id": qid,
            "part": q["part"],
            "number": q["number"],
            "correct_count": correct_cnt,
            "wrong_count": total_s - correct_cnt,
            "accuracy_pct": round((correct_cnt / total_s) * 100, 1) if total_s else 0.0,
        })

    return {
        "exam": {
            "code": ex["code"],
            "title": ex["title"],
            "duration_min": ex["duration_min"],
            "result_mode": ex["result_mode"],
            "is_active": ex["is_active"],
            "scoring": ex["scoring"],
            "questions": questions,
            "answer_key": ex["answer_key"],
            "solutions": ex["solutions"],
        },
        "submissions": subs,
        "question_stats": q_stats,
    }


@app.get("/api/admin/exams/{code}/submissions/{sub_id}")
def get_admin_submission_full(code: str, sub_id: str, _: bool = Depends(_verify_token)):
    ex = store.get_exam(code.strip().lower())
    sub = store.get_submission(sub_id.strip().lower())
    if not ex or not sub or sub["exam_code"] != ex["code"]:
        raise HTTPException(status_code=404, detail="Không tìm thấy phiếu kết quả.")
    forced_ex = {**ex, "result_mode": "immediate"}
    return _format_student_result(forced_ex, sub)


@app.get("/api/admin/exams/{code}/export.xlsx")
def export_results_xlsx(code: str, _: bool = Depends(_verify_token)):
    ex = store.get_exam(code.strip().lower())
    if not ex:
        raise HTTPException(status_code=404, detail="Không tìm thấy mã đề.")
    subs = store.list_submissions(ex["code"])
    questions = ex["exam_data"].get("questions", [])

    wb = Workbook()
    ws = wb.active
    ws.title = "Bang_Diem"

    header_fill = PatternFill("solid", fgColor="1E3A5F")
    header_font = Font(bold=True, color="FFFFFF")
    ok_fill = PatternFill("solid", fgColor="DCFCE7")
    err_fill = PatternFill("solid", fgColor="FEE2E2")

    headers = ["STT", "Họ và tên", "Lớp", "SBD", "Tổng điểm", "Phần I", "Phần II", "Phần III", "Thời gian (giây)", "Nộp lúc"]
    for q in questions:
        headers.append(f"P{q['part']}-C{q['number']}")
    ws.append(headers)
    for col_idx in range(1, len(headers) + 1):
        c = ws.cell(row=1, column=col_idx)
        c.fill = header_fill
        c.font = header_font
        c.alignment = Alignment(horizontal="center", vertical="center")

    for idx, s in enumerate(subs, start=1):
        row = [
            idx,
            s["student_name"],
            s["student_class"],
            s["student_sbd"],
            s["score_total"],
            s["score_p1"],
            s["score_p2"],
            s["score_p3"],
            s["duration_sec"],
            s["submitted_at"],
        ]
        for q in questions:
            d = s["grading"]["details"].get(q["id"], {})
            if q["part"] == 2:
                row.append(f"{d.get('correct_count', 0)}/{d.get('total_items', 4)}")
            else:
                row.append("Đ" if d.get("is_correct") else "S")
        ws.append(row)
        r_idx = idx + 1
        for q_offset, q in enumerate(questions):
            cell = ws.cell(row=r_idx, column=11 + q_offset)
            d = s["grading"]["details"].get(q["id"], {})
            cell.alignment = Alignment(horizontal="center")
            cell.fill = ok_fill if d.get("is_correct") else err_fill

    # Sheet 2: Per-question statistics
    ws2 = wb.create_sheet("Thong_Ke_Cau")
    ws2.append(["Phần", "Câu", "Đáp án đúng", "Số HS đúng", "Số HS sai", "Tỷ lệ đúng (%)"])
    for col_idx in range(1, 7):
        c = ws2.cell(row=1, column=col_idx)
        c.fill = header_fill
        c.font = header_font
        c.alignment = Alignment(horizontal="center")

    key = ex["answer_key"]
    for q in questions:
        qid = q["id"]
        if q["part"] == 1:
            ans_str = str(key.get("part1", {}).get(qid, ""))
        elif q["part"] == 2:
            amap = key.get("part2", {}).get(qid, {})
            ans_str = " ".join(f"{k}:{'Đ' if v else 'S'}" for k, v in amap.items())
        else:
            ans_str = str(key.get("part3", {}).get(qid, ""))
        c_cnt = sum(1 for s in subs if s["grading"]["details"].get(qid, {}).get("is_correct"))
        w_cnt = len(subs) - c_cnt
        pct = round((c_cnt / len(subs)) * 100, 1) if subs else 0.0
        ws2.append([f"Phần {q['part']}", q["number"], ans_str, c_cnt, w_cnt, pct])

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    fname = f"ket_qua_{ex['code']}.xlsx"
    return StreamingResponse(
        buf,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{fname}"'},
    )
