#!/usr/bin/env python3
"""
Builds the Pleiades handbook: docs/handbook/*.md -> docs/handbook/pdf/*.pdf.

Each Markdown file is one document (an app or a major feature) in two parts: how
to use it from the dashboard, and how it is built. They are also bound together
into docs/handbook/pdf/Pleiades-Handbook.pdf.

Standard library only, plus Google Chrome for printing — nothing to install. The
Markdown dialect is deliberately small (headings, paragraphs, lists, tables,
code, quotes, and a `flow` fence that draws a step diagram), because the source
files are written for it and a full Markdown engine is not worth a dependency.

    python3 scripts/build-handbook.py            # every document + the combined one
    python3 scripts/build-handbook.py 03-email   # one document

Front matter, at the top of each file:

    ---
    title: Email and mailboxes
    subtitle: Sending, receiving and the AI badge
    ---
"""
import html
import os
import re
import subprocess
import sys
import tempfile
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "docs" / "handbook"
OUT = SRC / "pdf"
CHROME = os.environ.get(
    "CHROME", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
)

CSS = """
@page { size: A4; margin: 18mm 16mm 18mm 16mm; }
:root { --ink:#1b1f24; --muted:#5b6470; --line:#dfe3e8; --accent:#4b3fd1; --soft:#f4f3ff; --code:#f5f6f8; }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { font-family: -apple-system, "Helvetica Neue", Helvetica, Arial, sans-serif; color: var(--ink);
       font-size: 10.2pt; line-height: 1.5; margin: 0; }
.cover { min-height: 245mm; display: flex; flex-direction: column; justify-content: space-between;
         border-left: 6px solid var(--accent); padding: 8mm 0 0 10mm; break-before: page; break-after: page; }
.cover:first-child { break-before: auto; }
.cover .brand { font-size: 9pt; letter-spacing: .18em; text-transform: uppercase; color: var(--accent); font-weight: 700; }
.cover h1 { font-size: 30pt; line-height: 1.1; margin: 18mm 0 4mm; border: 0; padding: 0; }
.cover .sub { font-size: 13pt; color: var(--muted); max-width: 140mm; }
.cover .meta { font-size: 8.5pt; color: var(--muted); border-top: 1px solid var(--line); padding-top: 3mm; }
.toc { break-after: page; }
.toc h2 { margin-top: 0; }
.toc ol { padding-left: 5mm; } .toc li { margin: 1.2mm 0; } .toc .p { font-weight: 700; margin-top: 4mm; color: var(--accent); }
h1 { font-size: 19pt; margin: 0 0 5mm; padding-bottom: 2mm; border-bottom: 2px solid var(--accent); break-before: page; }
h1.first { break-before: auto; }
h2 { font-size: 13.5pt; margin: 7mm 0 2mm; color: var(--ink); break-after: avoid; }
h3 { font-size: 11pt; margin: 5mm 0 1.5mm; color: var(--accent); break-after: avoid; }
p { margin: 0 0 2.6mm; }
ul, ol { margin: 0 0 3mm; padding-left: 6mm; } li { margin: .6mm 0; }
code { font-family: "SF Mono", Menlo, Consolas, monospace; font-size: 8.6pt; background: var(--code);
       padding: .2mm 1.2mm; border-radius: 1mm; }
pre { background: var(--code); border: 1px solid var(--line); border-radius: 2mm; padding: 3mm 4mm;
      font-size: 8.3pt; line-height: 1.45; white-space: pre-wrap; word-break: break-word; break-inside: avoid; margin: 0 0 3mm; }
pre code { background: none; padding: 0; font-size: inherit; }
table { width: 100%; border-collapse: collapse; margin: 1mm 0 4mm; font-size: 9pt; break-inside: auto; }
th { text-align: left; background: var(--soft); color: var(--ink); font-weight: 700; }
th, td { border: 1px solid var(--line); padding: 1.6mm 2.2mm; vertical-align: top; }
tr { break-inside: avoid; }
blockquote { margin: 0 0 3.5mm; padding: 2.5mm 4mm; background: var(--soft); border-left: 3px solid var(--accent);
             border-radius: 0 2mm 2mm 0; break-inside: avoid; }
blockquote p:last-child { margin: 0; }
.flow { display: flex; flex-wrap: wrap; align-items: stretch; gap: 0; margin: 1mm 0 4mm; break-inside: avoid; }
.flow .step { border: 1px solid var(--accent); background: #fff; border-radius: 2mm; padding: 2mm 3mm;
              font-size: 8.8pt; max-width: 52mm; }
.flow .step b { display: block; color: var(--accent); font-size: 8pt; text-transform: uppercase; letter-spacing: .05em; }
.flow .arrow { align-self: center; padding: 0 1.6mm; color: var(--accent); font-weight: 700; }
a { color: var(--accent); text-decoration: none; }
.part-label { font-size: 8.5pt; letter-spacing: .14em; text-transform: uppercase; color: var(--muted); margin: 0 0 1mm; }
"""


