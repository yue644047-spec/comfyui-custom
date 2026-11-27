import re
import sys
from pathlib import Path

from docx import Document
from docx.enum.section import WD_ORIENT
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

BODY_FONT = "宋体"
TITLE_FONT = "微软雅黑"
CODE_FONT = "Consolas"
MONO_COLOR = RGBColor(0x33, 0x33, 0x33)
HEAD_COLOR = RGBColor(0x1F, 0x33, 0x4E)


def set_east_asia(run, name):
    run.font.name = name
    rpr = run._element.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.append(rfonts)
    rfonts.set(qn("w:eastAsia"), name)
    rfonts.set(qn("w:ascii"), name)
    rfonts.set(qn("w:hAnsi"), name)


def add_page_number(paragraph, text_prefix):
    if text_prefix:
        run = paragraph.add_run(text_prefix)
        run.font.size = Pt(8.5)
        run.font.color.rgb = RGBColor(0x88, 0x88, 0x88)
    paragraph.add_run("第 ")
    fld = OxmlElement("w:fldSimple")
    fld.set(qn("w:instr"), "PAGE")
    paragraph._p.append(fld)
    paragraph.add_run(" 页 / 共 ")
    fld2 = OxmlElement("w:fldSimple")
    fld2.set(qn("w:instr"), "NUMPAGES")
    paragraph._p.append(fld2)
    paragraph.add_run(" 页")
    for run in paragraph.runs:
        run.font.size = Pt(8.5)
        run.font.name = BODY_FONT
        run.font.color.rgb = RGBColor(0x88, 0x88, 0x88)


def shade(cell, hex_fill="EEF2F7"):
    tcPr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), hex_fill)
    tcPr.append(shd)


def repeat_header(row):
    trPr = row._tr.get_or_add_trPr()
    el = OxmlElement("w:tblHeader")
    el.set(qn("w:val"), "true")
    trPr.append(el)


def no_split(row):
    trPr = row._tr.get_or_add_trPr()
    el = OxmlElement("w:cantSplit")
    el.set(qn("w:val"), "true")
    trPr.append(el)


def add_inline(paragraph, text, size, bold_all=False):
    text = text.replace("&", "&")
    parts = re.split(r"(\*\*[^*]+\*\*|`[^`]+`)", text)
    for part in parts:
        if not part:
            continue
        if part.startswith("**") and part.endswith("**") and len(part) > 4:
            run = paragraph.add_run(part[2:-2])
            run.bold = True
            set_east_asia(run, BODY_FONT)
            run.font.size = Pt(size)
        elif part.startswith("`") and part.endswith("`") and len(part) > 2:
            run = paragraph.add_run(part[1:-1])
            run.font.name = CODE_FONT
            run._element.get_or_add_rPr()
            rfonts = run._element.rPr.find(qn("w:rFonts"))
            if rfonts is None:
                rfonts = OxmlElement("w:rFonts")
                run._element.rPr.append(rfonts)
            rfonts.set(qn("w:eastAsia"), BODY_FONT)
            run.font.size = Pt(size - 0.5)
            run.font.color.rgb = MONO_COLOR
        else:
            run = paragraph.add_run(part)
            set_east_asia(run, BODY_FONT)
            run.font.size = Pt(size)
            if bold_all:
                run.bold = True


def style_document(doc, landscape):
    sec = doc.sections[0]
    sec.orientation = WD_ORIENT.LANDSCAPE if landscape else WD_ORIENT.PORTRAIT
    sec.page_width, sec.page_height = (Cm(29.7), Cm(21.0)) if landscape else (Cm(21.0), Cm(29.7))
    sec.left_margin = Cm(2.0)
    sec.right_margin = Cm(2.0)
    sec.top_margin = Cm(2.0)
    sec.bottom_margin = Cm(1.8)

    normal = doc.styles["Normal"]
    normal.font.name = BODY_FONT
    normal.font.size = Pt(10.5)
    normal.element.rPr.rFonts.set(qn("w:eastAsia"), BODY_FONT)
    normal.paragraph_format.space_after = Pt(4)
    normal.paragraph_format.line_spacing = 1.2

    for name, size, before, after in (("Heading 1", 17, 0, 8), ("Heading 2", 13, 9, 5), ("Heading 3", 11, 7, 4)):
        st = doc.styles[name]
        st.font.name = TITLE_FONT
        st.font.size = Pt(size)
        st.font.bold = True
        st.font.color.rgb = HEAD_COLOR
        st.element.rPr.rFonts.set(qn("w:eastAsia"), TITLE_FONT)
        st.paragraph_format.space_before = Pt(before)
        st.paragraph_format.space_after = Pt(after)
        st.paragraph_format.keep_with_next = True
        st.paragraph_format.left_indent = Cm(0)
        st.paragraph_format.first_line_indent = Cm(0)


