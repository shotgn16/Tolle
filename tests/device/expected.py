"""Prompts and reference parsing from the server code, for comparing with the on-device engine.

    python3 tests/device/expected.py > expected.json
"""
import json
import os
import sys
import tempfile
from pathlib import Path

APP = Path(__file__).resolve().parents[2] / "tolle" / "app"
os.environ.setdefault("TOLLE_DATA_DIR", tempfile.mkdtemp(prefix="tolle-parity-"))
sys.path.insert(0, str(APP))

from server import features  # noqa: E402

features.load()
from server.core.ai import prompts as core  # noqa: E402
from server.core.bible import parse_refs, template_vars  # noqa: E402
from server.features.ask import prompts as ask_prompts  # noqa: E402
from server.features.builder import prompts as builder  # noqa: E402
from server.features.calling import prompts as calling  # noqa: E402
from server.features.insights import prompts as insights  # noqa: E402
from server.features.library import prompts as library  # noqa: E402
from server.features.research import prompts as research  # noqa: E402

REF_TEXTS = ["John 3:16-18; Rom 8", "1 Cor 13:4-7 and Ps 23", "Gen 1-2, Rev 21:1", "song of songs 2:4 jn 1:1",
             "Jude 3 and 3 John 2", "Matthew 5:3–12; Mk. 1:15", "no references here"]
BUILDER = {"audience": "youth", "size": "8", "duration": "45", "sessions": 2, "passages": "Luke 15",
           "theme": "grace", "notes": "new believers", "format": "", "level": "study"}

from server.core import my_files, settings as core_settings, source_parsers, sources as core_sources  # noqa: E402

PAGES = json.loads((Path(__file__).resolve().parents[1] / "fixtures" / "source_pages.json").read_text())
parsed = {k: source_parsers.PARSERS[k.split("_")[0]](v) for k, v in PAGES.items()}
mixed = parsed["studylight"] + parsed["biblehub"] + parsed["catena"]

from server.core import offline as core_offline, open_bibles, robots  # noqa: E402
from server.core import db as core_db  # noqa: E402
from server.features.offline import catalogue  # noqa: E402

core_db.init()
OFF = json.loads((Path(__file__).resolve().parents[1] / "fixtures" / "offline.json").read_text())
OFF_PLANS = [("book", "Jude", {"sources": ["bible_text", "studylight", "bst_mhc", "bibleproject"]}, []),
             ("book", "Ruth", {"sources": ["bible_text", "catena", "enduring_word"], "chapters": [2, 4], "translation": "kjv"}, [4]),
             ("book", "Jude", {"sources": ["fub_clarke", "fub_kd", "fub_xref", "fub_words"]}, []), ("topic", "grace", {"sources": ["easton"]}, []), ("bible", "web", {}, [])]

_FILL = "Some words about other things, to fill the page with ordinary text that mentions nothing. " * 9
MINE = [("\n".join([_FILL, "On John 3:16 – God’s love is for the world.", _FILL, "Compare Romans 8:1-4 and 1 John 4.", _FILL, "John 3:1-8 is about new birth.", _FILL]), ref, topics)
        for ref, topics in (("John 3:16-17", None), ("Romans 8", None), ("Genesis 1", ["birth"]), ("Genesis 1", None))]
FREE_USE = json.loads((Path(__file__).resolve().parents[1] / "fixtures" / "free_use.json").read_text())

out = {
    "offline": {
        **OFF,
        "robot_answers": [robots.allowed(robots.parse(t), u) for t, u, _ in OFF["robots"]],
        "plans": [[k, key, o, f, [[s["id"], u, label, n] for s, u, label, n in catalogue.plan(1, k, key, o, f)]] for k, key, o, f in OFF_PLANS],
        "fingerprints": [[t, p, core_offline.fingerprint(t, p)] for t, p in
                         [(PAGES["studylight"], "studylight"), (PAGES["catena"], "catena"), ("John 3:16 For  God\nJohn 3:17 so", ""), ("Plain text\n\n  here", "")]],
    },
    "system": core.system_base("Baptist"),
    "passage": research.passage_study("John 3:16, Romans 8", "love", "deep", "SRC", "sermon", "short"),
    "passage_plain": research.passage_study("Psalm 23", "", "intro", "SRC"),
    "insight": insights.insight("life", "work and rest", "study", "SRC"),
    "builder": builder.builder(BUILDER, "SRC"),
    "ask": ask_prompts.ask("Why did Jesus weep?", "quick", ["John 11:35"], "SRC"),
    "ask_follow": ask_prompts.ask("And Lazarus?", "thorough", [], "SRC", "QUESTION: Why did Jesus weep?"),
    "notes": library.notes_analysis("My notes", "Some notes", ["John 1"], "SRC", "preach"),
    "calling_system": calling.calling_system("Anglican"),
    "calling_opening": calling.calling_opening("I feel drawn to teaching"),
    "refs": {t: parse_refs(t) for t in REF_TEXTS},
    "template": template_vars(parse_refs("1 John 4:7-12")[0], "kjv"),
    "builder_params": BUILDER,
    "mine": [[text, refs, topics, list(my_files.find(text, parse_refs(refs), topics))] for text, refs, topics in MINE],
    "free_use": [[raw, ref, exact, text, source_parsers.only_verses(text, next(iter(parse_refs(ref)), None), exact)]
                 for raw, ref, exact in FREE_USE for text in [core_sources._extract_free_use(json.dumps(raw))]],
    "pages": PAGES,
    "parsed": parsed,
    "picked": source_parsers.pick(mixed, 3000),
    "plan": [[s["id"], u, label] for s, u, label in core_sources.plan(
        parse_refs("Song of Solomon 2:4; 1 Corinthians 13:4"), core_settings.DEFAULT_SOURCES, "web", ["love", "work and rest"])],
    "citations": [list(source_parsers._citation(c)) for c in [
        'Clarke, Adam. "Commentary on John 3:16". "The Adam Clarke Commentary". 1832.',
        'Exell, Joseph S. "Commentary on "John 3:16". The Biblical Illustrator. 1905-1909. New York.',
        'Haydock, George Leo. "Commentary on John 3". "George Haydock\'s Catholic Bible Commentary". 1859.']],
}
print(json.dumps(out, ensure_ascii=False))
