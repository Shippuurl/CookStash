import asyncio
import csv
import hashlib
import io
import os
import logging
from pathlib import Path
from contextlib import asynccontextmanager, suppress
import httpx
import json
import re
import secrets
import time
from datetime import datetime, timedelta
from typing import Literal
from weakref import WeakValueDictionary
from uuid import UUID
import openpyxl
import xlrd
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, StrictInt
import uuid

from app.db import get_conn, hash_password, init_db, resolve_member_row_by_token, verify_password
from app.planning import group_requirements, load_selection, stock_plan
from app.jlc_sync import JLC_HEADERS, discover_gateway, fetch_jlc_part_quote
from app import catalog
from app.security import (
    ImageBodySizeLimitMiddleware,
    get_deployment_profile,
    get_registration_mode,
)
from app.vault import router as vault_router
from app.market import router as market_router
from app.social import get_friendship_status, router as social_router
from app.pcb_market import router as pcb_market_router
from app.anti_abuse import (
    check_honeypot,
    check_registration_email,
    enforce_rate_limit,
    get_anti_bot_mode,
    record_auth_failure,
    require_verified_token,
    router as anti_abuse_router,
)
from app.mcp_server import router as mcp_router

ORDER_IDS = tuple(
    x.strip()
    for x in os.environ.get("STUDIO_AUTHORITATIVE_ORDERS", "").split(",")
    if x.strip()
)


@asynccontextmanager
async def lifespan(app):
    init_db()
    order_dir = os.environ.get("STUDIO_ORDER_DIR")
    if order_dir and ORDER_IDS:
        load_authoritative_orders(Path(order_dir))
    app.state.quote_lock = asyncio.Lock()
    app.state.part_locks = WeakValueDictionary()
    app.state.gateway = {"port": None, "windowId": None, "syncing": False, "lastSync": None, "orderNos": list(ORDER_IDS) if order_dir else []}
    monitor = asyncio.create_task(watch_gateway()) if os.environ.get("STUDIO_GATEWAY_MONITOR") == "1" else None
    try:
        yield
    finally:
        if monitor:
            monitor.cancel()
            with suppress(asyncio.CancelledError):
                await monitor


app = FastAPI(title="Hardware Studio BOM Backend", version="0.4.0", lifespan=lifespan)

_logger = logging.getLogger("cookstash")


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception):
    _logger.exception("Unhandled error on %s %s", request.method, request.url.path)
    return JSONResponse(status_code=500, content={"detail": "服务器内部处理异常，请稍后重试"})


app.add_middleware(
    ImageBodySizeLimitMiddleware,
    protected_paths=("/studio/api/social/avatar", "/studio/api/pcb-market/cover-image"),
)

_cors_raw = os.environ.get("STUDIO_CORS_ORIGINS", "*").strip()
_cors_origins = ["*"] if _cors_raw == "*" else [x.strip() for x in _cors_raw.split(",") if x.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.include_router(vault_router)
app.include_router(market_router)
app.include_router(social_router)
app.include_router(pcb_market_router)
app.include_router(anti_abuse_router)
app.include_router(mcp_router)


def row_to_member(r, *, include_private: bool = True) -> dict:
    keys = r.keys()
    return {
        "id": r["id"],
        "username": r["username"] or r["name"],
        "name": r["name"],
        "role": r["role"],
        "initials": r["initials"],
        "department": r["department"],
        "isAdmin": bool(r["is_admin"]),
        "accountStatus": (r["account_status"] if "account_status" in keys else "active") or "active",
        "avatarUrl": r["avatar_url"] if "avatar_url" in keys else "",
        "contactInfo": (r["contact_info"] if "contact_info" in keys else "") if include_private else "",
        "tradePlatform": ((r["trade_platform"] if "trade_platform" in keys else "") or "第三方平台") if include_private else "",
        "tradeHandle": (r["trade_handle"] if "trade_handle" in keys else "") if include_private else "",
        "tradeUrl": (r["trade_url"] if "trade_url" in keys else "") if include_private else "",
        "tradeNote": (r["trade_note"] if "trade_note" in keys else "") if include_private else "",
    }


def require_member(authorization: str | None = Header(default=None)) -> dict:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="请先登录")
    token = authorization.removeprefix("Bearer ").strip()
    if not token:
        raise HTTPException(status_code=401, detail="无效登录凭证")
    with get_conn() as conn:
        row = resolve_member_row_by_token(conn, token)
    if not row:
        raise HTTPException(status_code=401, detail="登录已过期，请重新登录")
    return row_to_member(row)


USD_TO_CNY = 7.25


def to_cny(price: float, currency: str) -> float:
    if price <= 0:
        return 0.0
    return price * USD_TO_CNY if (currency or "").upper() == "USD" else price


def record_price_snapshot(
    conn,
    lcsc_code: str,
    mpn: str,
    unit_price: float,
    currency: str,
    jlc_stock: int,
    source: str,
    recorded_at: str,
) -> None:
    if source not in ("lcsc_sync", "jlc_sync") and unit_price <= 0 and jlc_stock <= 0:
        return
    code = lcsc_code.strip().upper()
    last = conn.execute(
        """
        SELECT unit_price, currency, jlc_stock FROM price_history
        WHERE UPPER(lcsc_code) = ? AND source = ?
        ORDER BY recorded_at DESC, rowid DESC LIMIT 1
        """,
        (code, source),
    ).fetchone()
    if (
        last
        and abs(float(last["unit_price"]) - float(unit_price)) < 1e-6
        and last["currency"] == currency
        and int(last["jlc_stock"]) == int(jlc_stock)
    ):
        return
    conn.execute(
        """
        INSERT INTO price_history (
            id, lcsc_code, mpn, unit_price, currency, jlc_stock, source, recorded_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            f"ph-{int(time.time() * 1000)}-{secrets.token_hex(3)}",
            code,
            mpn,
            float(unit_price),
            currency,
            int(jlc_stock),
            source,
            recorded_at,
        ),
    )


def cached_jlc_point(conn, code: str) -> dict | None:
    # Receiving a lot may replace its unit price with the CNY receipt price.
    row = conn.execute(
        """
        SELECT mpn, unit_price, currency, price_tiers_json, jlc_stock, jlc_updated_at, quote_source
        FROM bom_items WHERE UPPER(lcsc_code) = ? AND sync_status IN ('synced', 'stale')
        ORDER BY jlc_updated_at DESC, (price_tiers_json != '[]') DESC, (currency = 'USD') DESC, id
        LIMIT 1
        """, (code,),
    ).fetchone()
    if not row:
        return None
    tiers = json.loads(row["price_tiers_json"] or "[]")
    price = row["unit_price"] if row["currency"] == "USD" else 0
    if tiers:
        price = tiers[0]["price"]
    return {
        "id": f"jlc-cache-{code}", "lcsc_code": code, "mpn": row["mpn"],
        "unit_price": price, "currency": "USD", "jlc_stock": row["jlc_stock"],
        "recorded_at": row["jlc_updated_at"], "source": "lcsc_cache" if row["quote_source"] == "lcsc_sync" else "jlc_cache",
    }


def row_to_bom_item(r) -> dict:
    code = r["lcsc_code"]
    images = catalog.saved_images(code)[0] if re.fullmatch(r"C[0-9]{1,16}", code) else []
    reserved = int(r["reserved_qty"]) if "reserved_qty" in r.keys() and r["reserved_qty"] is not None else 0
    qty = int(r["quantity"] or 0)
    return {
        "imageUrl": f"/studio/api/catalog-images/{code}/0" if images else None,
        "id": r["id"],
        "ownerId": r["owner_id"],
        "ownerName": r["owner_name"],
        "lcscCode": r["lcsc_code"],
        "mpn": r["mpn"],
        "name": r["name"],
        "category": r["category"],
        "footprintName": r["footprint_name"],
        "quantity": qty,
        "reservedQty": reserved,
        "availableQty": max(0, qty - reserved),
        "safeMin": r["safe_min"],
        "location": r["location"],
        "updatedAt": r["updated_at"],
        "jlc": {
            "lcscCode": r["lcsc_code"],
            "jlcStock": r["jlc_stock"],
            "unitPrice": r["unit_price"],
            "currency": r["currency"],
            "priceTiers": json.loads(r["price_tiers_json"] or "[]"),
            "moq": r["moq"],
            "minIncrement": r["min_increment"],
            "updatedAt": r["jlc_updated_at"],
            "syncStatus": r["sync_status"],
        },
    }


def row_to_footprint(r) -> dict:
    return {
        "id": r["id"],
        "name": r["name"],
        "category": r["category"],
        "pinCount": r["pin_count"],
        "dimensions": r["dimensions"],
        "pitch": r["pitch"],
        "edaLibrary": r["eda_library"],
        "has3dModel": bool(r["has_3d_model"]),
        "linkedPartsCount": r["linked_parts_count"],
        "updatedAt": r["updated_at"],
    }


def row_to_board(r, builds: list[dict] | None = None, built_count: int = 0) -> dict:
    return {
        "id": r["id"],
        "name": r["name"],
        "revision": r["revision"],
        "productModel": r["product_model"] if "product_model" in r.keys() else "未归类型号",
        "mcu": r["mcu"],
        "layers": r["layers"],
        "dimensions": r["dimensions"],
        "ownerId": r["owner_id"],
        "ownerName": r["owner_name"],
        "bomVersion": r["bom_version"],
        "bomVersionId": r["latest_bom_id"],
        "totalLines": r["total_lines"],
        "totalCostPerBoard": r["total_cost_per_board"],
        "status": r["status"],
        "updatedAt": r["updated_at"],
        "notes": r["notes"],
        "bomPreview": json.loads(r["bom_preview_json"] or "[]"),
        "materialLines": group_requirements([(r, 1)]),
        "builtCount": built_count,
        "recentBuilds": builds or [],
    }


def fetch_board_with_builds(conn, board_id: str) -> dict | None:
    r = conn.execute(
        """SELECT b.*, (SELECT MAX(v.id) FROM board_bom_versions v WHERE v.board_id = b.id)
           AS latest_bom_id FROM boards b WHERE b.id = ?""", (board_id,)
    ).fetchone()
    if not r:
        return None
    total_row = conn.execute(
        "SELECT COALESCE(SUM(qty), 0) AS total FROM board_builds WHERE board_id = ?",
        (board_id,),
    ).fetchone()
    build_rows = conn.execute(
        """SELECT b.*, v.label AS bom_label FROM board_builds b LEFT JOIN board_bom_versions v
           ON v.id = b.bom_version_id WHERE b.board_id = ? ORDER BY b.created_at DESC, b.rowid DESC LIMIT 10""",
        (board_id,),
    ).fetchall()
    builds = [
        {
            "id": b["id"],
            "boardId": b["board_id"],
            "boardName": b["board_name"],
            "qty": b["qty"],
            "operatorName": b["operator_name"],
            "note": b["note"],
            "bomVersionId": b["bom_version_id"],
            "bomVersion": b["bom_label"],
            "deductedSummary": b["deducted_summary"],
            "createdAt": b["created_at"],
        }
        for b in build_rows
    ]
    return row_to_board(r, builds=builds, built_count=int(total_row["total"] or 0))


@app.get("/studio/api/health")
def health() -> dict:
    with get_conn() as conn:
        bom_count = conn.execute("SELECT COUNT(*) FROM bom_items").fetchone()[0]
        fp_count = conn.execute("SELECT COUNT(*) FROM footprints").fetchone()[0]
        board_count = conn.execute("SELECT COUNT(*) FROM boards").fetchone()[0]
        member_count = conn.execute("SELECT COUNT(*) FROM members").fetchone()[0]
        pcb_count = conn.execute("SELECT COUNT(*) FROM pcb_listings WHERE status = 'published'").fetchone()[0]
    reg_mode = get_registration_mode()
    profile = get_deployment_profile()
    return {
        "ok": True,
        "service": "studio-bom-backend",
        "memberCount": member_count,
        "bomCount": bom_count,
        "footprintCount": fp_count,
        "boardCount": board_count,
        "pcbListingCount": pcb_count,
        "needsSetup": member_count == 0,
        "deploymentProfile": profile,
        "registrationMode": reg_mode,
        "antiBotMode": get_anti_bot_mode(),
        "allowRegister": reg_mode != "closed",
        "inviteRequired": reg_mode == "invite_only",
    }


class RegisterRequest(BaseModel):
    username: str
    password: str
    email: str = ""
    name: str = ""
    department: str = "个人硬件库"
    inviteCode: str = ""
    verifyToken: str = ""
    hpWebsite: str = ""
    hpCompany: str = ""


@app.post("/studio/api/auth/register")
def register(payload: RegisterRequest, request: Request) -> dict:
    ip = enforce_rate_limit(request, "register")
    check_honeypot(ip, "register", payload.hpWebsite, payload.hpCompany)
    clean_email = check_registration_email(payload.email)
    require_verified_token(request, "register", payload.verifyToken)

    uname = payload.username.strip()
    if len(uname) < 2 or len(payload.password) < 4:
        raise HTTPException(status_code=400, detail="用户名至少 2 个字符，密码至少 4 位")
    display_name = payload.name.strip() or uname
    dept = payload.department.strip() or "个人硬件库"
    reg_mode = get_registration_mode()
    expected_invite = os.environ.get("STUDIO_REGISTER_INVITE_CODE", "").strip()

    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        member_count = conn.execute("SELECT COUNT(*) FROM members").fetchone()[0]
        is_first = member_count == 0
        account_status = "active"
        consumed_invite_code = ""
        now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        if not is_first:
            if reg_mode == "closed":
                raise HTTPException(status_code=403, detail="当前服务器未开放注册")
            if reg_mode == "invite_only":
                submitted_code = payload.inviteCode.strip().upper()
                if not submitted_code:
                    raise HTTPException(status_code=403, detail="请输入管理员生成的一次性注册邀请码")
                inv_row = conn.execute(
                    "SELECT * FROM register_invites WHERE UPPER(code) = ?",
                    (submitted_code,),
                ).fetchone()
                if inv_row:
                    if int(inv_row["revoked"] or 0) == 1:
                        raise HTTPException(status_code=403, detail="该邀请码已注销")
                    max_u = int(inv_row["max_uses"]) if inv_row["max_uses"] is not None else 1
                    used_u = int(inv_row["used_count"] or 0)
                    if max_u > 0 and used_u >= max_u:
                        raise HTTPException(status_code=403, detail="该邀请码已达使用次数上限")
                    exp_s = (inv_row["expires_at"] or "").strip()
                    if exp_s and now > exp_s:
                        raise HTTPException(status_code=403, detail="该邀请码已过期")
                    consumed_invite_code = inv_row["code"]
                elif not (expected_invite and payload.inviteCode.strip() == expected_invite):
                    raise HTTPException(status_code=403, detail="邀请码无效或已失效")
            elif reg_mode == "approval_required":
                account_status = "pending_approval"
        if conn.execute("SELECT 1 FROM members WHERE username = ?", (uname,)).fetchone():
            raise HTTPException(status_code=409, detail="用户名已被注册")

        member_id = f"u-{uuid.uuid4().hex[:12]}"
        role = "管理员" if is_first else "成员"
        conn.execute(
            """
            INSERT INTO members (
                id, username, name, role, initials, department, password_hash, is_admin, account_status, email
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                member_id,
                uname,
                display_name,
                role,
                display_name[:1].upper(),
                dept,
                hash_password(payload.password),
                1 if is_first else 0,
                account_status,
                clean_email,
            ),
        )
        if consumed_invite_code:
            prev = conn.execute(
                "SELECT used_by_username FROM register_invites WHERE code = ?",
                (consumed_invite_code,),
            ).fetchone()
            prev_names = (prev["used_by_username"] if prev else "") or ""
            next_names = f"{prev_names}, {uname}" if prev_names else uname
            conn.execute(
                """
                UPDATE register_invites
                SET used_count = used_count + 1,
                    used_by_member_id = ?,
                    used_by_username = ?,
                    used_at = ?
                WHERE code = ?
                """,
                (member_id, next_names[:400], now, consumed_invite_code),
            )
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
        if account_status != "active":
            conn.commit()
            raise HTTPException(status_code=202, detail="注册申请已提交，需管理员审批激活后登录")

        token = secrets.token_urlsafe(32)
        conn.execute(
            "INSERT INTO sessions (token, member_id, created_at) VALUES (?, ?, ?)",
            (token, member_id, now),
        )
        row = conn.execute("SELECT * FROM members WHERE id = ?", (member_id,)).fetchone()
        conn.commit()
    return {"token": token, "member": row_to_member(row)}


