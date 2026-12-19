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
    """Atomic piece inside a paragraph: text (with style), math, img, or tab."""

    __slots__ = ("kind", "value", "underline", "bold", "italic")

    def __init__(
        self,
        kind: str,
        value: str,
        underline: bool = False,
        bold: bool = False,
        italic: bool = False,
    ):
        self.kind = kind
        self.value = value
        self.underline = underline
        self.bold = bold
        self.italic = italic


def _extract_paragraph_tokens(
    p: ET.Element,
    rels: Dict[str, str],
    media_map: Dict[str, Dict[str, Any]],
) -> List[Token]:
    tokens: List[Token] = []

    for child in p:
        ctag = _local(child.tag)
        if ctag == "r":
            rPr = child.find(f"{W_NS}rPr")
            is_u = False
            is_b = False
            is_i = False
            if rPr is not None:
                u_el = rPr.find(f"{W_NS}u")
                if u_el is not None and u_el.attrib.get(f"{W_NS}val", "single") != "none":
                    is_u = True
                b_el = rPr.find(f"{W_NS}b")
                if b_el is not None and b_el.attrib.get(f"{W_NS}val", "1") not in ("0", "false"):
                    is_b = True
                i_el = rPr.find(f"{W_NS}i")
                if i_el is not None and i_el.attrib.get(f"{W_NS}val", "1") not in ("0", "false"):
                    is_i = True

            for sub in child:
                stag = _local(sub.tag)
                if stag == "t" and sub.text:
                    tokens.append(Token("text", sub.text, is_u, is_b, is_i))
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
        elif tok.kind == "math":
            out.append(f"${tok.value}$")
    return "".join(out)


def _split_part1_options(tokens: List[Token]) -> List[Tuple[str, bool, List[Token]]]:
    """
    Split a paragraph containing one or more Part I options (A., B., C., D.)
    even when concatenated like '...triệu.B.' or split across underlined runs.
    Returns list of (letter, is_underlined, option_body_tokens).
    """
    # Build character-level stream for text tokens while keeping non-text tokens indexed
    stream: List[Tuple[str, Optional[Token]]] = []
    for tok in tokens:
        if tok.kind == "text":
            for ch in tok.value:
                stream.append((ch, tok))
        elif tok.kind == "tab":
            stream.append(("\t", tok))
        else:
            stream.append(("\ufffc", tok))

    plain = "".join(ch for ch, _ in stream)
    # Match option labels A. B. C. D. at start, after tab/whitespace, or right after '.' or non-letter
    pattern = re.compile(r"(?:^|(?<=[\t\s.\ufffc]))([A-D])\s*\.(?:\s|\t|(?=\ufffc)|(?=\S))")
    matches = []
    for m in pattern.finditer(plain):
        idx = m.start(1)
        letter = m.group(1)
        # Ensure we don't match middle of a word like "P.A."
        if idx > 0 and plain[idx - 1].isalpha():
            continue
        # Only accept if letter is bold or underlined, or at start/tab, or valid A/B/C/D sequence
        tok_at_letter = stream[idx][1]
        is_u = bool(tok_at_letter and tok_at_letter.underline)
        is_b = bool(tok_at_letter and tok_at_letter.bold)
        if not (is_b or is_u or idx == 0 or plain[idx - 1] == "\t"):
            continue
        matches.append((m.start(1), m.end(), letter, is_u))

    if not matches:
        return []

    # Filter matches to keep a strictly increasing valid A->B->C->D sequence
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
        # Reconstruct tokens from stream[content_start:end_pos]
        sub_tokens: List[Token] = []
        buf = []
        buf_style = None
        for ch, tok in stream[content_start:end_pos]:
            if ch == "\ufffc" and tok is not None:
                if buf:
                    sub_tokens.append(Token("text", "".join(buf), *buf_style))
                    buf = []
                    buf_style = None
                sub_tokens.append(tok)
            elif ch == "\t":
                if buf:
                    sub_tokens.append(Token("text", "".join(buf), *buf_style))
                    buf = []
                    buf_style = None
                sub_tokens.append(Token("tab", "\t"))
            elif tok is not None:
                style = (tok.underline, tok.bold, tok.italic)
                if buf_style is not None and buf_style != style:
                    sub_tokens.append(Token("text", "".join(buf), *buf_style))
                    buf = []
                buf.append(ch)
                buf_style = style
        if buf and buf_style is not None:
            sub_tokens.append(Token("text", "".join(buf), *buf_style))
        results.append((letter, is_u, sub_tokens))
    return results


