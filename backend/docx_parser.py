"""
TRONDE .docx Exam Parser for Làm Bài VB (lambai.chamthi.io.vn)
Supports GDPT 2018 3-part structure:
  - PHẦN I: Multiple choice (A, B, C, D) with underlined correct letter
  - PHẦN II: True/False (a, b, c, d) with underlined true letters
  - PHẦN III: Short answer with 'Đáp án: ...' line
  - Optional 'Lời giải' / 'Hướng dẫn giải' blocks (hidden during exam)
  - OMML (<m:oMath>) -> LaTeX ($...$) for KaTeX rendering
  - Drawings & OLE/MathType WMF/EMF -> crisp inline/block PNG data URIs
"""
from __future__ import annotations

import base64
import html
import io
import os
import re
import shutil
import subprocess
import tempfile
import unicodedata
import zipfile
import xml.etree.ElementTree as ET
from typing import Any, Dict, List, Optional, Tuple

try:
    from PIL import Image, ImageChops
except ImportError:
    Image = None
    ImageChops = None

NS = {
    "w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "m": "http://schemas.openxmlformats.org/officeDocument/2006/math",
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "v": "urn:schemas-microsoft-com:vml",
}

W_NS = f"{{{NS['w']}}}"
M_NS = f"{{{NS['m']}}}"
R_NS = f"{{{NS['r']}}}"

SYMBOL_MAP = {
    "×": r"\times ",
    "÷": r"\div ",
    "±": r"\pm ",
    "∓": r"\mp ",
    "≤": r"\le ",
    "≥": r"\ge ",
    "≠": r"\ne ",
    "≈": r"\approx ",
    "∞": r"\infty ",
    "∈": r"\in ",
    "∉": r"\notin ",
    "⊂": r"\subset ",
    "⊃": r"\supset ",
    "⊆": r"\subseteq ",
    "⊇": r"\supseteq ",
    "∪": r"\cup ",
    "∩": r"\cap ",
    "∀": r"\forall ",
    "∃": r"\exists ",
    "⊥": r"\perp ",
    "∥": r"\parallel ",
    "°": r"^\circ ",
    "→": r"\to ",
    "⇒": r"\Rightarrow ",
    "⇔": r"\Leftrightarrow ",
    "↔": r"\leftrightarrow ",
    "∑": r"\sum ",
    "∏": r"\prod ",
    "∫": r"\int ",
    "α": r"\alpha ",
    "β": r"\beta ",
    "γ": r"\gamma ",
    "δ": r"\delta ",
    "Δ": r"\Delta ",
    "π": r"\pi ",
    "φ": r"\varphi ",
    "ϕ": r"\phi ",
    "ω": r"\omega ",
    "Ω": r"\Omega ",
    "θ": r"\theta ",
    "λ": r"\lambda ",
    "μ": r"\mu ",
    "σ": r"\sigma ",
    "ℝ": r"\mathbb{R}",
    "ℕ": r"\mathbb{N}",
    "ℤ": r"\mathbb{Z}",
    "ℚ": r"\mathbb{Q}",
    "ℂ": r"\mathbb{C}",
    "∅": r"\varnothing ",
    "·": r"\cdot ",
    "•": r"\cdot ",
    "−": "-",
    "–": "-",
    "…": r"\dots ",
    "∧": r"\wedge ",
    "∨": r"\vee ",
}


def _local(tag: str) -> str:
    return tag.split("}", 1)[-1] if "}" in tag else tag


def _escape_tex_text(s: str) -> str:
    out = []
    for ch in s:
        if ch in SYMBOL_MAP:
            out.append(SYMBOL_MAP[ch])
        elif ch in ("%", "#", "$", "&", "_"):
            out.append("\\" + ch)
        elif ch == "{":
            out.append(r"\{")
        elif ch == "}":
            out.append(r"\}")
        else:
            out.append(ch)
    return "".join(out)


