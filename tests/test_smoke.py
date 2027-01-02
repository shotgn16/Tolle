"""Smoke tests: accounts, encryption, notes, uploads, calling (on-device hand-off), tracker, devices."""
import os
import sys
import tempfile
import time
from pathlib import Path

os.environ["TOLLE_DATA_DIR"] = tempfile.mkdtemp()
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tolle" / "app"))

from fastapi.testclient import TestClient  # noqa: E402

from server.core import db  # noqa: E402
from server.core.bible import parse_refs  # noqa: E402
from server.main import app  # noqa: E402

H = {"X-Device-Id": "test-device"}


def _wait(c, job_id, status=("done", "error", "client")):
    for _ in range(600):           # the lookups may have to wait for sites that don't answer
        j = c.get(f"/api/ai/jobs/{job_id}", headers=H).json()
        if j["status"] in status:
            return j
        time.sleep(0.1)
    raise AssertionError("job did not finish")


def test_parse_refs():
    found = [r["display"] for r in parse_refs("John 3:16-18; 1 Cor 13; Ps 23:1. It is 3 o'clock. Genesis 1-3")]
    assert found == ["John 3:16-18", "1 Corinthians 13", "Psalms 23:1", "Genesis 1-3"]


def test_full_flow():
    with TestClient(app) as c:
        assert c.get("/api/auth/status").json()["needs_setup"] is True
        token = c.post("/api/auth/setup", json={"username": "tester", "password": "correct horse"}, headers=H).json()["token"]
        H["Authorization"] = f"Bearer {token}"
        assert c.post("/api/auth/login", json={"username": "tester", "password": "wrong"}).status_code == 401

        # notes are encrypted at rest
        sid = c.post("/api/studies", json={"title": "Romans", "content": "Secret note on Romans 8:28"}, headers=H).json()["id"]
        raw = db.q1("SELECT content_enc FROM entries WHERE study_id=?", (sid,))["content_enc"]
        assert "Romans" not in raw
        assert c.get(f"/api/studies/{sid}", headers=H).json()["entries"][0]["content"].startswith("Secret")

        # bulk upload with groups
        r = c.post("/api/notes/upload", headers=H,
                   files=[("files", ("a.txt", b"John 1:1", "text/plain")), ("files", ("b.txt", b"x", "text/plain")),
                          ("files", ("c.txt", b"y", "text/plain"))],
                   data={"groups": ["One", "One", "Two"]})
        assert len(r.json()["studies"]) == 2

        # "Your files" have their own place: not a study note, until you add a note to one
        r = c.post("/api/notes/upload", headers=H, data={"own": "1"},
                   files=[("files", ("Sermon.txt", b"On John 3:16, a sermon about love.", "text/plain")), ("files", ("Sermon.txt", b"z", "text/plain"))]).json()
        assert len(r["studies"]) == 2 and [f["readable"] for f in r["files"]] == [True, False]
        listed = lambda q="": [s["title"] for s in c.get("/api/studies" + q, headers=H).json()]
        assert "Sermon" not in listed() and "Sermon" not in listed("?kind=notes")
        assert [f["filename"] for f in c.get("/api/files", headers=H).json()].count("Sermon.txt") == 2
        assert "Sermon" not in [s["title"] for s in c.get("/api/dashboard", headers=H).json().get("recent", [])]
        c.post(f"/api/studies/{r['studies'][0]}/entries", json={"content": "My thoughts"}, headers=H)
        assert listed("?kind=notes").count("Sermon") == 1
        c.patch(f"/api/studies/{r['studies'][1]}", json={"kind": "notes"}, headers=H)
        assert listed("?kind=notes").count("Sermon") == 2
        c.patch(f"/api/studies/{sid}", json={"kind": "plan"}, headers=H)
        assert c.get(f"/api/studies/{sid}", headers=H).json()["kind"] == "notes"

        # files that 0.9.0 to 0.9.2 listed as study notes move to "Your files" by themselves; real study notes stay
        from server.core import store
        uid = db.q1("SELECT user_id FROM studies WHERE id=?", (sid,))["user_id"]
        for title, name in (("Old handout", "Old handout.pdf"), ("My own title", "scan 1.pdf")):
            store.save_file(uid, store.create_study(uid, "notes", title, {"source": "upload"}), name, "application/pdf", b"x", "text")
        store._moved.clear()
        assert "Old handout" not in listed("?kind=notes") and "My own title" in listed("?kind=notes")

        # secrets are masked
        c.put("/api/settings", json={"ai.provider": "ondevice", "openai.key": "sk-x"}, headers=H)
        assert c.get("/api/settings", headers=H).json()["values"]["openai.key"] == "••••••••"

        # calling session hands work to the on-device model, then accepts the answer
        cs = c.post("/api/calling", json={"focus": "work"}, headers=H).json()
        job = _wait(c, cs["job"])
        assert job["status"] == "client" and job["client"]["messages"]
        assert c.post(f"/api/ai/jobs/{cs['job']}/complete", json={"text": "Welcome"}, headers=H).json()["status"] == "done"
        assert c.get(f"/api/calling/{cs['id']}", headers=H).json()["messages"][0]["role"] == "ai"

        # Ask: a question answered from Scripture, then a follow-up on the same thread
        q = c.post("/api/ai/jobs", json={"kind": "ask", "question": "What does John 3:16 say about God's love?", "depth": "quick"}, headers=H).json()
        job = _wait(c, q["id"])
        prompt = job["client"]["messages"][-1]["content"]
        assert "QUESTION: What does John 3:16 say about God's love?" in prompt and "Passages found for this question: John 3:16" in prompt
        assert "## What the Bible says" in prompt and "250–450 words" in prompt
        done = c.post(f"/api/ai/jobs/{q['id']}/complete", json={"text": "God loves the world. ## What the Bible says…"}, headers=H).json()
        sid = done["result"]["study_id"]
        thread = c.get(f"/api/studies/{sid}", headers=H).json()
        assert thread["kind"] == "question" and [e["type"] for e in thread["entries"]] == ["question", "answer"]
        f = c.post("/api/ai/jobs", json={"kind": "ask", "question": "And Romans 5:8?", "study_id": sid, "depth": "thorough"}, headers=H).json()
        follow = _wait(c, f["id"])["client"]["messages"][-1]["content"]
        assert "<EARLIER>" in follow and "God loves the world" in follow and "900–1,500 words" in follow
        c.post(f"/api/ai/jobs/{f['id']}/complete", json={"text": "Yes – while we were still sinners…"}, headers=H)
        assert len(c.get(f"/api/studies/{sid}", headers=H).json()["entries"]) == 4
        t = {x["id"]: x for x in c.get("/api/ai/jobs", headers=H).json()}[q["id"]]
        assert t["link"] == f"#/ask/{sid}" and t["subject"].startswith("What does John 3:16")

        # Bible chat: a conversation, with the guide's instructions, a reply, ask again, rename, delete
        ch = c.post("/api/chat", json={"content": "I'm anxious about work and can't sleep"}, headers=H).json()
        job = _wait(c, ch["job"])
        sent = job["client"]["messages"]
        assert sent[0]["role"] == "system" and "Bible" in sent[0]["content"] and "Samaritans" in sent[0]["content"]
        assert sent[-1] == {"role": "user", "content": "I'm anxious about work and can't sleep"}
        assert job["client"]["max_tokens"] == 8000 and job["client"]["auto_continue"] == 3
        c.post(f"/api/ai/jobs/{ch['job']}/complete", json={"text": "That sounds heavy. Philippians 4:6–7…"}, headers=H)
        c.post(f"/api/chat/{ch['id']}/message", json={"content": "Thank you"}, headers=H)
        convo = c.get(f"/api/chat/{ch['id']}", headers=H).json()
        assert [m["role"] for m in convo["messages"]] == ["user", "ai", "user"]
        assert convo["title"] == "I'm anxious about work and can't sleep"
        assert c.get("/api/chat", headers=H).json()[0]["last"] == "Thank you"
        tasks = {t["id"]: t for t in c.get("/api/ai/jobs", headers=H).json()}
        assert tasks[ch["job"]]["link"] == f"#/chat/{ch['id']}" and tasks[ch["job"]]["subject"] == convo["title"]
        c.post(f"/api/chat/{ch['id']}/retry", json={}, headers=H)
        c.patch(f"/api/chat/{ch['id']}", json={"title": "Work worries"}, headers=H)
        assert c.get(f"/api/chat/{ch['id']}", headers=H).json()["title"] == "Work worries"
        assert c.delete(f"/api/chat/{ch['id']}", headers=H).json()["ok"]
        assert c.get(f"/api/chat/{ch['id']}", headers=H).status_code == 404

        # the Tasks screen lists it, links to the result, and can dismiss it
        tasks = c.get("/api/ai/jobs", headers=H).json()
        t = next(x for x in tasks if x["id"] == cs["job"])
        assert t["kind"] == "calling_turn" and t["status"] == "done" and t["link"] == f"#/calling/{cs['id']}"
        assert t["subject"]   # the session's (decrypted) title
        assert c.delete(f"/api/ai/jobs/{cs['job']}", headers=H).json()["ok"]
        assert all(x["id"] != cs["job"] for x in c.get("/api/ai/jobs", headers=H).json())

        # tracker
        c.post("/api/tracker/reading/manual", json={"book": "jn", "chapter": 3, "minutes": 5}, headers=H)
        st = c.get("/api/tracker/stats?days=2", headers=H).json()
        assert st["days"][st["today"]]["chapters"][0]["book"] == "John"

        # devices & notifications
        assert c.get("/api/devices", headers=H).json()[0]["id"] == "test-device"
        c.post("/api/devices/test-device/test", headers=H)
        assert c.get("/api/notifications/pending", headers=H).json()[0]["title"] == "Tolle test"