class LoginRequest(BaseModel):
    username: str
    password: str
    verifyToken: str = ""
    hpWebsite: str = ""
    hpCompany: str = ""


@app.post("/studio/api/auth/login")
def login(payload: LoginRequest, request: Request) -> dict:
    ip = enforce_rate_limit(request, "login")
    check_honeypot(ip, "login", payload.hpWebsite, payload.hpCompany)
    require_verified_token(request, "login", payload.verifyToken)

    uname = payload.username.strip()
    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM members WHERE username = ? OR name = ?",
            (uname, uname),
        ).fetchone()
        if not row or not verify_password(payload.password, row["password_hash"]):
            record_auth_failure(ip, "login", "bad_credentials")
            raise HTTPException(status_code=401, detail="用户名或密码错误")
        acct_status = (row["account_status"] if "account_status" in row.keys() else "active") or "active"
        if acct_status != "active":
            raise HTTPException(status_code=403, detail="账号待管理员审批激活，请稍后再试")
        token = secrets.token_urlsafe(32)
        now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        conn.execute(
            "INSERT INTO sessions (token, member_id, created_at) VALUES (?, ?, ?)",
            (token, row["id"], now),
        )
        conn.commit()
    return {"token": token, "member": row_to_member(row)}


@app.get("/studio/api/auth/me")
def auth_me(member: dict = Depends(require_member)) -> dict:
    return member


@app.post("/studio/api/auth/logout")
def logout(authorization: str | None = Header(default=None)) -> dict:
    if authorization and authorization.startswith("Bearer "):
        token = authorization.removeprefix("Bearer ").strip()
        with get_conn() as conn:
            conn.execute("DELETE FROM sessions WHERE token = ?", (token,))
            conn.commit()
    return {"ok": True}


@app.get("/studio/api/members")
def list_members(member: dict = Depends(require_member)) -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM members ORDER BY is_admin DESC, id").fetchall()
    return [row_to_member(r, include_private=(r["id"] == member["id"])) for r in rows]


@app.post("/studio/api/members/{member_id}/approve")
def approve_pending_member(
    member_id: str,
    current: dict = Depends(require_member),
) -> dict:
    if not current["isAdmin"]:
        raise HTTPException(status_code=403, detail="仅管理员可审批账号")
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT id FROM members WHERE id = ?", (member_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="成员不存在")
        conn.execute("UPDATE members SET account_status = 'active' WHERE id = ?", (member_id,))
        conn.commit()
    return {"ok": True, "memberId": member_id, "accountStatus": "active"}


class CreateRegisterInviteIn(BaseModel):
    note: str = Field(default="", max_length=120)
    count: int = Field(default=1, ge=1, le=10)
    maxUses: int = Field(default=1, ge=0, le=1000)
    expiresDays: int = Field(default=7, ge=0, le=365)


def _format_register_invite(r) -> dict:
    used = int(r["used_count"] or 0)
    max_u = int(r["max_uses"]) if r["max_uses"] is not None else 1
    revoked = bool(r["revoked"])
    exp = r["expires_at"] or ""
    now_s = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    if revoked:
        status = "revoked"
    elif max_u > 0 and used >= max_u:
        status = "used"
    elif exp and now_s > exp:
        status = "expired"
    else:
        status = "active"
    return {
        "code": r["code"],
        "note": r["note"],
        "maxUses": max_u,
        "usedCount": used,
        "usedByUsername": r["used_by_username"],
        "revoked": revoked,
        "status": status,
        "expiresAt": exp,
        "createdAt": r["created_at"],
        "usedAt": r["used_at"],
    }


@app.get("/studio/api/admin/register-invites")
def list_register_invites(current: dict = Depends(require_member)) -> list[dict]:
    if not current["isAdmin"]:
        raise HTTPException(status_code=403, detail="仅管理员可管理注册邀请码")
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM register_invites ORDER BY created_at DESC LIMIT 100"
        ).fetchall()
    return [_format_register_invite(r) for r in rows]


@app.post("/studio/api/admin/register-invites")
def create_register_invites(
    payload: CreateRegisterInviteIn,
    current: dict = Depends(require_member),
) -> dict:
    if not current["isAdmin"]:
        raise HTTPException(status_code=403, detail="仅管理员可生成注册邀请码")
    now_dt = datetime.now()
    now_s = now_dt.strftime("%Y-%m-%d %H:%M:%S")
    exp_s = (
        (now_dt + timedelta(days=payload.expiresDays)).strftime("%Y-%m-%d %H:%M:%S")
        if payload.expiresDays > 0
        else ""
    )
    created: list[dict] = []
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        for _ in range(payload.count):
            raw = secrets.token_hex(4).upper()
            code = f"CS-{raw[:4]}-{raw[4:]}"
            conn.execute(
                """
                INSERT INTO register_invites (
                    code, created_by, note, max_uses, used_count,
                    used_by_member_id, used_by_username, revoked, expires_at, created_at, used_at
                ) VALUES (?, ?, ?, ?, 0, '', '', 0, ?, ?, '')
                """,
                (code, current["id"], payload.note.strip(), payload.maxUses, exp_s, now_s),
            )
            row = conn.execute("SELECT * FROM register_invites WHERE code = ?", (code,)).fetchone()
            created.append(_format_register_invite(row))
        conn.commit()
    return {"ok": True, "invites": created}


