"""The offline library: polite downloads, saved copies first, and nothing replaced without a decision."""
import json
import os
import sys
import tempfile
import time
from pathlib import Path

import httpx
import pytest

ROOT = Path(__file__).resolve().parents[1]
os.environ.setdefault("TOLLE_DATA_DIR", tempfile.mkdtemp(prefix="tolle-off-"))
sys.path.insert(0, str(ROOT / "tolle" / "app"))

from fastapi.testclient import TestClient  # noqa: E402

from server.core import auth, db, offline, open_bibles, robots, settings, sources  # noqa: E402
from server.core.bible import BOOKS, parse_refs  # noqa: E402
from server.core.verse_counts import VERSES  # noqa: E402
from server.features.offline import catalogue, worker  # noqa: E402
from server.main import app  # noqa: E402

FIX = json.loads((ROOT / "tests" / "fixtures" / "offline.json").read_text())
WEB = {}                 # what the pretend internet has: url -> text of a page, or a status code
ASKED = []


def bible_reply(url: str) -> httpx.Response:
    ref = httpx.URL(url).path.strip("/")
    book, chapter = ref.rsplit(" ", 1)
    n = VERSES[book][int(chapter) - 1]
    if n > 1 and len(VERSES[book]) == 1 and "indifferent" not in url:
        n = 1
    words = WEB.get("wording", "text of the pretend Bible")
    return httpx.Response(200, json={"verses": [{"book_name": book, "chapter": int(chapter), "verse": v, "text": f"Verse {v} {words}, long enough.\n"}
                                                for v in range(1, n + 1)]})


def internet(request: httpx.Request) -> httpx.Response:
    url = str(request.url)
    ASKED.append(url)
    if WEB.get("down") and WEB["down"] in url:
        raise httpx.ConnectError("no internet")
    if url.endswith("/robots.txt"):
        return httpx.Response(200, text=WEB.get("robots", "")) if WEB.get("robots") and "enduringword" in url else httpx.Response(404)
    if request.url.host == "raw.githubusercontent.com":
        if request.headers.get("if-none-match") == WEB.get("etag", "x1"):
            return httpx.Response(304)
        return httpx.Response(200, text=FIX["xml"]["usfx"], headers={"etag": WEB.get("etag", "x1")})
    if request.url.host == "bible-api.com":
        return bible_reply(url)
    page = WEB.get(url)
    if isinstance(page, int):
        return httpx.Response(page)
    body = page or f"A careful commentary on this passage, from {request.url.path}, that is long enough."
    return httpx.Response(200, text=f"<article><p>{body}</p></article>", headers={"content-type": "text/html"})


@pytest.fixture()
def me(monkeypatch):
    """A new person, a pretend internet, no pauses, and no background worker (tests run it by hand)."""
    client = httpx.Client(transport=httpx.MockTransport(internet), follow_redirects=True)
    monkeypatch.setattr(worker, "_client", client)
    monkeypatch.setattr(sources, "_client", client)
    monkeypatch.setattr(worker, "wake", lambda: None)
    monkeypatch.setattr(catalogue, "DELAY", 0)
    monkeypatch.setattr(catalogue, "API_DELAY", 0)
    WEB.clear()
    ASKED.clear()
    worker._robots.clear()
    with TestClient(app) as c:
        db.ex("DELETE FROM source_cache")
        db.ex("DELETE FROM offline_packs")
        name = f"reader{time.time_ns()}"
        uid = auth.create_user(name, "correct horse", is_admin=False)
        c.headers["Authorization"] = f"Bearer {c.post('/api/auth/login', json={'username': name, 'password': 'correct horse'}).json()['token']}"
        c.uid = uid
        yield c
        with db.tx() as t:                                         # leave nothing behind for the other tests
            for u in t.execute("SELECT id FROM users").fetchall():
                offline.delete_user(t, u["id"])
            for table in ("users", "sessions", "settings", "devices", "studies", "entries", "reading_sessions"):
                t.execute(f"DELETE FROM {table}")


def drain():
    for _ in range(20):
        if not worker.work_once():
            return
    raise AssertionError("the worker never finished")