def test_bible_app_and_share():
    with TestClient(app) as c:
        key = c.get("/api/me/api-key", headers=H).json()["key"]
        K = {"X-Api-Key": key}
        assert c.post("/api/v1/bible/app", json={"event": "opened"}, headers={"X-Api-Key": "x" * 30}).status_code == 401
        assert c.post("/api/v1/bible/app", json={"event": "opened"}, headers=K).json()["session"] == "started"
        # back-date the session so it passes the minimum length
        db.ex("UPDATE reading_sessions SET started_at=started_at-300 WHERE source='bible-app'")
        assert c.post("/api/v1/bible/app", json={"event": "closed"}, headers=K).json()["session"] == "ended"
        r = c.post("/api/v1/bible/read", json={"reference": "https://www.bible.com/bible/111/JHN.15.1-8.NIV"}, headers=K).json()
        assert r["logged"] == ["John 15"]
        st = c.get("/api/tracker/stats?days=1", headers=H).json()
        labels = [x["label"] for x in st["days"][st["today"]]["chapters"]]
        assert "Time in the Bible app" in labels and "John 15" in labels
        assert any(n["title"] == "What did you read?" for n in c.get("/api/notifications/pending", headers=H).json())


def test_repetition_loop_is_removed():
    from server.core.ai import repetition
    good = "## Read and notice\nJohn opens with the Word. Grace and truth come through Jesus Christ (John 1:17)."
    assert not repetition.has_loop(good) and repetition.clean(good) == (good, False)
    looped = "This is the first verse of the Gospel of John" + " — the *first* verse of the *first* Gospel" * 200
    assert repetition.has_loop(looped) and repetition.is_looping(looped[-400:])
    cleaned, changed = repetition.clean(looped)
    assert changed and cleaned.count("first* Gospel") == 1
    table = "| a | b |\n|---|---|---|---|---|---|---|---|\n| x | y |"
    assert not repetition.has_loop(table)


