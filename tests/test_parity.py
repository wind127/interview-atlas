"""All materials are invented, including the legacy HTML and attached media."""
import csv
import json
from pathlib import Path
import re
import tempfile
import unittest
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
              cats={"S": ["Design", "S", "Explain the plan"]})
    save(source / "我的面试档案.md", "Original archive directory")
    save(source / "复练清单.md", SHEET)
    save(source / "面试检索与回听.html", "Search")
    save(source / "01 original #1" / "garden.lnk", "inert placeholder")
    save(source / "分类题库.md", "Original bank")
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
                    if not u.scheme:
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
            bank = (root / "05-question-bank/scenarios.md").read_text(encoding="utf-8")
            self.assertLess(bank.index("## Planting"), bank.index("## Reservations"))
            self.assertLess(bank.index("| Planting |"), bank.index("| Reservations |"))
            self.assertIn("**Tag · 原始标签**  availability", bank)
            self.assertIn("| Reservations | 1 |", bank)
            self.assertIn("](../legacy-original/复练清单.md)", bank)