SMALL = ["bible_text", "enduring_word", "bibleproject"]


def save(c, key="Ruth", **more):
    r = c.post("/api/offline/packs", json={"kind": "book", "key": key, "sources": SMALL, **more})
    assert r.status_code == 200, r.text
    drain()
    return c.get("/api/offline").json()["packs"][0]


# ---------------------------------------------------------------- pieces
def test_bible_files_become_chapters():
    for kind, want in FIX["chapters"].items():
        got = open_bibles.parse(FIX["xml"][kind])
        assert [[b, n, t] for (b, n), t in got.items()] == want


def test_verse_counts_cover_the_bible():
    assert [(b[0], b[2]) for b in BOOKS] == [(b, len(v)) for b, v in VERSES.items()]
    assert sum(map(sum, VERSES.values())) == 31102


def test_robots_rules():
    for text, url, want in FIX["robots"]:
        assert robots.allowed(robots.parse(text), url) is want, (text, url)
    assert robots.parse("User-agent: *\nCrawl-delay: 10")["delay"] == 10


# ---------------------------------------------------------------- downloading
def test_download_then_read_without_a_connection(me):
    p = save(me)
    assert p["status"] == "ready" and p["done"] == p["total"] == 4 + 4 + 1 and p["bytes"] > 0
    raw = db.q1("SELECT data FROM offline_blobs")["data"]
    assert b"pretend" not in raw                                   # encrypted
    WEB["down"] = "//"
    ch = me.get("/api/bible/chapter?book=Ruth&chapter=2&translation=web").json()
    assert ch["ok"] and len(ch["verses"]) == 23 and ch["origin"] == "offline" and ch["saved_at"]
    # a passage is cut out of saved chapters
    srcs = [s for s in settings.DEFAULT_SOURCES if s["id"] in ("bible_text", "enduring_word", "studylight")]
    res = sources.gather(parse_refs("Ruth 1:16-17; Ruth 1-2"), srcs, "web", 90000, user_id=me.uid)
    by = {(r["name"].split(" ")[0], r["ref"]): r for r in res}
    assert [ln[:9] for ln in by[("Bible", "Ruth 1:16-17")]["text"].splitlines()] == ["Ruth 1:16", "Ruth 1:17"]
    assert len(by[("Bible", "Ruth 1-2")]["text"].splitlines()) == 22 + 23
    assert by[("Enduring", "Ruth 1:16-17")]["origin"] == "offline"
    assert by[("StudyLight", "Ruth 1:16-17")]["origin"] == "none"   # wasn't chosen, and there's no connection
    # another translation: not saved, but the reader is told which one is
    kjv = me.get("/api/bible/chapter?book=Ruth&chapter=2&translation=kjv").json()
    assert not kjv["ok"] and kjv["saved_in"] == ["web"]


def test_someone_elses_library_is_private(me):
    p = save(me)
    items = me.get(f"/api/offline/packs/{p['id']}").json()["items"]
    other = auth.create_user(f"other{time.time_ns()}", "correct horse", is_admin=True)
    name = db.q1("SELECT username FROM users WHERE id=?", (other,))["username"]
    tok = me.post("/api/auth/login", json={"username": name, "password": "correct horse"}).json()["token"]
    h = {"Authorization": f"Bearer {tok}"}
    assert me.get("/api/offline", headers=h).json()["packs"] == []
    assert me.get(f"/api/offline/packs/{p['id']}", headers=h).status_code == 404
    assert me.get(f"/api/offline/items/{items[0]['id']}", headers=h).status_code == 404
    assert me.put(f"/api/offline/items/{items[0]['id']}", json={"text": "Ruth 1:1 x"}, headers=h).status_code == 404
    assert me.delete(f"/api/offline/packs/{p['id']}", headers=h).status_code == 404


def test_single_chapter_books_are_whole(me):
    save(me, "Jude", sources=["bible_text"])
    assert len(me.get("/api/bible/chapter?book=Jude&chapter=1").json()["verses"]) == 25


