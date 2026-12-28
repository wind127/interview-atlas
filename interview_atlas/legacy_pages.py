"""Translate data from the archived reader into local, typed navigation targets."""

from collections import Counter
from html.parser import HTMLParser
from pathlib import PurePosixPath
from urllib.parse import unquote, urlsplit
import html
import re

from .incremental import digest
from .legacy_widgets import Diagram, Question


class References:
    """Resolve only known sessions, navigation commands and local archive assets."""

    def __init__(self, root, db, items, ids, checked_file):
        self.root = root
        self.files = {}
        self.checked_file = checked_file
        self.targets = {}
        self.videos = {x["source"]: ids[x["id"]] for x in items if x.get("source")}
        for name, (_, _, rel) in db["docs"].items():
            if re.fullmatch(r"(?:review[\w-]+|report[0-3])", name):
                self.files[rel.replace("\\", "/")] = dict(route=name)

    def resolve(self, dest, relative):
        if dest in self.videos:
            return dict(video=self.videos[dest])
        try:
            url = urlsplit(dest)
        except ValueError:
            return None
        if url.scheme or url.netloc or url.query:
            return None
        path = unquote(url.path).replace("\\", "/")
        if path.startswith("/") or ":" in path or any(ord(x) < 32 for x in path):
            return None
        parts = list(PurePosixPath(relative.replace("\\", "/")).parent.parts)
        for name in path.split("/"):
            if name in {"", "."}:
                continue
            if name == "..":
                if not parts:
                    return None
                parts.pop()
            else:
                parts.append(name)
        rel = "/".join(parts)
        if url.fragment and re.fullmatch(
                r"home|video|audio|text|review[\w-]*|report[0-3]?|bank(?:[KPASH](?:/[\w-]+)?)?",
                url.fragment):
            return dict(route=url.fragment)
        # The original HTML reader resolved its directory Markdown to Home.
        # Keep a raw file link in the archive catalog itself.
        if rel == "我的面试档案.md" and relative != "index.html":
            return dict(route="home")
        if rel in self.files:
            return self.files[rel]
        pages = {"我的面试档案.html": "home", "面试检索与回听.html": "bank",
                 "面试复练概览.html": "overview"}
        if rel in pages:
            return dict(route=pages[rel])
        suffix = PurePosixPath(rel).suffix.lower()
        if suffix not in {".flac", ".srt", ".txt", ".md", ".csv"}:
            return None
        try:
            self.checked_file(self.root, rel, suffix)
        except (OSError, ValueError):
            return None
        return dict(file=rel)

    def add(self, dest, relative):
        target = self.resolve(dest, relative)
        if not target:
            return None
        key = digest(target)[:16]
        self.targets[key] = target
        return "../index.html#ref=" + key


def _clean(value):
    return " ".join(value.replace("\u2060", "").split())


def _literal(value):
    return (html.escape(value, quote=False).replace("*", "&#42;").replace(chr(96), "&#96;")
            .replace("[", "&#91;").replace("]", "&#93;")
            .replace("!", "&#33;").replace("|", "&#124;").replace("\n", " "))


def is_credit(href):
    """Permit explicit, plain GitHub project links only in the old colophon."""
    return bool(re.fullmatch(r"https://github\.com/[\w-]+/(?!\.{1,2}/?$)[\w.-]+/?", href, re.ASCII))