def _detect_part2_item(tokens: List[Token]) -> Optional[Tuple[str, bool, List[Token]]]:
    """Detect a Part II item starting with a), b), c), or d) and whether the letter is underlined."""
    # Find first non-space character
    stream: List[Tuple[str, Optional[Token]]] = []
    for tok in tokens:
        if tok.kind == "text":
            for ch in tok.value:
                stream.append((ch, tok))
        elif tok.kind == "tab":
            stream.append(("\t", tok))
        else:
            stream.append(("\ufffc", tok))

    plain = "".join(ch for ch, _ in stream)
    m = re.match(r"^\s*([a-d])\s*\)\s*", plain)
    if not m:
        return None
    letter = m.group(1)
    l_idx = m.start(1)
    tok_at = stream[l_idx][1]
    is_u = bool(tok_at and tok_at.underline)
    content_start = m.end()

    sub_tokens: List[Token] = []
    buf = []
    buf_style = None
    for ch, tok in stream[content_start:]:
        if ch == "\ufffc" and tok is not None:
            if buf:
                sub_tokens.append(Token("text", "".join(buf), *buf_style))
                buf = []
                buf_style = None
            sub_tokens.append(tok)
        elif ch == "\t":
            if buf:
                sub_tokens.append(Token("text", "".join(buf), *buf_style))
                buf = []
                buf_style = None
            sub_tokens.append(Token("tab", "\t"))
        elif tok is not None:
            style = (tok.underline, tok.bold, tok.italic)
            if buf_style is not None and buf_style != style:
                sub_tokens.append(Token("text", "".join(buf), *buf_style))
                buf = []
            buf.append(ch)
            buf_style = style
    if buf and buf_style is not None:
        sub_tokens.append(Token("text", "".join(buf), *buf_style))
    return (letter, is_u, sub_tokens)


def _strip_prefix_from_tokens(tokens: List[Token], regex: str) -> List[Token]:
    """Strip a regex prefix (like 'Câu 12.') from the leading text tokens."""
    stream: List[Tuple[str, Optional[Token]]] = []
    for tok in tokens:
        if tok.kind == "text":
            for ch in tok.value:
                stream.append((ch, tok))
        else:
            stream.append(("\ufffc", tok))
    plain = "".join(ch for ch, _ in stream)
    m = re.match(regex, plain)
    if not m:
        return tokens
    cut = m.end()
    out: List[Token] = []
    buf = []
    buf_style = None
    for ch, tok in stream[cut:]:
        if ch == "\ufffc" and tok is not None:
            if buf:
                out.append(Token("text", "".join(buf), *buf_style))
                buf = []
                buf_style = None
            out.append(tok)
        elif tok is not None:
            style = (tok.underline, tok.bold, tok.italic)
            if buf_style is not None and buf_style != style:
                out.append(Token("text", "".join(buf), *buf_style))
                buf = []
            buf.append(ch)
            buf_style = style
    if buf and buf_style is not None:
        out.append(Token("text", "".join(buf), *buf_style))
    return out