def test_whole_bible_uses_one_file_not_the_api(me):
    assert me.post("/api/offline/packs", json={"kind": "bible", "key": "web"}).status_code == 200
    drain()
    assert len([u for u in ASKED if "githubusercontent" in u]) == 1 and not [u for u in ASKED if "bible-api" in u]
    ch = me.get("/api/bible/chapter?book=John&chapter=1").json()
    assert ch["origin"] == "offline" and ch["verses"][0]["text"].startswith("In the beginning")


def test_sites_rules_and_missing_pages(me):
    WEB["robots"] = "User-agent: *\nDisallow: /bible-commentary/ruth-3"
    WEB["https://enduringword.com/bible-commentary/ruth-2/"] = 404
    p = save(me)
    assert p["status"] == "ready" and p["skipped"] == 1 and "enduringword.com" in p["message"] and p["missing"] == 1
    assert not [u for u in ASKED if "ruth-3" in u]


def test_waits_when_a_site_is_down_and_keeps_the_rest(me):
    WEB["down"] = "enduringword.com"
    p = save(me)
    assert p["status"] == "waiting" and "enduringword.com" in p["message"] and p["done"] == 5
    WEB.clear()
    ASKED.clear()
    me.patch(f"/api/offline/packs/{p['id']}", json={"action": "resume"})
    drain()
    assert me.get("/api/offline").json()["packs"][0]["status"] == "ready"
    assert not [u for u in ASKED if "bible-api" in u]              # what was saved isn't fetched again


def test_storage_limit_and_removal(me):
    p = save(me)
    me.put("/api/settings", json={"offline.max_mb": 0.0001})
    me.post("/api/offline/packs", json={"kind": "book", "key": "Jonah", "sources": SMALL})
    drain()
    jonah = next(x for x in me.get("/api/offline").json()["packs"] if x["key"] == "Jonah")
    assert jonah["status"] == "paused" and "limit" in jonah["message"] and jonah["done"] < jonah["total"]
    me.delete(f"/api/offline/packs/{jonah['id']}")
    me.put("/api/settings", json={"offline.max_mb": 100})
    p2 = save(me, chapters=[1, 2])                                 # changing it lets go of the other chapters
    assert p2["id"] == p["id"] and p2["done"] == 5 and p2["title"] == "Ruth (chapters 1–2)"
    me.delete(f"/api/offline/packs/{p['id']}")
    assert db.q1("SELECT COUNT(*) n FROM offline_versions WHERE user_id=?", (me.uid,))["n"] == 0
    assert me.get("/api/offline").json()["bytes"] == 0


def test_deleting_pages(me):
    pid = save(me)["id"]
    url = f"/api/offline/packs/{pid}"
    urls = lambda: {i["url"] for i in me.get(url).json()["items"]}
    pack = lambda: me.get(url).json()["pack"]
    some = [i for i in me.get(url).json()["items"] if i["source_id"] == "bible_text"][:2]
    assert me.post(url + "/delete-pages", json={}).status_code == 400
    assert me.post(url + "/delete-pages", json={"items": [i["id"] for i in some]}).json() == {"deleted": 2, "gone": False}
    assert (pack()["done"], pack()["total"], pack()["deleted"]) == (7, 7, 2) and "deleted" not in pack()["options"]
    # downloading again doesn't bring them back; neither does changing what's saved
    ASKED.clear()
    me.patch(url, json={"action": "resume"})
    drain()
    save(me)
    assert not {i["url"] for i in some} & (urls() | set(ASKED)) and pack()["status"] == "ready" and pack()["total"] == 7
    me.post(url + "/bring-back")
    drain()
    assert {i["url"] for i in some} <= urls() and pack()["deleted"] == 0 and pack()["done"] == 9
    # every page of one site: the site is left out from then on, until it's ticked again
    assert me.post(url + "/delete-pages", json={"all": True, "source": "bible_text"}).json() == {"deleted": 4, "gone": False}
    assert "bible_text" not in pack()["options"]["sources"] and pack()["deleted"] == 0 and pack()["done"] == 5
    save(me)
    assert pack()["done"] == 9
    # somebody else can't; and a download with nothing left goes altogether
    assert offline.delete_pages.__doc__ and me.post("/api/offline/packs/999999/delete-pages", json={"all": True}).status_code == 404
    assert me.post(url + "/delete-pages", json={"all": True, "chapter": 2}).json()["gone"] is False
    assert me.post(url + "/delete-pages", json={"all": True}).json()["gone"] is True
    assert me.get("/api/offline").json()["packs"] == [] and me.get("/api/offline").json()["bytes"] == 0
    assert "Ruth" in me.get("/api/settings").json()["values"]["offline.dismissed"]


