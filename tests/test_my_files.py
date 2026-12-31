"""Your own uploads as study material: found by passage or word, private to you, and off when you say so."""
import os
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
os.environ.setdefault("TOLLE_DATA_DIR", tempfile.mkdtemp(prefix="tolle-mine-"))
sys.path.insert(0, str(ROOT / "tolle" / "app"))

from server.core import db, my_files, settings, sources, store  # noqa: E402
from server.core.bible import parse_refs  # noqa: E402
from server.core.crypto import enc  # noqa: E402

FILL = "Ordinary words that mention nothing in particular. " * 16


def test_finds_the_right_parts():
    text = "\n".join([FILL, "John 3:16 is about love.", FILL, "John 3:1-8, the new birth.", FILL, FILL, "Romans 8 begins well.", FILL])
    got, about = my_files.find(text, parse_refs("John 3:16-17"))
    assert "about love" in got and "Romans 8" not in got and about == ["John 3:16-17"]
    assert my_files.find(text, parse_refs("Genesis 1")) == ("", [])
    got, about = my_files.find(text, [], ["new birth"])
    assert "John 3:1-8" in got and about == ["new birth"]
    assert len(my_files.find("John 3:16\n" + (FILL + "\nJohn 3:16\n") * 60, parse_refs("John 3:16"))[0]) < my_files.MOST + 500


def test_only_your_files_and_only_when_on():
    db.init()
    ids = [db.ex("INSERT INTO users(username,pw_hash,created_at) VALUES(?,?,?)", (f"mine{n}", "x", time.time())) for n in (1, 2)]
    sid = store.create_study(ids[0], "notes", "Handouts", {})
    store.save_file(ids[0], sid, "Handout.txt", "text/plain", b"x", "On John 3:16, God so loved.")
    refs = parse_refs("John 3:16")
    [r] = my_files.gather(ids[0], refs)
    assert r["name"] == "Handout.txt" and r["url"] == f"#/study/{sid}" and my_files.gather(ids[1], refs) == []
    assert "The user's own file" in sources.format_for_prompt([r]) and "URL:" not in sources.format_for_prompt([r])
    assert my_files.gather(ids[0], refs, skip_study=sid) == []
    settings.set_many(ids[0], {"sources.mine": False})
    assert my_files.gather(ids[0], refs) == []