def omml_to_latex(node: ET.Element) -> str:
    """Convert an OMML element subtree into clean LaTeX."""
    tag = _local(node.tag)

    if tag in ("oMath", "oMathPara", "e", "num", "den", "sub", "sup", "deg", "lim", "fName"):
        return "".join(omml_to_latex(c) for c in node)

    if tag == "r":
        txt = "".join(t.text or "" for t in node.findall(f"{M_NS}t"))
        rPr = node.find(f"{M_NS}rPr")
        sty = None
        if rPr is not None:
            sty_el = rPr.find(f"{M_NS}sty")
            if sty_el is not None:
                sty = sty_el.attrib.get(f"{M_NS}val")
        converted = _escape_tex_text(txt)
        if sty == "p" and re.fullmatch(r"[A-Za-zÀ-ỹ\s]+", txt.strip()) and len(txt.strip()) >= 2:
            if txt.strip() in ("sin", "cos", "tan", "cot", "lim", "log", "ln", "max", "min"):
                return "\\" + txt.strip() + " "
            return r"\text{" + txt + "}"
        return converted

    if tag == "f":
        num = node.find(f"{M_NS}num")
        den = node.find(f"{M_NS}den")
        n_tex = omml_to_latex(num) if num is not None else ""
        d_tex = omml_to_latex(den) if den is not None else ""
        return f"\\frac{{{n_tex}}}{{{d_tex}}}"

    if tag == "rad":
        deg = node.find(f"{M_NS}deg")
        e = node.find(f"{M_NS}e")
        deg_tex = omml_to_latex(deg).strip() if deg is not None else ""
        e_tex = omml_to_latex(e) if e is not None else ""
        if deg_tex:
            return f"\\sqrt[{deg_tex}]{{{e_tex}}}"
        return f"\\sqrt{{{e_tex}}}"

    if tag == "sSup":
        e = node.find(f"{M_NS}e")
        sup = node.find(f"{M_NS}sup")
        return f"{{{omml_to_latex(e) if e is not None else ''}}}^{{{omml_to_latex(sup) if sup is not None else ''}}}"

    if tag == "sSub":
        e = node.find(f"{M_NS}e")
        sub = node.find(f"{M_NS}sub")
        return f"{{{omml_to_latex(e) if e is not None else ''}}}_{{{omml_to_latex(sub) if sub is not None else ''}}}"

    if tag == "sSubSup":
        e = node.find(f"{M_NS}e")
        sub = node.find(f"{M_NS}sub")
        sup = node.find(f"{M_NS}sup")
        return (
            f"{{{omml_to_latex(e) if e is not None else ''}}}"
            f"_{{{omml_to_latex(sub) if sub is not None else ''}}}"
            f"^{{{omml_to_latex(sup) if sup is not None else ''}}}"
        )

    if tag == "sPre":
        e = node.find(f"{M_NS}e")
        sub = node.find(f"{M_NS}sub")
        sup = node.find(f"{M_NS}sup")
        return f"{{}}_{{{omml_to_latex(sub) if sub is not None else ''}}}^{{{omml_to_latex(sup) if sup is not None else ''}}}{{{omml_to_latex(e) if e is not None else ''}}}"

    if tag == "d":
        dPr = node.find(f"{M_NS}dPr")
        beg, end, sep = "(", ")", ","
        if dPr is not None:
            b_el = dPr.find(f"{M_NS}begChr")
            e_el = dPr.find(f"{M_NS}endChr")
            s_el = dPr.find(f"{M_NS}sepChr")
            if b_el is not None:
                beg = b_el.attrib.get(f"{M_NS}val", "(")
            if e_el is not None:
                end = e_el.attrib.get(f"{M_NS}val", ")")
            if s_el is not None:
                sep = s_el.attrib.get(f"{M_NS}val", ",")

        def _delim(c: str) -> str:
            if not c:
                return "."
            if c in ("{", "}"):
                return "\\" + c
            if c == "|":
                return "|"
            if c == "‖":
                return r"\|"
            return c

        es = [omml_to_latex(c) for c in node.findall(f"{M_NS}e")]
        inner = (sep + " ").join(es)
        if beg == "{" and end == "" and r"\begin{aligned}" in inner:
            inner_clean = inner.replace(r"\begin{aligned}", "").replace(r"\end{aligned}", "")
            return f"\\begin{{cases}}{inner_clean}\\end{{cases}}"
        return f"\\left{_delim(beg)}{inner}\\right{_delim(end)}"

    if tag == "eqArr":
        rows = []
        for e in node.findall(f"{M_NS}e"):
            row = omml_to_latex(e).strip()
            if row.startswith(r"\&"):
                row = row[2:].strip()
            rows.append(row)
        return r"\begin{aligned}" + r" \\ ".join(rows) + r"\end{aligned}"

    if tag == "m":
        rows = []
        for mr in node.findall(f"{M_NS}mr"):
            cells = [omml_to_latex(e) for e in mr.findall(f"{M_NS}e")]
            rows.append(" & ".join(cells))
        return r"\begin{matrix}" + r" \\ ".join(rows) + r"\end{matrix}"

    if tag == "func":
        fname = node.find(f"{M_NS}fName")
        e = node.find(f"{M_NS}e")
        fn_tex = omml_to_latex(fname).strip() if fname is not None else ""
        e_tex = omml_to_latex(e) if e is not None else ""
        return f"{fn_tex}{e_tex}"

    if tag == "limLow":
        e = node.find(f"{M_NS}e")
        lim = node.find(f"{M_NS}lim")
        base = omml_to_latex(e).strip() if e is not None else ""
        if base == "lim":
            base = r"\lim"
        return f"{base}_{{{omml_to_latex(lim) if lim is not None else ''}}}"

    if tag == "limUpp":
        e = node.find(f"{M_NS}e")
        lim = node.find(f"{M_NS}lim")
        return f"\\overset{{{omml_to_latex(lim) if lim is not None else ''}}}{{{omml_to_latex(e) if e is not None else ''}}}"

    if tag == "nary":
        nPr = node.find(f"{M_NS}naryPr")
        chr_val = "∫"
        if nPr is not None:
            c_el = nPr.find(f"{M_NS}chr")
            if c_el is not None:
                chr_val = c_el.attrib.get(f"{M_NS}val", "∫")
        op = SYMBOL_MAP.get(chr_val, r"\int ")
        sub = node.find(f"{M_NS}sub")
        sup = node.find(f"{M_NS}sup")
        e = node.find(f"{M_NS}e")
        s_tex = f"_{{{omml_to_latex(sub)}}}" if sub is not None and omml_to_latex(sub).strip() else ""
        u_tex = f"^{{{omml_to_latex(sup)}}}" if sup is not None and omml_to_latex(sup).strip() else ""
        return f"{op}{s_tex}{u_tex}{{{omml_to_latex(e) if e is not None else ''}}}"

    if tag == "acc":
        accPr = node.find(f"{M_NS}accPr")
        chr_val = "^"
        if accPr is not None:
            c_el = accPr.find(f"{M_NS}chr")
            if c_el is not None:
                chr_val = c_el.attrib.get(f"{M_NS}val", "^")
        e = node.find(f"{M_NS}e")
        e_tex = omml_to_latex(e) if e is not None else ""
        if chr_val in ("→", "⃗", "\u20d7"):
            return f"\\overrightarrow{{{e_tex}}}"
        if chr_val in ("¯", "̄", "\u0304", "\u0305"):
            return f"\\overline{{{e_tex}}}"
        return f"\\widehat{{{e_tex}}}"

    if tag == "bar":
        barPr = node.find(f"{M_NS}barPr")
        pos = "top"
        if barPr is not None:
            p_el = barPr.find(f"{M_NS}pos")
            if p_el is not None:
                pos = p_el.attrib.get(f"{M_NS}val", "top")
        e = node.find(f"{M_NS}e")
        e_tex = omml_to_latex(e) if e is not None else ""
        return f"\\underline{{{e_tex}}}" if pos == "bot" else f"\\overline{{{e_tex}}}"

    if tag in ("box", "groupChr", "borderBox"):
        e = node.find(f"{M_NS}e")
        return omml_to_latex(e) if e is not None else ""

    if tag in ("rPr", "fPr", "radPr", "dPr", "naryPr", "accPr", "barPr", "ctrlPr", "argPr", "eqArrPr", "mPr"):
        return ""

    return "".join(omml_to_latex(c) for c in node)


def _trim_whitespace_png(png_bytes: bytes, pad: int = 2) -> Tuple[bytes, int, int]:
    """Auto-trim surrounding white background on converted WMF/EMF PNGs."""
    if Image is None:
        return png_bytes, 0, 0
    try:
        im = Image.open(io.BytesIO(png_bytes)).convert("RGBA")
        bg = Image.new("RGBA", im.size, (255, 255, 255, 255))
        diff = ImageChops.difference(im, bg).convert("L")
        bbox = diff.getbbox()
        if bbox:
            x0 = max(0, bbox[0] - pad)
            y0 = max(0, bbox[1] - pad)
            x1 = min(im.width, bbox[2] + pad)
            y1 = min(im.height, bbox[3] + pad)
            im = im.crop((x0, y0, x1, y1))
        out = io.BytesIO()
        im.save(out, format="PNG", optimize=True)
        return out.getvalue(), im.width, im.height
    except Exception:
        return png_bytes, 0, 0