# ---------------------------------------------------------------- nothing is replaced without a decision
def test_changes_wait_for_a_decision(me):
    p = save(me)
    WEB["wording"] = "NEW wording of the pretend Bible"
    db.ex("DELETE FROM source_cache")
    me.patch(f"/api/offline/packs/{p['id']}", json={"action": "check"})
    drain()
    up = me.get("/api/offline/updates").json()
    assert up["total"] == 4 and up["items"][0]["source"].startswith("Bible text")
    text = lambda n=1: me.get(f"/api/bible/chapter?book=Ruth&chapter={n}").json()["verses"][0]["text"]  # noqa: E731
    assert "NEW" not in text()                                      # still the saved copy
    items = {i["label"]: i for i in up["items"]}
    # approve one
    me.post("/api/offline/updates", json={"accept": True, "versions": [items["Ruth 1"]["version_id"]]})
    assert "NEW" in text(1) and "NEW" not in text(2)
    # keep mine for another, and it isn't asked again
    me.post("/api/offline/updates", json={"accept": False, "versions": [items["Ruth 2"]["version_id"]]})
    me.patch(f"/api/offline/packs/{p['id']}", json={"action": "check"})
    drain()
    left = me.get("/api/offline/updates").json()
    assert {i["label"] for i in left["items"]} == {"Ruth 3", "Ruth 4"} and "NEW" not in text(2)
    # history, and going back
    it = me.get(f"/api/offline/items/{items['Ruth 1']['id']}").json()
    assert [v["state"] for v in it["versions"]] == ["current", "previous"]
    me.post(f"/api/offline/items/{it['id']}/restore", json={"version": it["versions"][1]["id"]})
    assert "NEW" not in text(1)
    assert [h["action"] for h in me.get("/api/offline/history").json()][:3] == ["restored", "kept", "updated"]
    assert me.post("/api/offline/updates", json={"accept": True}).status_code == 400


def test_your_own_edit_survives_checks(me):
    save(me)
    pid = me.get("/api/offline").json()["packs"][0]["id"]
    it = next(i for i in me.get(f"/api/offline/packs/{pid}?source=bible_text").json()["items"] if i["label"] == "Ruth 1")
    assert me.put(f"/api/offline/items/{it['id']}", json={"text": "just words"}).status_code == 400
    assert me.put(f"/api/offline/items/{it['id']}", json={"text": "Ruth 1:1 In my own words"}).status_code == 200
    assert me.post(f"/api/offline/items/{it['id']}/check").json()["result"] == "changed"
    assert me.post(f"/api/offline/items/{it['id']}/check").json()["result"] == "waiting"
    assert me.get("/api/bible/chapter?book=Ruth&chapter=1").json()["verses"] == [{"verse": 1, "text": "In my own words"}]


def test_page_gone_from_the_site_is_kept(me):
    save(me)
    pid = me.get("/api/offline").json()["packs"][0]["id"]
    it = next(i for i in me.get(f"/api/offline/packs/{pid}?source=enduring_word").json()["items"])
    WEB[it["url"]] = 404
    assert me.post(f"/api/offline/items/{it['id']}/check").json()["result"] == "gone"
    got = me.get(f"/api/offline/items/{it['id']}").json()
    assert got["ok"] and "careful commentary" in got["text"] and "no longer" in got["note"]


def test_site_first_mode_compares_but_never_replaces(me):
    save(me)
    WEB["wording"] = "NEW wording"
    me.put("/api/settings", json={"offline.mode": "online"})
    ch = me.get("/api/bible/chapter?book=Ruth&chapter=1").json()
    assert ch["origin"] == "online" and "NEW" in ch["verses"][0]["text"]
    assert me.get("/api/offline").json()["pending"] == 1
    me.put("/api/settings", json={"offline.mode": "only"})
    assert "NEW" not in me.get("/api/bible/chapter?book=Ruth&chapter=1").json()["verses"][0]["text"]
    assert not me.get("/api/bible/chapter?book=John&chapter=1").json()["ok"]