@app.post("/studio/api/admin/register-invites/{code}/revoke")
def revoke_register_invite(
    code: str,
    current: dict = Depends(require_member),
) -> dict:
    if not current["isAdmin"]:
        raise HTTPException(status_code=403, detail="仅管理员可注销邀请码")
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT code FROM register_invites WHERE UPPER(code) = ?", (code.strip().upper(),)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="邀请码不存在")
        conn.execute("UPDATE register_invites SET revoked = 1 WHERE code = ?", (row["code"],))
        conn.commit()
    return {"ok": True, "code": row["code"], "revoked": True}


@app.delete("/studio/api/admin/register-invites/{code}")
def delete_register_invite(
    code: str,
    current: dict = Depends(require_member),
) -> dict:
    if not current["isAdmin"]:
        raise HTTPException(status_code=403, detail="仅管理员可删除邀请码")
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT code FROM register_invites WHERE UPPER(code) = ?", (code.strip().upper(),)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="邀请码不存在")
        conn.execute("DELETE FROM register_invites WHERE code = ?", (row["code"],))
        conn.commit()
    return {"ok": True, "deletedCode": row["code"]}


class MemberCreate(BaseModel):
    username: str
    name: str
    password: str
    role: str = "成员"
    department: str = "硬件研发"
    isAdmin: bool = False


@app.post("/studio/api/members")
def create_member(
    payload: MemberCreate, current: dict = Depends(require_member)
) -> dict:
    if not current["isAdmin"]:
        raise HTTPException(status_code=403, detail="仅管理员可新增成员账号")
    uname = payload.username.strip()
    if not uname or not payload.password:
        raise HTTPException(status_code=400, detail="用户名和密码不能为空")
    member_id = f"u-{uname}-{int(time.time())}"
    initials = (payload.name.strip() or uname)[:1].upper()
    with get_conn() as conn:
        exists = conn.execute(
            "SELECT 1 FROM members WHERE username = ?", (uname,)
        ).fetchone()
        if exists:
            raise HTTPException(status_code=409, detail="用户名已存在")
        conn.execute(
            """
            INSERT INTO members (id, username, name, role, initials, department, password_hash, is_admin)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                member_id,
                uname,
                payload.name.strip() or uname,
                payload.role.strip() or "成员",
                initials,
                payload.department.strip() or "硬件研发",
                hash_password(payload.password),
                1 if payload.isAdmin else 0,
            ),
        )
        row = conn.execute("SELECT * FROM members WHERE id = ?", (member_id,)).fetchone()
        conn.commit()
    return row_to_member(row)


@app.get("/studio/api/bom")
def list_bom(
    owner_id: str | None = None, member: dict = Depends(require_member)
) -> list[dict]:
    with get_conn() as conn:
        if owner_id == "all":
            if member["isAdmin"]:
                rows = conn.execute(
                    "SELECT * FROM bom_items ORDER BY updated_at DESC, id"
                ).fetchall()
            else:
                uid = member["id"]
                allowed_ids: set[str] = {uid}
                for r in conn.execute(
                    """
                    SELECT CASE WHEN user_low_id = ? THEN user_high_id ELSE user_low_id END AS other_id
                    FROM friendships
                    WHERE (user_low_id = ? OR user_high_id = ?) AND status = 'accepted'
                    """,
                    (uid, uid, uid),
                ).fetchall():
                    allowed_ids.add(r["other_id"])
                for r in conn.execute(
                    "SELECT vault_owner_id FROM vault_memberships WHERE guest_id = ? AND status = 'approved'",
                    (uid,),
                ).fetchall():
                    allowed_ids.add(r["vault_owner_id"])
                placeholders = ",".join("?" for _ in allowed_ids)
                rows = conn.execute(
                    f"SELECT * FROM bom_items WHERE owner_id IN ({placeholders}) ORDER BY updated_at DESC, id",
                    tuple(allowed_ids),
                ).fetchall()
        else:
            target_owner = member["id"]
            if owner_id and owner_id != member["id"]:
                is_friend = get_friendship_status(conn, member["id"], owner_id) == "accepted"
                is_vault_guest = (
                    conn.execute(
                        "SELECT 1 FROM vault_memberships WHERE vault_owner_id = ? AND guest_id = ? AND status = 'approved'",
                        (owner_id, member["id"]),
                    ).fetchone()
                    is not None
                )
                if member["isAdmin"] or is_friend or is_vault_guest:
                    target_owner = owner_id
                else:
                    raise HTTPException(status_code=403, detail="无权访问该私人料库")
            rows = conn.execute(
                "SELECT * FROM bom_items WHERE owner_id = ? ORDER BY updated_at DESC, id",
                (target_owner,),
            ).fetchall()
    return [row_to_bom_item(r) for r in rows]


@app.get("/studio/api/batches")
def list_batches(member: dict = Depends(require_member)) -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM upload_batches WHERE owner_id = ? ORDER BY uploaded_at DESC",
            (member["id"],),
        ).fetchall()
    return [
        {
            "id": r["id"],
            "ownerId": r["owner_id"],
            "ownerName": r["owner_name"],
            "fileName": r["file_name"],
            "boardName": r["board_name"],
            "itemCount": r["item_count"],
            "matchedCount": r["matched_count"],
            "uploadedAt": r["uploaded_at"],
            "status": r["status"],
        }
        for r in rows
    ]


class BomItemCreate(BaseModel):
    lcscCode: str
    mpn: str
    name: str
    category: str = "手动录入"
    footprintName: str = "-"
    quantity: int = 0
    safeMin: int = 5
    location: str = "个人料盒"


@app.post("/studio/api/bom/item")
def create_bom_item(
    payload: BomItemCreate, member: dict = Depends(require_member)
) -> dict:
    now = datetime.now().strftime("%Y-%m-%d %H:%M")
    item_id = f"bom-{int(time.time() * 1000)}"
    code = payload.lcscCode.strip().upper() or "C00000"
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO bom_items (
                id, owner_id, owner_name, lcsc_code, mpn, name, category,
                footprint_name, quantity, safe_min, location, updated_at,
                jlc_stock, unit_price, currency, price_tiers_json, moq,
                min_increment, jlc_updated_at, sync_status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 'USD', '[]', 1, 1, '待后端同步', 'pending')
            """,
            (
                item_id,
                member["id"],
                member["name"],
                code,
                payload.mpn.strip() or code,
                payload.name.strip() or "新录入物料",
                payload.category,
                payload.footprintName.strip() or "-",
                max(0, payload.quantity),
                max(1, payload.safeMin),
                payload.location,
                now,
            ),
        )
        row = conn.execute("SELECT * FROM bom_items WHERE id = ?", (item_id,)).fetchone()
        conn.commit()
    return row_to_bom_item(row)


class StockAdjustment(BaseModel):
    reason: Literal["遗失", "损坏", "盘点"]
    quantity: StrictInt = Field(ge=0, le=9007199254740991)
    expectedQuantity: StrictInt = Field(ge=0, le=9007199254740991)
    note: str = Field(default="", max_length=240)


def owned_stock_item(conn, item_id, member):
    item = conn.execute("SELECT * FROM bom_items WHERE id = ?", (item_id,)).fetchone()
    if item is None:
        raise HTTPException(404, "库存记录不存在")
    if item["owner_id"] != member["id"]:
        raise HTTPException(403, "只能调整本人名下的库存")
    return item


@app.get("/studio/api/bom/item/{item_id}/adjustments")
def stock_adjustment_history(item_id: str, member: dict = Depends(require_member)) -> list[dict]:
    with get_conn() as conn:
        owned_stock_item(conn, item_id, member)
        rows = conn.execute(
            """SELECT reason, before_qty AS beforeQty, after_qty AS afterQty, note, created_at AS createdAt
               FROM stock_adjustments WHERE item_id = ? ORDER BY rowid DESC LIMIT 10""", (item_id,)
        ).fetchall()
    return [dict(row) for row in rows]