def _convert_media_map(zf: zipfile.ZipFile) -> Dict[str, Dict[str, Any]]:
    """Extract all media files from docx; convert WMF/EMF to PNG via LibreOffice/wmf2svg when available."""
    media_files = [n for n in zf.namelist() if n.startswith("word/media/")]
    result: Dict[str, Dict[str, Any]] = {}
    wmf_targets: List[Tuple[str, bytes]] = []

    for mf in media_files:
        rel_key = mf.replace("word/", "", 1)
        ext = os.path.splitext(mf)[1].lower()
        raw = zf.read(mf)
        if ext in (".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"):
            mime = {
                ".png": "image/png",
                ".jpg": "image/jpeg",
                ".jpeg": "image/jpeg",
                ".gif": "image/gif",
                ".webp": "image/webp",
                ".svg": "image/svg+xml",
            }[ext]
            w, h = 0, 0
            if Image is not None and ext != ".svg":
                try:
                    with Image.open(io.BytesIO(raw)) as im:
                        w, h = im.size
                except Exception:
                    pass
            b64 = base64.b64encode(raw).decode("ascii")
            result[rel_key] = {
                "data_uri": f"data:{mime};base64,{b64}",
                "width": w,
                "height": h,
                "is_inline_formula": False,
            }
        elif ext in (".wmf", ".emf"):
            wmf_targets.append((rel_key, raw))

    if wmf_targets:
        lo_bin = shutil.which("libreoffice") or shutil.which("soffice")
        wmf2svg_bin = shutil.which("wmf2svg")
        with tempfile.TemporaryDirectory(prefix="lb_media_") as tmpdir:
            if lo_bin:
                in_paths = []
                for idx, (rel_key, raw) in enumerate(wmf_targets):
                    ext = os.path.splitext(rel_key)[1].lower()
                    in_p = os.path.join(tmpdir, f"m_{idx}{ext}")
                    with open(in_p, "wb") as f:
                        f.write(raw)
                    in_paths.append((idx, rel_key, in_p))
                lo_profile = os.path.join(tmpdir, "lo_prof")
                cmd = [
                    lo_bin,
                    "--headless",
                    f"-env:UserInstallation=file://{lo_profile}",
                    "--convert-to",
                    "png",
                    "--outdir",
                    tmpdir,
                ] + [p for _, _, p in in_paths]
                try:
                    subprocess.run(
                        cmd,
                        env={**os.environ, "HOME": "/tmp", "TMPDIR": "/tmp"},
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                        timeout=45,
                        check=False,
                    )
                except Exception:
                    pass
                for idx, rel_key, _ in in_paths:
                    png_p = os.path.join(tmpdir, f"m_{idx}.png")
                    if os.path.exists(png_p) and os.path.getsize(png_p) > 0:
                        raw_png = open(png_p, "rb").read()
                        trimmed, w, h = _trim_whitespace_png(raw_png)
                        b64 = base64.b64encode(trimmed).decode("ascii")
                        result[rel_key] = {
                            "data_uri": f"data:image/png;base64,{b64}",
                            "width": w,
                            "height": h,
                            "is_inline_formula": (h > 0 and h <= 140),
                        }
            elif wmf2svg_bin:
                for idx, (rel_key, raw) in enumerate(wmf_targets):
                    if not rel_key.lower().endswith(".wmf"):
                        continue
                    in_p = os.path.join(tmpdir, f"m_{idx}.wmf")
                    out_p = os.path.join(tmpdir, f"m_{idx}.svg")
                    with open(in_p, "wb") as f:
                        f.write(raw)
                    try:
                        subprocess.run([wmf2svg_bin, "-o", out_p, in_p], timeout=10, check=False)
                        if os.path.exists(out_p) and os.path.getsize(out_p) > 0:
                            b64 = base64.b64encode(open(out_p, "rb").read()).decode("ascii")
                            result[rel_key] = {
                                "data_uri": f"data:image/svg+xml;base64,{b64}",
                                "width": 0,
                                "height": 0,
                                "is_inline_formula": True,
                            }
                    except Exception:
                        pass

    return result


class Token:
    """Atomic piece inside a paragraph: text (with style), math, img, tab, or br."""

    __slots__ = ("kind", "value", "underline", "bold", "italic", "vert")

    def __init__(
        self,
        kind: str,
        value: str,
        underline: bool = False,
        bold: bool = False,
        italic: bool = False,
        vert: str = "",
    ):
        self.kind = kind
        self.value = value
        self.underline = underline
        self.bold = bold
        self.italic = italic
        self.vert = vert


def _normalize_vi_ascii(s: str) -> str:
    """Accent-insensitive uppercase Vietnamese normalization (matching TRONDE normalizeViAsciiLocal)."""
    raw = unicodedata.normalize("NFD", str(s or ""))
    no_marks = "".join(ch for ch in raw if unicodedata.category(ch) != "Mn")
    no_marks = no_marks.replace("đ", "D").replace("Đ", "D")
    return re.sub(r"\s+", " ", no_marks).strip().upper()


def _rpr_flags(rPr: Optional[ET.Element]) -> Tuple[bool, bool, bool, str]:
    if rPr is None:
        return (False, False, False, "")
    is_u = False
    is_b = False
    is_i = False
    vert = ""
    u_el = rPr.find(f"{W_NS}u")
    if u_el is not None:
        u_val = u_el.attrib.get(f"{W_NS}val", "single").lower()
        if u_val not in ("none", "0", "false"):
            is_u = True
    b_el = rPr.find(f"{W_NS}b")
    if b_el is None:
        b_el = rPr.find(f"{W_NS}bCs")
    if b_el is not None:
        b_val = b_el.attrib.get(f"{W_NS}val", "1").lower()
        if b_val not in ("0", "false", "none"):
            is_b = True
    i_el = rPr.find(f"{W_NS}i")
    if i_el is not None:
        i_val = i_el.attrib.get(f"{W_NS}val", "1").lower()
        if i_val not in ("0", "false", "none"):
            is_i = True
    va_el = rPr.find(f"{W_NS}vertAlign")
    if va_el is not None:
        va_val = va_el.attrib.get(f"{W_NS}val", "").lower()
        if va_val == "subscript":
            vert = "sub"
        elif va_val == "superscript":
            vert = "sup"
    return (is_u, is_b, is_i, vert)


def _extract_paragraph_tokens(
    p: ET.Element,
    rels: Dict[str, str],
    media_map: Dict[str, Dict[str, Any]],
) -> List[Token]:
    tokens: List[Token] = []

    # Inherit paragraph-level rPr flags (TRONDE checkRunOrParaRPr parity)
    p_u, p_b, p_i, p_v = False, False, False, ""
    pPr = p.find(f"{W_NS}pPr")
    if pPr is not None:
        p_u, p_b, p_i, p_v = _rpr_flags(pPr.find(f"{W_NS}rPr"))

    for child in p:
        ctag = _local(child.tag)
        if ctag == "r":
            r_u, r_b, r_i, r_v = _rpr_flags(child.find(f"{W_NS}rPr"))
            is_u = r_u or p_u
            is_b = r_b or p_b
            is_i = r_i or p_i
            vert = r_v or p_v

            for sub in child:
                stag = _local(sub.tag)
                if stag == "t" and sub.text:
                    tokens.append(Token("text", sub.text, is_u, is_b, is_i, vert))
                elif stag == "tab":
                    tokens.append(Token("tab", "\t"))
                elif stag == "br":
                    tokens.append(Token("br", "<br>"))
                elif stag == "drawing":
                    blip = sub.find(".//a:blip", NS)
                    if blip is not None:
                        rid = blip.attrib.get(f"{R_NS}embed")
                        target = rels.get(rid, "")
                        if target in media_map:
                            info = media_map[target]
                            cls = "lb-inline-img" if info["is_inline_formula"] else "lb-fig-img"
                            tokens.append(Token("img", f'<img class="{cls}" src="{info["data_uri"]}" alt="">'))
                elif stag == "object":
                    im = sub.find(".//v:imagedata", NS)
                    if im is not None:
                        rid = im.attrib.get(f"{R_NS}id")
                        target = rels.get(rid, "")
                        if target in media_map:
                            info = media_map[target]
                            tokens.append(Token("img", f'<img class="lb-inline-img" src="{info["data_uri"]}" alt="">'))
        elif ctag in ("oMath", "oMathPara"):
            tex = omml_to_latex(child).strip()
            if tex:
                tokens.append(Token("math", tex))

    return tokens