def inline(text: str) -> str:
    """Escapes, then applies `code`, **bold**, *em* and [links](url).

    Code spans are swapped for placeholders first, so emphasis that contains code
    (`**rules come from `config`**`) still pairs up, and nothing inside code is
    ever treated as markup.
    """
    codes = []

    def stash(m):
        codes.append(f"<code>{html.escape(m.group(1))}</code>")
        return f"\x00{len(codes) - 1}\x00"

    s = re.sub(r"`([^`]+)`", stash, text)
    s = html.escape(s)
    s = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", s)
    s = re.sub(r"(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])", r"<i>\1</i>", s)
    s = re.sub(r"\[([^\]]+)\]\(([^)]+)\)", r'<a href="\2">\1</a>', s)
    return re.sub(r"\x00(\d+)\x00", lambda m: codes[int(m.group(1))], s)


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")


def parse_front(md: str):
    meta = {}
    if md.startswith("---\n"):
        end = md.index("\n---", 4)
        for line in md[4:end].splitlines():
            if ":" in line:
                k, v = line.split(":", 1)
                meta[k.strip()] = v.strip()
        md = md[end + 4 :]
    return meta, md


def render_table(rows):
    cells = [[c.strip() for c in r.strip().strip("|").split("|")] for r in rows]
    head, body = cells[0], [r for r in cells[2:]]
    h = "".join(f"<th>{inline(c)}</th>" for c in head)
    b = "".join("<tr>" + "".join(f"<td>{inline(c)}</td>" for c in r) + "</tr>" for r in body)
    return f"<table><thead><tr>{h}</tr></thead><tbody>{b}</tbody></table>"


def render_flow(lines):
    steps = []
    for line in lines:
        if not line.strip():
            continue
        if "|" in line:
            title, desc = line.split("|", 1)
            steps.append(f'<div class="step"><b>{inline(title.strip())}</b>{inline(desc.strip())}</div>')
        else:
            steps.append(f'<div class="step">{inline(line.strip())}</div>')
    return '<div class="flow">' + '<span class="arrow">→</span>'.join(steps) + "</div>"


def render_list(lines, ordered):
    """One level of nesting: lines indented by two or more spaces nest under the previous item."""
    tag = "ol" if ordered else "ul"
    out, i = [f"<{tag}>"], 0
    marker = re.compile(r"^(\s*)(?:[-*]|\d+\.)\s+(.*)$")
    items = []
    for line in lines:
        m = marker.match(line)
        if m and len(m.group(1)) < 2:
            items.append([m.group(2), []])
        elif m and items:
            items[-1][1].append(m.group(2))
        elif items:
            items[-1][0] += " " + line.strip()
    for text, kids in items:
        sub = ""
        if kids:
            sub = "<ul>" + "".join(f"<li>{inline(k)}</li>" for k in kids) + "</ul>"
        out.append(f"<li>{inline(text)}{sub}</li>")
    out.append(f"</{tag}>")
    return "".join(out)