@app.put("/studio/api/bom/item/{item_id}/adjustments/{adjustment_id}")
def adjust_stock(item_id: str, adjustment_id: UUID, payload: StockAdjustment,
                 member: dict = Depends(require_member)) -> dict:
    before = payload.expectedQuantity
    after = payload.quantity if payload.reason == "盘点" else before - payload.quantity
    if after < 0:
        raise HTTPException(400, "减少件数超过当前库存")
    if after == before:
        raise HTTPException(400, "调整前后数量相同")
    note = payload.note.strip()
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        item = owned_stock_item(conn, item_id, member)
        adjustment = (item_id, member["id"], payload.reason, before, after, note)
        previous = conn.execute(
            "SELECT item_id, operator_id, reason, before_qty, after_qty, note FROM stock_adjustments WHERE id = ?",
            (str(adjustment_id),),
        ).fetchone()
        if previous is not None:
            if tuple(previous) != adjustment:
                raise HTTPException(409, "该调整已登记，请核对库存后再提交")
            return row_to_bom_item(item)
        if item["quantity"] != before:
            raise HTTPException(409, f"库存已变为 {item['quantity']} 件，请核对数量后再保存")
        now = datetime.now().isoformat(sep=" ", timespec="seconds")
        conn.execute(
            "UPDATE bom_items SET quantity = ?, updated_at = ? WHERE id = ?", (after, now, item_id)
        )
        conn.execute(
            """INSERT INTO stock_adjustments
               (id, item_id, operator_id, reason, before_qty, after_qty, note, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (str(adjustment_id), *adjustment, now),
        )
        return row_to_bom_item(owned_stock_item(conn, item_id, member))


def _read_table_rows(filename: str, raw: bytes) -> list[list[str]]:
    lower = (filename or "").lower()
    if lower.endswith(".xls"):
        wb = xlrd.open_workbook(file_contents=raw)
        sh = wb.sheet_by_index(0)
        return [
            [str(sh.cell_value(r, c)).strip() for c in range(sh.ncols)]
            for r in range(sh.nrows)
        ]
    if lower.endswith(".xlsx"):
        wb = openpyxl.load_workbook(io.BytesIO(raw), data_only=True)
        sh = wb.active
        return [
            ["" if v is None else str(v).strip() for v in row]
            for row in sh.iter_rows(values_only=True)
        ]
    text = raw.decode("utf-8-sig", errors="replace")
    return [[c.strip() for c in row] for row in csv.reader(io.StringIO(text))]


def _parse_int_qty(val: str) -> int:
    m = re.search(r"([0-9]+(?:\.[0-9]+)?)", val or "")
    if not m:
        return 0
    return max(0, int(float(m.group(1))))


def _parse_float_price(val: str) -> float:
    m = re.search(r"([0-9]+(?:\.[0-9]+)?)", val or "")
    if not m:
        return 0.0
    return float(m.group(1))


def _extract_restock_rows(rows: list[list[str]], filename: str) -> tuple[list[dict], str]:
    order_no = ""
    for r in rows[:20]:
        joined = " ".join(c for c in r if c)
        m = re.search(r"(SO\d{8,})", joined)
        if m:
            order_no = m.group(1)
            break

    # Detect LCSC order detail table header
    header_idx = None
    for idx, r in enumerate(rows[:30]):
        if any("商品编号" in c for c in r) and any(
            ("发货数量" in c or "订购数量" in c) for c in r
        ):
            header_idx = idx
            break

    parsed: list[dict] = []
    if header_idx is not None:
        headers = rows[header_idx]

        def find_idx(cands: list[str]) -> int | None:
            for i, h in enumerate(headers):
                if any(c in h for c in cands):
                    return i
            return None

        i_seq = find_idx(["序号"])
        i_code = find_idx(["商品编号"])
        i_brand = find_idx(["品牌"])
        i_mpn = find_idx(["厂家型号", "型号"])
        i_fp = find_idx(["封装"])
        i_name = find_idx(["商品名称"])
        i_ship = find_idx(["发货数量"])
        i_ord = find_idx(["订购数量"])
        i_skip = find_idx(["是否不发此货"])
        i_price = find_idx(["商品单价"])

        for r in rows[header_idx + 1 :]:
            if not r or i_code is None or i_code >= len(r):
                continue
            if i_seq is not None and (i_seq >= len(r) or not r[i_seq].isdigit()):
                continue
            if i_skip is not None and i_skip < len(r) and r[i_skip] in ("是", "Y", "1"):
                continue
            code = r[i_code].strip().upper()
            if not code:
                continue
            raw_qty = (
                r[i_ship]
                if i_ship is not None and i_ship < len(r) and r[i_ship]
                else (r[i_ord] if i_ord is not None and i_ord < len(r) else "0")
            )
            qty = _parse_int_qty(raw_qty)
            if qty <= 0:
                continue
            mpn = r[i_mpn] if i_mpn is not None and i_mpn < len(r) and r[i_mpn] else code
            fp = r[i_fp] if i_fp is not None and i_fp < len(r) and r[i_fp] else "-"
            name = r[i_name] if i_name is not None and i_name < len(r) and r[i_name] else mpn
            brand = r[i_brand] if i_brand is not None and i_brand < len(r) else ""
            price = (
                _parse_float_price(r[i_price])
                if i_price is not None and i_price < len(r)
                else 0.0
            )
            parsed.append(
                {
                    "lcscCode": code,
                    "mpn": mpn,
                    "name": f"{brand} {name}".strip() if brand and brand not in name else name,
                    "footprint": fp or "-",
                    "qty": qty,
                    "price": price,
                    "currency": "CNY",
                    "location": f"立创订单 {order_no}" if order_no else (filename or "立创订单补料"),
                    "category": "立创订单补料",
                }
            )
        return parsed, order_no

    # Fallback: standard template CSV/Excel (header at row 0)
    if not rows:
        return [], ""
    headers = rows[0]

    def pick_idx(cands: list[str]) -> int | None:
        for i, h in enumerate(headers):
            if any(c in h for c in cands):
                return i
        return None

    i_code = pick_idx(["嘉立创编号", "商品编号", "LCSC"])
    i_mpn = pick_idx(["厂家型号", "目录料号", "型号", "MPN"])
    i_fp = pick_idx(["封装"])
    i_qty = pick_idx(["补料数量", "确定可用余量", "1套实买数量", "单套用量", "数量"])
    i_price = pick_idx(["单价", "单片参考价"])
    i_name = pick_idx(["商品名称", "名称", "说明"])
    i_loc = pick_idx(["存放位置", "位置", "来源订单", "备注"])

    for idx, r in enumerate(rows[1:]):
        if not any(r):
            continue
        code = (
            r[i_code].strip().upper()
            if i_code is not None and i_code < len(r) and r[i_code].strip()
            else f"C-IMP-{idx+1}"
        )
        mpn = r[i_mpn] if i_mpn is not None and i_mpn < len(r) and r[i_mpn] else code
        fp = r[i_fp] if i_fp is not None and i_fp < len(r) and r[i_fp] else "-"
        qty = _parse_int_qty(r[i_qty]) if i_qty is not None and i_qty < len(r) else 0
        if qty <= 0:
            continue
        price = (
            _parse_float_price(r[i_price])
            if i_price is not None and i_price < len(r)
            else 0.0
        )
        name = r[i_name] if i_name is not None and i_name < len(r) and r[i_name] else mpn
        loc = (
            r[i_loc]
            if i_loc is not None and i_loc < len(r) and r[i_loc]
            else (filename or "模板补料")
        )
        parsed.append(
            {
                "lcscCode": code,
                "mpn": mpn,
                "name": name,
                "footprint": fp or "-",
                "qty": qty,
                "price": price,
                "currency": "CNY",
                "location": loc,
                "category": "模板补料",
            }
        )
    return parsed, order_no


def post_receipt(conn, batch_ref, items, member, now, purchase_id=None):
    """Post one batch/part once. A later receipt can link an imported batch to its order."""
    code = items[0]["lcscCode"]
    qty = sum(item["qty"] for item in items)
    prior = conn.execute(
        "SELECT * FROM stock_receipts WHERE batch_ref = ? AND lcsc_code = ?", (batch_ref, code)
    ).fetchone()
    if prior:
        if prior["quantity"] != qty:
            raise HTTPException(409, f"批次 {batch_ref} 的 {code} 已登记，数量与本次不同")
        if purchase_id and prior["purchase_id"] not in (None, purchase_id):
            raise HTTPException(409, "该批次物料已关联其他采购行")
        if purchase_id:
            conn.execute(
                "UPDATE stock_receipts SET purchase_id = ? WHERE batch_ref = ? AND lcsc_code = ?",
                (purchase_id, batch_ref, code),
            )
        return [], 0

    conn.execute(
        """INSERT INTO stock_receipts (batch_ref, lcsc_code, quantity, purchase_id, operator_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?)""", (batch_ref, code, qty, purchase_id, member["id"], now)
    )
    affected = []
    inserted = 0
    for item in items:
        location = item["location"]
        existing = conn.execute(
            """SELECT * FROM bom_items WHERE UPPER(TRIM(lcsc_code)) = ? AND location = ? AND owner_id = ?
               ORDER BY id LIMIT 1""", (code, location, member["id"])
        ).fetchone()
        if existing:
            stock_id = existing["id"]
            conn.execute(
                """UPDATE bom_items SET quantity = quantity + ?, updated_at = ?,
                   unit_price = CASE WHEN sync_status = 'pending' AND ? > 0 THEN ? ELSE unit_price END,
                   currency = CASE WHEN sync_status = 'pending' AND ? > 0 THEN ? ELSE currency END WHERE id = ?""",
                (item["qty"], now, item["price"], item["price"], item["price"], item["currency"], stock_id),
            )
        else:
            stock_id = "lot-" + secrets.token_hex(12)
            conn.execute(
                """INSERT INTO bom_items (id, owner_id, owner_name, lcsc_code, mpn, name, category,
                   footprint_name, quantity, location, updated_at, unit_price, currency)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (stock_id, member["id"], member["name"], code, item["mpn"], item["name"],
                 item["category"], item["footprint"], item["qty"], location, now, item["price"], item["currency"]),
            )
            inserted += 1
        row = conn.execute("SELECT * FROM bom_items WHERE id = ?", (stock_id,)).fetchone()
        if item["price"] > 0:
            record_price_snapshot(conn, code, item["mpn"], item["price"], item["currency"],
                                  row["jlc_stock"], "order_restock", now)
        conn.execute(
            "INSERT INTO receipt_stock_lines VALUES (?, ?, ?, ?, ?)",
            (batch_ref, code, stock_id, location, item["qty"]),
        )
        affected.append(row_to_bom_item(row))
    return affected, inserted


def load_authoritative_orders(directory: Path):
    with get_conn() as conn:
        already_loaded = {r[0] for r in conn.execute("SELECT batch_ref FROM receipt_imports")}
        if set(ORDER_IDS) <= already_loaded:
            return
    orders = []
    for order in ORDER_IDS:
        path = directory / f"立创商城订单详情-{order}.xls"
        rows = _read_table_rows(path.name, path.read_bytes())
        items, actual = _extract_restock_rows(rows, path.name)
        stamp = next((cell for row in rows[:20] if any("下单日期" in c for c in row)
                      for cell in row if re.fullmatch(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}", cell)), None)
        if actual != order or not stamp or not items or any(i["category"] != "立创订单补料" for i in items):
            raise ValueError(f"订单表头、订单号或日期无效：{path.name}")
        orders.append((order, path.name, stamp, items))
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        admin_row = conn.execute(
            "SELECT id, name FROM members ORDER BY is_admin DESC, id LIMIT 1"
        ).fetchone()
        if not admin_row:
            return
        member = {"id": admin_row["id"], "name": admin_row["name"]}
        if conn.execute("SELECT 1 FROM upload_batches WHERE id='batch-1' AND file_name='整机采购清单-A5-终版总表.csv'").fetchone():
            conn.execute("DELETE FROM bom_items WHERE id GLOB 'a5-[0-9]*' AND owner_id=? AND updated_at='2026-11-26 20:49'", (member["id"],))
            conn.execute("DELETE FROM price_history WHERE id GLOB 'ph-init-[0-9]*' AND source='baseline'")
            conn.execute("DELETE FROM upload_batches WHERE id='batch-1'")
        for board, label in (("brd-a5-main", "整机采购清单-A5-终版总表(主板)"),
                             ("brd-a5-wheel", "整机采购清单-A5-终版总表(轮板)")):
            conn.execute("""DELETE FROM board_bom_versions WHERE board_id=? AND label=?
                         AND id NOT IN (SELECT bom_version_id FROM board_builds WHERE bom_version_id IS NOT NULL)""", (board, label))
            conn.execute("""UPDATE boards SET bom_version='未导入', bom_preview_json='[]', total_lines=0,
                         total_cost_per_board=0, notes='' WHERE id=? AND bom_version=?""", (board, label))
        for order, name, stamp, items in orders:
            if conn.execute("SELECT 1 FROM receipt_imports WHERE batch_ref=?", (order,)).fetchone():
                continue
            grouped = {}
            for item in items:
                grouped.setdefault(item["lcscCode"], []).append(item)
            quantities = {code: sum(i["qty"] for i in lines) for code, lines in grouped.items()}
            for lines in grouped.values():
                post_receipt(conn, order, lines, member, stamp)
            upload_id = "order-" + order
            conn.execute("INSERT INTO upload_batches VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                         (upload_id, member["id"], member["name"], name, "立创订单 " + order,
                          len(items), len(items), stamp, "已入库"))
            conn.execute("INSERT INTO receipt_imports VALUES (?, ?, ?)", (order, json.dumps(quantities, sort_keys=True), upload_id))


@app.post("/studio/api/bom/upload-csv")
async def upload_bom_csv(
    file: UploadFile = File(...),
    board_name: str = Form("补料入库"),
    batch_ref: str = Form(""),
    member: dict = Depends(require_member),
) -> dict:
    raw = await file.read()
    try:
        rows = _read_table_rows(file.filename or "upload.csv", raw)
    except Exception as exc:
        raise HTTPException(400, f"文件解析失败：{exc}") from exc
    parsed, order_no = _extract_restock_rows(rows, file.filename or "upload")
    if not parsed:
        raise HTTPException(400, "未解析到有效补料明细")
    if os.environ.get("STUDIO_ORDER_DIR"):
        if order_no not in ORDER_IDS or not all(item["category"] == "立创订单补料" for item in parsed):
            raise HTTPException(400, "当前库存以指定的两份立创商城订单为准")
        batch = order_no
    else:
        batch = batch_ref.strip() or order_no or "FILE-" + hashlib.sha256(raw).hexdigest()
    grouped: dict[str, list] = {}
    for item in parsed:
        grouped.setdefault(item["lcscCode"], []).append(item)
    quantities = {code: sum(item["qty"] for item in lines) for code, lines in grouped.items()}
    manifest = json.dumps(quantities, sort_keys=True)
    now = datetime.now().strftime("%Y-%m-%d %H:%M")
    inserted = total_qty = 0
    affected = []
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        prior = conn.execute("SELECT * FROM receipt_imports WHERE batch_ref = ?", (batch,)).fetchone()
        if prior and prior["quantities_json"] != manifest:
            raise HTTPException(409, "批次号已使用，文件的料号或数量与已登记明细不同")
        if not prior:
            for code, items in grouped.items():
                changed, new_count = post_receipt(conn, batch, items, member, now)
                affected.extend(changed)
                inserted += new_count
                if changed:
                    total_qty += quantities[code]
            upload_id = "batch-" + secrets.token_hex(12)
            conn.execute(
                "INSERT INTO upload_batches VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (upload_id, member["id"], member["name"], file.filename or "upload",
                 f"立创订单 {order_no}" if order_no else board_name, len(parsed), len(parsed), now, "已入库"),
            )
            conn.execute("INSERT INTO receipt_imports VALUES (?, ?, ?)", (batch, manifest, upload_id))
    return {"ok": True, "batchRef": batch, "duplicate": not affected, "orderNo": order_no,
            "inserted": inserted, "updated": len(affected) - inserted,
            "totalQtyAdded": total_qty, "items": affected}