def _tokens_to_html(tokens: List[Token]) -> str:
    parts: List[str] = []
    for tok in tokens:
        if tok.kind == "text":
            esc = html.escape(tok.value)
            if tok.vert == "sub":
                esc = f"<sub>{esc}</sub>"
            elif tok.vert == "sup":
                esc = f"<sup>{esc}</sup>"
            if tok.bold:
                esc = f"<strong>{esc}</strong>"
            if tok.italic:
                esc = f"<em>{esc}</em>"
            parts.append(esc)
        elif tok.kind == "math":
            parts.append(f'<span class="lb-math" data-tex="{html.escape(tok.value, quote=True)}">${html.escape(tok.value)}$</span>')
        elif tok.kind == "img":
            parts.append(tok.value)
        elif tok.kind == "tab":
            parts.append(" ")
        elif tok.kind == "br":
            parts.append("<br>")
    return "".join(parts).strip()


def _tokens_to_plain(tokens: List[Token]) -> str:
    out = []
    for tok in tokens:
        if tok.kind == "text":
            out.append(tok.value)
        elif tok.kind == "tab":
            out.append("\t")
        elif tok.kind == "br":
            out.append("\n")
        elif tok.kind == "math":
            out.append(f"${tok.value}$")
    return "".join(out)


def _tokens_to_stream(tokens: List[Token]) -> List[Tuple[str, Optional[Token]]]:
    stream: List[Tuple[str, Optional[Token]]] = []
    for tok in tokens:
        if tok.kind == "text":
            for ch in tok.value:
                stream.append((ch, tok))
        elif tok.kind == "tab":
            stream.append(("\t", tok))
        else:
            stream.append(("\ufffc", tok))
    return stream


def _stream_to_tokens(slice_stream: List[Tuple[str, Optional[Token]]]) -> List[Token]:
    sub_tokens: List[Token] = []
    buf: List[str] = []
    buf_style: Optional[Tuple[bool, bool, bool, str]] = None
    for ch, tok in slice_stream:
        if ch == "\ufffc" and tok is not None:
            if buf and buf_style is not None:
                sub_tokens.append(Token("text", "".join(buf), *buf_style))
                buf = []
                buf_style = None
            sub_tokens.append(tok)
        elif ch == "\t":
            if buf and buf_style is not None:
                sub_tokens.append(Token("text", "".join(buf), *buf_style))
                buf = []
                buf_style = None
            sub_tokens.append(Token("tab", "\t"))
        elif tok is not None:
            style = (tok.underline, tok.bold, tok.italic, tok.vert)
            if buf_style is not None and buf_style != style:
                sub_tokens.append(Token("text", "".join(buf), *buf_style))
                buf = []
            buf.append(ch)
            buf_style = style
    if buf and buf_style is not None:
        sub_tokens.append(Token("text", "".join(buf), *buf_style))
    return sub_tokens


def _split_tokens_on_line_breaks(tokens: List[Token], current_part: int) -> List[List[Token]]:
    """
    Split a paragraph containing soft line breaks (<w:br/>) into logical sub-paragraphs
    when the next segment starts an option (A./a)), question, part header, solution, or short answer.
    """
    if not any(t.kind == "br" for t in tokens):
        return [tokens]

    raw_segs: List[List[Token]] = []
    cur: List[Token] = []
    for tok in tokens:
        if tok.kind == "br":
            raw_segs.append(cur)
            cur = []
        else:
            cur.append(tok)
    raw_segs.append(cur)

    re_opt1 = re.compile(r"^\s*[A-D]\s*\.")
    re_opt2 = re.compile(r"^\s*[a-d]\s*\)")
    re_struct = re.compile(
        r"^\s*(?:PHAN\s+(?:I{1,3}|IV|[1-4])\b|(?:CAU|BAI|QUESTION)\s*\d+|(?:LOI\s*GIAI|HUONG\s*DAN\s*GIAI|HDG|LG|GIAI\s*[:.])|(?:DAP\s*(?:AN|SO)|TRA\s*LOI|D\s*/\s*A|DS|DA|KEY|KQ|KET\s*QUA)\s*[:=])",
        re.IGNORECASE,
    )

    merged: List[List[Token]] = []
    for seg in raw_segs:
        plain = _tokens_to_plain(seg).strip()
        norm = _normalize_vi_ascii(plain)
        is_break_boundary = bool(
            (current_part == 1 and re_opt1.match(plain))
            or (current_part == 2 and re_opt2.match(plain))
            or re_struct.match(norm)
        )
        if not merged or is_break_boundary:
            merged.append(seg)
        else:
            merged[-1] = merged[-1] + [Token("br", "<br>")] + seg
    return merged


def _split_part1_options(tokens: List[Token]) -> List[Tuple[str, bool, List[Token]]]:
    """
    Split a paragraph containing one or more Part I options (A., B., C., D.)
    even when concatenated like '...triệu.B.' or split across underlined runs.
    """
    stream = _tokens_to_stream(tokens)
    plain = "".join(ch for ch, _ in stream)
    pattern = re.compile(r"(?:^|(?<=[\t\s.\ufffc]))([A-D])\s*\.(?:\s|\t|(?=\ufffc)|(?=\S))")
    matches = []
    for m in pattern.finditer(plain):
        idx = m.start(1)
        letter = m.group(1)
        if idx > 0 and plain[idx - 1].isalpha():
            continue
        tok_at_letter = stream[idx][1]
        is_u = bool(tok_at_letter and tok_at_letter.underline)
        is_b = bool(tok_at_letter and tok_at_letter.bold)
        is_line_start = (idx == 0) or (plain[:idx].strip() == "")
        is_multi_space = idx >= 2 and plain[idx - 1] == " " and plain[idx - 2] == " "
        if not (is_b or is_u or is_line_start or plain[idx - 1] == "\t" or is_multi_space):
            continue
        matches.append((m.start(1), m.end(), letter, is_u))

    if not matches:
        return []

    valid = []
    expected_order = {"A": 0, "B": 1, "C": 2, "D": 3}
    last_ord = -1
    for m in matches:
        ord_v = expected_order[m[2]]
        if ord_v > last_ord:
            valid.append(m)
            last_ord = ord_v

    if not valid:
        return []

    results: List[Tuple[str, bool, List[Token]]] = []
    for idx_m, (l_start, content_start, letter, is_u) in enumerate(valid):
        end_pos = valid[idx_m + 1][0] if idx_m + 1 < len(valid) else len(stream)
        results.append((letter, is_u, _stream_to_tokens(stream[content_start:end_pos])))
    return results


def _split_part2_items(tokens: List[Token]) -> List[Tuple[str, bool, List[Token]]]:
    """
    Split a paragraph containing one or more Part II items: a), b), c), d)
    and detect whether each letter is underlined.
    """
    stream = _tokens_to_stream(tokens)
    plain = "".join(ch for ch, _ in stream)
    pattern = re.compile(r"(?:^|(?<=[\t\s.\ufffc]))([a-d])\s*\)(?:\s|\t|(?=\ufffc)|(?=\S))")
    matches = []
    for m in pattern.finditer(plain):
        idx = m.start(1)
        letter = m.group(1)
        if idx > 0 and plain[idx - 1].isalpha():
            continue
        tok_at = stream[idx][1]
        is_u = bool(tok_at and tok_at.underline)
        is_b = bool(tok_at and tok_at.bold)
        is_line_start = (idx == 0) or (plain[:idx].strip() == "")
        is_multi_space = idx >= 2 and plain[idx - 1] == " " and plain[idx - 2] == " "
        if not (is_b or is_u or is_line_start or plain[idx - 1] == "\t" or is_multi_space):
            continue
        matches.append((m.start(1), m.end(), letter, is_u))

    if not matches:
        return []

    valid = []
    expected_order = {"a": 0, "b": 1, "c": 2, "d": 3}
    last_ord = -1
    for m in matches:
        ord_v = expected_order[m[2]]
        if ord_v > last_ord:
            valid.append(m)
            last_ord = ord_v

    if not valid:
        return []

    results: List[Tuple[str, bool, List[Token]]] = []
    for idx_m, (l_start, content_start, letter, is_u) in enumerate(valid):
        end_pos = valid[idx_m + 1][0] if idx_m + 1 < len(valid) else len(stream)
        results.append((letter, is_u, _stream_to_tokens(stream[content_start:end_pos])))
    return results


