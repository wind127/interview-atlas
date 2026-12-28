"""All materials are invented, including the legacy HTML and attached media."""
import csv
from copy import deepcopy
import json
from pathlib import Path
import re
import tempfile
import unittest
from unittest.mock import patch
import wave
from urllib.parse import unquote, urlsplit

from interview_atlas.__main__ import main
from test_legacy import fictional, payload, save


TIMES = [i / 2 for i in range(34, 0, -1)]
SHEET = "# Original worksheet\n\n" + "\n\n".join(
    f"## Stage {n}\n\n" + "\n".join(f"- [Replay](player.html#id=42&t={t})" for t in TIMES[n::10])
    for n in range(10))


def make_archive(base):
    source = base / "historical"
    db = fictional(source)
    # First encounter order in the interview is the opposite of the curated order.
    # The old reader requires a .flac filename. Browsers detect this silent WAV by its header.
    with wave.open(str(source / "media/example.flac"), "wb") as audio:
        audio.setparams((1, 1, 8000, 0, "NONE", ""))
        audio.writeframes(b"\x80" * 160000)
    path = source / "library.js"
    lib = json.loads(path.read_text(encoding="utf-8").split("=", 1)[1].rstrip(";"))
    row = dict(t=8, q="How do I plant?", a="Prepare the soil.", note="Explain.", tag="garden")
    lib["items"][0]["cards"].append(row)
    save(path, "window.LIBRARY=" + json.dumps(lib) + ";")
    db["reviews"][0]["count"] = 2
    db["groups"] = {"S3": "Planting", **db["groups"]}
    db["rows"].append(dict(row, i="42", k="42.2", g="S3", cat="S", no=2))
    db.update(desc=["Report summary " + str(i) for i in range(4)],
              cats={"S": ["情景设计", "选址与规划", "Explain the plan"]})
    save(source / "我的面试档案.md", "[Guide](01-original/guide%20%231.md)")
    save(source / "01-original/guide #1.md", "How to use the original recordings")
    save(source / "复练清单.md", SHEET)
    save(source / "面试检索与回听.html", "Search")
    save(source / "01 original #1" / "garden.lnk", "inert placeholder")
    save(source / "分类题库.md", "# Original bank\n\n## garden\n\n## availability")
    save(source / "我的面试档案.html",
         '<script type="application/json" id="knowledge">' + json.dumps(db) + '</script>'
         '<section class="feature"><h2>Plan</h2><p>Practice</p>'
         "listen('42', 5.25, 'Early') listen('42', 8, 'Late')</section>")
    for name, (_, _, rel) in db["docs"].items():
        save(source / rel, "# " + name + "\n\n[Home](../我的面试档案.md)\n\n"
             "[Search](../面试检索与回听.html)\n\n[Listen](../player.html#id=42&t=2)\n\n"
             "> Quoted & safe\n> Second line\n\n> New paragraph\n\n"
             "No markup </script><img src=x>\n")
    panels = [f'<section class="am-panel" id="panel-{key}"><h2>Chapter {key}</h2>'
              '<p><a href="player.html#id=42&amp;t=2">Replay</a> &lt;img src=x&gt;</p>'
              '<ul><li><a href="面试检索与回听.html">Search</a></li></ul>'
              + ('<table><tr><th>Focus</th></tr><tr><td><a href="复练清单.md">Sheet</a></td></tr></table>'
                 if key == "C" else "") + '</section>' for key in "ABCDE"]
    save(source / "面试复练概览.html", '<button data-am="reply"></button><button data-am="remark"></button>'
         + "".join(panels) + '<textarea id="am-source">Practice</textarea>'
         '<footer class="am-colophon"><a href="https://github.com/example/orchard">Orchard</a>'
         '<a href="https://github.com/example/garden"><span>Garden</span></a>'
         '<a href="https://github.com/example/garden?private">Ignore query</a>'
         '<a href="https://example.org">Ignore other hosts</a></footer>')
    assert main(["migrate", str(source), "-o", str(base / "out")]) == 0