class JlcSyncRequest(BaseModel):
    lcscCodes: list[str] | None = None


@app.post("/studio/api/jlc/sync")
async def sync_jlc(
    payload: JlcSyncRequest | None = None, member: dict = Depends(require_member)
) -> dict:
    requested = payload.lcscCodes if payload else None
    async with app.state.quote_lock:
        return await run_quote_sync(requested)


async def run_quote_sync(requested=None):
    status = app.state.gateway
    status["syncing"] = True
    try:
        result = await update_quotes(requested)
        status["lastSync"] = result
        return result
    finally:
        status["syncing"] = False


def cached_supplier(conn, code):
    row = conn.execute("SELECT * FROM supplier_parts WHERE lcsc_code=?", (code,)).fetchone()
    return supplier_result(row) if row else None


def supplier_result(row):
    domestic = json.loads(row["domestic_json"] or "{}")
    return {**json.loads(row["details_json"]), **{k: v for k, v in domestic.items() if v is not None},
            "lcsc": row["lcsc_code"], "quote": json.loads(row["quote_json"]), "observedAt": row["observed_at"]}


def save_supplier_quote(conn, code, quote, observed):
    details = quote.get("details") or {"lcsc": code}
    tiers = json.dumps(quote["price_tiers"], ensure_ascii=False)
    public_quote = {"stock": quote["jlc_stock"], "unitPrice": quote["unit_price"],
                    "currency": quote["currency"], "tiers": quote["price_tiers"],
                    "moq": quote["moq"], "updatedAt": quote["updated_at"]}
    saved = conn.execute("""
        INSERT INTO supplier_parts(lcsc_code, model, details_json, quote_json, observed_at)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT(lcsc_code) DO UPDATE SET
        model=excluded.model, details_json=excluded.details_json, quote_json=excluded.quote_json,
        observed_at=excluded.observed_at WHERE excluded.observed_at >= supplier_parts.observed_at
    """, (code, details.get("model") or "", json.dumps(details, ensure_ascii=False),
          json.dumps(public_quote), observed))
    if not saved.rowcount:
        return
    if not conn.execute("SELECT 1 FROM price_history WHERE UPPER(lcsc_code)=? AND source IN ('jlc_sync','lcsc_sync') LIMIT 1",
                        (code,)).fetchone():
        cached = cached_jlc_point(conn, code)
        if cached:
            record_price_snapshot(conn, code, cached["mpn"], cached["unit_price"], cached["currency"],
                                  cached["jlc_stock"], "jlc_sync", cached["recorded_at"])
    conn.execute("""
        UPDATE bom_items SET jlc_stock=?, unit_price=?, currency=?, price_tiers_json=?, moq=?,
            min_increment=?, jlc_updated_at=?, sync_status=?, quote_source=? WHERE UPPER(lcsc_code)=?
    """, (quote["jlc_stock"], quote["unit_price"], quote["currency"], tiers, quote["moq"],
          quote["min_increment"], quote["updated_at"], quote["sync_status"], quote["source"], code))
    record_price_snapshot(conn, code, details.get("model") or code, quote["unit_price"],
                          quote["currency"], quote["jlc_stock"], quote["source"], quote["updated_at"])


async def lookup_supplier(code, client, *, force=False):
    # The gallery, history and background refresh can request the same part concurrently.
    lock = app.state.part_locks.setdefault(code, asyncio.Lock())
    async with lock:
        observed = time.time()
        with get_conn() as conn:
            cached = cached_supplier(conn, code)
        if cached and not force and observed - cached["observedAt"] < 900:
            return cached
        try:
            quote = await fetch_jlc_part_quote(code, client, strict=True)
        except (httpx.HTTPError, KeyError, TypeError, ValueError, OverflowError) as exc:
            if cached and not force:
                return cached
            raise HTTPException(503, "立创商城行情暂时无法读取") from exc
        if not quote:
            return cached if not force else None
        with get_conn() as conn:
            save_supplier_quote(conn, code, quote, observed)
            result = cached_supplier(conn, code)
        if quote.get("images") is not None:
            try:
                catalog.record_images(code, quote["images"])
            except OSError:
                logging.exception("Cannot cache image list for %s", code)
        return result


def board_demand(conn):
    return group_requirements([(r, 1) for r in conn.execute("SELECT bom_preview_json FROM boards")])


async def update_quotes(requested):
    if requested is not None:
        codes = {c.strip().upper() for c in requested}
    else:
        with get_conn() as conn:
            if os.environ.get("STUDIO_ORDER_DIR") and ORDER_IDS:
                placeholders = ",".join("?" for _ in ORDER_IDS)
                rows = conn.execute(
                    f"SELECT lcsc_code FROM stock_receipts WHERE batch_ref IN ({placeholders})",
                    ORDER_IDS,
                )
            else:
                rows = conn.execute("SELECT lcsc_code FROM bom_items")
            codes = {r[0].strip().upper() for r in rows}
            codes.update(line["lcscCode"] for line in board_demand(conn))
    codes = sorted(c for c in codes if re.fullmatch(r"C[0-9]{1,16}", c))
    sem = asyncio.Semaphore(6)

    async def fetch_one(code):
        async with sem:
            try:
                return await lookup_supplier(code, client, force=True) is not None
            except HTTPException:
                return False

    async with httpx.AsyncClient(timeout=9, headers=JLC_HEADERS) as client:
        results = await asyncio.gather(*(fetch_one(c) for c in codes))
    return {"ok": True, "checked": len(codes), "liveUpdated": sum(results),
            "syncedAt": datetime.now().isoformat(timespec="microseconds")}


@app.get("/studio/api/jlc/gateway")
async def gateway_status(member: dict = Depends(require_member)) -> dict:
    return app.state.gateway


async def watch_gateway():
    status = app.state.gateway
    previous = None
    next_sync = 0.0
    loop = asyncio.get_running_loop()
    async with httpx.AsyncClient(trust_env=False, timeout=0.6) as client:
        while True:
            try:
                port, window = await discover_gateway(client, status["port"])
                status.update(port=port, windowId=window)
                connection = (port, window) if window else None
                if connection and (connection != previous or loop.time() >= next_sync):
                    if not app.state.quote_lock.locked():
                        async with app.state.quote_lock:
                            result = await run_quote_sync()
                        next_sync = loop.time() + (900 if result["liveUpdated"] == result["checked"] else 120)
                        previous = connection
                else:
                    previous = connection
            except Exception:
                logging.exception("JLC gateway monitor")
            await asyncio.sleep(10)


@app.get("/studio/api/catalog")
async def catalog_search(q: str = "", member: dict = Depends(require_member)):
    term = q[:128].strip()
    if len(term) < 2:
        return []
    try:
        local = await asyncio.to_thread(catalog.search_catalog, term)
        local_error = None
    except HTTPException as exc:
        local, local_error = [], exc
    parts = {p["lcsc"]: p for p in local}
    query = term.upper()
    exact = {query} if re.fullmatch(r"C[0-9]{1,16}", query) else set()
    pattern = term.replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%"
    with get_conn() as conn:
        own_boards = conn.execute(
            "SELECT bom_preview_json FROM boards WHERE owner_id = ?", (member["id"],)
        ).fetchall()
        for line in group_requirements([(r, 1) for r in own_boards]):
            code, model = line["lcscCode"], line["name"]
            if query == model.upper() and re.fullmatch(r"C[0-9]{1,16}", code):
                exact.add(code)
                parts.setdefault(code, {"lcsc": code, "model": model, "package": line["footprint"]})
        matches = conn.execute("""SELECT * FROM supplier_parts WHERE lcsc_code LIKE ? ESCAPE '!'
                               OR model LIKE ? ESCAPE '!' ORDER BY model=? COLLATE NOCASE DESC, lcsc_code LIMIT 40""",
                               (pattern, pattern, term))
        for row in matches:
            p = supplier_result(row)
            parts[row["lcsc_code"]] = {**parts.get(row["lcsc_code"], {}), **p}
    exact.update(p["lcsc"] for p in parts.values() if (p.get("model") or "").upper() == query)
    if exact:
        async with httpx.AsyncClient(timeout=6, headers=JLC_HEADERS) as client:
            for code in sorted(exact)[:40]:
                try:
                    p = await lookup_supplier(code, client)
                except HTTPException:
                    if not parts:
                        raise
                    continue
                if p:
                    parts[code] = {**parts.get(code, {}), **p}
    if not parts and local_error:
        raise local_error
    return sorted(parts.values(), key=lambda p: (p["lcsc"] != query, (p.get("model") or "").upper() != query,
                                                  len(p.get("model") or ""), p["lcsc"]))[:40]


@app.get("/studio/api/catalog/{code}")
async def catalog_part(code: str, member: dict = Depends(require_member)):
    code = catalog.normalize_code(code)
    error = None
    try:
        async with httpx.AsyncClient(timeout=6, headers=JLC_HEADERS) as client:
            supplier = await lookup_supplier(code, client)
    except HTTPException as exc:
        supplier, error = None, exc
    part = catalog.part_detail(code, supplier)
    if error and not part.get("model") and not part["images"]:
        raise error
    if part.get("productId"):
        domestic = await catalog.domestic_detail(code, part["productId"])
        part.update({k: v for k, v in domestic.items() if v is not None})
    return part