def test_nothing_there_is_asked_again_after_a_while(me):
    url = "https://enduringword.com/bible-commentary/ruth-2/"
    WEB[url] = 404
    save(me)
    WEB.clear()
    db.ex("DELETE FROM source_cache")
    assert not sources.read(url, me.uid)["ok"]
    db.ex("UPDATE offline_items SET checked_at=checked_at-40*86400 WHERE url=?", (url,))
    assert sources.read(url, me.uid)["origin"] == "online"          # it has appeared since…
    assert sources.read(url, me.uid)["origin"] == "offline"         # …and is saved, as nothing was there to replace


# ---------------------------------------------------------------- what you study often
def test_books_you_study_often(me):
    def read(chapter, days_ago=0):
        me.post("/api/tracker/reading/manual", json={"book": "Ruth", "chapter": chapter, "minutes": 5, "at": time.time() - days_ago * 86400})
    read(1), read(2)
    me.put("/api/settings", json={"offline.auto": "ask"})
    assert me.get("/api/offline").json()["suggestions"] == []
    read(2, 45)                                                    # too long ago to count
    assert me.get("/api/offline").json()["suggestions"] == []
    me.post("/api/studies", json={"title": "Notes", "content": "On Ruth 2:4"})
    s = me.get("/api/offline").json()["suggestions"]
    assert s == [{"book": "Ruth", "times": 3, "chapters": [2, 1]}]
    worker.housekeeping(me.uid)
    assert me.get("/api/offline").json()["packs"] == []            # "ask": suggested, not downloaded
    me.put("/api/settings", json={"offline.auto": "auto"})
    worker.housekeeping(me.uid)
    p = me.get("/api/offline").json()["packs"][0]
    assert p["key"] == "Ruth" and p["auto"] and "studylight" in p["options"]["sources"]
    me.delete(f"/api/offline/packs/{p['id']}")
    worker.housekeeping(me.uid)
    assert me.get("/api/offline").json()["packs"] == []            # removed on purpose: stays removed


def test_catalogue(me):
    b = me.get("/api/offline/browse").json()
    assert len(b["books"]) == 66 and {"web", "kjv"} <= {x["id"] for x in b["bibles"]} and b["topics"]
    c = {x["id"]: x for x in me.get("/api/offline/contents?kind=book&key=John").json()}
    assert c["studylight"]["pages"] == 879 and c["bible_text"]["pages"] == 21 and c["bibleproject"]["pages"] == 1 and "easton" not in c
    assert [x["id"] for x in me.get("/api/offline/contents?kind=topic&key=Grace").json()] == ["easton", "smith", "torrey", "naves", "openbible_topics"]
    assert me.post("/api/offline/packs", json={"kind": "topic", "key": "work and rest and play"}).status_code == 400


def test_checks_when_due(me):
    p = save(me)
    worker.housekeeping(me.uid)
    assert me.get("/api/offline").json()["packs"][0]["status"] == "ready"
    db.ex("UPDATE offline_packs SET checked_at=? WHERE id=?", (time.time() - 100 * 86400, p["id"]))
    me.patch(f"/api/offline/packs/{p['id']}", json={"check_every": "never"})
    worker.housekeeping(me.uid)
    assert me.get("/api/offline").json()["packs"][0]["status"] == "ready"
    me.patch(f"/api/offline/packs/{p['id']}", json={"check_every": ""})
    worker.housekeeping(me.uid)
    assert me.get("/api/offline").json()["packs"][0]["status"] == "checking"


def test_deleting_an_account_removes_its_library(me):
    save(me)
    with db.tx() as c:
        offline.delete_user(c, me.uid)
    for t in ("offline_packs", "offline_items", "offline_versions", "offline_log"):
        assert db.q1(f"SELECT COUNT(*) n FROM {t} WHERE user_id=?", (me.uid,))["n"] == 0
