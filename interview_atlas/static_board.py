"""No-script reading view. Only typed references and validated credits become links."""

from html import escape, unescape
import re
from urllib.parse import parse_qs, quote

from .legacy_pages import is_credit
from .legacy_widgets import _shape, _SHAPES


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


def _graphic(node):
    if isinstance(node, str):
        return escape(node)
    tag = node["tag"]
    if tag not in _SHAPES:
        return ""
    attrs = _shape(tag, {k.lower(): v for k, v in node["attrs"].items()})["attrs"]
    attr = "".join(f' {k}="{escape(v)}"' for k, v in attrs.items())
    children = "".join(_graphic(child) for child in node["children"])
    return f"<{tag}{attr}>{children}</{tag}>"


def _widget(widget):
    data = widget["data"]
    if widget["kind"] == "diagram":
        return "<figure>" + _graphic(data) + "</figure>"
    rows = ["<fieldset><legend>" + escape(data["title"]) + "</legend>"]
    for item in data["options"]:
        state = " checked" if item["selected"] else ""
        kind = "checkbox" if item["multiple"] else "radio"
        rows.append(f'<label><input type="{kind}" disabled{state}> {escape(item["label"])}</label>')
    return "".join(rows) + "</fieldset>"


def static_board(sessions, insights, history):
    """Render the preserved panels, or the current build for a fresh archive."""
    legacy = history or {}
    panels = (legacy.get("overview") or {}).get("panels")
    if not panels:
        pick = insights.get("featured") or {}
        panels = [dict(title=pick.get("title", "Practice · 复练"), text=pick.get("body", "")),
                  *insights.get("reports", [])]
    items = {s["id"]: s for s in sessions}

    def inline(line, literal=False):
        plain = (lambda s: escape(unescape(s))) if literal else _plain
        result, end = [], 0
        for match in _LINK.finditer(line):
            result.append(plain(line[end:match.start()]))
            href = _target(match[2], items, legacy.get("refs", {}))
            text = plain(match[1])
            result.append(f'<a href="{escape(href)}">{text}</a>' if href else text)
            end = match.end()
        return "".join(result) + plain(line[end:])

    def original(panel):
        parts = []
        widgets = {}
        for widget in panel.get("widgets", []):
            if not widget.get("inline"):
                widgets.setdefault(widget["before"], []).append(_widget(widget))

        def block(index):
            item = panel["legacyBlocks"][index]
            tag = item["tag"]
            if tag == "pre":
                return "<pre><code>" + escape(item["code"]) + "</code></pre>"
            if tag == "table":
                rows = []
                for i, row in enumerate(item["text"].splitlines()):
                    if i == 1:
                        continue
                    cell = "th" if not i else "td"
                    rows.append("<tr>" + "".join(
                        f"<{cell}>{inline(c.strip(), True)}</{cell}>" for c in row[1:-1].split("|")) + "</tr>")
                return '<div style="overflow:auto"><table>' + "".join(rows) + "</table></div>"
            if tag not in {"h1", "h2", "h3", "h4", "h5", "h6", "p", "blockquote", "figure", "dt", "dd", "li"}:
                tag = "div"
            text = item["text"]
            if tag == "li":
                text = re.sub(r"^(-|\d+\.)\s+", "", text)
            body, listing, group = [], None, None
            for part in item.get("parts", [text]):
                if part == "":
                    continue
                child = panel["legacyBlocks"][part] if isinstance(part, int) else None
                kind = None
                if child and child["tag"] == "li":
                    kind = "ol" if child["ordered"] else "ul"
                list_id = child.get("listId") if child else None
                if kind != listing or list_id != group:
                    if listing:
                        body.append(f"</{listing}>")
                    if kind:
                        body.append(f"<{kind}>")
                    listing, group = kind, list_id
                if isinstance(part, dict):
                    widget = panel["widgets"][part["widget"]]
                    body.append(_graphic(widget["data"]) if widget["kind"] == "diagram" else _widget(widget))
                else:
                    body.append(block(part) if child else inline(part, True))
            if listing:
                body.append(f"</{listing}>")
            return f"<{tag}>{''.join(body)}</{tag}>"

        listing, group = None, None
        for i, item in enumerate(panel["legacyBlocks"]):
            if item.get("nested"):
                continue
            kind = ("ol" if item.get("ordered") else "ul") if item["tag"] == "li" else None
            if listing and (kind != listing or i in widgets or group != item.get("listId")):
                parts.append(f"</{listing}>")
                listing = None
            parts.extend(widgets.pop(i, []))
            if kind and not listing:
                parts.append(f"<{kind}>")
                listing, group = kind, item.get("listId")
            parts.append(block(i))
        if listing:
            parts.append(f"</{listing}>")
        for extra in widgets.values():
            parts.extend(extra)
        return "".join(parts)

    out = ['<style>.staticBoard{max-width:72ch;margin:auto;padding:1.5rem;font:17px/1.7 Georgia,serif;'
           'overflow-wrap:anywhere}.staticBoard section{margin:2rem 0}.staticBoard p{margin:.6rem 0}'
           '.staticBoard svg{max-width:100%}.staticBoard pre{white-space:pre-wrap}'
           '.staticBoard label{display:block}.staticBoard table{border-collapse:collapse}.staticBoard td,.staticBoard th{padding:.4rem;'
           'border:1px solid #adc2b6}.staticBoard a{color:#125a47}</style>',
           '<main class="staticBoard"><h1>Review board · 复练概览</h1>']
    for panel in panels:
        out.append("<section><h2>" + escape(panel["title"]) + "</h2>")
        if "legacyBlocks" in panel:
            out.extend([original(panel), "</section>"])
            continue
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
