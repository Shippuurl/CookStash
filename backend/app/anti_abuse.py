"""
CookStash Multi-Layer Anti-Abuse & Bot Defense Engine (/studio/api/security/*)

Layers implemented (100% self-hosted, zero third-party SaaS lock-in):
1. Persistent HMAC-SHA256 signing secret + single-use replay protection + timing trap
2. Honeypot decoy field detection (website / companyUrl / faxNumber)
3. ALTCHA v1 / Cap.js-compatible invisible SHA-256 Proof-of-Work (adaptive difficulty)
4. Server-side Pillow procedural interactive behavioral verification:
   - `slider` (PCB cutout slot drag + trajectory variance)
   - `rotate` (QFP microchip pin-1 orientation rotation + angular smoothness)
   - `click`  (3-target ordered SMD component selection + inter-click timing)
5. GeoLite2 (.mmdb) country/ASN risk lookup + disposable email domain blocklist
6. Sliding-window IP rate limiter + structured [COOKSTASH_ABUSE] logs for Fail2Ban
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import io
import json
import logging
import math
import os
import secrets
import threading
import time
from collections import defaultdict, deque
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from PIL import Image, ImageDraw
from pydantic import BaseModel, Field

from app.disposable_domains import load_disposable_domains, validate_email_not_disposable
from app.vault import _require_member

try:
    import maxminddb  # type: ignore
except ImportError:  # pragma: no cover
    maxminddb = None

router = APIRouter(prefix="/studio/api/security", tags=["anti-abuse-security"])
_abuse_logger = logging.getLogger("cookstash.abuse")

_LOCK = threading.RLock()

# Bounded in-memory state (single uvicorn worker)
_PENDING_CHALLENGES: dict[str, dict[str, Any]] = {}
_USED_JTIS: dict[str, float] = {}
_RATE_WINDOWS: dict[tuple[str, str], deque[float]] = defaultdict(deque)
_IP_FAILURES: dict[str, deque[float]] = defaultdict(deque)
_RECENT_EVENTS: deque[dict[str, Any]] = deque(maxlen=120)

_SECRET_CACHE: bytes | None = None
_GEO_COUNTRY_READER: Any = None
_GEO_ASN_READER: Any = None
_GEO_INIT_DONE = False

TRUSTED_PROXIES = {"127.0.0.1", "::1"}

# Rate limit policy: (max_requests, window_seconds)
RATE_LIMITS: dict[str, tuple[int, int]] = {
    "challenge": (30, 60),
    "verify": (25, 60),
    "register": (6, 600),
    "login": (15, 300),
    "publish": (10, 600),
    "report": (8, 600),
    "friend_request": (15, 600),
}


def get_anti_bot_mode() -> str:
    """
    - off: bypass challenge enforcement (useful for legacy unit tests)
    - standard (default): invisible PoW + honeypot + rate limit + interactive on register & elevated risk
    - strict: always require both PoW and interactive behavioral check on register/publish/report
    """
    raw = os.environ.get("STUDIO_ANTI_BOT_MODE", "standard").strip().lower()
    if raw in ("off", "standard", "strict"):
        return raw
    return "standard"


def _get_challenge_secret() -> bytes:
    global _SECRET_CACHE
    env_sec = os.environ.get("STUDIO_CHALLENGE_SECRET", "").strip()
    if env_sec:
        return env_sec.encode("utf-8")
    if _SECRET_CACHE is not None:
        return _SECRET_CACHE

    db_dir = Path(os.environ.get("STUDIO_DB_PATH", "/app/data/studio.db")).parent
    secret_file = db_dir / ".challenge_secret"
    with _LOCK:
        if _SECRET_CACHE is not None:
            return _SECRET_CACHE
        try:
            db_dir.mkdir(parents=True, exist_ok=True)
            if secret_file.is_file():
                raw = secret_file.read_text(encoding="utf-8").strip()
                if len(raw) >= 32:
                    _SECRET_CACHE = raw.encode("utf-8")
                    return _SECRET_CACHE
            generated = secrets.token_hex(32)
            secret_file.write_text(generated, encoding="utf-8")
            try:
                os.chmod(secret_file, 0o600)
            except OSError:
                pass
            _SECRET_CACHE = generated.encode("utf-8")
            return _SECRET_CACHE
        except OSError:
            _SECRET_CACHE = secrets.token_bytes(32)
            return _SECRET_CACHE


def _hmac_hex(message: str) -> str:
    return hmac.new(_get_challenge_secret(), message.encode("utf-8"), hashlib.sha256).hexdigest()


def _log_abuse(event_type: str, ip: str, scene: str, detail: str) -> None:
    entry = {
        "ts": int(time.time()),
        "event": event_type,
        "ip": ip,
        "scene": scene,
        "detail": detail,
    }
    with _LOCK:
        _RECENT_EVENTS.appendleft(entry)
    _abuse_logger.warning("[COOKSTASH_ABUSE] event=%s ip=%s scene=%s detail=%s", event_type, ip, scene, detail)


def _prune_expired(now: float) -> None:
    if len(_PENDING_CHALLENGES) > 2000:
        stale = [k for k, v in _PENDING_CHALLENGES.items() if v["expiresAt"] < now]
        for k in stale:
            _PENDING_CHALLENGES.pop(k, None)
    if len(_USED_JTIS) > 5000:
        stale_j = [k for k, exp in _USED_JTIS.items() if exp < now]
        for k in stale_j:
            _USED_JTIS.pop(k, None)


def get_client_ip(request: Request) -> str:
    peer = (request.client.host if request.client else "127.0.0.1") or "127.0.0.1"
    if peer in TRUSTED_PROXIES:
        xff = request.headers.get("x-forwarded-for", "").strip()
        if xff:
            return xff.split(",")[0].strip() or peer
        xri = request.headers.get("x-real-ip", "").strip()
        if xri:
            return xri
    return peer


# ---------------------------------------------------------------------------
# Layer 5: GeoLite2 (.mmdb) Country / ASN Risk Lookup
# ---------------------------------------------------------------------------


def _init_geo_readers() -> None:
    global _GEO_COUNTRY_READER, _GEO_ASN_READER, _GEO_INIT_DONE
    if _GEO_INIT_DONE:
        return
    with _LOCK:
        if _GEO_INIT_DONE:
            return
        _GEO_INIT_DONE = True
        if maxminddb is None:
            return
        c_path = Path(os.environ.get("STUDIO_GEOLITE2_COUNTRY_DB", "/app/data/GeoLite2-Country.mmdb"))
        a_path = Path(os.environ.get("STUDIO_GEOLITE2_ASN_DB", "/app/data/GeoLite2-ASN.mmdb"))
        if c_path.is_file():
            try:
                _GEO_COUNTRY_READER = maxminddb.open_database(str(c_path))
            except Exception:
                _GEO_COUNTRY_READER = None
        if a_path.is_file():
            try:
                _GEO_ASN_READER = maxminddb.open_database(str(a_path))
            except Exception:
                _GEO_ASN_READER = None


def reload_geo_readers() -> None:
    global _GEO_COUNTRY_READER, _GEO_ASN_READER, _GEO_INIT_DONE
    with _LOCK:
        for r in (_GEO_COUNTRY_READER, _GEO_ASN_READER):
            if r is not None:
                try:
                    r.close()
                except Exception:
                    pass
        _GEO_COUNTRY_READER = None
        _GEO_ASN_READER = None
        _GEO_INIT_DONE = False
    _init_geo_readers()


def lookup_geo(ip: str) -> dict[str, Any]:
    _init_geo_readers()
    info: dict[str, Any] = {
        "ip": ip,
        "countryIso": "",
        "asn": None,
        "asnOrg": "",
        "geoLoaded": _GEO_COUNTRY_READER is not None,
    }
    if _GEO_COUNTRY_READER is not None:
        try:
            rec = _GEO_COUNTRY_READER.get(ip)
            if isinstance(rec, dict):
                country = rec.get("country") or rec.get("registered_country") or {}
                if isinstance(country, dict):
                    info["countryIso"] = str(country.get("iso_code") or "").upper()
        except Exception:
            pass
    if _GEO_ASN_READER is not None:
        try:
            rec = _GEO_ASN_READER.get(ip)
            if isinstance(rec, dict):
                info["asn"] = rec.get("autonomous_system_number")
                info["asnOrg"] = str(rec.get("autonomous_system_organization") or "")
        except Exception:
            pass
    return info


def evaluate_risk(ip: str, scene: str) -> dict[str, Any]:
    geo = lookup_geo(ip)
    country = geo["countryIso"]

    blocked_countries = {
        x.strip().upper()
        for x in os.environ.get("STUDIO_GEO_BLOCK_COUNTRIES", "").split(",")
        if x.strip()
    }
    if country and country in blocked_countries:
        _log_abuse("geo_blocked", ip, scene, f"country={country}")
        raise HTTPException(status_code=403, detail="当前所在区域暂不开放此操作")

    challenge_countries = {
        x.strip().upper()
        for x in os.environ.get("STUDIO_GEO_CHALLENGE_COUNTRIES", "").split(",")
        if x.strip()
    }

    now = time.time()
    with _LOCK:
        fails = _IP_FAILURES[ip]
        while fails and now - fails[0] > 900:
            fails.popleft()
        fail_count = len(fails)

    risk_score = 0
    if fail_count >= 2:
        risk_score += 2
    if fail_count >= 5:
        risk_score += 3
    if country and challenge_countries and country in challenge_countries:
        risk_score += 2

    mode = get_anti_bot_mode()
    require_interactive = (
        mode == "strict"
        or scene == "register"
        or (scene in ("publish", "report") and risk_score >= 2)
        or (scene == "login" and fail_count >= 3)
    )
    # Adaptive ALTCHA PoW difficulty
    if risk_score >= 3:
        max_number = 120_000
    elif risk_score >= 2 or scene == "register":
        max_number = 55_000
    else:
        max_number = 28_000

    return {
        "riskScore": risk_score,
        "riskLevel": "high" if risk_score >= 3 else "elevated" if risk_score >= 2 else "normal",
        "requireInteractive": require_interactive,
        "maxNumber": max_number,
        "failCount": fail_count,
        "geo": geo,
    }


# ---------------------------------------------------------------------------
# Layer 6: Sliding-Window Rate Limiting & Failure Strikes
# ---------------------------------------------------------------------------


def enforce_rate_limit(request: Request, scene: str) -> str:
    ip = get_client_ip(request)
    if get_anti_bot_mode() == "off":
        return ip
    limit, window = RATE_LIMITS.get(scene, (30, 60))
    now = time.time()
    key = (ip, scene)
    retry_after = 0
    with _LOCK:
        dq = _RATE_WINDOWS[key]
        while dq and now - dq[0] > window:
            dq.popleft()
        if len(dq) >= limit:
            retry_after = max(1, int(window - (now - dq[0])))
        else:
            dq.append(now)
    if retry_after > 0:
        _log_abuse("rate_limit", ip, scene, f"limit={limit}/{window}s")
        raise HTTPException(
            status_code=429,
            detail=f"请求过于频繁，请 {retry_after} 秒后再试",
            headers={"Retry-After": str(retry_after)},
        )
    return ip


def record_auth_failure(ip: str, scene: str = "login", reason: str = "bad_credentials") -> None:
    now = time.time()
    with _LOCK:
        dq = _IP_FAILURES[ip]
        while dq and now - dq[0] > 900:
            dq.popleft()
        dq.append(now)
    _log_abuse("auth_failure", ip, scene, reason)


def check_honeypot(ip: str, scene: str, *values: str | None) -> None:
    for v in values:
        if v and str(v).strip():
            record_auth_failure(ip, scene, "honeypot_triggered")
            _log_abuse("honeypot", ip, scene, "decoy_field_filled")
            raise HTTPException(status_code=400, detail="请求校验失败")


# ---------------------------------------------------------------------------
# Layer 4: Server-Side Pillow Procedural Interactive CAPTCHA Generators
# ---------------------------------------------------------------------------


def _img_to_png_data_url(img: Image.Image) -> str:
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/png;base64,{b64}"


def _draw_pcb_backdrop(w: int, h: int) -> Image.Image:
    """Procedural dark obsidian PCB texture unique per challenge (anti-hash-table)."""
    img = Image.new("RGB", (w, h), (14, 17, 23))
    draw = ImageDraw.Draw(img)

    # Subtle dot grid
    for gx in range(10, w, 16):
        for gy in range(10, h, 16):
            draw.point((gx, gy), fill=(36, 44, 58))

    # Random copper/emerald/slate PCB routing traces
    palette = [
        (38, 125, 92),
        (54, 102, 138),
        (145, 118, 52),
        (68, 76, 94),
    ]
    for _ in range(16):
        col = palette[secrets.randbelow(len(palette))]
        x1 = secrets.randbelow(w)
        y1 = secrets.randbelow(h)
        mid_x = max(4, min(w - 4, x1 + secrets.randbelow(90) - 45))
        x2 = max(4, min(w - 4, mid_x + secrets.randbelow(70) - 35))
        y2 = max(4, min(h - 4, y1 + secrets.randbelow(60) - 30))
        draw.line([(x1, y1), (mid_x, y1), (x2, y2)], fill=col, width=2)
        draw.ellipse((x1 - 3, y1 - 3, x1 + 3, y1 + 3), fill=(195, 165, 86))
        draw.ellipse((x2 - 2, y2 - 2, x2 + 2, y2 + 2), fill=(140, 210, 175))

    # Small random SMD component silhouettes
    for _ in range(8):
        rx = secrets.randbelow(max(1, w - 26)) + 8
        ry = secrets.randbelow(max(1, h - 18)) + 6
        draw.rectangle((rx, ry, rx + 14, ry + 8), fill=(26, 30, 38), outline=(120, 130, 148))
        draw.rectangle((rx - 2, ry + 1, rx + 1, ry + 7), fill=(205, 178, 98))
        draw.rectangle((rx + 13, ry + 1, rx + 16, ry + 7), fill=(205, 178, 98))

    return img


def _generate_slider_challenge() -> tuple[dict[str, Any], dict[str, Any]]:
    w, h, tile = 280, 120, 42
    target_x = 92 + secrets.randbelow(w - tile - 108)  # [92, 222]
    target_y = 20 + secrets.randbelow(h - tile - 36)   # [20, 62]

    bg = _draw_pcb_backdrop(w, h)
    # Extract crisp puzzle tile before cutting notch
    piece = bg.crop((target_x, target_y, target_x + tile, target_y + tile)).convert("RGBA")
    pdraw = ImageDraw.Draw(piece)
    pdraw.rectangle((0, 0, tile - 1, tile - 1), outline=(255, 255, 255, 235), width=2)
    pdraw.rectangle((2, 2, tile - 3, tile - 3), outline=(52, 211, 153, 210), width=1)
    # Center SMD chip graphic inside tile so alignment is visually intuitive
    pdraw.rectangle((11, 11, tile - 12, tile - 12), fill=(18, 22, 28, 220), outline=(228, 196, 108, 255), width=2)
    pdraw.ellipse((15, 15, 20, 20), fill=(228, 196, 108, 255))

    # Cut recessed dark notch on background
    bdraw = ImageDraw.Draw(bg)
    bdraw.rectangle((target_x, target_y, target_x + tile, target_y + tile), fill=(6, 8, 12))
    bdraw.rectangle(
        (target_x, target_y, target_x + tile, target_y + tile),
        outline=(228, 196, 108),
        width=2,
    )

    public_payload = {
        "type": "slider",
        "width": w,
        "height": h,
        "tileSize": tile,
        "tileY": target_y,
        "bgDataUrl": _img_to_png_data_url(bg),
        "pieceDataUrl": _img_to_png_data_url(piece),
        "promptEn": "Slide the QFP chip into the gold cutout slot",
        "promptZh": "拖动芯片滑块嵌入金色焊盘缺口",
    }
    secret_answer = {"type": "slider", "targetX": target_x}
    return public_payload, secret_answer


def _generate_rotate_challenge() -> tuple[dict[str, Any], dict[str, Any]]:
    size = 160
    # User must rotate clockwise by `target_angle` to bring pin-1 arrow upright (0 deg)
    target_angle = 45 + secrets.randbelow(270)  # [45, 314]

    base = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(base)
    cx, cy = size // 2, size // 2
    r = 68

    # Circular dark PCB substrate
    d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=(15, 18, 24, 255), outline=(72, 82, 98, 255), width=3)
    # Random anti-OCR background arcs
    for _ in range(5):
        a0 = secrets.randbelow(360)
        rr = 42 + secrets.randbelow(20)
        d.arc((cx - rr, cy - rr, cx + rr, cy + rr), a0, a0 + 55, fill=(45, 115, 92, 180), width=2)

    # Central QFP chip body
    d.rounded_rectangle((cx - 28, cy - 22, cx + 28, cy + 32), radius=8, fill=(28, 32, 42, 255), outline=(228, 196, 108, 255), width=2)
    # Gold IC pins on left & right
    for py in (-12, -2, 8, 18):
        d.rectangle((cx - 36, cy + py, cx - 28, cy + py + 4), fill=(228, 196, 108, 255))
        d.rectangle((cx + 28, cy + py, cx + 36, cy + py + 4), fill=(228, 196, 108, 255))

    # Crisp upright Pin-1 golden arrow + chef-crown pointer pointing STRAIGHT UP (12 o'clock)
    d.polygon([(cx, cy - 58), (cx - 16, cy - 30), (cx + 16, cy - 30)], fill=(245, 208, 104, 255))
    d.rectangle((cx - 5, cy - 32, cx + 5, cy - 16), fill=(245, 208, 104, 255))
    # Two OLED pixel eyes on the chip facing upright
    d.rectangle((cx - 12, cy + 2, cx - 6, cy + 10), fill=(255, 255, 255, 255))
    d.rectangle((cx + 6, cy + 2, cx + 12, cy + 10), fill=(255, 255, 255, 255))

    # Rotate image counterclockwise by target_angle (in Pillow positive angle = CCW)
    # So rotating clockwise in browser CSS `rotate(+target_angle deg)` brings it back upright!
    rotated = base.rotate(target_angle, resample=Image.Resampling.BICUBIC)

    public_payload = {
        "type": "rotate",
        "size": size,
        "imageDataUrl": _img_to_png_data_url(rotated),
        "promptEn": "Rotate the chip until the gold arrow points straight UP",
        "promptZh": "拖动滑块旋转芯片，使金色箭头垂直朝上",
    }
    secret_answer = {"type": "rotate", "targetAngle": target_angle}
    return public_payload, secret_answer


def _generate_click_challenge() -> tuple[dict[str, Any], dict[str, Any]]:
    w, h = 280, 140
    bg = _draw_pcb_backdrop(w, h)
    draw = ImageDraw.Draw(bg)

    candidates = [
        ("U1", (245, 208, 104)),  # Gold
        ("C2", (52, 211, 153)),   # Emerald
        ("R3", (96, 165, 250)),   # Blue
        ("D4", (248, 113, 113)),  # Coral
        ("L5", (192, 132, 252)),  # Violet
    ]
    # Place 5 well-separated badges on the PCB canvas
    placed: list[dict[str, Any]] = []
    for label, color in candidates:
        for _ in range(40):
            px = 32 + secrets.randbelow(w - 64)
            py = 28 + secrets.randbelow(h - 56)
            if all(math.hypot(px - o["x"], py - o["y"]) >= 54 for o in placed):
                placed.append({"label": label, "x": px, "y": py, "color": color})
                break

    for item in placed:
        x, y, col, lbl = item["x"], item["y"], item["color"], item["label"]
        r = 18
        draw.ellipse((x - r, y - r, x + r, y + r), fill=(12, 15, 20), outline=col, width=3)
        draw.text((x - 7, y - 5), lbl, fill=col)

    # Pick 3 random targets in secret order
    pool = list(placed)
    chosen: list[dict[str, Any]] = []
    for _ in range(min(3, len(pool))):
        idx = secrets.randbelow(len(pool))
        chosen.append(pool.pop(idx))

    labels_seq = [c["label"] for c in chosen]
    seq_str = " → ".join(labels_seq)
    public_payload = {
        "type": "click",
        "width": w,
        "height": h,
        "targetLabels": labels_seq,
        "imageDataUrl": _img_to_png_data_url(bg),
        "promptEn": f"Click components in order: {seq_str}",
        "promptZh": f"请按顺序点选元件：{seq_str}",
    }
    secret_answer = {
        "type": "click",
        "targets": [{"label": c["label"], "x": c["x"], "y": c["y"]} for c in chosen],
    }
    return public_payload, secret_answer


# ---------------------------------------------------------------------------
# Behavioral Verification Validators
# ---------------------------------------------------------------------------


def _verify_behavioral_track(mode: str, duration_ms: int, track: list[dict[str, float]]) -> None:
    if duration_ms < 240 or duration_ms > 60_000:
        raise HTTPException(status_code=400, detail="行为验证耗时异常，请重试")

    if mode in ("slider", "rotate"):
        if len(track) < 5:
            raise HTTPException(status_code=400, detail="行为轨迹采样不足，请手动拖动完成验证")
        # Check timestamps are non-decreasing and values actually moved with non-robotic variance
        dts: list[float] = []
        dvs: list[float] = []
        for i in range(1, len(track)):
            dt = float(track[i].get("t", 0)) - float(track[i - 1].get("t", 0))
            dv = float(track[i].get("v", 0)) - float(track[i - 1].get("v", 0))
            if dt < 0:
                raise HTTPException(status_code=400, detail="行为轨迹时间戳无效")
            if dt > 0:
                dts.append(dt)
                dvs.append(abs(dv) / max(dt, 1.0))
        if not dvs:
            raise HTTPException(status_code=400, detail="未检测到有效拖动轨迹")
        # Reject perfectly identical velocity across many uniform synthetic steps
        if len(dvs) >= 8:
            mean_v = sum(dvs) / len(dvs)
            var_v = sum((x - mean_v) ** 2 for x in dvs) / len(dvs)
            if var_v < 1e-9 and mean_v > 0:
                raise HTTPException(status_code=400, detail="检测到异常匀速脚本轨迹，请重新手动操作")


# ---------------------------------------------------------------------------
# Request / Response Models & Endpoints
# ---------------------------------------------------------------------------


class ChallengeVerifyIn(BaseModel):
    challengeId: str = Field(..., min_length=8, max_length=80)
    scene: Literal["register", "login", "publish", "report"] = "register"
    powNumber: int = Field(..., ge=0)
    powSalt: str = Field(..., min_length=8, max_length=120)
    powChallenge: str = Field(..., min_length=32, max_length=128)
    powSignature: str = Field(..., min_length=32, max_length=128)
    # Optional interactive answer when required
    interactiveType: Literal["none", "slider", "rotate", "click"] = "none"
    sliderX: float | None = None
    rotateAngle: float | None = None
    clickPoints: list[dict[str, float]] = Field(default_factory=list, max_length=6)
    durationMs: int = Field(default=0, ge=0, le=120000)
    track: list[dict[str, float]] = Field(default_factory=list, max_length=300)
    # Honeypot decoys
    hpWebsite: str = ""
    hpCompany: str = ""


@router.get("/challenge")
def issue_security_challenge(
    request: Request,
    scene: Literal["register", "login", "publish", "report"] = Query(default="register"),
    mode: Literal["auto", "click"] = Query(default="click"),
) -> dict[str, Any]:
    ip = enforce_rate_limit(request, "challenge")
    risk = evaluate_risk(ip, scene)

    now = time.time()
    expires_at = int(now + 180)
    challenge_id = f"ch-{secrets.token_hex(12)}"

    # ALTCHA v1 compatible SHA-256 Proof-of-Work
    max_num = int(risk["maxNumber"])
    min_num = max(2_000, max_num // 6)
    secret_num = min_num + secrets.randbelow(max(1, max_num - min_num))
    salt = f"{secrets.token_hex(12)}?expires={expires_at}"
    pow_challenge = hashlib.sha256(f"{salt}{secret_num}".encode("utf-8")).hexdigest()

    require_interactive = bool(risk["requireInteractive"])
    interactive_public: dict[str, Any] | None = None
    interactive_secret: dict[str, Any] | None = None

    if require_interactive:
        # Click-only interactive behavioral challenge
        _ = mode
        interactive_public, interactive_secret = _generate_click_challenge()

    sig_payload = f"{challenge_id}|{pow_challenge}|{salt}|{scene}|{ip}|{expires_at}|{int(require_interactive)}"
    signature = _hmac_hex(sig_payload)

    with _LOCK:
        _prune_expired(now)
        _PENDING_CHALLENGES[challenge_id] = {
            "scene": scene,
            "ip": ip,
            "issuedAt": now,
            "expiresAt": float(expires_at),
            "salt": salt,
            "challenge": pow_challenge,
            "signature": signature,
            "requireInteractive": require_interactive,
            "interactiveSecret": interactive_secret,
        }

    return {
        "challengeId": challenge_id,
        "scene": scene,
        "issuedAt": int(now),
        "expiresAt": expires_at,
        "riskLevel": risk["riskLevel"],
        "requireInteractive": require_interactive,
        "pow": {
            "algorithm": "SHA-256",
            "challenge": pow_challenge,
            "salt": salt,
            "maxNumber": max_num,
            "signature": signature,
        },
        "interactive": interactive_public,
    }


@router.post("/verify")
def verify_security_challenge(payload: ChallengeVerifyIn, request: Request) -> dict[str, Any]:
    ip = enforce_rate_limit(request, "verify")
    check_honeypot(ip, payload.scene, payload.hpWebsite, payload.hpCompany)

    now = time.time()
    with _LOCK:
        record = _PENDING_CHALLENGES.pop(payload.challengeId, None)

    if not record:
        record_auth_failure(ip, payload.scene, "missing_or_replayed_challenge")
        raise HTTPException(status_code=400, detail="验证挑战已失效或已被使用，请刷新重试")

    if now > record["expiresAt"]:
        raise HTTPException(status_code=400, detail="验证挑战已过期，请刷新重试")
    if record["scene"] != payload.scene or record["ip"] != ip:
        record_auth_failure(ip, payload.scene, "challenge_context_mismatch")
        raise HTTPException(status_code=400, detail="验证上下文不匹配")

    # Timing trap: reject unrealistically fast bot replay (< 0.4s for interactive)
    min_elapsed = 0.35 if record["requireInteractive"] else 0.05
    if (now - record["issuedAt"]) < min_elapsed:
        record_auth_failure(ip, payload.scene, "timing_trap_too_fast")
        raise HTTPException(status_code=400, detail="提交速度异常，请稍候重试")

    # Verify HMAC signature (constant-time)
    if (
        not hmac.compare_digest(payload.powSignature, record["signature"])
        or payload.powSalt != record["salt"]
        or payload.powChallenge != record["challenge"]
    ):
        record_auth_failure(ip, payload.scene, "hmac_signature_invalid")
        raise HTTPException(status_code=400, detail="HMAC 签名校验失败")

    # Verify ALTCHA SHA-256 Proof-of-Work in O(1)
    computed = hashlib.sha256(f"{payload.powSalt}{payload.powNumber}".encode("utf-8")).hexdigest()
    if not hmac.compare_digest(computed, payload.powChallenge):
        record_auth_failure(ip, payload.scene, "pow_solution_invalid")
        raise HTTPException(status_code=400, detail="无感工作量证明（PoW）校验失败")

    # Verify interactive behavioral challenge if required
    if record["requireInteractive"]:
        sec = record["interactiveSecret"] or {}
        expected_type = sec.get("type")
        if payload.interactiveType != expected_type:
            record_auth_failure(ip, payload.scene, "interactive_type_mismatch")
            raise HTTPException(status_code=400, detail="请先完成交互式人机行为验证")

        _verify_behavioral_track(expected_type, payload.durationMs, payload.track)

        if expected_type == "slider":
            if payload.sliderX is None or abs(float(payload.sliderX) - float(sec["targetX"])) > 10.0:
                record_auth_failure(ip, payload.scene, "slider_missed")
                raise HTTPException(status_code=400, detail="滑块拼图未对齐，请重试")
        elif expected_type == "rotate":
            if payload.rotateAngle is None:
                raise HTTPException(status_code=400, detail="请旋转芯片至正确角度")
            diff = abs((float(payload.rotateAngle) - float(sec["targetAngle"]) + 180.0) % 360.0 - 180.0)
            if diff > 16.0:
                record_auth_failure(ip, payload.scene, "rotate_missed")
                raise HTTPException(status_code=400, detail="芯片旋转角度未对齐，请重试")
        elif expected_type == "click":
            targets = sec.get("targets") or []
            pts = payload.clickPoints
            if len(pts) != len(targets):
                record_auth_failure(ip, payload.scene, "click_count_mismatch")
                raise HTTPException(status_code=400, detail="点选数量不完整，请按顺序点击全部目标")
            prev_t = -1.0
            for idx, (pt, tgt) in enumerate(zip(pts, targets)):
                t_val = float(pt.get("t", idx * 300))
                if prev_t >= 0 and (t_val - prev_t) < 80:
                    record_auth_failure(ip, payload.scene, "click_too_fast")
                    raise HTTPException(status_code=400, detail="点选间隔异常，请手动依次点击")
                prev_t = t_val
                dist = math.hypot(float(pt.get("x", -999)) - float(tgt["x"]), float(pt.get("y", -999)) - float(tgt["y"]))
                if dist > 26.0:
                    record_auth_failure(ip, payload.scene, "click_missed")
                    raise HTTPException(status_code=400, detail="点选位置或顺序不正确，请重试")

    # Issue short-lived single-use HMAC-signed verification token (120s TTL)
    jti = secrets.token_hex(12)
    exp = int(now + 120)
    token_body = f"{jti}|{payload.scene}|{ip}|{exp}|{int(record['requireInteractive'])}"
    sig = _hmac_hex(token_body)
    verify_token = base64.urlsafe_b64encode(f"{token_body}|{sig}".encode("utf-8")).decode("ascii")

    return {
        "ok": True,
        "verifyToken": verify_token,
        "expiresAt": exp,
        "interactiveVerified": bool(record["requireInteractive"]),
    }


def require_verified_token(
    request: Request,
    scene: str,
    verify_token: str | None,
    *,
    require_interactive: bool | None = None,
) -> None:
    """
    Validate & consume a single-use HMAC-signed verifyToken on sensitive endpoints.
    Respects STUDIO_ANTI_BOT_MODE=off for legacy non-interactive unit tests.
    """
    ip = get_client_ip(request)
    mode = get_anti_bot_mode()
    if mode == "off":
        return

    risk = evaluate_risk(ip, scene)
    need_inter = risk["requireInteractive"] if require_interactive is None else require_interactive

    # On low-risk login, allow direct credentials until failure threshold is hit (or verifyToken supplied)
    if scene == "login" and not need_inter and not (verify_token or "").strip():
        return

    if not (verify_token or "").strip():
        raise HTTPException(
            status_code=403,
            detail="需要完成人机安全验证（PoW / 行为验证）后再提交",
        )

    try:
        decoded = base64.urlsafe_b64decode(verify_token.strip().encode("ascii")).decode("utf-8")
        jti, tok_scene, tok_ip, exp_str, inter_flag, sig = decoded.split("|")
        exp = int(exp_str)
        body = f"{jti}|{tok_scene}|{tok_ip}|{exp_str}|{inter_flag}"
    except Exception as exc:
        record_auth_failure(ip, scene, "malformed_verify_token")
        raise HTTPException(status_code=403, detail="安全验证凭证格式无效") from exc

    if not hmac.compare_digest(sig, _hmac_hex(body)):
        record_auth_failure(ip, scene, "forged_verify_token")
        raise HTTPException(status_code=403, detail="安全验证凭证签名无效")

    now = time.time()
    if now > exp:
        raise HTTPException(status_code=403, detail="安全验证凭证已过期，请重新验证")
    if tok_scene != scene or tok_ip != ip:
        record_auth_failure(ip, scene, "verify_token_context_mismatch")
        raise HTTPException(status_code=403, detail="安全验证凭证与当前操作不匹配")
    if need_inter and inter_flag != "1":
        raise HTTPException(status_code=403, detail="当前操作需要完成交互式行为验证")

    replayed = False
    with _LOCK:
        _prune_expired(now)
        if jti in _USED_JTIS:
            replayed = True
        else:
            _USED_JTIS[jti] = float(exp)
    if replayed:
        record_auth_failure(ip, scene, "replay_verify_token")
        raise HTTPException(status_code=403, detail="安全验证凭证已被使用，请重新验证")


@router.get("/status")
def security_shield_status(member: dict = Depends(_require_member)) -> dict[str, Any]:
    if not member.get("isAdmin"):
        raise HTTPException(status_code=403, detail="仅管理员可查看安全防护态势")
    _init_geo_readers()
    with _LOCK:
        recent = list(_RECENT_EVENTS)[:30]
        pending_cnt = len(_PENDING_CHALLENGES)
    return {
        "antiBotMode": get_anti_bot_mode(),
        "hmacSecretConfigured": True,
        "geoCountryDbLoaded": _GEO_COUNTRY_READER is not None,
        "geoAsnDbLoaded": _GEO_ASN_READER is not None,
        "disposableDomainCount": len(load_disposable_domains()),
        "pendingChallenges": pending_cnt,
        "recentEvents": recent,
    }


def check_registration_email(email: str) -> str:
    require_email = os.environ.get("STUDIO_REQUIRE_EMAIL", "0").strip() == "1"
    try:
        return validate_email_not_disposable(email, required=require_email)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