def _split_stem_and_trailing_options(
    tokens: List[Token], part: int
) -> Tuple[List[Token], List[Tuple[str, bool, List[Token]]]]:
    """
    TRONDE splitStemAndTrailingOptions parity:
    If a stem paragraph ends with inline options (e.g. '... tính giá trị: A. 1 B. 2'),
    split into (stem_tokens, options_list).
    """
    if part not in (1, 2):
        return (tokens, [])
    stream = _tokens_to_stream(tokens)
    plain = "".join(ch for ch, _ in stream)
    if part == 1:
        pat = re.compile(r"(?:(?<=[\t\s.:?\ufffc]))(A)\s*\.(?:\s|\t|(?=\ufffc)|(?=\S))")
    else:
        pat = re.compile(r"(?:(?<=[\t\s.:?\ufffc]))(a)\s*\)(?:\s|\t|(?=\ufffc)|(?=\S))")

    for m in pat.finditer(plain):
        idx = m.start(1)
        if idx <= 2:
            continue
        if plain[idx - 1].isalpha():
            continue
        tok_at = stream[idx][1]
        is_styled = bool(tok_at and (tok_at.bold or tok_at.underline))
        after_tab = plain[idx - 1] == "\t"
        if not (is_styled or after_tab):
            continue
        prefix_toks = _stream_to_tokens(stream[:idx])
        suffix_toks = _stream_to_tokens(stream[idx:])
        opts = _split_part1_options(suffix_toks) if part == 1 else _split_part2_items(suffix_toks)
        if opts:
            return (prefix_toks, opts)
    return (tokens, [])


def _strip_prefix_from_tokens(tokens: List[Token], regex: str) -> List[Token]:
    """Remove a leading regex match (like 'Câu 1.' or 'Lời giải:') from a Token list."""
    stream = _tokens_to_stream(tokens)
    plain = "".join(ch for ch, _ in stream)
    m = re.match(regex, plain, flags=re.IGNORECASE)
    if not m:
        return tokens
    return _stream_to_tokens(stream[m.end():])


def _extract_short_answer(raw_line: str) -> Optional[str]:
    """
    TRONDE extractShortAnswer parity:
    Accepts Đáp án / Đáp số / Trả lời / Trả lời ngắn / Đ/A / ĐS / DA / KEY / KQ / Kết quả with ':' or '='.
    Normalizes minus signs and spaces around decimals.
    """
    s = str(raw_line or "").strip()
    m_sep = re.search(r"[:=]", s)
    if not m_sep or m_sep.start() <= 0:
        return None
    label_norm = _normalize_vi_ascii(s[: m_sep.start()])
    if not re.match(
        r"^(?:DAP\s*(?:AN|SO)(?:\s*TRA\s*LOI\s*NGAN)?|TRA\s*LOI(?:\s*NGAN)?|D\s*/\s*A|DS|DA|KEY|KQ|KET\s*QUA)$",
        label_norm,
    ):
        return None
    val = s[m_sep.end():].strip().strip("$").strip()
    val = re.sub(r"\.$", "", val).strip()
    val = re.sub(r"[−–—]", "-", val)
    val = re.sub(r"(-)\s+(?=\d)", r"\1", val)
    val = re.sub(r"(\d)\s*([,.])\s*(?=\d)", r"\1\2", val)
    return val if val else None


def _table_has_visible_borders(tbl: ET.Element) -> bool:
    tblPr = tbl.find(f"{W_NS}tblPr")
    if tblPr is None:
        return True
    borders = tblPr.find(f"{W_NS}tblBorders")
    if borders is None:
        return True
    visible = 0
    for side in borders:
        val = side.attrib.get(f"{W_NS}val", "single").lower()
        if val not in ("none", "nil"):
            visible += 1
    return visible > 0


def _parse_table_element(
    tbl: ET.Element,
    part: int,
    rels: Dict[str, str],
    media_map: Dict[str, Dict[str, Any]],
) -> Tuple[Optional[List[Tuple[str, bool, List[Token]]]], str]:
    """
    TRONDE extractOptionsFromTableInBrowser parity + HTML data table rendering:
    - If part in (1, 2) and table cells contain >= 2 distinct option labels (A-D or a-d),
      extract them as structured options.
    - Otherwise render the Word table as clean HTML (<div class="lb-doc-table-wrap"><table class="lb-doc-table">...).
    """
    rows = tbl.findall(f"{W_NS}tr")
    if not rows:
        return (None, "")

    # 1. Try option extraction for Part I / Part II
    if part in (1, 2):
        extracted: List[Tuple[str, bool, List[Token]]] = []
        seen_labels = set()
        for tr in rows:
            for tc in tr.findall(f"{W_NS}tc"):
                cell_tokens: List[Token] = []
                for p in tc.findall(f"{W_NS}p"):
                    ptoks = _extract_paragraph_tokens(p, rels, media_map)
                    if ptoks:
                        if cell_tokens:
                            cell_tokens.append(Token("br", "<br>"))
                        cell_tokens.extend(ptoks)
                if not cell_tokens:
                    continue
                opts = _split_part1_options(cell_tokens) if part == 1 else _split_part2_items(cell_tokens)
                for letter, is_u, otoks in opts:
                    if letter not in seen_labels:
                        seen_labels.add(letter)
                        extracted.append((letter, is_u, otoks))
        if len(extracted) >= 2:
            return (extracted, "")

    # 2. Render as HTML table (data table or layout table)
    is_bordered = _table_has_visible_borders(tbl)
    cls = "lb-doc-table" if is_bordered else "lb-doc-table is-layout"
    tr_html_list: List[str] = []
    for r_idx, tr in enumerate(rows):
        td_html_list: List[str] = []
        for tc in tr.findall(f"{W_NS}tc"):
            tcPr = tc.find(f"{W_NS}tcPr")
            colspan_attr = ""
            if tcPr is not None:
                gs = tcPr.find(f"{W_NS}gridSpan")
                if gs is not None:
                    span_val = gs.attrib.get(f"{W_NS}val", "1")
                    if span_val.isdigit() and int(span_val) > 1:
                        colspan_attr = f' colspan="{span_val}"'
            cell_parts: List[str] = []
            for p in tc.findall(f"{W_NS}p"):
                ptoks = _extract_paragraph_tokens(p, rels, media_map)
                phtml = _tokens_to_html(ptoks)
                if phtml:
                    cell_parts.append(phtml)
            cell_content = "<br>".join(cell_parts)
            tag = "th" if (is_bordered and r_idx == 0) else "td"
            td_html_list.append(f"<{tag}{colspan_attr}>{cell_content}</{tag}>")
        if td_html_list:
            tr_html_list.append("<tr>" + "".join(td_html_list) + "</tr>")

    if not tr_html_list:
        return (None, "")
    table_html = f'<div class="lb-doc-table-wrap"><table class="{cls}"><tbody>' + "".join(tr_html_list) + "</tbody></table></div>"
    return (None, table_html)