def test_features_can_be_switched_off():
    with TestClient(app) as c:
        feats = {f["id"]: f for f in c.get("/api/features").json()}
        assert feats["calling"]["enabled"] and feats["library"]["essential"]
        r = c.put("/api/admin/features", json={"disabled": ["calling", "library"]}, headers=H).json()
        state = {f["id"]: f["enabled"] for f in r}
        assert state["calling"] is False and state["library"] is True   # essential features stay on
        assert c.get("/api/calling", headers=H).status_code == 404
        assert c.post("/api/ai/jobs", json={"kind": "calling_turn", "session_id": 1}, headers=H).status_code == 404
        c.put("/api/admin/features", json={"disabled": []}, headers=H)
        assert c.get("/api/calling", headers=H).status_code == 200


def test_ai_instructions_can_be_customised():
    from server.core.ai import prompts
    with TestClient(app) as c:
        items = {i["key"]: i for i in c.get("/api/admin/instructions", headers=H).json()}
        assert {"assistant", "level.study", "calling.guide"} <= set(items)
        c.put("/api/admin/instructions", json={"level.study": "Write for a church home group."}, headers=H)
        assert prompts.LEVEL_GUIDE["study"] == "Write for a church home group."
        c.put("/api/admin/instructions", json={"level.study": ""}, headers=H)   # reset
        assert prompts.LEVEL_GUIDE["study"].startswith("LEVEL: Study")


