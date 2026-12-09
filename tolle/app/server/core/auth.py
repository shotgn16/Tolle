"""Username/password accounts, sessions and device detection."""
import re
import secrets
import time
from collections import defaultdict
from dataclasses import dataclass

from fastapi import Depends, HTTPException, Request

from . import db
from . import config
from .config import IS_ADDON, SESSION_DAYS

from .crypto import enc, hash_password, new_token, token_hash, verify_password


@dataclass
class User:
    id: int
    username: str
    is_admin: bool
    device_id: str | None


# ---------- brute-force protection ----------
_failures: dict[str, list[float]] = defaultdict(list)
_WINDOW, _MAX_FAILS = 600, 8


def _check_rate(key: str) -> None:
    now = time.time()
    _failures[key] = [t for t in _failures[key] if now - t < _WINDOW]
    if len(_failures[key]) >= _MAX_FAILS:
        raise HTTPException(429, "Too many failed attempts. Try again in a few minutes.")


def client_ip(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for")
    if fwd:
        return fwd.split(",")[0].strip()
    return request.client.host if request.client else ""


def detect_platform(ua: str) -> str:
    u = ua.lower()
    if "home assistant" in u or "homeassistant" in u:
        return "Home Assistant app"
    if "capacitor" in u or "tolle-mobile" in u:
        return "Tolle mobile app"
    if "iphone" in u or "ipad" in u:
        return "iOS"
    if "android" in u:
        return "Android"
    if "mac os" in u:
        return "macOS"
    if "windows" in u:
        return "Windows"
    if "linux" in u:
        return "Linux"
    return "Unknown"


def touch_device(user_id: int, request: Request, device_id: str | None) -> None:
    if not device_id:
        return
    device_id = device_id[:64]
    ua = request.headers.get("user-agent", "")[:400]
    now = time.time()
    row = db.q1("SELECT id FROM devices WHERE id=? AND user_id=?", (device_id, user_id))
    if row:
        db.ex(
            "UPDATE devices SET last_seen=?, ip_enc=?, user_agent_enc=?, platform=? WHERE id=? AND user_id=?",
            (now, enc(client_ip(request)), enc(ua), detect_platform(ua), device_id, user_id),
        )
    else:
        name = request.headers.get("x-device-name") or detect_platform(ua)
        db.ex(
            "INSERT INTO devices(id,user_id,name_enc,user_agent_enc,platform,ip_enc,first_seen,last_seen,notify) "
            "VALUES(?,?,?,?,?,?,?,?,1)",
            (device_id, user_id, enc(name[:80]), enc(ua), detect_platform(ua), enc(client_ip(request)), now, now),
        )


# ---------- accounts ----------
def user_count() -> int:
    return db.q1("SELECT COUNT(*) AS n FROM users")["n"]


def create_user(username: str, password: str | None, is_admin: bool = False, *, must_change: bool = False,
                source: str = "manual", display_name: str = "") -> int:
    """Make an account. password=None makes one without a password (signed in through Home Assistant)."""
    username = username.strip()
    if len(username) < 2:
        raise HTTPException(400, "Username must be at least 2 characters.")
    if password is not None and len(password) < 8:
        raise HTTPException(400, "Password must be at least 8 characters.")
    if db.q1("SELECT id FROM users WHERE username=?", (username,)):
        raise HTTPException(409, "That username is taken.")
    return db.ex(
        "INSERT INTO users(username,pw_hash,is_admin,created_at,must_change,source,display_name) VALUES(?,?,?,?,?,?,?)",
        (username, hash_password(password) if password else "", 1 if is_admin else 0, time.time(),
         1 if must_change else 0, source, display_name or None),
    )


def temporary_password() -> str:
    """Easy to read out or type: three short words' worth of letters and digits, no look-alikes."""
    alphabet = "abcdefghjkmnpqrstuvwxyz23456789"
    return "-".join("".join(secrets.choice(alphabet) for _ in range(4)) for _ in range(3))


def admin_count(exclude: int | None = None) -> int:
    return db.q1("SELECT COUNT(*) AS n FROM users WHERE is_admin=1 AND disabled=0 AND id!=?", (exclude or 0,))["n"]


def end_sessions(user_id: int) -> None:
    db.ex("DELETE FROM sessions WHERE user_id=?", (user_id,))


def set_password(user_id: int, password: str, must_change: bool) -> None:
    """An admin sets a (temporary) password; the person is signed out everywhere."""
    if len(password) < 8:
        raise HTTPException(400, "Password must be at least 8 characters.")
    db.ex("UPDATE users SET pw_hash=?, must_change=? WHERE id=?", (hash_password(password), 1 if must_change else 0, user_id))
    end_sessions(user_id)


def set_admin(user_id: int, on: bool) -> None:
    if not on and admin_count(exclude=user_id) == 0:
        raise HTTPException(400, "Tolle needs at least one administrator. Make someone else an administrator first.")
    db.ex("UPDATE users SET is_admin=? WHERE id=?", (1 if on else 0, user_id))


def set_disabled(user_id: int, off: bool) -> None:
    if off and admin_count(exclude=user_id) == 0 and db.q1("SELECT is_admin FROM users WHERE id=?", (user_id,))["is_admin"]:
        raise HTTPException(400, "You can't switch off the only administrator.")
    db.ex("UPDATE users SET disabled=? WHERE id=?", (1 if off else 0, user_id))
    if off:
        end_sessions(user_id)


def login(username: str, password: str, request: Request, device_id: str | None) -> str:
    key = f"{client_ip(request)}|{username.lower()}"
    _check_rate(key)
    row = db.q1("SELECT * FROM users WHERE username=?", (username.strip(),))
    if not row or not verify_password(password, row["pw_hash"]):
        _failures[key].append(time.time())
        raise HTTPException(401, "Incorrect username or password.")
    _failures.pop(key, None)
    if row["disabled"]:
        raise HTTPException(403, "This account has been switched off. Ask your Tolle administrator.")
    link_ha_user(request, row["id"])
    return new_session(row["id"], request, device_id)


def new_session(user_id: int, request: Request, device_id: str | None) -> str:
    token = new_token()
    now = time.time()
    db.ex(
        "INSERT INTO sessions(token_hash,user_id,device_id,created_at,expires_at) VALUES(?,?,?,?,?)",
        (token_hash(token), user_id, device_id, now, now + SESSION_DAYS * 86400),
    )
    touch_device(user_id, request, device_id)
    return token


# ---------- Home Assistant sign-in (add-on) ----------
# Opened from the Home Assistant sidebar, every request comes through the Supervisor's ingress proxy, which
# adds the signed-in Home Assistant user. Those headers are trusted ONLY from that proxy's fixed address –
# never from the optional network port, where anyone could send them.
INGRESS_PROXY = "172.30.32.2"


def ingress_user(request: Request) -> dict | None:
    """The Home Assistant user behind this request, if it really came through Home Assistant."""
    if not IS_ADDON or not request.client or request.client.host != INGRESS_PROXY:
        return None
    uid = (request.headers.get("x-remote-user-id") or "").strip()
    if not uid:
        return None
    login_name = (request.headers.get("x-remote-user-name") or "").strip()
    name = (request.headers.get("x-remote-user-display-name") or login_name).strip()
    return {"id": uid, "name": name, "login": login_name or name}


def ha_auto_accounts() -> bool:
    """Settings → Users: give everyone in Home Assistant their own Tolle account automatically (on by default)."""
    try:
        return bool(config._file_config().get("ha_auto_accounts", True))
    except Exception:
        return True


def _free_username(base: str) -> str:
    base = re.sub(r"[^\w.\- ]+", "", base).strip()[:40] or "friend"
    if len(base) < 2:
        base = f"{base}-user"
    name, n = base, 2
    while db.q1("SELECT 1 FROM users WHERE username=?", (name,)):
        name, n = f"{base}{n}", n + 1
    return name


def ha_sign_in(request: Request, device_id: str | None, create: bool = False) -> dict:
    """Opened from the Home Assistant sidebar: sign in as the linked account, or make one.

    - Already linked: signed in.
    - Nobody has used Tolle yet: this person's account is made, as the administrator.
    - A Tolle account has the same name and isn't linked yet – or, for the very first Home Assistant visitor,
      the existing administrator account: ask them to sign in to it once (or start afresh).
    - Otherwise, if automatic accounts are on: a new private account is made and linked.
    """
    hu = ingress_user(request)
    if not hu:
        raise HTTPException(404, "Not opened from Home Assistant.")
    uid = ha_linked_user(request)
    if uid:
        if db.q1("SELECT disabled FROM users WHERE id=?", (uid,))["disabled"]:
            raise HTTPException(403, "This account has been switched off. Ask your Tolle administrator.")
        return {"linked": True, "token": new_session(uid, request, device_id)}
    first = user_count() == 0
    same = None if first else db.q1(
        "SELECT u.username FROM users u WHERE (u.username=? OR u.username=?) AND u.disabled=0 AND NOT EXISTS "
        "(SELECT 1 FROM ha_links l WHERE l.user_id=u.id)", (hu["login"], hu["name"]))
    if not first and not same and not db.q1("SELECT 1 FROM ha_links"):
        # Accounts exist (made by the installer or before 0.6) but nobody has come in through Home Assistant
        # yet: the first person to do so is most likely the administrator who set it up, so offer that account.
        same = db.q1("SELECT username FROM users WHERE is_admin=1 AND disabled=0 ORDER BY id LIMIT 1")
    if same and not create:
        return {"linked": False, "ha_user": hu["name"], "existing": same["username"], "can_create": ha_auto_accounts()}
    if not (first or ha_auto_accounts()):
        return {"linked": False, "ha_user": hu["name"], "can_create": False}
    uid = create_user(_free_username(hu["login"] or hu["name"]), None, is_admin=first, source="home-assistant",
                      display_name=hu["name"])
    link_ha_user(request, uid)
    return {"linked": True, "created": True, "admin": first, "token": new_session(uid, request, device_id)}


def link_ha_user(request: Request, user_id: int) -> None:
    """Remember which Tolle account this Home Assistant user signed in to, so next time it's automatic."""
    hu = ingress_user(request)
    if hu:
        db.ex("INSERT INTO ha_links(ha_user_hash,user_id,created_at) VALUES(?,?,?) "
              "ON CONFLICT(ha_user_hash) DO UPDATE SET user_id=excluded.user_id", (token_hash(hu["id"]), user_id, time.time()))


def unlink_ha_user(request: Request) -> None:
    hu = ingress_user(request)
    if hu:
        db.ex("DELETE FROM ha_links WHERE ha_user_hash=?", (token_hash(hu["id"]),))


def ha_linked_user(request: Request) -> int | None:
    hu = ingress_user(request)
    if not hu:
        return None
    row = db.q1("SELECT l.user_id FROM ha_links l JOIN users u ON u.id=l.user_id WHERE l.ha_user_hash=?",
                (token_hash(hu["id"]),))
    return row["user_id"] if row else None


def logout(token: str) -> None:
    db.ex("DELETE FROM sessions WHERE token_hash=?", (token_hash(token),))


def change_password(user_id: int, old: str, new: str) -> None:
    """Change your own password. An account without one yet (made through Home Assistant) just sets it,
    and so does someone replacing a temporary password they've just signed in with."""
    row = db.q1("SELECT pw_hash, must_change FROM users WHERE id=?", (user_id,))
    if not row or (row["pw_hash"] and not row["must_change"] and not verify_password(old, row["pw_hash"])):
        raise HTTPException(401, "Current password is incorrect.")
    if len(new) < 8:
        raise HTTPException(400, "Password must be at least 8 characters.")
    db.ex("UPDATE users SET pw_hash=?, must_change=0 WHERE id=?", (hash_password(new), user_id))


def _bearer(request: Request) -> str | None:
    header = request.headers.get("authorization", "")
    if header.lower().startswith("bearer "):
        return header[7:].strip()
    return None


def current_user(request: Request) -> User:
    token = _bearer(request)
    if not token:
        raise HTTPException(401, "Not signed in.")
    row = db.q1(
        "SELECT s.user_id, s.expires_at, u.username, u.is_admin, u.disabled FROM sessions s "
        "JOIN users u ON u.id=s.user_id WHERE s.token_hash=?",
        (token_hash(token),),
    )
    now = time.time()
    if not row or row["expires_at"] < now:
        raise HTTPException(401, "Session expired. Please sign in again.")
    if row["disabled"]:
        raise HTTPException(401, "This account has been switched off. Ask your Tolle administrator.")
    # Stay signed in while you use Tolle: renew once the sign-in is past half its life.
    if row["expires_at"] - now < SESSION_DAYS * 86400 / 2:
        db.ex("UPDATE sessions SET expires_at=? WHERE token_hash=?", (now + SESSION_DAYS * 86400, token_hash(token)))
    device_id = request.headers.get("x-device-id")
    touch_device(row["user_id"], request, device_id)
    return User(row["user_id"], row["username"], bool(row["is_admin"]), device_id)


def admin_user(user: User = Depends(current_user)) -> User:
    if not user.is_admin:
        raise HTTPException(403, "Admin only.")
    return user