@app.get("/studio/api/catalog-images/{code}/{index}")
async def catalog_image(code: str, index: int):
    return await catalog.image_file(code, index)


@app.get("/studio/api/price-history/{lcsc_code}")
async def get_price_history(
    lcsc_code: str, refresh: bool = False, member: dict = Depends(require_member)
) -> list[dict]:
    code = lcsc_code.strip().upper()
    lookup_error = None
    if refresh and re.fullmatch(r"C[0-9]{1,16}", code):
        try:
            async with httpx.AsyncClient(timeout=6, headers=JLC_HEADERS) as client:
                await lookup_supplier(code, client)
        except HTTPException as exc:
            lookup_error = exc
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT * FROM price_history
            WHERE UPPER(lcsc_code) = ?
            ORDER BY recorded_at DESC, rowid DESC
            LIMIT 50
            """,
            (code,),
        ).fetchall()
        cached = cached_jlc_point(conn, code)
        if cached and not any(
            r["source"] == cached["source"].replace("_cache", "_sync") and r["recorded_at"] >= cached["recorded_at"] for r in rows
        ):
            rows.append(cached)
            rows.sort(key=lambda r: r["recorded_at"], reverse=True)
    if lookup_error and not rows:
        raise lookup_error
    return [
        {
            "id": r["id"],
            "lcscCode": r["lcsc_code"],
            "mpn": r["mpn"],
            "unitPrice": r["unit_price"],
            "currency": r["currency"],
            "priceCny": round(to_cny(float(r["unit_price"]), r["currency"]), 4),
            "jlcStock": r["jlc_stock"],
            "source": r["source"],
            "recordedAt": r["recorded_at"],
        }
        for r in rows
    ]


@app.get("/studio/api/boards/market-insights")
def boards_market_insights(member: dict = Depends(require_member)) -> list[dict]:
    with get_conn() as conn:
        stock_by_code = dict(
            conn.execute(
                "SELECT UPPER(TRIM(lcsc_code)), SUM(MAX(0, quantity - COALESCE(reserved_qty, 0))) FROM bom_items WHERE owner_id = ? GROUP BY 1",
                (member["id"],),
            )
        )
        ph_rows = conn.execute(
            "SELECT lcsc_code, unit_price, currency, recorded_at FROM price_history ORDER BY recorded_at ASC, id ASC"
        ).fetchall()
        board_rows = conn.execute(
            "SELECT * FROM boards WHERE owner_id = ?", (member["id"],)
        ).fetchall()
        jlc_by_code = {}
        for line in group_requirements([(br, 1) for br in board_rows]):
            code = line["lcscCode"]
            supplier = cached_supplier(conn, code)
            if supplier:
                q = supplier["quote"]
                jlc_by_code[code] = {"jlcStock": q["stock"], "priceCny": to_cny(q["unitPrice"], q["currency"])}
            else:
                cached = cached_jlc_point(conn, code)
                if cached and cached["source"] == "lcsc_cache":
                    jlc_by_code[code] = {"jlcStock": cached["jlc_stock"],
                                         "priceCny": to_cny(cached["unit_price"], cached["currency"])}

    first_price_cny: dict[str, float] = {}
    for pr in ph_rows:
        c = pr["lcsc_code"].strip().upper()
        p = to_cny(float(pr["unit_price"] or 0), pr["currency"])
        if c not in first_price_cny and p > 0:
            first_price_cny[c] = p

    insights = []
    for br in board_rows:
        lines = group_requirements([(br, 1)])
        if not lines:
            insights.append(
                {
                    "boardId": br["id"],
                    "localBuildable": 0,
                    "shortageCount": 0,
                    "marketOosCount": 0, "marketUnknownCount": 0, "marketQuotes": {},
                    "marketCanBuild": False,
                    "singleBoardCostCny": 0.0,
                    "replenishCostCny": 0.0,
                    "baselineCostCny": 0.0,
                    "priceDeltaPct": 0.0,
                    "recommendScore": -1000.0,
                    "alertText": "暂未关联 BOM 明细",
                }
            )
            continue

        local_buildable_list = []
        shortage_count = 0
        market_oos_count = 0
        market_unknown_count = 0
        cost_known = replenish_known = True
        quotes = {}
        single_cost = 0.0
        replenish_cost = 0.0
        baseline_cost = 0.0

        for l in lines:
            c = str(l["lcscCode"]).strip().upper()
            need = int(l["qtyPerBoard"])
            local_qty = stock_by_code.get(c, 0)
            local_buildable_list.append(local_qty // need)
            info = jlc_by_code.get(c)
            if info:
                quotes[c] = info
            price_cny = info["priceCny"] if info else 0.0
            cost_known = cost_known and price_cny > 0
            base_cny = first_price_cny.get(c, price_cny)
            single_cost += need * price_cny
            baseline_cost += need * base_cny
            short = max(0, need - local_qty)
            if short > 0:
                shortage_count += 1
                replenish_cost += short * price_cny
                replenish_known = replenish_known and price_cny > 0
                if not info:
                    market_unknown_count += 1
                elif info["jlcStock"] < short:
                    market_oos_count += 1

        local_buildable = min(local_buildable_list) if local_buildable_list else 0
        market_can_build = market_oos_count == market_unknown_count == 0
        delta_pct = (
            ((single_cost - baseline_cost) / baseline_cost) * 100.0
            if cost_known and baseline_cost > 0
            else 0.0
        )

        # Higher score = better opportunity to build now at low cost
        score = 0.0
        if local_buildable > 0:
            score += 1000.0 + local_buildable * 20.0
        elif market_can_build:
            score += 500.0 - replenish_cost
        else:
            score += 100.0 - market_oos_count * 30.0 - replenish_cost * 0.2
        if delta_pct < -1.0:
            score += abs(delta_pct) * 2.0

        if local_buildable > 0:
            alert = f"本地齐套可打 {local_buildable} 套"
        elif market_can_build:
            alert = "缺料均有现货"
        else:
            alert = " · ".join(label for count, label in (
                (market_oos_count, f"市场库存不足 {market_oos_count} 项"),
                (market_unknown_count, f"市场库存待查询 {market_unknown_count} 项")) if count)

        insights.append(
            {
                "boardId": br["id"],
                "localBuildable": local_buildable,
                "shortageCount": shortage_count,
                "marketOosCount": market_oos_count,
                "marketUnknownCount": market_unknown_count,
                "marketQuotes": quotes,
                "marketCanBuild": market_can_build,
                "singleBoardCostCny": round(single_cost, 2) if cost_known else None,
                "replenishCostCny": round(replenish_cost, 2) if replenish_known else None,
                "baselineCostCny": round(baseline_cost, 2),
                "priceDeltaPct": round(delta_pct, 2),
                "recommendScore": round(score, 2),
                "alertText": alert,
            }
        )

    insights.sort(key=lambda x: x["recommendScore"], reverse=True)
    return insights


@app.get("/studio/api/footprints")
def list_footprints(member: dict = Depends(require_member)) -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM footprints ORDER BY updated_at DESC, id").fetchall()
    return [row_to_footprint(r) for r in rows]


class FootprintCreate(BaseModel):
    name: str
    category: str
    pinCount: int = 2
    dimensions: str = "-"
    pitch: str = "-"
    edaLibrary: str = "两者均有"
    has3dModel: bool = True


@app.post("/studio/api/footprints")
def create_footprint(
    payload: FootprintCreate, member: dict = Depends(require_member)
) -> dict:
    fp_id = f"fp-{int(time.time() * 1000)}"
    today = datetime.now().strftime("%Y-%m-%d")
    with get_conn() as conn:
        conn.execute(
            "INSERT INTO footprints VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)",
            (
                fp_id,
                payload.name.strip() or "NEW-FP",
                payload.category,
                max(1, payload.pinCount),
                payload.dimensions.strip() or "-",
                payload.pitch.strip() or "-",
                payload.edaLibrary,
                1 if payload.has3dModel else 0,
                today,
            ),
        )
        row = conn.execute("SELECT * FROM footprints WHERE id = ?", (fp_id,)).fetchone()
        conn.commit()
    return row_to_footprint(row)


@app.get("/studio/api/boards")
def list_boards(member: dict = Depends(require_member)) -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM boards WHERE owner_id = ? ORDER BY updated_at DESC, id",
            (member["id"],),
        ).fetchall()
        result = []
        for r in rows:
            b = fetch_board_with_builds(conn, r["id"])
            if b:
                result.append(b)
    return result


class BoardCreate(BaseModel):
    name: str
    revision: str = "V1.0"
    productModel: str = "轮足机器人阿尔法"
    mcu: str = "-"
    layers: int = 4
    dimensions: str = "-"
    status: str = "可用"
    notes: str = "新建板卡档案。"


@app.post("/studio/api/boards")
def create_board(
    payload: BoardCreate, member: dict = Depends(require_member)
) -> dict:
    brd_id = f"brd-{int(time.time() * 1000)}"
    today = datetime.now().strftime("%Y-%m-%d")
    model = payload.productModel.strip() or "未归类型号"
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO boards (
                id, name, revision, product_model, mcu, layers, dimensions,
                owner_id, owner_name, bom_version, total_lines, total_cost_per_board,
                status, updated_at, notes, bom_preview_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'BOM-INIT', 0, 0, ?, ?, ?, '[]')
            """,
            (
                brd_id,
                payload.name.strip() or "未命名板卡",
                payload.revision.strip() or "V1.0",
                model,
                payload.mcu.strip() or "-",
                max(1, payload.layers),
                payload.dimensions.strip() or "-",
                member["id"],
                member["name"],
                payload.status,
                today,
                payload.notes,
            ),
        )
        conn.commit()
        board = fetch_board_with_builds(conn, brd_id)
    return board


class BoardRenameRequest(BaseModel):
    name: str
    revision: str | None = None
    productModel: str | None = None


@app.patch("/studio/api/boards/{board_id}")
def rename_board(
    board_id: str,
    payload: BoardRenameRequest,
    member: dict = Depends(require_member),
) -> dict:
    new_name = payload.name.strip()
    if not new_name:
        raise HTTPException(status_code=400, detail="板卡名称不能为空")
    today = datetime.now().strftime("%Y-%m-%d")
    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM boards WHERE id = ? AND owner_id = ?",
            (board_id, member["id"]),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="板卡不存在")
        new_rev = (
            payload.revision.strip()
            if payload.revision is not None and payload.revision.strip()
            else row["revision"]
        )
        new_model = (
            payload.productModel.strip()
            if payload.productModel is not None and payload.productModel.strip()
            else row["product_model"]
        )
        conn.execute(
            "UPDATE boards SET name = ?, revision = ?, product_model = ?, updated_at = ? WHERE id = ? AND owner_id = ?",
            (new_name, new_rev, new_model, today, board_id, member["id"]),
        )
        conn.commit()
        updated = fetch_board_with_builds(conn, board_id)
    return updated