def convert(md_path: Path, out_path: Path):
    lines = md_path.read_text(encoding="utf-8").splitlines()
    max_cols = 0
    for line in lines:
        if line.strip().startswith("|"):
            max_cols = max(max_cols, line.count("|") - 1)
    doc = Document()
    style_document(doc, landscape=max_cols >= 9)

    # footer with page numbers
    footer_p = doc.sections[0].footer.paragraphs[0]
    footer_p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    add_page_number(footer_p, md_path.stem + "　")

    i = 0
    table_idx = 0
    while i < len(lines):
        line = lines[i].rstrip()
        stripped = line.strip()
        if not stripped:
            i += 1
            continue
        if stripped.startswith("|"):
            block = []
            while i < len(lines) and lines[i].strip().startswith("|"):
                block.append(lines[i].strip())
                i += 1
            rows = []
            for row in block:
                cells = [c.strip() for c in row.strip("|").split("|")]
                if all(re.fullmatch(r":?-{2,}:?", c) for c in cells if c):
                    continue
                rows.append(cells)
            if not rows:
                continue
            ncols = max(len(r) for r in rows)
            table = doc.add_table(rows=0, cols=ncols)
            table.style = "Table Grid"
            table.alignment = WD_TABLE_ALIGNMENT.CENTER
            table.autofit = False
            usable = doc.sections[0].page_width - doc.sections[0].left_margin - doc.sections[0].right_margin
            weights = []
            for ci in range(ncols):
                lens = [len(r[ci]) if ci < len(r) else 0 for r in rows]
                avg = sum(lens) / max(len(lens), 1)
                w = min(max(avg, 3), 34)
                # 长文件名/长路径列给小列宽会把字符串切碎，按最长 token 抬高权重
                longest_token = 0
                for r in rows:
                    for tok in re.split(r"[\s，、；/]", r[ci] if ci < len(r) else ""):
                        longest_token = max(longest_token, len(tok))
                if longest_token > 18:
                    w = max(w, min(longest_token * 0.45, 30))
                weights.append(w)
            total_w = sum(weights)
            widths = [int(usable * w / total_w) for w in weights]
            for ri, cells in enumerate(rows):
                cells = cells + [""] * (ncols - len(cells))
                row = table.add_row()
                for ci, text in enumerate(cells):
                    cell = row.cells[ci]
                    cell.width = widths[ci]
                    cell.text = ""
                    p = cell.paragraphs[0]
                    p.paragraph_format.space_after = Pt(2)
                    p.paragraph_format.line_spacing = 1.15
                    size = 8.5 if ncols >= 8 else (9 if ncols >= 6 else 9.5)
                    add_inline(p, text, size, bold_all=(ri == 0))
                    if ri == 0:
                        shade(cell)
                        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
            repeat_header(table.rows[0])
            for row in table.rows:
                no_split(row)
            tblPr = table._tbl.tblPr
            layout = OxmlElement("w:tblLayout")
            layout.set(qn("w:type"), "fixed")
            tblPr.append(layout)
            table_idx += 1
            doc.add_paragraph()
            continue
        if stripped.startswith("# "):
            p = doc.add_paragraph(style="Heading 1")
            add_inline(p, stripped[2:], 17, bold_all=True)
        elif stripped.startswith("## "):
            p = doc.add_paragraph(style="Heading 2")
            add_inline(p, stripped[3:], 13, bold_all=True)
        elif stripped.startswith("### "):
            p = doc.add_paragraph(style="Heading 3")
            add_inline(p, stripped[4:], 11, bold_all=True)
        elif stripped.startswith("- ") or stripped.startswith("* "):
            text = "• " + stripped[2:]
            p = doc.add_paragraph()
            p.paragraph_format.left_indent = Cm(0.6)
            p.paragraph_format.first_line_indent = Cm(-0.35)
            add_inline(p, text, 10.5)
        elif re.match(r"^\d+\.\s", stripped):
            p = doc.add_paragraph()
            p.paragraph_format.left_indent = Cm(0.8)
            p.paragraph_format.first_line_indent = Cm(-0.5)
            add_inline(p, stripped, 10.5)
        else:
            p = doc.add_paragraph()
            add_inline(p, stripped, 10.5)
        i += 1

    doc.save(out_path)
    return max_cols


if __name__ == "__main__":
    src_dir = Path(sys.argv[1])
    out_dir = Path(sys.argv[2]) if len(sys.argv) > 2 else src_dir
    out_dir.mkdir(parents=True, exist_ok=True)
    for md in sorted(src_dir.glob("*.md")):
        try:
            cols = convert(md, out_dir / (md.stem + ".docx"))
            print(f"{md.name} -> {md.stem}.docx (max cols {cols})")
        except PermissionError:
            print(f"SKIP {md.name}: docx is open in another program")