def _extract_answer_key_from_table(
    tbl: ET.Element,
    section_part: int,
    ext_keys: Dict[int, Dict[int, Any]],
) -> bool:
    """
    Parse end-of-file summary answer tables (common in school/AI-authored .docx):
      - Part I horizontal pairs:  ['Câu', '1', '2', ...] / ['ĐA', 'B', 'C', ...]
      - Part II vertical table:   ['Câu', 'Ý a)', 'Ý b)', 'Ý c)', 'Ý d)'] / ['Câu 19', 'Đúng', 'Đúng', 'Đúng', 'Sai']
      - Part III horizontal pairs: ['Câu', '23', '24', ...] / ['Đáp án', '8', '27', ...]
    Returns True if any answer was extracted.
    """
    rows = tbl.findall(f"{W_NS}tr")
    if len(rows) < 2:
        return False

    grid: List[List[str]] = []
    for tr in rows:
        cells = [
            " ".join(t.text or "" for t in tc.findall(f".//{W_NS}t")).strip()
            for tc in tr.findall(f"{W_NS}tc")
        ]
        if any(cells):
            grid.append(cells)
    if len(grid) < 2:
        return False

    found_any = False
    header0 = [_normalize_vi_ascii(c) for c in grid[0]]

    # Case A: Part II vertical table (columns for a, b, c, d)
    col_map: Dict[str, int] = {}
    for ci, htxt in enumerate(header0):
        m_sub = re.search(r"\b(?:Y\s*)?([ABCD])\s*\)?$", htxt)
        if m_sub and ci > 0:
            col_map[m_sub.group(1).lower()] = ci
    if len(col_map) >= 2 and (section_part == 2 or any("DUNG" in _normalize_vi_ascii(c) or "SAI" in _normalize_vi_ascii(c) for r in grid[1:] for c in r[1:])):
        for r in grid[1:]:
            if not r:
                continue
            m_qnum = re.search(r"(\d+)", r[0])
            if not m_qnum:
                continue
            qnum = int(m_qnum.group(1))
            ans_map: Dict[str, bool] = {}
            for sub_k, ci in col_map.items():
                if ci < len(r):
                    vnorm = _normalize_vi_ascii(r[ci])
                    if vnorm in ("DUNG", "D", "TRUE", "T", "1"):
                        ans_map[sub_k] = True
                    elif vnorm in ("SAI", "S", "FALSE", "F", "0"):
                        ans_map[sub_k] = False
            if ans_map:
                ext_keys[2][qnum] = ans_map
                found_any = True
        if found_any:
            return True

    # Case B: Horizontal pair rows (Câu / ĐA or Đáp án) for Part I or Part III
    r_idx = 0
    while r_idx + 1 < len(grid):
        r_q = grid[r_idx]
        r_a = grid[r_idx + 1]
        q_lbl = _normalize_vi_ascii(r_q[0]) if r_q else ""
        a_lbl = _normalize_vi_ascii(r_a[0]) if r_a else ""
        if re.match(r"^(?:CAU|BAI|STT)$", q_lbl) and re.match(r"^(?:DA|D\s*/\s*A|DAP\s*AN|DAP\s*SO|DS|KEY|KQ)$", a_lbl):
            pairs: List[Tuple[int, str]] = []
            for ci in range(1, min(len(r_q), len(r_a))):
                m_num = re.search(r"(\d+)", r_q[ci])
                val = r_a[ci].strip()
                if m_num and val:
                    pairs.append((int(m_num.group(1)), val))
            if pairs:
                target_part = section_part
                if target_part not in (1, 3):
                    # Auto-detect: all single letters A-D -> Part I, else Part III
                    if all(re.match(r"^[A-Da-d]$", v) for _, v in pairs):
                        target_part = 1
                    else:
                        target_part = 3
                for qnum, val in pairs:
                    if target_part == 1:
                        m_let = re.match(r"^([A-Da-d])", val)
                        if m_let:
                            ext_keys[1][qnum] = m_let.group(1).upper()
                            found_any = True
                    else:
                        clean_v = re.sub(r"[−–—]", "-", val)
                        clean_v = re.sub(r"(-)\s+(?=\d)", r"\1", clean_v)
                        clean_v = re.sub(r"(\d)\s*([,.])\s*(?=\d)", r"\1\2", clean_v)
                        ext_keys[3][qnum] = clean_v
                        found_any = True
            r_idx += 2
        else:
            r_idx += 1

    return found_any


