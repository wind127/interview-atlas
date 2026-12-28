"""No-script reading view. Only typed references and validated credits become links."""

from html import escape, unescape
import re
from urllib.parse import parse_qs, quote

from .legacy_pages import is_credit


_LINK = re.compile(r"\[([^\]\n]+)\]\((?:\.\./)?index\.html#([^)\s]*)\)")


def _plain(value):
    return escape(re.sub(r"\\([^\w\s])", r"\1", unescape(value)).replace("**", ""))


def _target(fragment, items, refs):
    params = parse_qs(fragment)
    session = items.get(params.get("id", [""])[0])
    if session:
        second = params.get("t", ["0"])[0]
        if session.get("audio") and re.fullmatch(r"\d+(\.\d+)?", second):
            return session["audio"] + "#t=" + second
        return session.get("transcript") or f"04-reviews/{session['id']}.md"
    ref = refs.get(params.get("ref", [""])[0], {})
    if "file" in ref:
        return "legacy-original/" + quote(ref["file"])
    if "video" in ref:
        return items.get(ref["video"], {}).get("video")
    route = ref.get("route", "")
    if route.startswith("report") and route[-1:] in "0123":
        key = ("frequency", "gaps", "expression", "timeline")[int(route[-1])]
        return f"06-analysis/original/{key}.md"
    if route.startswith("review"):
        for s in items.values():
            if s.get("legacyId") == route[6:]:
                return f"04-reviews/{s['id']}.md"
    return "分类题库.md" if route.startswith("bank") else "我的面试档案.md"


def static_board(sessions, insights, history):
    """Render the preserved panels, or the current build for a fresh archive."""
    legacy = history or {}
    panels = (legacy.get("overview") or {}).get("panels")
    if not panels:
        pick = insights.get("featured") or {}
        panels = [dict(title=pick.get("title", "Practice · 复练"), text=pick.get("body", "")),
                  *insights.get("reports", [])]
    items = {s["id"]: s for s in sessions}

    def inline(line):
        result, end = [], 0
        for match in _LINK.finditer(line):
            result.append(_plain(line[end:match.start()]))
            href = _target(match[2], items, legacy.get("refs", {}))
            text = _plain(match[1])
            result.append(f'<a href="{escape(href)}">{text}</a>' if href else text)
            end = match.end()
        return "".join(result) + _plain(line[end:])

    out = ['<style>.staticBoard{max-width:72ch;margin:auto;padding:1.5rem;font:17px/1.7 Georgia,serif;'
           'overflow-wrap:anywhere}.staticBoard section{margin:2rem 0}.staticBoard p{margin:.6rem 0}'
           '.staticBoard table{border-collapse:collapse}.staticBoard td,.staticBoard th{padding:.4rem;'
           'border:1px solid #adc2b6}.staticBoard a{color:#125a47}</style>',
           '<main class="staticBoard"><h1>Review board · 复练概览</h1>']
    for panel in panels:
        out.append("<section><h2>" + escape(panel["title"]) + "</h2>")
        table = False
        listing = None
        for raw in panel["text"].splitlines():
            row = raw.strip()
            item = re.match(r"^(-|\d+\.)\s+(.+)", row)
            kind = ("ul" if item[1] == "-" else "ol") if item else None
            if listing and listing != kind:
                out.append(f"</{listing}>")
                listing = None
            if row.startswith("|") and row.endswith("|"):
                cells = re.split(r"(?<!\\)\|", row[1:-1])
                if all(re.fullmatch(r"\s*:?-+:?\s*", cell) for cell in cells):
                    continue
                tag = "td" if table else "th"
                if not table:
                    out.append('<div style="overflow:auto"><table>')
                table = True
                out.append("<tr>" + "".join(f"<{tag}>{inline(c)}</{tag}>" for c in cells) + "</tr>")
                continue
            if table:
                out.append("</table></div>")
                table = False
            if item:
                if not listing:
                    listing = kind
                    out.append(f"<{listing}>")
                out.append("<li>" + inline(item[2]) + "</li>")
            elif row:
                tag = "h3" if row.startswith("#") else "p"
                out.append(f"<{tag}>" + inline(row.lstrip("# ")) + f"</{tag}>")
        if table:
            out.append("</table></div>")
        if listing:
            out.append(f"</{listing}>")
        out.append("</section>")
    links = [f'<a href="{escape(c["href"])}" rel="noopener noreferrer" target="_blank">{escape(c["label"])}</a>'
             for c in (legacy.get("overview") or {}).get("credits", []) if is_credit(c["href"])]
    if links:
        out.append("<footer>" + " · ".join(links) + "</footer>")
    return "\n".join(out) + "</main>"