def test_pairing_codes():
    with TestClient(app) as c:
        r = c.get("/api/server/pairing", headers=H).json()
        assert "addresses" in r


def test_device_engine_data_up_to_date():
    """The on-device engine (phone apps on their own) uses the server's wording via shared.json."""
    import subprocess
    import sys
    from pathlib import Path

    root = Path(__file__).resolve().parents[1]
    r = subprocess.run([sys.executable, str(root / "scripts" / "export-shared.py"), "--check"], capture_output=True, text=True)
    assert r.returncode == 0, r.stdout + r.stderr


def test_app_files_are_never_stale():
    """After an update the browser must fetch the new screens (e.g. a new feature), not reuse old ones."""
    from fastapi.testclient import TestClient
    from server.main import BUILD, app
    with TestClient(app) as c:
        page = c.get("/")
        assert page.headers["cache-control"] == "no-cache"
        assert f'src="v/{BUILD}/core/app.js"' in page.text and f'href="v/{BUILD}/css/app.css"' in page.text
        js = c.get(f"/v/{BUILD}/features/index.js")
        assert js.status_code == 200 and "chat" in js.text and "immutable" in js.headers["cache-control"]
        assert c.get("/v/old-build/core/app.js").headers["cache-control"] == "no-cache"
        assert c.get(f"/v/{BUILD}/../server/main.py").status_code == 404
        assert c.get("/features/index.js").headers["cache-control"] == "no-cache"


def test_home_assistant_sign_in(monkeypatch, tmp_path):
    """Opened from the Home Assistant sidebar – trusted only via the ingress proxy. Everyone gets their own account."""
    from fastapi.testclient import TestClient
    from server.core import auth, config
    from server.main import app
    monkeypatch.setattr(config, "SERVER_FILE", tmp_path / "server.json")
    ha = lambda uid, login, name: {"X-Remote-User-Id": uid, "X-Remote-User-Name": login, "X-Remote-User-Display-Name": name}
    anna = ha("ha-anna", "anna", "Anna Smith")
    with TestClient(app) as c:
        assert c.post("/api/auth/home-assistant", headers=anna).status_code == 404          # not an add-on
        monkeypatch.setattr(auth, "IS_ADDON", True)
        assert c.post("/api/auth/home-assistant", headers=anna).status_code == 404          # not via the proxy
        monkeypatch.setattr(auth, "INGRESS_PROXY", "testclient")

        # The very first Home Assistant visitor is offered the administrator account the installer made…
        from server.core import db
        db.ex("DELETE FROM ha_links")
        r = c.post("/api/auth/home-assistant", headers=anna).json()
        if auth.user_count():
            admin = db.q1("SELECT username FROM users WHERE is_admin=1 ORDER BY id")["username"]
            assert r == {"linked": False, "ha_user": "Anna Smith", "existing": admin, "can_create": True}
            # …but can start their own instead. Every later new Home Assistant user gets one straight away.
            r = c.post("/api/auth/home-assistant", json={"create": True}, headers=anna).json()
        assert r["linked"] and r["created"] and not r.get("admin")
        me = c.get("/api/me", headers={"Authorization": f"Bearer {r['token']}"}).json()
        assert me["username"] == "anna" and me["display_name"] == "Anna Smith" and not me["has_password"] and me["home_assistant"]
        again = c.post("/api/auth/home-assistant", headers=anna).json()
        assert again["linked"] and "created" not in again
        tok = {"Authorization": f"Bearer {again['token']}"}
        # No password yet: setting one needs no old password; then the phone apps can sign in with it.
        assert c.post("/api/me/password", json={"old": "", "new": "anna-password"}, headers=tok).json()["ok"]
        assert c.post("/api/auth/login", json={"username": "anna", "password": "anna-password"}).status_code == 200

        # Someone whose name matches an existing, unlinked account is asked to sign in to it once…
        auth.create_user("bob", "bob-password")
        bob = ha("ha-bob", "bob", "Bob")
        r = c.post("/api/auth/home-assistant", headers=bob).json()
        assert r == {"linked": False, "ha_user": "Bob", "existing": "bob", "can_create": True}
        c.post("/api/auth/login", json={"username": "bob", "password": "bob-password"}, headers=bob)
        assert c.post("/api/auth/home-assistant", headers=bob).json()["linked"]
        # …or can start afresh instead.
        auth.create_user("carol", "carol-password")
        r = c.post("/api/auth/home-assistant", json={"create": True}, headers=ha("ha-carol", "carol", "Carol")).json()
        assert r["created"] and c.get("/api/me", headers={"Authorization": f"Bearer {r['token']}"}).json()["username"] == "carol2"

        # The admin can switch automatic accounts off.
        config.save_server_config({"ha_auto_accounts": False})
        assert c.post("/api/auth/home-assistant", headers=ha("ha-dan", "dan", "Dan")).json() == \
            {"linked": False, "ha_user": "Dan", "can_create": False}
        config.save_server_config({"ha_auto_accounts": True})

        # Signing out stops the automatic sign-in for that Home Assistant user.
        c.post("/api/auth/logout", headers={**anna, **tok})
        r = c.post("/api/auth/home-assistant", headers=anna).json()
        assert not r["linked"] and r["existing"] == "anna"                                   # asks before reconnecting


