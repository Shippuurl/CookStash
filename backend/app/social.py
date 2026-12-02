"""
Two-Layer Member Profiles & Bilateral Friendships Router (/studio/api/social/*)

Architectural invariants:
1. Public profile (member_public_profiles) and private trade profile
   (member_trade_profiles) use strictly non-overlapping Pydantic schemas.
2. Private trade profile is NEVER queried or serialized unless:
   - viewer_id == target_id, OR
   - friendships.status == 'accepted', OR
   - target.visibility_mode == 'friends_or_deal' AND viewer & target share
     an approved material_request.
3. Friendships use normalized undirected edge (user_low_id < user_high_id)
   with UNIQUE constraint and BEGIN IMMEDIATE write transactions.
4. Unfriending immediately cuts off access to /trade on the very next request,
   with optional block or 24-hour re-request cooldown.
"""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, File, Header, HTTPException, Query, Request, UploadFile
from pydantic import BaseModel, Field

from app.anti_abuse import enforce_rate_limit
from app.db import get_conn, resolve_member_row_by_token
from app.security import (
    read_limited_upload,
    sanitize_and_save_image,
    validate_external_url,
)
from app.vault import _require_member

router = APIRouter(prefix="/studio/api/social", tags=["social-and-friends"])

UNFRIEND_COOLDOWN_HOURS = 24


def _now_iso() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _edge_pair(a: str, b: str) -> tuple[str, str]:
    return (a, b) if a < b else (b, a)


def _optional_member(authorization: str | None = Header(default=None)) -> dict | None:
    if not authorization or not authorization.startswith("Bearer "):
        return None
    token = authorization.removeprefix("Bearer ").strip()
    if not token:
        return None
    with get_conn() as conn:
        row = resolve_member_row_by_token(conn, token)
    if not row:
        return None
    return {
        "id": row["id"],
        "username": row["username"] or row["name"],
        "name": row["name"],
        "isAdmin": bool(row["is_admin"]),
    }


def _ensure_profile_rows(conn, member_id: str) -> None:
    now = _now_iso()
    conn.execute(
        """
        INSERT OR IGNORE INTO member_public_profiles
            (member_id, bio, tags_json, social_links_json, avatar_image_id, updated_at)
        VALUES (?, '', '[]', '[]', '', ?)
        """,
        (member_id, now),
    )
    conn.execute(
        """
        INSERT OR IGNORE INTO member_trade_profiles
            (member_id, wechat_or_im, trade_platform, trade_handle, trade_url,
             shipping_region, trade_notes, visibility_mode, updated_at)
        VALUES (?, '', '第三方平台', '', '', '', '', 'friends_or_deal', ?)
        """,
        (member_id, now),
    )


# ---------------------------------------------------------------------------
# Strict non-overlapping Pydantic schemas
# ---------------------------------------------------------------------------


class SocialLinkItem(BaseModel):
    platform: str = "other"
    label: str = Field(default="", max_length=60)
    url: str = Field(..., max_length=1000)


class PublicProfileStats(BaseModel):
    originalPcbCount: int = 0
    curatedPcbCount: int = 0
    fulfilledDealsCount: int = 0
    stashPartCount: int = 0


class PublicProfileOut(BaseModel):
    memberId: str
    username: str
    name: str
    department: str
    initials: str
    avatarUrl: str
    bio: str
    tags: list[str]
    socialLinks: list[SocialLinkItem]
    stats: PublicProfileStats
    friendshipStatus: Literal[
        "self",
        "none",
        "pending_sent",
        "pending_received",
        "accepted",
        "blocked_by_me",
        "blocked_by_them",
    ]
    canViewTradeProfile: bool
    updatedAt: str


class TradeProfileOut(BaseModel):
    memberId: str
    wechatOrIm: str
    tradePlatform: str
    tradeHandle: str
    tradeUrl: str
    shippingRegion: str
    tradeNotes: str
    visibilityMode: Literal["friends_only", "friends_or_deal"]
    updatedAt: str