def parse_tronde_docx(docx_bytes: bytes, filename: str = "de_thi.docx") -> Dict[str, Any]:
    """
    Parse a TRONDE-standard .docx file into structured exam JSON + answer key.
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

    current_part = 1
    current_q: Optional[Dict[str, Any]] = None
    in_solution = False

    def _flush_question():
        nonlocal current_q, in_solution
        if current_q is None:
            return
        q = current_q
        current_q = None
        in_solution = False
        if q["part"] == 1:
            questions_p1.append(q)
        elif q["part"] == 2:
            questions_p2.append(q)
        elif q["part"] == 3:
            questions_p3.append(q)

    re_part = re.compile(r"^\s*PHẦN\s+(I{1,3}|1|2|3)\b", re.IGNORECASE)
    re_pts = re.compile(r"\(\s*(\d+(?:[.,]\d+)?)\s*điểm\s*\)", re.IGNORECASE)
    re_q = re.compile(r"^\s*Câu\s+(\d+)\s*[:.]\s*", re.IGNORECASE)
    re_sol = re.compile(r"^\s*(Lời\s+giải|Hướng\s+dẫn\s+giải)\s*[:.]?", re.IGNORECASE)
    re_ans_p3 = re.compile(r"^\s*(?:Đáp\s*án|Key|KQ|Kết\s*quả)\s*[:.]\s*(.+)$", re.IGNORECASE)

    for el in body:
        if _local(el.tag) != "p":
            continue
        tokens = _extract_paragraph_tokens(el, rels, media_map)
        plain = _tokens_to_plain(tokens).strip()
        if not plain and not any(t.kind == "img" for t in tokens):
            continue

        # 1. Check PHẦN header
        m_part = re_part.match(plain)
        if m_part:
            _flush_question()
            p_raw = m_part.group(1).upper()
            current_part = {"I": 1, "1": 1, "II": 2, "2": 2, "III": 3, "3": 3}[p_raw]
            parts_meta[current_part] = plain
            m_pts = re_pts.search(plain)
            if m_pts:
                try:
                    part_points[current_part] = float(m_pts.group(1).replace(",", "."))
                except ValueError:
                    pass
            continue

        # 2. Check Câu N.
        m_q = re_q.match(plain)
        if m_q:
            _flush_question()
            q_num = int(m_q.group(1))
            stem_tokens = _strip_prefix_from_tokens(tokens, r"^\s*Câu\s+\d+\s*[:.]\s*")
            current_q = {
                "id": f"p{current_part}_q{q_num}",
                "part": current_part,
                "number": q_num,
                "stem_html": _tokens_to_html(stem_tokens),
                "options": {},      # Part I: {"A": html, ...} | Part II: {"a": html, ...}
                "answer": None,     # Part I: "A" | Part II: {"a": True/False, ...} | Part III: "1,06"
                "solution_html": "",
            }
            if current_part == 2:
                current_q["answer"] = {}
            in_solution = False
            continue

        if current_q is None:
            continue

        # 3. Check Lời giải block
        if re_sol.match(plain):
            in_solution = True
            sol_tokens = _strip_prefix_from_tokens(tokens, r"^\s*(?:Lời\s+giải|Hướng\s+dẫn\s+giải)\s*[:.]?\s*")
            sol_html = _tokens_to_html(sol_tokens)
            if sol_html:
                current_q["solution_html"] += f"<p>{sol_html}</p>"
            continue

        # 4. Check Part III "Đáp án: ..." line
        if current_part == 3:
            m_ans = re_ans_p3.match(plain)
            if m_ans:
                ans_val = m_ans.group(1).strip().strip("$").strip()
                current_q["answer"] = ans_val
                continue

        if in_solution:
            current_q["solution_html"] += f"<p>{_tokens_to_html(tokens)}</p>"
            continue

        # 5. Part I options (A. B. C. D.)
        if current_part == 1:
            opts = _split_part1_options(tokens)
            if opts:
                for letter, is_u, opt_tokens in opts:
                    current_q["options"][letter] = _tokens_to_html(opt_tokens)
                    if is_u:
                        current_q["answer"] = letter
                continue

        # 6. Part II items (a) b) c) d))
        if current_part == 2:
            item = _detect_part2_item(tokens)
            if item:
                letter, is_u, item_tokens = item
                current_q["options"][letter] = _tokens_to_html(item_tokens)
                current_q["answer"][letter] = bool(is_u)
                continue

        # 7. Otherwise append continuation paragraph (including standalone figure images) to stem
        frag = _tokens_to_html(tokens)
        if frag:
            if current_q["stem_html"]:
                current_q["stem_html"] += f"<p>{frag}</p>"
            else:
                current_q["stem_html"] = frag

    _flush_question()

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
            # Ensure a, b, c, d all exist with default False if not underlined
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
        "stats": {
            "omml_count": len(root.findall(".//m:oMath", NS)),
            "media_count": len(media_map),
        },
    }