@app.delete("/studio/api/boards/{board_id}")
def delete_board(board_id: str, member: dict = Depends(require_member)) -> dict:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT id FROM boards WHERE id = ? AND owner_id = ?",
            (board_id, member["id"]),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="板卡不存在")
        conn.execute("DELETE FROM board_builds WHERE board_id = ?", (board_id,))
        conn.execute(
            "DELETE FROM purchase_requests WHERE board_id = ? AND operator_id = ?",
            (board_id, member["id"]),
        )
        conn.execute("DELETE FROM board_bom_versions WHERE board_id = ?", (board_id,))
        conn.execute("DELETE FROM boards WHERE id = ? AND owner_id = ?", (board_id, member["id"]))
        conn.commit()
    return {"ok": True, "deletedBoardId": board_id}


class BoardBuildRequest(BaseModel):
    qty: int = 1
    note: str = ""
    allowNegative: bool = False


@app.post("/studio/api/boards/{board_id}/build")
def record_board_build(
    board_id: str,
    payload: BoardBuildRequest,
    member: dict = Depends(require_member),
) -> dict:
    build_qty = int(payload.qty)
    if build_qty < 1:
        raise HTTPException(status_code=400, detail="出板数量至少为 1 套")

    now = datetime.now().strftime("%Y-%m-%d %H:%M")
    today = now[:10]

    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        selection = load_selection(conn, {board_id: build_qty}, member["id"])
        board_row = selection[0][0]
        materials = stock_plan(conn, selection, member["id"])
        if not materials:
            raise HTTPException(400, "BOM 中没有有效用量")
        shortages = [item for item in materials if item["short"]]

        if shortages and not payload.allowNegative:
            preview_text = "、".join(
                f"{s['name']}({s['lcscCode']}) 缺 {s['short']} (需 {s['need']}/余 {s['stock']})"
                for s in shortages[:5]
            )
            raise HTTPException(
                status_code=400,
                detail=f"当前 BOM 库存不足（共 {len(shortages)} 项）：{preview_text}",
            )

        deducted_lines = 0
        deducted_units = 0
        for info in materials:
            code = info["lcscCode"]
            remaining_to_deduct = info["need"]
            item_rows = conn.execute(
                """
                SELECT id, quantity, COALESCE(reserved_qty, 0) AS reserved_qty
                FROM bom_items
                WHERE owner_id = ? AND UPPER(TRIM(lcsc_code)) = ?
                  AND quantity > COALESCE(reserved_qty, 0)
                ORDER BY (quantity - COALESCE(reserved_qty, 0)) DESC, id
                """,
                (member["id"], code),
            ).fetchall()
            for ir in item_rows:
                if remaining_to_deduct <= 0:
                    break
                cur_qty = int(ir["quantity"])
                avail_qty = max(0, cur_qty - int(ir["reserved_qty"] or 0))
                take = min(avail_qty, remaining_to_deduct)
                if take <= 0:
                    continue
                new_qty = cur_qty - take
                conn.execute(
                    "UPDATE bom_items SET quantity = ?, updated_at = ? WHERE id = ? AND owner_id = ?",
                    (new_qty, now, ir["id"], member["id"]),
                )
                remaining_to_deduct -= take
                deducted_units += take
            if info["need"] > remaining_to_deduct:
                deducted_lines += 1

        build_id = f"bld-{secrets.token_hex(12)}"
        summary = f"扣减 {deducted_lines} 种料号共 {deducted_units} 个器件"
        if shortages:
            summary += f"（含 {len(shortages)} 项缺料已扣至 0）"

        conn.execute(
            """
            INSERT INTO board_builds (
                id, board_id, board_name, qty, operator_id, operator_name,
                note, deducted_summary, created_at, bom_version_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT MAX(id) FROM board_bom_versions WHERE board_id = ?))
            """,
            (
                build_id,
                board_id,
                board_row["name"],
                build_qty,
                member["id"],
                member["name"],
                payload.note.strip() or f"手动记录出板 {build_qty} 套",
                summary,
                now,
                board_id,
            ),
        )
        conn.execute(
            "UPDATE boards SET updated_at = ? WHERE id = ?",
            (today, board_id),
        )
        conn.commit()
        updated_board = fetch_board_with_builds(conn, board_id)

    return {
        "ok": True,
        "board": updated_board,
        "deductedLines": deducted_lines,
        "totalDeductedUnits": deducted_units,
        "shortages": shortages,
    }


@app.post("/studio/api/boards/{board_id}/bom-csv")
async def upload_board_bom_csv(
    board_id: str,
    file: UploadFile = File(...),
    member: dict = Depends(require_member),
) -> dict:
    raw = await file.read()
    text = raw.decode("utf-8-sig", errors="replace")
    reader = csv.DictReader(io.StringIO(text))
    if not reader.fieldnames:
        raise HTTPException(status_code=400, detail="CSV 表头为空")

    headers = [h.strip() for h in reader.fieldnames if h]

    def pick_col(candidates: list[str]) -> str | None:
        for h in headers:
            if any(c in h for c in candidates):
                return h
        return None

    col_code = pick_col(["嘉立创编号", "商品编号", "LCSC"])
    col_name = pick_col(["目录料号", "型号", "名称", "MPN"])
    col_fp = pick_col(["封装"])
    col_qty = pick_col(["1套用量", "单套用量", "单板用量", "用量", "数量"])
    col_des = pick_col(["位号"])

    if not col_code or not col_qty:
        raise HTTPException(
            status_code=400, detail="CSV 需包含「嘉立创编号/LCSC」与「1套用量/单板用量/数量」列"
        )

    lines = []
    for row in reader:
        code = (row.get(col_code) or "").strip().upper()
        if not code:
            continue
        try:
            qty = int(float((row.get(col_qty) or "0").strip() or 0))
        except ValueError:
            qty = 0
        if qty <= 0:
            continue
        lines.append(
            {
                "designator": (row.get(col_des) or "-").strip() if col_des else "-",
                "lcscCode": code,
                "name": (row.get(col_name) or code).strip() if col_name else code,
                "footprint": (row.get(col_fp) or "-").strip() if col_fp else "-",
                "qtyPerBoard": qty,
            }
        )

    if not lines:
        raise HTTPException(status_code=400, detail="未解析到有效用量 > 0 的 BOM 行")

    return save_board_bom(
        board_id, lines, (file.filename or "BOM-CSV").rsplit(".", 1)[0], member["id"]
    )


class EditableBomLine(BaseModel):
    lcscCode: str
    name: str
    footprint: str
    designator: str
    qtyPerBoard: StrictInt = Field(gt=0, le=9007199254740991)


class BomEdit(BaseModel):
    baseVersionId: StrictInt | None = Field(...)
    lines: list[EditableBomLine]
    label: str = "网格编辑"


@app.put("/studio/api/boards/{board_id}/bom")
def edit_board_bom(board_id: str, payload: BomEdit, member: dict = Depends(require_member)) -> dict:
    lines = []
    for index, line in enumerate(payload.lines, 1):
        code = line.lcscCode.strip().upper()
        if not code:
            raise HTTPException(400, f"第 {index} 行缺少料号")
        lines.append({
            "lcscCode": code, "name": line.name.strip() or code,
            "footprint": line.footprint.strip() or "-", "designator": line.designator.strip() or "-",
            "qtyPerBoard": line.qtyPerBoard,
        })
    return save_board_bom(
        board_id, lines, payload.label.strip() or "网格编辑", member["id"], edit=payload
    )


def save_board_bom(
    board_id: str,
    lines: list[dict],
    label: str,
    owner_id: str,
    edit: BomEdit | None = None,
) -> dict:
    now = datetime.now()
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        current = fetch_board_with_builds(conn, board_id)
        if current is None or current["ownerId"] != owner_id:
            raise HTTPException(404, "板卡不存在")
        if edit and edit.baseVersionId != current["bomVersionId"]:
            raise HTTPException(409, "BOM 已有新版本。可先导出当前草稿，再重新打开编辑器核对。")
        if edit and lines == current["bomPreview"]:
            return {"ok": True, "board": current, "lineCount": len(lines)}
        serialized = json.dumps(lines, ensure_ascii=False)
        conn.execute(
            """UPDATE boards SET bom_preview_json = ?, total_lines = ?, bom_version = ?, updated_at = ?
               WHERE id = ? AND owner_id = ?""",
            (serialized, len(lines), label, now.date().isoformat(), board_id, owner_id),
        )
        conn.execute(
            "INSERT INTO board_bom_versions (board_id, label, lines_json, created_at) VALUES (?, ?, ?, ?)",
            (board_id, label, serialized, now.isoformat(timespec="seconds")),
        )
        board = fetch_board_with_builds(conn, board_id)
    return {"ok": True, "board": board, "lineCount": len(lines)}


@app.get("/studio/api/boards/{board_id}/bom-versions")
def list_bom_versions(board_id: str, member: dict = Depends(require_member)) -> list[dict]:
    with get_conn() as conn:
        owned = conn.execute(
            "SELECT 1 FROM boards WHERE id = ? AND owner_id = ?", (board_id, member["id"])
        ).fetchone()
        if not owned:
            raise HTTPException(404, "板卡不存在")
        rows = conn.execute(
            "SELECT * FROM board_bom_versions WHERE board_id = ? ORDER BY id DESC", (board_id,)
        ).fetchall()
    return [{"id": r["id"], "label": r["label"], "createdAt": r["created_at"],
             "lines": json.loads(r["lines_json"])} for r in rows]


class MaterialPlan(BaseModel):
    boards: dict[str, int]


@app.post("/studio/api/material-plan")
def preview_material_plan(payload: MaterialPlan, member: dict = Depends(require_member)) -> list[dict]:
    with get_conn() as conn:
        conn.execute("BEGIN")
        return stock_plan(conn, load_selection(conn, payload.boards, member["id"]), member["id"])


def row_to_purchase_request(r) -> dict:
    return {
        "id": r["id"],
        "boardId": r["board_id"],
        "boardName": r["board_name"],
        "plannedQty": r["planned_qty"],
        "lcscCode": r["lcsc_code"],
        "name": r["name"],
        "footprint": r["footprint"],
        "qtyPerBoard": r["qty_per_board"],
        "currentStock": r["current_stock"],
        "shortageQty": r["shortage_qty"],
        "orderQty": r["order_qty"],
        "receivedQty": r["received_qty"],
        "status": r["status"],
        "operatorName": r["operator_name"],
        "note": r["note"],
        "createdAt": r["created_at"],
        "updatedAt": r["updated_at"],
    }