class PublicProfileUpdate(BaseModel):
    name: str | None = Field(default=None, max_length=60)
    department: str | None = Field(default=None, max_length=60)
    bio: str = Field(default="", max_length=400)
    tags: list[str] = Field(default_factory=list, max_length=12)
    socialLinks: list[SocialLinkItem] = Field(default_factory=list, max_length=8)


class TradeProfileUpdate(BaseModel):
    wechatOrIm: str = Field(default="", max_length=160)
    tradePlatform: str = Field(default="第三方平台", max_length=60)
    tradeHandle: str = Field(default="", max_length=120)
    tradeUrl: str = Field(default="", max_length=1000)
    shippingRegion: str = Field(default="", max_length=80)
    tradeNotes: str = Field(default="", max_length=400)
    visibilityMode: Literal["friends_only", "friends_or_deal"] = "friends_or_deal"


class FriendRequestBody(BaseModel):
    targetMemberId: str = Field(..., min_length=1, max_length=80)
    note: str = Field(default="", max_length=200)


class FriendRespondBody(BaseModel):
    decision: Literal["accept", "reject"]


# ---------------------------------------------------------------------------
# Access control helpers (reusable by vault.py / pcb_market.py)
# ---------------------------------------------------------------------------


def get_friendship_status(conn, viewer_id: str | None, target_id: str) -> str:
    if not viewer_id:
        return "none"
    if viewer_id == target_id:
        return "self"
    low, high = _edge_pair(viewer_id, target_id)
    row = conn.execute(
        "SELECT requester_id, status, blocked_by_id FROM friendships WHERE user_low_id = ? AND user_high_id = ?",
        (low, high),
    ).fetchone()
    if not row:
        return "none"
    st = row["status"]
    if st == "accepted":
        return "accepted"
    if st == "pending":
        return "pending_sent" if row["requester_id"] == viewer_id else "pending_received"
    if st == "blocked":
        return "blocked_by_me" if row["blocked_by_id"] == viewer_id else "blocked_by_them"
    return "none"


def has_approved_deal(conn, member_a: str, member_b: str) -> bool:
    row = conn.execute(
        """
        SELECT 1 FROM material_requests
        WHERE status IN ('approved', 'fulfilled')
          AND (
            (vault_owner_id = ? AND requester_id = ?)
            OR (vault_owner_id = ? AND requester_id = ?)
          )
        LIMIT 1
        """,
        (member_a, member_b, member_b, member_a),
    ).fetchone()
    return row is not None


def can_view_trade_profile(conn, viewer_id: str | None, target_id: str) -> bool:
    if not viewer_id:
        return False
    if viewer_id == target_id:
        return True
    rel = get_friendship_status(conn, viewer_id, target_id)
    if rel in ("blocked_by_me", "blocked_by_them"):
        return False
    if rel == "accepted":
        return True
    row = conn.execute(
        "SELECT visibility_mode FROM member_trade_profiles WHERE member_id = ?",
        (target_id,),
    ).fetchone()
    mode = (row["visibility_mode"] if row else "friends_or_deal") or "friends_or_deal"
    if mode == "friends_or_deal" and has_approved_deal(conn, viewer_id, target_id):
        return True
    return False