def parse_tronde_docx(docx_bytes: bytes, filename: str = "de_thi.docx") -> Dict[str, Any]:
    """
    Parse a TRONDE-standard .docx file into structured exam JSON + answer key + warnings.
    Synchronized with TRONDE VB v2.0 Word parser rules.
    """
    with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
        rels_xml = zf.read("word/_rels/document.xml.rels")
        doc_xml = zf.read("word/document.xml")
        media_map = _convert_media_map(zf)

    rels = {r.attrib["Id"]: r.attrib["Target"] for r in ET.fromstring(rels_xml)}
    root = ET.fromstring(doc_xml)
    body = root.find(f"{W_NS}body")
    if body is None:
        raise ValueError("File .docx không hợp lệ (thiếu word/document.xml body).")

    part_points: Dict[int, Optional[float]] = {1: None, 2: None, 3: None}
    parts_meta: Dict[int, str] = {}
    questions_p1: List[Dict[str, Any]] = []
    questions_p2: List[Dict[str, Any]] = []
    questions_p3: List[Dict[str, Any]] = []
    warnings: List[str] = []

    current_part = 1
    current_q: Optional[Dict[str, Any]] = None
    last_opt_key: Optional[str] = None
    in_solution = False
    in_answer_key_section = False
    ans_key_part = 0
    ext_keys: Dict[int, Dict[int, Any]] = {1: {}, 2: {}, 3: {}}
    re_ans_section_hdr = re.compile(r"^(?:DAP\s*AN(?:\s+(?:VA\s+HUONG\s*DAN\s*CHAM|DE\s+THI|CHI\s+TIET|THAM\s+KHAO))?|BANG\s*DAP\s*AN(?:\s+\S+){0,4}|HUONG\s*DAN\s*CHAM(?:\s+\S+){0,4})\s*[:.]?$")

    def _flush_question():
        nonlocal current_q, last_opt_key, in_solution
        if current_q is None:
            return
        q = current_q
        current_q = None
        last_opt_key = None
        in_solution = False

        if q["part"] == 1:
            if len(q["options"]) < 2:
                warnings.append(f"Phần I - Câu {q['number']}: Chỉ nhận diện được {len(q['options'])} phương án A/B/C/D.")
            elif not q["answer"]:
                warnings.append(f"Phần I - Câu {q['number']}: Chưa gạch chân đáp án đúng.")
            questions_p1.append(q)
        elif q["part"] == 2:
            if len(q["options"]) < 4:
                warnings.append(f"Phần II - Câu {q['number']}: Chỉ nhận diện được {len(q['options'])}/4 ý a/b/c/d.")
            questions_p2.append(q)
        elif q["part"] == 3:
            if not q["answer"] and q.get("_stem_ul_chunks"):
                q["answer"] = "".join(q["_stem_ul_chunks"]).strip()
            if not q["answer"]:
                warnings.append(f"Phần III - Câu {q['number']}: Chưa tìm thấy dòng Đáp án.")
            q.pop("_stem_ul_chunks", None)
            questions_p3.append(q)

    # Exact TRONDE VB v2.0 normalized Vietnamese patterns
    re_part1 = re.compile(r"^(?:PHAN\s*(?:I|1)(?:\b|[\.:\)])|(?:I|1)\s*[\.:\)]\s*(?:PHAN\b|CAU\s+TRAC\s+NGHIEM|TRAC\s+NGHIEM))")
    re_part2 = re.compile(r"^(?:PHAN\s*(?:II|2)(?:\b|[\.:\)])|(?:II|2)\s*[\.:\)]\s*(?:PHAN\b|CAU\s+TRAC\s+NGHIEM|TRAC\s+NGHIEM))")
    re_part3 = re.compile(r"^(?:PHAN\s*(?:III|3)(?:\b|[\.:\)])|(?:III|3)\s*[\.:\)]\s*(?:PHAN\b|CAU\s+TRAC\s+NGHIEM|TRAC\s+NGHIEM))")
    re_part4 = re.compile(r"^(?:PHAN\s*(?:IV|4)(?:\b|[\.:\)])|(?:IV|4)\s*[\.:\)]\s*(?:PHAN\b|TU\s+LUAN|CAU\s+HOI\s+TU\s+LUAN)|(?:A|B)\s*[\.:\)]\s*(?:PHAN\s+)?TU\s+LUAN\b)")
    re_end = re.compile(r"^[-—–_=\*]{2,}\s*HET\s*[-—–_=\*]{2,}")
    re_pts = re.compile(r"\(\s*(\d+(?:[.,]\d+)?)\s*điểm\s*\)", re.IGNORECASE)
    re_q = re.compile(r"^\s*(?:C(?:â|a[\u0300-\u036f]*)u|Question|B(?:à|a[\u0300-\u036f]*)i)\s*(\d+)\s*(?:\([^)]*\))?\s*[\.:\)]\s*", re.IGNORECASE)
    re_sol = re.compile(r"^(?:LOI\s*GIAI|HUONG\s*DAN\s*GIAI|HDG|LG)\s*(?:[:.\-]|$)|^GIAI\s*[:.]\s*")
    re_sol_strip = r"^\s*(?:Lời\s*giải|Hướng\s*dẫn\s*giải|HDG|LG|Giải)\s*[:.\-]?\s*"

    past_end = False
    for el in body:
        tag_name = _local(el.tag)
        if tag_name == "sectPr":
            continue

        # Handle Word Tables (<w:tbl>)
        if tag_name == "tbl":
            if in_answer_key_section:
                _extract_answer_key_from_table(el, ans_key_part, ext_keys)
                continue
            if past_end or current_part == 4 or current_q is None:
                continue
            tbl_opts, tbl_html = _parse_table_element(el, current_part, rels, media_map)
            if in_solution:
                if tbl_html:
                    current_q["solution_html"] += tbl_html
                continue
            if tbl_opts and current_part in (1, 2):
                for letter, is_u, otoks in tbl_opts:
                    current_q["options"][letter] = _tokens_to_html(otoks)
                    last_opt_key = letter
                    if current_part == 1 and is_u:
                        current_q["answer"] = letter
                    elif current_part == 2:
                        current_q["answer"][letter] = bool(is_u)
            elif tbl_html:
                if last_opt_key and last_opt_key in current_q["options"]:
                    current_q["options"][last_opt_key] += tbl_html
                else:
                    current_q["stem_html"] += tbl_html
            continue

        if tag_name != "p":
            continue

        raw_tokens = _extract_paragraph_tokens(el, rels, media_map)
        sub_token_lists = _split_tokens_on_line_breaks(raw_tokens, current_part)

        for tokens in sub_token_lists:
            plain = _tokens_to_plain(tokens).strip()
            if not plain and not any(t.kind == "img" for t in tokens):
                continue
            norm = _normalize_vi_ascii(plain)

            # Detect standalone end-of-document "Đáp án:" / "Bảng đáp án:" section (even after --- HẾT ---)
            if not in_answer_key_section and re_ans_section_hdr.match(norm) and (questions_p1 or questions_p2 or questions_p3 or current_q):
                _flush_question()
                in_answer_key_section = True
                past_end = False
                ans_key_part = 0
                continue

            if in_answer_key_section:
                if re_part3.match(norm):
                    ans_key_part = 3
                elif re_part2.match(norm):
                    ans_key_part = 2
                elif re_part1.match(norm):
                    ans_key_part = 1
                continue

            # Stop parsing questions at --- HẾT --- (still allow an Answer Key section below it)
            if re_end.match(norm):
                _flush_question()
                past_end = True
                continue

            if past_end:
                continue

            # 1. Check PHẦN I / II / III / IV headers
            new_part = None
            if re_part4.match(norm):
                new_part = 4
            elif re_part3.match(norm):
                new_part = 3
            elif re_part2.match(norm):
                new_part = 2
            elif re_part1.match(norm):
                new_part = 1

            if new_part is not None:
                _flush_question()
                current_part = new_part
                if new_part in (1, 2, 3):
                    parts_meta[current_part] = plain
                    m_pts = re_pts.search(plain)
                    if m_pts:
                        try:
                            part_points[current_part] = float(m_pts.group(1).replace(",", "."))
                        except ValueError:
                            pass
                continue

            if current_part == 4:
                continue

            # 2. Check Câu N. / Bài N. / Question N.
            m_q = re_q.match(plain)
            if m_q:
                _flush_question()
                q_num = int(m_q.group(1))
                stem_tokens = _strip_prefix_from_tokens(tokens, re_q.pattern)
                trailing_opts: List[Tuple[str, bool, List[Token]]] = []
                if current_part in (1, 2):
                    stem_tokens, trailing_opts = _split_stem_and_trailing_options(stem_tokens, current_part)

                ul_chunks: List[str] = []
                if current_part == 3:
                    for t in stem_tokens:
                        if t.kind == "text" and t.underline and t.value.strip():
                            ul_chunks.append(t.value.strip())

                current_q = {
                    "id": f"p{current_part}_q{q_num}",
                    "part": current_part,
                    "number": q_num,
                    "stem_html": _tokens_to_html(stem_tokens),
                    "options": {},
                    "answer": {} if current_part == 2 else None,
                    "solution_html": "",
                    "_stem_ul_chunks": ul_chunks,
                }
                last_opt_key = None
                in_solution = False
                for letter, is_u, otoks in trailing_opts:
                    current_q["options"][letter] = _tokens_to_html(otoks)
                    last_opt_key = letter
                    if current_part == 1 and is_u:
                        current_q["answer"] = letter
                    elif current_part == 2:
                        current_q["answer"][letter] = bool(is_u)
                continue

            if current_q is None:
                continue

            # 3. Check Lời giải / Hướng dẫn giải / HDG / LG / Giải:
            if re_sol.match(norm):
                in_solution = True
                last_opt_key = None
                sol_tokens = _strip_prefix_from_tokens(tokens, re_sol_strip)
                sol_plain = _tokens_to_plain(sol_tokens).strip()
                if current_part == 3 and not current_q["answer"] and sol_plain:
                    sa_inline = _extract_short_answer(sol_plain)
                    if sa_inline is not None:
                        current_q["answer"] = sa_inline
                sol_html = _tokens_to_html(sol_tokens)
                if sol_html:
                    current_q["solution_html"] += f"<p>{sol_html}</p>"
                continue

            if in_solution:
                if current_part == 3 and not current_q["answer"]:
                    sa_in_sol = _extract_short_answer(plain)
                    if sa_in_sol is not None:
                        current_q["answer"] = sa_in_sol
                current_q["solution_html"] += f"<p>{_tokens_to_html(tokens)}</p>"
                continue

            # 4. Part III short answer line (outside solution)
            if current_part == 3:
                sa_val = _extract_short_answer(plain)
                if sa_val is not None:
                    current_q["answer"] = sa_val
                    continue
                for t in tokens:
                    if t.kind == "text" and t.underline and t.value.strip():
                        current_q["_stem_ul_chunks"].append(t.value.strip())

            # 5. Part I options (A. B. C. D.)
            if current_part == 1:
                opts = _split_part1_options(tokens)
                if opts:
                    for letter, is_u, opt_tokens in opts:
                        current_q["options"][letter] = _tokens_to_html(opt_tokens)
                        last_opt_key = letter
                        if is_u:
                            current_q["answer"] = letter
                    continue
                if not current_q["options"]:
                    stem_t, tr_opts = _split_stem_and_trailing_options(tokens, 1)
                    if tr_opts:
                        frag = _tokens_to_html(stem_t)
                        if frag:
                            current_q["stem_html"] = f"{current_q['stem_html']}<p>{frag}</p>" if current_q["stem_html"] else frag
                        for letter, is_u, otoks in tr_opts:
                            current_q["options"][letter] = _tokens_to_html(otoks)
                            last_opt_key = letter
                            if is_u:
                                current_q["answer"] = letter
                        continue

            # 6. Part II items (a) b) c) d))
            if current_part == 2:
                items = _split_part2_items(tokens)
                if items:
                    for letter, is_u, item_tokens in items:
                        current_q["options"][letter] = _tokens_to_html(item_tokens)
                        current_q["answer"][letter] = bool(is_u)
                        last_opt_key = letter
                    continue
                if not current_q["options"]:
                    stem_t, tr_opts = _split_stem_and_trailing_options(tokens, 2)
                    if tr_opts:
                        frag = _tokens_to_html(stem_t)
                        if frag:
                            current_q["stem_html"] = f"{current_q['stem_html']}<p>{frag}</p>" if current_q["stem_html"] else frag
                        for letter, is_u, otoks in tr_opts:
                            current_q["options"][letter] = _tokens_to_html(otoks)
                            current_q["answer"][letter] = bool(is_u)
                            last_opt_key = letter
                        continue

            # 7. Continuation paragraph: attach to last option if options already started, else to stem
            frag = _tokens_to_html(tokens)
            if frag:
                if last_opt_key and last_opt_key in current_q["options"]:
                    current_q["options"][last_opt_key] += f"<br>{frag}"
                elif current_q["stem_html"]:
                    current_q["stem_html"] += f"<p>{frag}</p>"
                else:
                    current_q["stem_html"] = frag

    _flush_question()

    # Merge end-of-file summary answer key tables (only fills missing answers, never overwrites TRONDE underlines)
    if ext_keys[1] or ext_keys[2] or ext_keys[3]:
        for q in questions_p1:
            if not q["answer"] and q["number"] in ext_keys[1]:
                q["answer"] = ext_keys[1][q["number"]]
        for q in questions_p2:
            if q["number"] in ext_keys[2] and not any(q["answer"].values()):
                for sk, sv in ext_keys[2][q["number"]].items():
                    if sk in q["options"]:
                        q["answer"][sk] = bool(sv)
        for q in questions_p3:
            if not q["answer"] and q["number"] in ext_keys[3]:
                q["answer"] = ext_keys[3][q["number"]]

        # Recompute warnings cleanly after merging summary answer tables
        warnings = []
        for q in questions_p1:
            if len(q["options"]) < 2:
                warnings.append(f"Phần I - Câu {q['number']}: Chỉ nhận diện được {len(q['options'])} phương án A/B/C/D.")
            elif not q["answer"]:
                warnings.append(f"Phần I - Câu {q['number']}: Chưa có đáp án đúng.")
        for q in questions_p2:
            if len(q["options"]) < 4:
                warnings.append(f"Phần II - Câu {q['number']}: Chỉ nhận diện được {len(q['options'])}/4 ý a/b/c/d.")
        for q in questions_p3:
            if not q["answer"]:
                warnings.append(f"Phần III - Câu {q['number']}: Chưa có đáp án.")

    # Compute suggested scoring
    n1, n2, n3 = len(questions_p1), len(questions_p2), len(questions_p3)
    p1_per_q = round(part_points[1] / n1, 4) if (part_points[1] and n1 > 0) else 0.25
    p2_per_q = round(part_points[2] / n2, 4) if (part_points[2] and n2 > 0) else 1.0
    p3_per_q = round(part_points[3] / n3, 4) if (part_points[3] and n3 > 0) else 0.5

    # Build clean student-facing exam payload (NO answers, NO solutions) and answer key
    student_questions = []
    answer_key = {"part1": {}, "part2": {}, "part3": {}}
    solutions = {}

    for q in questions_p1 + questions_p2 + questions_p3:
        student_questions.append({
            "id": q["id"],
            "part": q["part"],
            "number": q["number"],
            "stem_html": q["stem_html"],
            "options": q["options"],
        })
        if q["part"] == 1:
            answer_key["part1"][q["id"]] = q["answer"] or ""
        elif q["part"] == 2:
            ans_map = {}
            for k in ("a", "b", "c", "d"):
                if k in q["options"]:
                    ans_map[k] = bool(q["answer"].get(k, False))
            answer_key["part2"][q["id"]] = ans_map
        elif q["part"] == 3:
            answer_key["part3"][q["id"]] = q["answer"] or ""
        if q["solution_html"]:
            solutions[q["id"]] = q["solution_html"]

    title = os.path.splitext(os.path.basename(filename))[0].replace("_", " ").strip()
    return {
        "title": title,
        "parts_meta": parts_meta,
        "counts": {"part1": n1, "part2": n2, "part3": n3, "total": n1 + n2 + n3},
        "scoring": {
            "p1_per_q": p1_per_q,
            "p2_per_q": p2_per_q,
            "p2_scale": [0.0, 0.1, 0.25, 0.5, 1.0],
            "p3_per_q": p3_per_q,
            "max_score": round(n1 * p1_per_q + n2 * p2_per_q + n3 * p3_per_q, 2),
        },
        "questions": student_questions,
        "answer_key": answer_key,
        "solutions": solutions,
        "warnings": warnings,
        "stats": {
            "omml_count": len(root.findall(".//m:oMath", NS)),
            "media_count": len(media_map),
        },
    }
