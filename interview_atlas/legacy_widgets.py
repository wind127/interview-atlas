"""Extract non-executable models for optional legacy board components."""

import re


# Keep geometry and text. No active content, document references, stylesheets,
# event attributes, foreign markup, or requests for remote resources.
_SHAPES = set("svg g rect circle ellipse line polyline polygon path text tspan title desc".split())
_ATTRIBUTES = set(("x y x1 x2 y1 y2 dx dy cx cy r rx ry width height viewbox transform d points "
                   "fill stroke stroke-width stroke-dasharray stroke-linecap stroke-linejoin "
                   "opacity fill-opacity stroke-opacity font-size font-weight text-anchor "
                   "dominant-baseline").split())


def _shape(tag, attrs):
    safe = {}
    for name, value in attrs.items():
        if name not in _ATTRIBUTES or not value:
            continue
        if name in {"fill", "stroke"} and not re.fullmatch(
                r"#[0-9a-fA-F]{3,8}|[a-zA-Z]+|rgba?\([\d., %]+\)", value):
            continue
        if re.fullmatch(r"[-a-zA-Z0-9 #.,%()+\s]+", value):
            safe["viewBox" if name == "viewbox" else name] = value
    return dict(tag=tag, attrs=safe, children=[])


class Diagram:
    def __init__(self, attrs):
        self.model = _shape("svg", attrs)
        self.stack = [self.model]
        self.ignored = []
        self.text = []

    def start(self, tag, attrs):
        if self.ignored or tag not in _SHAPES or len(self.stack) >= 48:
            self.ignored.append(tag)
            return
        node = _shape(tag, attrs)
        self.stack[-1]["children"].append(node)
        self.stack.append(node)

    def data(self, value):
        if not self.ignored and self.stack[-1]["tag"] in {"text", "tspan", "title", "desc"}:
            self.stack[-1]["children"].append(value)
            self.text.append(value)

    def end(self, tag):
        if self.ignored:
            if self.ignored[-1] == tag:
                self.ignored.pop()
        elif self.stack[-1]["tag"] == tag:
            self.stack.pop()
        return not self.stack


class Question:
    def __init__(self, tag, attrs):
        self.tag = tag
        self.text = []
        self.legend = []
        self.fallback = attrs.get("data-ask")
        self.options = []
        self.labels = {}
        self.label = None
        self.title = False

    def start(self, tag, attrs):
        if tag in ("legend", "div", "p", "li"):
            self.text.append(" ")
        if tag == "legend":
            self.title = True
        elif tag == "label":
            self.label = []
            if attrs.get("for"):
                self.labels[attrs["for"]] = self.label
        elif tag == "input" and attrs.get("type") in ("checkbox", "radio") and attrs.get("value"):
            self.options.append(dict(value=attrs["value"], multiple=attrs["type"] == "checkbox",
                                     selected="checked" in attrs, suggested="data-suggested" in attrs,
                                     label=self.label, id=attrs.get("id")))

    def data(self, value):
        self.text.append(value)
        if self.title:
            self.legend.append(value)
        if self.label is not None:
            self.label.append(value)

    def end(self, tag):
        if tag in ("legend", "div", "p", "li"):
            self.text.append(" ")
        if tag == "legend":
            self.title = False
        if tag == "label":
            self.label = None
        return tag == self.tag

    @property
    def model(self):
        title = "".join(self.legend).strip() or self.fallback
        if not title or not self.options:
            return None
        for option in self.options:
            key = option.pop("id")
            label = option["label"] or self.labels.get(key, [])
            option["label"] = "".join(label).strip() or option["value"]
        return dict(title=title, options=self.options)