def build_public_profile(conn, target_id: str, viewer_id: str | None = None) -> PublicProfileOut:
    row = conn.execute(
        """
        SELECT m.id, m.username, m.name, m.department, m.initials, m.avatar_url,
               p.bio, p.tags_json, p.social_links_json, p.avatar_image_id, p.updated_at
        FROM members m
        LEFT JOIN member_public_profiles p ON p.member_id = m.id
        WHERE m.id = ?
        """,
        (target_id,),
    ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="用户不存在")

    orig_cnt = conn.execute(
        "SELECT COUNT(*) FROM pcb_listings WHERE author_id = ? AND source_type = 'original' AND status = 'published'",
        (target_id,),
    ).fetchone()[0]
    cur_cnt = conn.execute(
        "SELECT COUNT(*) FROM pcb_listings WHERE author_id = ? AND source_type = 'curated' AND status = 'published'",
        (target_id,),
    ).fetchone()[0]
    deal_cnt = conn.execute(
        """
        SELECT COUNT(*) FROM material_requests
        WHERE (vault_owner_id = ? OR requester_id = ?) AND status IN ('approved', 'fulfilled')
        """,
        (target_id, target_id),
    ).fetchone()[0]
    stash_cnt = conn.execute(
        "SELECT COUNT(*) FROM bom_items WHERE owner_id = ?",
        (target_id,),
    ).fetchone()[0]

    avatar_img_id = (row["avatar_image_id"] or "").strip() if row["avatar_image_id"] else ""
    avatar_url = f"/studio/api/media/{avatar_img_id}" if avatar_img_id else (row["avatar_url"] or "")

    try:
        tags = [str(x).strip() for x in json.loads(row["tags_json"] or "[]") if str(x).strip()]
    except Exception:
        tags = []

    raw_links = []
    try:
        raw_links = json.loads(row["social_links_json"] or "[]")
    except Exception:
        raw_links = []
    social_links: list[SocialLinkItem] = []
    for item in raw_links:
        if isinstance(item, dict) and item.get("url"):
            social_links.append(
                SocialLinkItem(
                    platform=str(item.get("platform") or "other"),
                    label=str(item.get("label") or ""),
                    url=str(item.get("url") or ""),
                )
            )

    rel = get_friendship_status(conn, viewer_id, target_id)
    can_trade = can_view_trade_profile(conn, viewer_id, target_id)

    return PublicProfileOut(
        memberId=row["id"],
        username=row["username"] or row["name"],
        name=row["name"],
        department=row["department"] or "",
        initials=row["initials"] or (row["name"][:1].upper() if row["name"] else "U"),
        avatarUrl=avatar_url,
        bio=row["bio"] or "",
        tags=tags,
        socialLinks=social_links,
        stats=PublicProfileStats(
            originalPcbCount=int(orig_cnt or 0),
            curatedPcbCount=int(cur_cnt or 0),
            fulfilledDealsCount=int(deal_cnt or 0),
            stashPartCount=int(stash_cnt or 0),
        ),
        friendshipStatus=rel,  # type: ignore[arg-type]
        canViewTradeProfile=can_trade,
        updatedAt=row["updated_at"] or "",
    )


def _fetch_trade_profile(conn, target_id: str) -> TradeProfileOut:
    _ensure_profile_rows(conn, target_id)
    row = conn.execute(
        """
        SELECT member_id, wechat_or_im, trade_platform, trade_handle, trade_url,
               shipping_region, trade_notes, visibility_mode, updated_at
        FROM member_trade_profiles
        WHERE member_id = ?
        """,
        (target_id,),
    ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="用户交易资料不存在")
    vis = row["visibility_mode"] if row["visibility_mode"] in ("friends_only", "friends_or_deal") else "friends_or_deal"
    return TradeProfileOut(
        memberId=row["member_id"],
        wechatOrIm=row["wechat_or_im"] or "",
        tradePlatform=row["trade_platform"] or "第三方平台",
        tradeHandle=row["trade_handle"] or "",
        tradeUrl=row["trade_url"] or "",
        shippingRegion=row["shipping_region"] or "",
        tradeNotes=row["trade_notes"] or "",
        visibilityMode=vis,  # type: ignore[arg-type]
        updatedAt=row["updated_at"] or "",
    )


# ---------------------------------------------------------------------------
# Endpoints: Own Two-Layer Profile & Safe Avatar Upload
# ---------------------------------------------------------------------------


@router.get("/me")
def get_my_two_layer_profile(member: dict = Depends(_require_member)) -> dict:
    with get_conn() as conn:
        _ensure_profile_rows(conn, member["id"])
        conn.commit()
        pub = build_public_profile(conn, member["id"], viewer_id=member["id"])
        trd = _fetch_trade_profile(conn, member["id"])
    return {
        "publicProfile": pub.model_dump(),
        "tradeProfile": trd.model_dump(),
    }