def make_fractional(base, output, previous, edits=None):
    """Add a timed interview, substituting silent WAV data for the FFmpeg step."""
    src = base / "input"
    if not src.exists():
        save(src / "sample.txt", "[00:00–00:02] First\n[00:02–00:05] Next")
        (src / "sample.wav").write_bytes((base / "historical/media/example.flac").read_bytes())
        cards = [dict(t=t, q=f"How to store {topic}?", a="I checked.", note="Explain.",
                      topic=topic, category="projects") for topic, t in (("Seeds", 0.25), ("Tools", 0.75))]
        save(src / "sample.review.json", json.dumps(dict(cards=cards)))
    args = ["migrate", base / "historical", "--add", src, "--reuse", base / previous, "-o", base / output]
    if edits:
        args += ["--edits", base / edits]
    with patch("interview_atlas.__main__.prepare_media",
               side_effect=lambda source, dest, **kwargs: dest.write_bytes(source.read_bytes())):
        assert main(list(map(str, args))) == 0


class ArchiveParity(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        make_archive(self.root)
        self.out = self.root / "out"

    def test_home_file_and_replay_are_distinct_destinations(self):
        data = payload(self.out)
        legacy = data["legacy"]
        files = {c["name"]: legacy["refs"][c["ref"]] for c in legacy["catalog"]}
        self.assertEqual(files["我的面试档案.md"], {"file": "我的面试档案.md"})
        for doc in [data["sessions"][0]["reviewText"], *(r["text"] for r in legacy["reports"])]:
            self.assertIn("> Quoted &amp; safe\n> Second line", doc)
            self.assertNotIn("<img", doc)
            keys = re.findall(r"#ref=([0-9a-f]+)", doc)
            self.assertEqual([legacy["refs"][key] for key in keys], [{"route": "home"}, {"route": "bank"}])

    def test_regenerated_indexes_and_shortcuts_include_current_sessions(self):
        save(self.root / "extra" / "willow.txt", "Q: Which tools?\nA: A trowel.")
        updated = self.root / "updated"
        self.assertEqual(main(["migrate", str(self.root / "historical"), "--reuse", str(self.out),
                               "--add", str(self.root / "extra"), "-o", str(updated)]), 0)
        for root, n in [(self.out, 1), (updated, 2)]:
            with (root / "场次清单.csv").open(encoding="utf-8-sig") as f:
                table = list(csv.reader(f))
            self.assertEqual(len(table), n + 1)
            self.assertTrue(all(len(row) == 7 for row in table))
            for title in ("我的面试档案", "面试知识库", "分类题库", "自动复练清单", "复练清单"):
                text = (root / (title + ".md")).read_text(encoding="utf-8")
                if title == "复练清单":
                    uid = payload(root)["sessions"][0]["id"]
                    translated = SHEET.replace("player.html#id=42", f"index.html#id={uid}")
                    self.assertEqual(text.split("\n\n---\n\n")[0], translated)
                    self.assertIn("](自动复练清单.md)", text)
                    self.assertNotIn("trowel", text)
                elif n == 2:
                    term = {"分类题库": "trowel", "自动复练清单": "tools"}.get(title, "willow")
                    self.assertIn(term, text.lower())
                for target in re.findall(r"\]\((.*?)\)", text):
                    u = urlsplit(target)
                    if target in {"02-audio/", "03-transcripts/", "04-reviews/"}:
                        self.assertEqual(title, "我的面试档案")
                        self.assertTrue((root / target).is_dir(), target)
                    elif not u.scheme:
                        self.assertTrue((root / unquote(u.path)).is_file(), target)
            video, = (root / "01-sources/recordings").glob("*.url")
            self.assertIn("](../../legacy-original/01%20original%20%231/)",
                          (video.parent / "README.md").read_text(encoding="utf-8"))
            self.assertEqual((root / "legacy-original/01 original #1/garden.lnk").read_bytes(), b"inert placeholder")
            self.assertIn("[Meadow](" + video.name + ")",
                          (video.parent / "README.md").read_text(encoding="utf-8"))
            self.assertEqual(video.read_text(encoding="utf-8").splitlines(),
                             ["[InternetShortcut]", "URL=" + (self.root / "historical/garden.mp4").resolve(strict=True).as_uri()])
            self.assertEqual((root / "legacy-original/复练清单.md").read_text(encoding="utf-8"),
                             SHEET)
            index = (root / "我的面试档案.md").read_text(encoding="utf-8")
            self.assertEqual(re.findall(r"&t=([\d.]+)\)", index), ["5.25", "8"] + ["0"] * n)
            self.assertIn("[Curated checklist · 人工复练清单](复练清单.md)", index)
            for target in ("legacy-original/01-original/guide%20%231.md", "01-sources/recordings/README.md",
                           "02-audio/", "03-transcripts/", "04-reviews/"):
                self.assertIn(f"]({target})", index)
            self.assertIn("[情景设计](05-question-bank/scenarios.md) | 2 | 1 | 选址与规划 |", index)
            guide = (root / "面试知识库.md").read_text(encoding="utf-8")
            self.assertIn("](我的面试档案.md)", guide)
            for content in (index, guide):
                self.assertIn(f"Sessions · {n} 场面试 · Known duration · 已知时长 00:00:19 · Q&A · {n+1} 组问答", content)
                self.assertIn("](index.html#home)", content)
                for target in ("我的面试档案.html", "面试检索与回听.html", "面试复练概览.html"):
                    self.assertIn(f"]({target})", content)
                for i, key in enumerate(("frequency", "gaps", "expression", "timeline")):
                    self.assertIn(f"[report{i}](06-analysis/original/{key}.md)", content)
                    self.assertIn(f"](index.html#report{i}) · Report summary {i}", content)
                    self.assertIn(f"](06-analysis/{key}.md)", content)
            questions = (root / "分类题库.md").read_text(encoding="utf-8")
            self.assertIn("](面试知识库.md)", questions)
            self.assertIn("](面试检索与回听.html)", questions)
            self.assertLess(questions.index("## garden · 1"), questions.index("## availability · 1"))
            self.assertLess(guide.index("| garden | 1 | 1 |"), guide.index("| availability | 1 | 1 |"))
            self.assertLess(guide.index("| Planting |"), guide.index("| Reservations |"))
            if n == 2:
                self.assertLess(questions.index("## availability · 1"), questions.lower().index("trowel"))
            bank = (root / "05-question-bank/scenarios.md").read_text(encoding="utf-8")
            self.assertTrue(bank.startswith("# 情景设计\n\nExplain the plan"))
            self.assertLess(bank.index("## Planting"), bank.index("## Reservations"))
            self.assertLess(bank.index("| Planting |"), bank.index("| Reservations |"))
            self.assertIn("**Tag · 原始标签**  availability", bank)
            self.assertIn("| Reservations | 1 |", bank)
            self.assertIn("](../legacy-original/复练清单.md)", bank)

    def test_tag_coverage_deduplicates_sessions_across_topics_after_edits_and_reuse(self):
        root = self.root / "historical"
        page = root / "我的面试档案.html"
        db = json.loads(re.search(r'id="knowledge">(.*?)</script>', page.read_text(encoding="utf-8"))[1])
        library = root / "library.js"
        data = json.loads(library.read_text(encoding="utf-8").split("=", 1)[1].rstrip(";"))
        for card in db["rows"] + data["items"][0]["cards"]:
            card["tag"] = "garden"
        data["items"].append(dict(deepcopy(data["items"][0]), id="43"))
        db["rows"] += [dict(row, i="43", k="43." + str(i)) for i, row in enumerate(db["rows"])]
        db["reviews"].append(dict(db["reviews"][0], id="43"))
        db["docs"]["review43"] = db["docs"]["review42"]
        save(page, '<script id="knowledge">' + json.dumps(db) + '</script>')
        save(library, "window.LIBRARY=" + json.dumps(data) + ";")
        first, edited, reused = [self.root / name for name in ("first", "edited", "reused")]
        save(self.root / "extra" / "seed.txt", "Q: What else?\nA: Something new.")
        args = ["migrate", str(root), "--add", str(self.root / "extra")]
        self.assertEqual(main([*args, "-o", str(first)]), 0)
        s = next(s for s in payload(first)["sessions"] if s.get("legacyId") == "43")
        card = {k: v for k, v in s["cards"][0].items() if k not in {"tag", "group"}}
        edit = dict(id=s["id"], revision=s["revision"], summary=s["summary"], cards=[card])
        path = self.root / "edits.json"
        save(path, json.dumps(dict(format="interview-atlas-edits-v1", reviews=[edit])))
        self.assertEqual(main([*args, "--edits", str(path), "--reuse", str(first), "-o", str(edited)]), 0)
        self.assertEqual(main([*args, "--reuse", str(edited), "-o", str(reused)]), 0)
        for dest, n in [(first, 4), (edited, 3), (reused, 3)]:
            guide = (dest / "面试知识库.md").read_text(encoding="utf-8")
            self.assertIn(f"| garden | 2 | {n} |", guide)
            self.assertIn("| Reservations | 2 | 2 |", guide)
            self.assertIn(f"| Planting | {n-2} | {n-2} |", guide)
            self.assertNotIn("| availability |", guide)
            bank = (dest / "分类题库.md").read_text(encoding="utf-8")
            self.assertIn(f"## garden · {n}", bank)
            self.assertIn("Something new", bank)