@app.get("/studio/api/procurement")
def list_procurement(member: dict = Depends(require_member)) -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT * FROM purchase_requests
            WHERE operator_id = ?
            ORDER BY CASE status WHEN '待确认' THEN 0 WHEN '已确认采购' THEN 1 ELSE 2 END,
                     updated_at DESC, id DESC
            """,
            (member["id"],),
        ).fetchall()
    return [row_to_purchase_request(r) for r in rows]


class ExportShortageRequest(BaseModel):
    boards: dict[str, int] | None = None
    boardId: str | None = None
    plannedQty: int = 1
    note: str = ""


@app.post("/studio/api/procurement/export-shortage")
def export_shortage_to_procurement(
    payload: ExportShortageRequest, member: dict = Depends(require_member)
) -> dict:
    planned_qty = max(1, int(payload.plannedQty))
    now = datetime.now().strftime("%Y-%m-%d %H:%M")

    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        quantities = payload.boards if payload.boards is not None else (
            {payload.boardId: planned_qty} if payload.boardId else {}
        )
        selection = load_selection(conn, quantities, member["id"])
        if len(selection) == 1:
            board, planned_qty = selection[0]
            source_id, source_name = board["id"], board["name"]
        else:
            signature = json.dumps(sorted(quantities.items())).encode()
            source_id = "kit-" + hashlib.sha256(signature).hexdigest()
            source_name = " + ".join(f"{b['name']} × {qty}" for b, qty in selection)
            planned_qty = 1
        materials = stock_plan(conn, selection, member["id"])
        added = 0
        updated = 0
        exported: list[dict] = []

        outstanding = dict(conn.execute(
            """SELECT UPPER(lcsc_code), SUM(order_qty - received_qty) FROM purchase_requests
               WHERE board_id = ? AND operator_id = ? AND status = '已确认采购' GROUP BY UPPER(lcsc_code)""",
            (source_id, member["id"]),
        ).fetchall())
        draft_ids = {r["id"] for r in conn.execute(
            "SELECT id FROM purchase_requests WHERE board_id = ? AND operator_id = ? AND status = '待确认'",
            (source_id, member["id"]),
        )}

        for info in materials:
            code = info["lcscCode"]
            stock = info["stock"]
            shortage = info["short"]
            to_order = shortage - outstanding.get(code, 0)
            if to_order <= 0:
                continue

            existing = conn.execute(
                """
                SELECT * FROM purchase_requests
                WHERE board_id = ? AND operator_id = ? AND UPPER(lcsc_code) = ? AND status = '待确认'
                """,
                (source_id, member["id"], code),
            ).fetchone()

            if existing:
                conn.execute(
                    """
                    UPDATE purchase_requests
                    SET planned_qty = ?, current_stock = ?, shortage_qty = ?,
                        qty_per_board = ?, board_name = ?, name = ?, footprint = ?, order_qty = ?, operator_id = ?, operator_name = ?,
                        note = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        planned_qty,
                        stock,
                        shortage,
                        info["need"] // planned_qty, source_name, info["name"], info["footprint"],
                        to_order,
                        member["id"],
                        member["name"],
                        payload.note.strip() or existing["note"],
                        now,
                        existing["id"],
                    ),
                )
                row = conn.execute(
                    "SELECT * FROM purchase_requests WHERE id = ?", (existing["id"],)
                ).fetchone()
                updated += 1
                draft_ids.discard(existing["id"])
            else:
                req_id = f"pr-{secrets.token_hex(12)}"
                conn.execute(
                    """
                    INSERT INTO purchase_requests (
                        id, board_id, board_name, planned_qty, lcsc_code, name,
                        footprint, qty_per_board, current_stock, shortage_qty,
                        order_qty, status, operator_id, operator_name, note,
                        created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '待确认', ?, ?, ?, ?, ?)
                    """,
                    (
                        req_id,
                        source_id,
                        source_name,
                        planned_qty,
                        code,
                        info["name"],
                        info["footprint"],
                        info["need"] // planned_qty,
                        stock,
                        shortage,
                        to_order,
                        member["id"],
                        member["name"],
                        payload.note.strip() or f"计划出板 {planned_qty} 套缺料导出",
                        now,
                        now,
                    ),
                )
                row = conn.execute(
                    "SELECT * FROM purchase_requests WHERE id = ?", (req_id,)
                ).fetchone()
                added += 1

            exported.append(row_to_purchase_request(row))

        conn.executemany("DELETE FROM purchase_requests WHERE id = ?", [(key,) for key in draft_ids])
        conn.commit()

    return {
        "ok": True,
        "added": added,
        "updated": updated,
        "totalShortageItems": len(exported),
        "items": exported,
    }


class ProcurementUpdate(BaseModel):
    orderQty: int | None = None
    status: str | None = None
    note: str | None = None


class PurchaseReceipt(BaseModel):
    batchRef: str
    quantity: int
    location: str


def receive_purchase(conn, row, batch, qty, location, member, now):
    if not batch or not location or qty <= 0:
        raise HTTPException(400, "请填写批次号、库位和正整数实收数量")
    code = row["lcsc_code"].strip().upper()
    previous = conn.execute(
        "SELECT * FROM stock_receipts WHERE batch_ref = ? AND lcsc_code = ?", (batch, code)
    ).fetchone()
    if previous and previous["purchase_id"] == row["id"] and previous["quantity"] == qty:
        return
    remaining = row["order_qty"] - row["received_qty"]
    if row["status"] != "已确认采购" or qty > remaining:
        raise HTTPException(409, f"请核实采购状态与待收数量（{remaining}）")
    item = {"lcscCode": code, "mpn": row["name"], "name": row["name"], "footprint": row["footprint"],
            "category": "采购收货", "location": location, "qty": qty, "currency": "CNY", "price": 0}
    post_receipt(conn, batch, [item], member, now, row["id"])
    conn.execute(
        """UPDATE purchase_requests SET received_qty = received_qty + ?, status = ?, updated_at = ?
           WHERE id = ?""",
        (qty, "已到货" if qty == remaining else "已确认采购", now, row["id"]),
    )


def purchase_row(conn, item_id, member_id: str):
    row = conn.execute(
        "SELECT * FROM purchase_requests WHERE id = ? AND operator_id = ?",
        (item_id, member_id),
    ).fetchone()
    if not row:
        raise HTTPException(404, "采购条目不存在")
    return row


@app.post("/studio/api/procurement/{item_id}/receive")
def receive_purchase_item(item_id: str, payload: PurchaseReceipt, member: dict = Depends(require_member)) -> dict:
    now = datetime.now().strftime("%Y-%m-%d %H:%M")
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = purchase_row(conn, item_id, member["id"])
        receive_purchase(conn, row, payload.batchRef.strip(), payload.quantity, payload.location.strip(), member, now)
        return row_to_purchase_request(purchase_row(conn, item_id, member["id"]))


@app.patch("/studio/api/procurement/{item_id}")
def update_procurement(
    item_id: str,
    payload: ProcurementUpdate,
    member: dict = Depends(require_member),
) -> dict:
    now = datetime.now().strftime("%Y-%m-%d %H:%M")
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = purchase_row(conn, item_id, member["id"])
        new_order_qty = (
            max(0, int(payload.orderQty))
            if payload.orderQty is not None
            else row["order_qty"]
        )
        new_status = payload.status if payload.status is not None else row["status"]
        if new_status not in ("已到货", "待确认", "已确认采购"):
            raise HTTPException(400, "未知采购状态")
        if row["received_qty"] and (new_order_qty != row["order_qty"] or new_status == "待确认"):
            raise HTTPException(409, "已收货的采购行不能更改订购数量或退回待确认")
        if row["status"] == "已到货" and new_status != "已到货":
            raise HTTPException(409, "该采购行已完成收货")
        if new_status == "已到货" and row["status"] != new_status:
            if new_order_qty != row["order_qty"]:
                raise HTTPException(409, "请先保存订购数量后再收货")
            receive_purchase(conn, row, "AUTO-" + item_id, new_order_qty - row["received_qty"],
                             "采购收货区", member, now)
        new_note = payload.note if payload.note is not None else row["note"]
        conn.execute(
            """
            UPDATE purchase_requests
            SET order_qty = ?, status = ?, note = ?, updated_at = ?
            WHERE id = ? AND operator_id = ?
            """,
            (new_order_qty, new_status, new_note, now, item_id, member["id"]),
        )
        conn.commit()
        updated = conn.execute(
            "SELECT * FROM purchase_requests WHERE id = ? AND operator_id = ?",
            (item_id, member["id"]),
        ).fetchone()
    return row_to_purchase_request(updated)


class BatchDeleteProcurementRequest(BaseModel):
    ids: list[str] = Field(..., min_length=1, max_length=200)


@app.post("/studio/api/procurement/batch-delete")
def batch_delete_procurement(
    payload: BatchDeleteProcurementRequest, member: dict = Depends(require_member)
) -> dict:
    clean_ids = list(
        dict.fromkeys(x.strip() for x in payload.ids if isinstance(x, str) and x.strip())
    )
    if not clean_ids:
        raise HTTPException(400, "请选择要删除的采购记录")
    if len(clean_ids) > 200:
        raise HTTPException(400, "单次最多批量删除 200 条采购记录")
    placeholders = ",".join("?" for _ in clean_ids)
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        rows = conn.execute(
            f"SELECT id, received_qty FROM purchase_requests WHERE operator_id = ? AND id IN ({placeholders})",
            [member["id"], *clean_ids],
        ).fetchall()
        if not rows:
            raise HTTPException(404, "未找到可删除的采购记录")
        deletable_ids = [r["id"] for r in rows if not int(r["received_qty"] or 0)]
        skipped_count = len(rows) - len(deletable_ids)
        if not deletable_ids:
            raise HTTPException(409, "已收货的采购行需要保留入库记录，无法删除")
        del_placeholders = ",".join("?" for _ in deletable_ids)
        conn.execute(
            f"DELETE FROM purchase_requests WHERE operator_id = ? AND received_qty = 0 AND id IN ({del_placeholders})",
            [member["id"], *deletable_ids],
        )
        conn.commit()
    return {
        "ok": True,
        "deletedIds": deletable_ids,
        "deletedCount": len(deletable_ids),
        "skippedReceivedCount": skipped_count,
    }


@app.delete("/studio/api/procurement/{item_id}")
def delete_procurement(
    item_id: str, member: dict = Depends(require_member)
) -> dict:
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        if purchase_row(conn, item_id, member["id"])["received_qty"]:
            raise HTTPException(409, "已收货的采购行需要保留入库记录")
        conn.execute(
            "DELETE FROM purchase_requests WHERE id = ? AND operator_id = ?",
            (item_id, member["id"]),
        )
        conn.commit()
    return {"ok": True}


# Single-container offline deployment: serve built frontend dist/ when STUDIO_STATIC_DIR is set
_static_dir = Path(os.environ.get("STUDIO_STATIC_DIR", "").strip())
if os.environ.get("STUDIO_STATIC_DIR", "").strip() and _static_dir.is_dir():
    _assets = _static_dir / "assets"
    if _assets.is_dir():
        app.mount("/assets", StaticFiles(directory=str(_assets)), name="assets")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str):
        if full_path.startswith("studio/") or full_path.startswith(".well-known/"):
            raise HTTPException(status_code=404, detail="API endpoint not found")
        target = (_static_dir / full_path).resolve()
        if full_path and target.is_file() and _static_dir.resolve() in target.parents:
            return FileResponse(str(target))
        index_html = _static_dir / "index.html"
        if index_html.is_file():
            return FileResponse(str(index_html))
        raise HTTPException(status_code=404, detail="Frontend not built")