def test_account_management():
    """The admin can add people outside Home Assistant, reset passwords, change roles and switch accounts off."""
    from fastapi.testclient import TestClient
    from server.core import auth
    from server.main import app
    with TestClient(app) as c:
        if c.get("/api/auth/status").json()["needs_setup"]:
            c.post("/api/auth/setup", json={"username": "boss", "password": "boss-password"})
            boss = ("boss", "boss-password")
        else:
            auth.create_user("boss2", "boss-password", is_admin=True)
            boss = ("boss2", "boss-password")
        H = {"Authorization": "Bearer " + c.post("/api/auth/login", json={"username": boss[0], "password": boss[1]}).json()["token"]}

        # New account with a made-up temporary password, shown once; they must choose their own.
        new = c.post("/api/users", json={"username": "visitor", "display_name": "A Visitor"}, headers=H).json()
        assert new["must_change_password"] and len(new["password"]) == 14
        vt = {"Authorization": "Bearer " + c.post("/api/auth/login", json={"username": "visitor", "password": new["password"]}).json()["token"]}
        assert c.get("/api/me", headers=vt).json()["must_change_password"]
        c.post("/api/me/password", json={"old": new["password"], "new": "my-own-password"}, headers=vt)
        assert not c.get("/api/me", headers=vt).json()["must_change_password"]
        assert c.get("/api/users", headers=vt).status_code == 403                             # not an admin

        listed = {u["username"]: u for u in c.get("/api/users", headers=H).json()["users"]}
        v = listed["visitor"]
        assert v["display_name"] == "A Visitor" and v["devices"] >= 1 and v["last_seen"] and not v["is_admin"]

        # Reset: a new temporary password; signed out everywhere.
        pw = c.post(f"/api/users/{v['id']}/password", json={}, headers=H).json()["password"]
        assert c.get("/api/me", headers=vt).status_code == 401
        assert c.post("/api/auth/login", json={"username": "visitor", "password": pw}).status_code == 200

        # Switched off: can't sign in; on again: can.
        c.patch(f"/api/users/{v['id']}", json={"disabled": True}, headers=H)
        assert c.post("/api/auth/login", json={"username": "visitor", "password": pw}).status_code == 403
        c.patch(f"/api/users/{v['id']}", json={"disabled": False, "is_admin": True}, headers=H)
        assert c.post("/api/auth/login", json={"username": "visitor", "password": pw}).status_code == 200

        # There must always be an administrator.
        me = next(u for u in c.get("/api/users", headers=H).json()["users"] if u["you"])
        c.patch(f"/api/users/{v['id']}", json={"is_admin": False}, headers=H)
        others = [u for u in c.get("/api/users", headers=H).json()["users"] if u["is_admin"] and not u["you"]]
        for o in others:
            c.patch(f"/api/users/{o['id']}", json={"is_admin": False}, headers=H)
        assert c.patch(f"/api/users/{me['id']}", json={"is_admin": False}, headers=H).status_code == 400
        assert c.patch(f"/api/users/{me['id']}", json={"disabled": True}, headers=H).status_code == 400
        assert c.delete(f"/api/users/{v['id']}", headers=H).json()["ok"]