def render_body(md: str):
    lines = md.splitlines()
    out, toc, i = [], [], 0
    first_h1 = True
    while i < len(lines):
        line = lines[i]
        if line.startswith("```"):
            lang = line[3:].strip()
            block = []
            i += 1
            while i < len(lines) and not lines[i].startswith("```"):
                block.append(lines[i])
                i += 1
            i += 1
            if lang == "flow":
                out.append(render_flow(block))
            else:
                out.append(f"<pre><code>{html.escape(chr(10).join(block))}</code></pre>")
            continue
        if line.startswith("# "):
            text = line[2:].strip()
            cls = ' class="first"' if first_h1 else ""
            first_h1 = False
            toc.append(("p", text))
            out.append(f'<h1 id="{slug(text)}"{cls}>{inline(text)}</h1>')
            i += 1
            continue
        if line.startswith("## "):
            text = line[3:].strip()
            toc.append(("s", text))
            out.append(f'<h2 id="{slug(text)}">{inline(text)}</h2>')
            i += 1
            continue
        if line.startswith("### "):
            out.append(f"<h3>{inline(line[4:].strip())}</h3>")
            i += 1
            continue
        if line.startswith("|"):
            rows = []
            while i < len(lines) and lines[i].startswith("|"):
                rows.append(lines[i])
                i += 1
            out.append(render_table(rows))
            continue
        if line.startswith(">"):
            block = []
            while i < len(lines) and lines[i].startswith(">"):
                block.append(lines[i][1:].strip())
                i += 1
            paras = "\n".join(block).split("\n\n")
            out.append("<blockquote>" + "".join(f"<p>{inline(' '.join(p.split()))}</p>" for p in paras) + "</blockquote>")
            continue
        if re.match(r"^\s*([-*]|\d+\.)\s+", line):
            ordered = bool(re.match(r"^\d+\.", line))
            block = []
            while i < len(lines) and (re.match(r"^\s*([-*]|\d+\.)\s+", lines[i]) or (lines[i].startswith("  ") and lines[i].strip())):
                block.append(lines[i])
                i += 1
            out.append(render_list(block, ordered))
            continue
        if not line.strip():
            i += 1
            continue
        para = []
        while i < len(lines) and lines[i].strip() and not re.match(r"^(#|\||>|```|\s*([-*]|\d+\.)\s)", lines[i]):
            para.append(lines[i].strip())
            i += 1
        out.append(f"<p>{inline(' '.join(para))}</p>")
    return "\n".join(out), toc


def document_html(meta, body, toc, number=None):
    # One list per part, so section numbers restart under each part heading.
    groups = []
    for kind, text in toc:
        if kind == "p":
            groups.append([text, []])
        elif groups:
            groups[-1][1].append(text)
    items = []
    for part, sections in groups:
        links = "".join(f'<li><a href="#{slug(t)}">{inline(t)}</a></li>' for t in sections)
        items.append(f'<div class="p">{inline(part)}</div><ol>{links}</ol>')
    num = f"{number} · " if number else ""
    cover = f"""
<section class="cover">
  <div>
    <div class="brand">Pleiades handbook · Godwin Austen Labs</div>
    <h1>{inline(meta.get('title', 'Untitled'))}</h1>
    <div class="sub">{inline(meta.get('subtitle', ''))}</div>
  </div>
  <div class="meta">{num}Part 1 is for everyone who uses this in the dashboard. Part 2 is for developers.
  Generated {date.today().isoformat()} from <code>docs/handbook/</code> in the pleiades repository.</div>
</section>
<section class="toc"><h2>Contents</h2>{''.join(items)}</section>
"""
    return cover + body


def page(title, inner):
    return f"""<!doctype html><html><head><meta charset="utf-8"><title>{html.escape(title)}</title>
<style>{CSS}</style></head><body>{inner}</body></html>"""


def print_pdf(html_text, pdf_path: Path):
    with tempfile.NamedTemporaryFile("w", suffix=".html", delete=False, encoding="utf-8") as f:
        f.write(html_text)
        tmp = f.name
    try:
        subprocess.run(
            [CHROME, "--headless=new", "--disable-gpu", "--no-pdf-header-footer",
             f"--print-to-pdf={pdf_path}", f"file://{tmp}"],
            check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120,
        )
    finally:
        os.unlink(tmp)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    only = sys.argv[1:]
    files = sorted(p for p in SRC.glob("*.md") if p.name != "README.md")
    combined = []
    for path in files:
        meta, md = parse_front(path.read_text(encoding="utf-8"))
        body, toc = render_body(md)
        number = path.stem.split("-", 1)[0]
        doc = document_html(meta, body, toc, number)
        combined.append(doc)
        if only and path.stem not in only:
            continue
        name = f"{path.stem}.pdf"
        print_pdf(page(meta.get("title", path.stem), doc), OUT / name)
        print(f"built {OUT.relative_to(ROOT) / name}")
    if not only:
        print_pdf(page("Pleiades handbook", "\n".join(combined)), OUT / "Pleiades-Handbook.pdf")
        print(f"built {(OUT / 'Pleiades-Handbook.pdf').relative_to(ROOT)}")


if __name__ == "__main__":
    main()