@router.put("/public-profile", response_model=PublicProfileOut)
def update_public_profile(
    payload: PublicProfileUpdate,
    member: dict = Depends(_require_member),
) -> PublicProfileOut:
    clean_tags: list[str] = []
    seen_tags: set[str] = set()
    for t in payload.tags:
        s = t.strip()
        if s and s.lower() not in seen_tags and len(s) <= 24:
            seen_tags.add(s.lower())
            clean_tags.append(s)

    clean_links: list[dict] = []
    for item in payload.socialLinks:
        if not item.url.strip():
            continue
        norm_url, detected_platform = validate_external_url(item.url)
        label = item.label.strip() or detected_platform
        clean_links.append(
            {
                "platform": detected_platform,
                "label": label[:60],
                "url": norm_url,
            }
        )

    now = _now_iso()
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        _ensure_profile_rows(conn, member["id"])
        if payload.name is not None and payload.name.strip():
            new_name = payload.name.strip()
            conn.execute(
                "UPDATE members SET name = ?, initials = ? WHERE id = ?",
                (new_name, new_name[:1].upper(), member["id"]),
            )
        if payload.department is not None:
            conn.execute(
                "UPDATE members SET department = ? WHERE id = ?",
                (payload.department.strip(), member["id"]),
            )
        conn.execute(
            """
            UPDATE member_public_profiles
            SET bio = ?, tags_json = ?, social_links_json = ?, updated_at = ?
            WHERE member_id = ?
            """,
            (
                payload.bio.strip(),
                json.dumps(clean_tags, ensure_ascii=False),
                json.dumps(clean_links, ensure_ascii=False),
                now,
                member["id"],
            ),
        )
        conn.commit()
        return build_public_profile(conn, member["id"], viewer_id=member["id"])


@router.put("/trade-profile", response_model=TradeProfileOut)
def update_trade_profile(
    payload: TradeProfileUpdate,
    member: dict = Depends(_require_member),
) -> TradeProfileOut:
    trade_url = ""
    if payload.tradeUrl.strip():
        trade_url, _ = validate_external_url(payload.tradeUrl)

    platform = payload.tradePlatform.strip() or "第三方平台"
    if platform in ("闲鱼", "咸鱼"):
        platform = "第三方平台"

    now = _now_iso()
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        _ensure_profile_rows(conn, member["id"])
        conn.execute(
            """
            UPDATE member_trade_profiles
            SET wechat_or_im = ?, trade_platform = ?, trade_handle = ?, trade_url = ?,
                shipping_region = ?, trade_notes = ?, visibility_mode = ?, updated_at = ?
            WHERE member_id = ?
            """,
            (
                payload.wechatOrIm.strip(),
                platform,
                payload.tradeHandle.strip(),
                trade_url,
                payload.shippingRegion.strip(),
                payload.tradeNotes.strip(),
                payload.visibilityMode,
                now,
                member["id"],
            ),
        )
        # Keep legacy member columns synchronized for backward compatibility with vault.py
        conn.execute(
            """
            UPDATE members
            SET contact_info = ?, trade_platform = ?, trade_handle = ?, trade_url = ?, trade_note = ?
            WHERE id = ?
            """,
            (
                payload.wechatOrIm.strip(),
                platform,
                payload.tradeHandle.strip(),
                trade_url,
                payload.tradeNotes.strip(),
                member["id"],
            ),
        )
        conn.commit()
        return _fetch_trade_profile(conn, member["id"])


@router.post("/avatar")
async def upload_safe_avatar(
    file: UploadFile = File(...),
    member: dict = Depends(_require_member),
) -> dict:
    raw = await read_limited_upload(file)
    image_id = sanitize_and_save_image(raw, max_edge=512)
    avatar_url = f"/studio/api/media/{image_id}"
    now = _now_iso()
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        _ensure_profile_rows(conn, member["id"])
        conn.execute(
            "UPDATE member_public_profiles SET avatar_image_id = ?, updated_at = ? WHERE member_id = ?",
            (image_id, now, member["id"]),
        )
        conn.execute(
            "UPDATE members SET avatar_url = ? WHERE id = ?",
            (avatar_url, member["id"]),
        )
        conn.commit()
    return {"imageId": image_id, "avatarUrl": avatar_url}