class BoardParser(HTMLParser):
    """Read only the review panels and their original Markdown. No script evaluation."""

    def __init__(self, link):
        super().__init__(convert_charrefs=True)
        self.link = link
        self.panels = []
        self.source = []
        self.capture_source = False
        self.settings = {}
        self.heading, self.page_title = [], []
        self.header = self.title_tag = None
        self.widget = self.math = self.diagram = None
        self.lines = None
        self.in_line = False
        self.parents = []
        self.depth = 0
        self.panel = self.block = self.href = None
        self.occurrences = Counter()
        self.skip = 0
        self.lists = []
        self.list_id = 0
        self.footer = False
        self.credits = []
        self.credit = None

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag in ("script", "style"):
            self.skip += 1
        if self.skip:
            return
        if self.panel is None and not self.capture_source:
            if "am-head" in (attrs.get("class") or "").split():
                self.header = tag
            if tag == "title" or (tag == "h1" and self.header and not self.heading):
                self.title_tag = tag
        if tag == "html":
            for key, valid in (("theme", ("shadcn", "blueprint", "paper")),
                               ("mode", ("light", "dark", "auto"))):
                if attrs.get("data-" + key) in valid:
                    self.settings[key] = attrs["data-" + key]
        if self.math:
            if tag == self.math:
                self.depth += 1
            return
        if self.widget:
            if isinstance(self.widget, Question) and attrs.get("data-am-tex"):
                self.widget.data(attrs["data-am-tex"])
                self.math = tag
                return
            self.widget.start(tag, attrs)
            return
        if self.panel is None and tag == "footer":
            self.footer = "am-colophon" in (attrs.get("class") or "").split()
        if self.footer and tag == "a":
            href = attrs.get("href") or ""
            self.credit = dict(href=href, label="") if is_credit(href) else None
        if tag == "textarea" and attrs.get("id") == "am-source":
            self.capture_source = True
        if tag == "section" and "am-panel" in (attrs.get("class") or "").split():
            self.lists.clear()
            self.panel = dict(id=(attrs.get("id") or "").removeprefix("panel-"),
                              title="", text="", legacyKeys=[], legacyBlocks=[])
            self.panels.append(self.panel)
        if self.panel is None:
            return
        classes = (attrs.get("class") or "").split()
        if "am-ask" in classes:
            self.widget = Question(tag, attrs)
            return
        if "am-diagram" in classes:
            self.diagram = tag
        if self.diagram and tag == "svg":
            self.widget = Diagram(attrs)
            return
        if tag in {"ol", "ul"}:
            self.list_id += 1
            self.lists.append((self.list_id, tag == "ol"))
        if (tag in {"p", "li", "table", "h1", "h2", "blockquote", "pre",
                    "h3", "h4", "h5", "h6", "dt", "dd", "figure"}
                or "am-math-block" in classes):
            if self.block in ("blockquote", "li", "dd", "figure", "div"):
                self.parents.append((self.block, self.raw, self.body, self.parts, self.lines))
                self.block = None
            if self.block is None:
                self.block, self.raw, self.body, self.parts = tag, [], [], []
                self.lines = [] if tag == "pre" else None
        if self.lines is not None and "am-ln" in classes:
            if self.lines:
                self.raw.append(" ")
            self.lines.append([])
            self.in_line = tag
        if attrs.get("data-am-tex"):
            self.handle_data(attrs["data-am-tex"])
            self.math = tag
            return
        if self.block is None:
            return
        if tag == "a":
            self.href = attrs.get("href")
            self.label = []
        if tag in {"td", "th"}:
            self.raw.append(" ")
        if tag == "br":
            self.body.append(" ")
        if tag == "table":
            self.rows = []
        if tag == "tr" and self.block == "table":
            self.rows.append([])
        if tag in {"td", "th"} and self.block == "table":
            self.body = []

    def handle_data(self, data):
        if self.skip:
            return
        if self.title_tag:
            (self.heading if self.title_tag == "h1" else self.page_title).append(data)
            return
        if self.math:
            return
        if self.widget:
            self.widget.data(data)
            return
        if self.in_line:
            self.lines[-1].append(data)
        if self.credit:
            self.credit["label"] += data
        elif self.capture_source:
            self.source.append(data)
        elif self.panel is not None and self.block:
            self.raw.append(data)
            (self.label if self.href is not None else self.body).append(_literal(data))

    def handle_endtag(self, tag):
        if tag in {"script", "style"}:
            self.skip = max(0, self.skip - 1)
            return
        if self.skip:
            return
        if tag == self.title_tag:
            self.title_tag = None
        if tag == self.header:
            self.header = None
        if self.math:
            if tag == self.math:
                if self.depth:
                    self.depth -= 1
                else:
                    self.math = None
                    if self.block == tag:
                        self._finish(tag)
            return
        if self.widget:
            if self.widget.end(tag):
                model = self.widget.model
                if model:
                    kind = "diagram" if isinstance(self.widget, Diagram) else "question"
                    widgets = self.panel.setdefault("widgets", [])
                    widget = dict(kind=kind, before=len(self.panel["legacyBlocks"]), data=model)
                    if self.block in ("figure", "li", "blockquote", "dd"):
                        # An inline widget belongs to this exact parent and
                        # position, even before that block has been registered.
                        widget["inline"] = True
                        text = _clean("".join(self.widget.text))
                        # Legacy marks include the fieldset's visible text,
                        # with the legend and adjacent inline labels in separate boxes.
                        if kind == "question":
                            self.raw.extend((" ", text, " "))
                        else:
                            self.raw.append(text)
                        self.parts.extend((_clean("".join(self.body)),
                                           dict(widget=len(widgets), text=_literal(text))))
                        self.body = []
                    widgets.append(widget)
                self.widget = None
            return
        if tag in {"ol", "ul"} and self.lists:
            self.lists.pop()
        if tag == self.diagram:
            self.diagram = None
        if tag == self.in_line:
            self.in_line = False
        if tag == "footer":
            self.footer = False
            self.credit = None
        if tag == "a" and self.credit:
            self.credit["label"] = _clean(self.credit["label"])
            if self.credit["label"]:
                self.credits.append(self.credit)
            self.credit = None
        if tag == "textarea":
            self.capture_source = False
        if tag == "section":
            self.panel = self.block = None
        if self.panel is None or not self.block:
            return
        if tag == "a" and self.href is not None:
            self.body.append(self.link("".join(self.label), self.href))
            self.href = None
        if tag in {"td", "th"} and self.block == "table" and self.rows:
            self.rows[-1].append(_clean("".join(self.body)))
        if tag != self.block:
            return
        self._finish(tag)

    def _finish(self, tag):
        raw = _clean("".join(self.raw))
        self.block = None
        if tag == "h2" and not self.panel["title"] and not self.parents:
            self.panel["title"] = raw
            return
        row = _clean("".join(self.body))
        block = dict(tag=tag, text=row, raw=raw)
        if self.parts:
            block["parts"] = self.parts + [row]
            row = " ".join(part if isinstance(part, str) else part["text"] for part in block["parts"])
        if tag == "li":
            block["listId"], block["ordered"] = self.lists[-1] if self.lists else (0, False)
            row = ("1. " if block["ordered"] else "- ") + row
        if tag == "table" and self.rows:
            rows = ["| " + " | ".join(cells) + " |" for cells in self.rows]
            rows.insert(1, "|" + "---|" * len(self.rows[0]))
            row = "\n".join(rows)
        block["text"] = row
        if tag == "pre":
            block["code"] = ("\n".join("".join(line) for line in self.lines)
                             if self.lines else "".join(self.raw))
            self.lines = None
        if self.parents:
            self.block, self.raw, self.body, self.parts, self.lines = self.parents.pop()
            if raw or self._has_widget(block):
                self.raw.extend((" ", raw, " "))
                self.parts.extend((_clean("".join(self.body)), block))
                self.body = []
            return
        if raw or self._has_widget(block):
            self._register(block)
            self.panel["text"] += row + ("\n" if tag == "li" else "\n\n")

    @staticmethod
    def _has_widget(block):
        return any(isinstance(part, dict) and ("widget" in part or BoardParser._has_widget(part))
                   for part in block.get("parts", ()))

    def _register(self, block):
        # Walk in document order so parent and child marks remain independent.
        index = len(self.panel["legacyBlocks"])
        self.panel["legacyBlocks"].append(block)
        prefix = block["raw"].encode("utf-16-le")[:160].decode("utf-16-le", errors="ignore")
        base = f"{self.panel['id']}|{block['tag']}|{prefix}"
        n = self.occurrences[base]
        self.occurrences[base] += 1
        self.panel["legacyKeys"].append(base + (f"\t{n}" if n else ""))
        if "parts" in block:
            for i, part in enumerate(block["parts"]):
                if isinstance(part, dict) and "widget" not in part:
                    part["nested"] = True
                    block["parts"][i] = self._register(part)
        return index

    def board(self):
        if not self.panels:
            return None
        board = dict(panels=self.panels, source="".join(self.source), **self.settings)
        title = _clean("".join(self.heading)) or _clean("".join(self.page_title))
        if title:
            board["title"] = title
        if self.credits:
            board["credits"] = self.credits
        return board