# ---------------------------------------------------------------------------
# Endpoints: Directory, Public Card, & Strictly Gated Trade Profile
# ---------------------------------------------------------------------------


@router.get("/users", response_model=list[PublicProfileOut])
def list_public_users(
    q: str = Query(default="", max_length=80),
    viewer: dict | None = Depends(_optional_member),
) -> list[PublicProfileOut]:
    viewer_id = viewer["id"] if viewer else None
    term = q.strip()
    with get_conn() as conn:
        if term:
            like = f"%{term}%"
            rows = conn.execute(
                """
                SELECT m.id FROM members m
                LEFT JOIN member_public_profiles p ON p.member_id = m.id
                WHERE (m.account_status IS NULL OR m.account_status = 'active')
                  AND (m.name LIKE ? OR m.username LIKE ? OR m.department LIKE ? OR COALESCE(p.bio, '') LIKE ? OR COALESCE(p.tags_json, '') LIKE ?)
                ORDER BY m.name ASC
                LIMIT 50
                """,
                (like, like, like, like, like),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT id FROM members
                WHERE (account_status IS NULL OR account_status = 'active')
                ORDER BY name ASC
                LIMIT 50
                """
            ).fetchall()
        return [build_public_profile(conn, r["id"], viewer_id=viewer_id) for r in rows]


@router.get("/users/{member_id}/public", response_model=PublicProfileOut)
def get_user_public_profile(
    member_id: str,
    viewer: dict | None = Depends(_optional_member),
) -> PublicProfileOut:
    viewer_id = viewer["id"] if viewer else None
    with get_conn() as conn:
        return build_public_profile(conn, member_id, viewer_id=viewer_id)


@router.get("/users/{member_id}/trade", response_model=TradeProfileOut)
def get_user_trade_profile(
    member_id: str,
    member: dict = Depends(_require_member),
) -> TradeProfileOut:
    """
    Strictly gated private trade profile endpoint.
    NEVER queries member_trade_profiles if authorization fails.
    """
    with get_conn() as conn:
        exists = conn.execute("SELECT 1 FROM members WHERE id = ?", (member_id,)).fetchone()
        if not exists:
            raise HTTPException(status_code=404, detail="用户不存在")
        if not can_view_trade_profile(conn, member["id"], member_id):
            raise HTTPException(
                status_code=403,
                detail="未获得好友关系或成单授权，无权查看对方交易信息栏",
            )
        return _fetch_trade_profile(conn, member_id)


# ---------------------------------------------------------------------------
# Endpoints: Bilateral Friendships State Machine
# ---------------------------------------------------------------------------


@router.get("/friends")
def list_my_friendships(member: dict = Depends(_require_member)) -> dict:
    uid = member["id"]
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT * FROM friendships
            WHERE (user_low_id = ? OR user_high_id = ?)
              AND status IN ('accepted', 'pending', 'blocked')
            ORDER BY updated_at DESC
            """,
            (uid, uid),
        ).fetchall()

        friends: list[dict] = []
        incoming: list[dict] = []
        outgoing: list[dict] = []
        blocked: list[dict] = []

        for r in rows:
            other_id = r["user_high_id"] if r["user_low_id"] == uid else r["user_low_id"]
            try:
                profile = build_public_profile(conn, other_id, viewer_id=uid).model_dump()
            except HTTPException:
                continue

            entry = {
                "id": r["id"],
                "memberId": other_id,
                "status": r["status"],
                "note": r["note"],
                "updatedAt": r["updated_at"],
                "profile": profile,
            }
            if r["status"] == "accepted":
                friends.append(entry)
            elif r["status"] == "pending":
                if r["requester_id"] == uid:
                    outgoing.append(entry)
                else:
                    incoming.append(entry)
            elif r["status"] == "blocked" and r["blocked_by_id"] == uid:
                blocked.append(entry)

    return {
        "friends": friends,
        "incoming": incoming,
        "outgoing": outgoing,
        "blocked": blocked,
    }


@router.post("/friends/request")
def send_friend_request(
    payload: FriendRequestBody,
    request: Request,
    member: dict = Depends(_require_member),
) -> dict:
    enforce_rate_limit(request, "friend_request")
    uid = member["id"]
    target_id = payload.targetMemberId.strip()
    if uid == target_id:
        raise HTTPException(status_code=400, detail="不能添加自己为好友")

    low, high = _edge_pair(uid, target_id)
    now_dt = datetime.now()
    now_str = now_dt.strftime("%Y-%m-%d %H:%M:%S")

    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        target = conn.execute("SELECT id FROM members WHERE id = ?", (target_id,)).fetchone()
        if not target:
            raise HTTPException(status_code=404, detail="目标用户不存在")

        existing = conn.execute(
            "SELECT * FROM friendships WHERE user_low_id = ? AND user_high_id = ?",
            (low, high),
        ).fetchone()

        if existing:
            st = existing["status"]
            if st == "accepted":
                raise HTTPException(status_code=409, detail="你们已经是好友了")
            if st == "blocked":
                raise HTTPException(status_code=403, detail="无法向该用户发起好友申请")
            if st == "pending":
                if existing["requester_id"] == uid:
                    raise HTTPException(status_code=409, detail="已发送过好友申请，等待对方确认")
                # Mutual request -> immediately accept!
                conn.execute(
                    """
                    UPDATE friendships
                    SET status = 'accepted', updated_at = ?
                    WHERE id = ?
                    """,
                    (now_str, existing["id"]),
                )
                conn.commit()
                return {"ok": True, "status": "accepted", "friendshipId": existing["id"]}
            if st == "removed":
                cooldown = (existing["cooldown_until"] or "").strip()
                if cooldown:
                    try:
                        cd_dt = datetime.strptime(cooldown, "%Y-%m-%d %H:%M:%S")
                        if now_dt < cd_dt:
                            raise HTTPException(
                                status_code=429,
                                detail=f"解除好友后 24 小时冷却期内不可重复申请（冷却截止 {cooldown}）",
                            )
                    except ValueError:
                        pass
                conn.execute(
                    """
                    UPDATE friendships
                    SET requester_id = ?, status = 'pending', blocked_by_id = '',
                        unfriended_by_id = '', cooldown_until = '', note = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (uid, payload.note.strip(), now_str, existing["id"]),
                )
                conn.commit()
                return {"ok": True, "status": "pending", "friendshipId": existing["id"]}

        fid = f"fr-{uuid.uuid4().hex[:12]}"
        conn.execute(
            """
            INSERT INTO friendships (
                id, user_low_id, user_high_id, requester_id, status,
                blocked_by_id, unfriended_by_id, cooldown_until, note, created_at, updated_at
            ) VALUES (?, ?, ?, ?, 'pending', '', '', '', ?, ?, ?)
            """,
            (fid, low, high, uid, payload.note.strip(), now_str, now_str),
        )
        conn.commit()
    return {"ok": True, "status": "pending", "friendshipId": fid}


@router.post("/friends/{member_id}/respond")
def respond_friend_request(
    member_id: str,
    payload: FriendRespondBody,
    member: dict = Depends(_require_member),
) -> dict:
    uid = member["id"]
    low, high = _edge_pair(uid, member_id)
    now_str = _now_iso()

    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            "SELECT * FROM friendships WHERE user_low_id = ? AND user_high_id = ?",
            (low, high),
        ).fetchone()
        if not row or row["status"] != "pending":
            raise HTTPException(status_code=404, detail="没有待处理的好友申请")
        if row["requester_id"] == uid:
            raise HTTPException(status_code=400, detail="不能审批自己发出的申请")

        if payload.decision == "accept":
            conn.execute(
                "UPDATE friendships SET status = 'accepted', updated_at = ? WHERE id = ?",
                (now_str, row["id"]),
            )
            conn.commit()
            return {"ok": True, "status": "accepted"}
        else:
            cooldown_until = (datetime.now() + timedelta(hours=UNFRIEND_COOLDOWN_HOURS)).strftime(
                "%Y-%m-%d %H:%M:%S"
            )
            conn.execute(
                """
                UPDATE friendships
                SET status = 'removed', unfriended_by_id = ?, cooldown_until = ?, updated_at = ?
                WHERE id = ?
                """,
                (uid, cooldown_until, now_str, row["id"]),
            )
            conn.commit()
            return {"ok": True, "status": "removed"}


@router.delete("/friends/{member_id}")
def remove_or_block_friend(
    member_id: str,
    block: bool = Query(default=False),
    member: dict = Depends(_require_member),
) -> dict:
    """
    Unilateral instant friend removal (or removal + block).
    Immediately revokes access to /trade on the very next request in a single write tx.
    """
    uid = member["id"]
    if uid == member_id:
        raise HTTPException(status_code=400, detail="无效操作")

    low, high = _edge_pair(uid, member_id)
    now_dt = datetime.now()
    now_str = now_dt.strftime("%Y-%m-%d %H:%M:%S")
    cooldown_until = (now_dt + timedelta(hours=UNFRIEND_COOLDOWN_HOURS)).strftime(
        "%Y-%m-%d %H:%M:%S"
    )

    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            "SELECT * FROM friendships WHERE user_low_id = ? AND user_high_id = ?",
            (low, high),
        ).fetchone()

        if block:
            if row:
                conn.execute(
                    """
                    UPDATE friendships
                    SET status = 'blocked', blocked_by_id = ?, unfriended_by_id = ?,
                        cooldown_until = '', updated_at = ?
                    WHERE id = ?
                    """,
                    (uid, uid, now_str, row["id"]),
                )
            else:
                conn.execute(
                    """
                    INSERT INTO friendships (
                        id, user_low_id, user_high_id, requester_id, status,
                        blocked_by_id, unfriended_by_id, cooldown_until, note, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, 'blocked', ?, ?, '', '', ?, ?)
                    """,
                    (f"fr-{uuid.uuid4().hex[:12]}", low, high, uid, uid, uid, now_str, now_str),
                )
            conn.commit()
            return {"ok": True, "status": "blocked"}

        if not row or row["status"] not in ("accepted", "pending"):
            raise HTTPException(status_code=404, detail="当前并非好友关系")

        # Withdrawing own outgoing pending request: clean delete without 24h cooldown
        if row["status"] == "pending" and row["requester_id"] == uid:
            conn.execute("DELETE FROM friendships WHERE id = ?", (row["id"],))
            conn.commit()
            return {"ok": True, "status": "none", "cancelled": True}

        conn.execute(
            """
            UPDATE friendships
            SET status = 'removed', blocked_by_id = '', unfriended_by_id = ?,
                cooldown_until = ?, updated_at = ?
            WHERE id = ?
            """,
            (uid, cooldown_until, now_str, row["id"]),
        )
        conn.commit()
    return {"ok": True, "status": "removed", "cooldownUntil": cooldown_until}


@router.post("/friends/{member_id}/unblock")
def unblock_user(
    member_id: str,
    member: dict = Depends(_require_member),
) -> dict:
    uid = member["id"]
    low, high = _edge_pair(uid, member_id)
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            "SELECT * FROM friendships WHERE user_low_id = ? AND user_high_id = ?",
            (low, high),
        ).fetchone()
        if not row or row["status"] != "blocked" or row["blocked_by_id"] != uid:
            raise HTTPException(status_code=404, detail="未拉黑该用户")
        conn.execute("DELETE FROM friendships WHERE id = ?", (row["id"],))
        conn.commit()
    return {"ok": True, "status": "none"}
