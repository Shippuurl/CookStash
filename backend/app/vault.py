"""
Personal Cloud Backup + Private Vault Sharing + Approval + Material Requests (料单)
"""

from __future__ import annotations

import json
import secrets
import uuid
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, Field

from app.db import get_conn

router = APIRouter(prefix="/studio/api", tags=["vault-and-backup"])


def _require_member(authorization: str | None = Header(default=None)) -> dict:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="请先登录")
    token = authorization.removeprefix("Bearer ").strip()
    if not token:
        raise HTTPException(status_code=401, detail="无效登录凭证")
    with get_conn() as conn:
        row = conn.execute(
            """
            SELECT m.* FROM sessions s
            JOIN members m ON m.id = s.member_id
            WHERE s.token = ?
            """,
            (token,),
        ).fetchone()
    if not row:
        raise HTTPException(status_code=401, detail="登录已过期，请重新登录")
    keys = row.keys()
    return {
        "id": row["id"],
        "username": row["username"] or row["name"],
        "name": row["name"],
        "role": row["role"],
        "initials": row["initials"],
        "department": row["department"],
        "isAdmin": bool(row["is_admin"]),
        "avatarUrl": row["avatar_url"] if "avatar_url" in keys else "",
        "contactInfo": row["contact_info"] if "contact_info" in keys else "",
        "tradePlatform": (row["trade_platform"] if "trade_platform" in keys else "") or "第三方平台",
        "tradeHandle": row["trade_handle"] if "trade_handle" in keys else "",
        "tradeUrl": row["trade_url"] if "trade_url" in keys else "",
        "tradeNote": row["trade_note"] if "trade_note" in keys else "",
    }


def _row_to_member_dict(row) -> dict:
    keys = row.keys()
    return {
        "id": row["id"],
        "username": row["username"] or row["name"],
        "name": row["name"],
        "role": row["role"],
        "initials": row["initials"],
        "department": row["department"],
        "isAdmin": bool(row["is_admin"]),
        "avatarUrl": row["avatar_url"] if "avatar_url" in keys else "",
        "contactInfo": row["contact_info"] if "contact_info" in keys else "",
        "tradePlatform": (row["trade_platform"] if "trade_platform" in keys else "") or "第三方平台",
        "tradeHandle": row["trade_handle"] if "trade_handle" in keys else "",
        "tradeUrl": row["trade_url"] if "trade_url" in keys else "",
        "tradeNote": row["trade_note"] if "trade_note" in keys else "",
    }


def _now_str() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M")


# ---------------------------------------------------------------------------
# 1. Personal Asset Cloud Backup / Export & Import (scoped to current user)
# ---------------------------------------------------------------------------


@router.get("/backup/export")
def export_my_backup(member: dict = Depends(_require_member)) -> dict:
    uid = member["id"]
    with get_conn() as conn:
        bom_rows = conn.execute(
            "SELECT * FROM bom_items WHERE owner_id = ? ORDER BY lcsc_code, id", (uid,)
        ).fetchall()
        board_rows = conn.execute(
            "SELECT * FROM boards WHERE owner_id = ? ORDER BY updated_at DESC, id", (uid,)
        ).fetchall()
        fp_rows = conn.execute("SELECT * FROM footprints ORDER BY name").fetchall()
        pr_rows = conn.execute(
            "SELECT * FROM purchase_requests WHERE operator_id = ? ORDER BY updated_at DESC",
            (uid,),
        ).fetchall()

    return {
        "version": 1,
        "exportedAt": _now_str(),
        "owner": {
            "username": member["username"],
            "name": member["name"],
            "department": member["department"],
        },
        "bomItems": [
            {
                "lcscCode": r["lcsc_code"],
                "mpn": r["mpn"],
                "name": r["name"],
                "category": r["category"],
                "footprintName": r["footprint_name"],
                "quantity": r["quantity"],
                "safeMin": r["safe_min"],
                "location": r["location"],
                "jlcStock": r["jlc_stock"],
                "unitPrice": r["unit_price"],
                "currency": r["currency"],
                "priceTiers": json.loads(r["price_tiers_json"] or "[]"),
                "moq": r["moq"],
                "minIncrement": r["min_increment"],
                "jlcUpdatedAt": r["jlc_updated_at"],
                "syncStatus": r["sync_status"],
            }
            for r in bom_rows
        ],
        "boards": [
            {
                "name": r["name"],
                "revision": r["revision"],
                "productModel": r["product_model"],
                "mcu": r["mcu"],
                "layers": r["layers"],
                "dimensions": r["dimensions"],
                "bomVersion": r["bom_version"],
                "totalLines": r["total_lines"],
                "totalCostPerBoard": r["total_cost_per_board"],
                "status": r["status"],
                "notes": r["notes"],
                "bomPreview": json.loads(r["bom_preview_json"] or "[]"),
            }
            for r in board_rows
        ],
        "footprints": [
            {
                "name": r["name"],
                "category": r["category"],
                "pinCount": r["pin_count"],
                "dimensions": r["dimensions"],
                "pitch": r["pitch"],
                "edaLibrary": r["eda_library"],
                "has3dModel": bool(r["has_3d_model"]),
            }
            for r in fp_rows
        ],
        "purchaseRequests": [
            {
                "boardName": r["board_name"],
                "plannedQty": r["planned_qty"],
                "lcscCode": r["lcsc_code"],
                "name": r["name"],
                "footprint": r["footprint"],
                "qtyPerBoard": r["qty_per_board"],
                "currentStock": r["current_stock"],
                "shortageQty": r["shortage_qty"],
                "orderQty": r["order_qty"],
                "status": r["status"],
                "note": r["note"],
            }
            for r in pr_rows
        ],
    }


class BackupImportRequest(BaseModel):
    mode: Literal["merge", "replace"] = "merge"
    bomItems: list[dict] = Field(default_factory=list)
    boards: list[dict] = Field(default_factory=list)
    footprints: list[dict] = Field(default_factory=list)


@router.post("/backup/import")
def import_my_backup(
    payload: BackupImportRequest, member: dict = Depends(_require_member)
) -> dict:
    uid = member["id"]
    uname = member["name"]
    now = _now_str()
    today = now[:10]

    bom_imported = 0
    boards_imported = 0
    fp_imported = 0

    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")

        if payload.mode == "replace":
            # Only delete items/boards owned by current user (never touch other users)
            my_bom_ids = [
                r["id"]
                for r in conn.execute(
                    "SELECT id FROM bom_items WHERE owner_id = ?", (uid,)
                ).fetchall()
            ]
            if my_bom_ids:
                placeholders = ",".join("?" for _ in my_bom_ids)
                conn.execute(
                    f"DELETE FROM stock_adjustments WHERE item_id IN ({placeholders})",
                    my_bom_ids,
                )
                conn.execute(
                    f"DELETE FROM receipt_stock_lines WHERE stock_id IN ({placeholders})",
                    my_bom_ids,
                )
                conn.execute(
                    f"DELETE FROM bom_items WHERE id IN ({placeholders})",
                    my_bom_ids,
                )
            my_board_ids = [
                r["id"]
                for r in conn.execute(
                    "SELECT id FROM boards WHERE owner_id = ?", (uid,)
                ).fetchall()
            ]
            if my_board_ids:
                placeholders = ",".join("?" for _ in my_board_ids)
                conn.execute(
                    f"DELETE FROM board_builds WHERE board_id IN ({placeholders})",
                    my_board_ids,
                )
                conn.execute(
                    f"DELETE FROM board_bom_versions WHERE board_id IN ({placeholders})",
                    my_board_ids,
                )
                conn.execute(
                    f"DELETE FROM boards WHERE id IN ({placeholders})",
                    my_board_ids,
                )

        for item in payload.bomItems:
            code = str(item.get("lcscCode") or "").strip().upper()
            if not code:
                continue
            qty = max(0, int(item.get("quantity") or 0))
            existing = conn.execute(
                "SELECT id FROM bom_items WHERE owner_id = ? AND UPPER(lcsc_code) = ? LIMIT 1",
                (uid, code),
            ).fetchone()
            if existing:
                conn.execute(
                    """
                    UPDATE bom_items
                    SET mpn = ?, name = ?, category = ?, footprint_name = ?,
                        quantity = ?, safe_min = ?, location = ?, updated_at = ?,
                        jlc_stock = ?, unit_price = ?, currency = ?, price_tiers_json = ?,
                        moq = ?, min_increment = ?, jlc_updated_at = ?, sync_status = ?
                    WHERE id = ?
                    """,
                    (
                        str(item.get("mpn") or code),
                        str(item.get("name") or code),
                        str(item.get("category") or "云备份导入"),
                        str(item.get("footprintName") or "-"),
                        qty,
                        max(1, int(item.get("safeMin") or 5)),
                        str(item.get("location") or "个人料盒"),
                        now,
                        int(item.get("jlcStock") or 0),
                        float(item.get("unitPrice") or 0),
                        str(item.get("currency") or "CNY"),
                        json.dumps(item.get("priceTiers") or [], ensure_ascii=False),
                        max(1, int(item.get("moq") or 1)),
                        max(1, int(item.get("minIncrement") or 1)),
                        str(item.get("jlcUpdatedAt") or now),
                        str(item.get("syncStatus") or "pending"),
                        existing["id"],
                    ),
                )
            else:
                new_id = f"bom-{uuid.uuid4().hex[:12]}"
                conn.execute(
                    """
                    INSERT INTO bom_items (
                        id, owner_id, owner_name, lcsc_code, mpn, name, category,
                        footprint_name, quantity, safe_min, location, updated_at,
                        jlc_stock, unit_price, currency, price_tiers_json, moq,
                        min_increment, jlc_updated_at, sync_status
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        new_id,
                        uid,
                        uname,
                        code,
                        str(item.get("mpn") or code),
                        str(item.get("name") or code),
                        str(item.get("category") or "云备份导入"),
                        str(item.get("footprintName") or "-"),
                        qty,
                        max(1, int(item.get("safeMin") or 5)),
                        str(item.get("location") or "个人料盒"),
                        now,
                        int(item.get("jlcStock") or 0),
                        float(item.get("unitPrice") or 0),
                        str(item.get("currency") or "CNY"),
                        json.dumps(item.get("priceTiers") or [], ensure_ascii=False),
                        max(1, int(item.get("moq") or 1)),
                        max(1, int(item.get("minIncrement") or 1)),
                        str(item.get("jlcUpdatedAt") or now),
                        str(item.get("syncStatus") or "pending"),
                    ),
                )
            bom_imported += 1

        for brd in payload.boards:
            bname = str(brd.get("name") or "").strip()
            if not bname:
                continue
            rev = str(brd.get("revision") or "V1.0").strip()
            preview = brd.get("bomPreview") or []
            existing = conn.execute(
                "SELECT id FROM boards WHERE owner_id = ? AND name = ? AND revision = ? LIMIT 1",
                (uid, bname, rev),
            ).fetchone()
            if existing:
                conn.execute(
                    """
                    UPDATE boards
                    SET product_model = ?, mcu = ?, layers = ?, dimensions = ?,
                        bom_version = ?, total_lines = ?, notes = ?, updated_at = ?,
                        bom_preview_json = ?
                    WHERE id = ?
                    """,
                    (
                        str(brd.get("productModel") or "未归类型号"),
                        str(brd.get("mcu") or "-"),
                        max(1, int(brd.get("layers") or 4)),
                        str(brd.get("dimensions") or "-"),
                        str(brd.get("bomVersion") or "云备份"),
                        len(preview),
                        str(brd.get("notes") or ""),
                        today,
                        json.dumps(preview, ensure_ascii=False),
                        existing["id"],
                    ),
                )
            else:
                brd_id = f"brd-{uuid.uuid4().hex[:12]}"
                conn.execute(
                    """
                    INSERT INTO boards (
                        id, name, revision, product_model, mcu, layers, dimensions,
                        owner_id, owner_name, bom_version, total_lines, total_cost_per_board,
                        status, updated_at, notes, bom_preview_json
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '可用', ?, ?, ?)
                    """,
                    (
                        brd_id,
                        bname,
                        rev,
                        str(brd.get("productModel") or "未归类型号"),
                        str(brd.get("mcu") or "-"),
                        max(1, int(brd.get("layers") or 4)),
                        str(brd.get("dimensions") or "-"),
                        uid,
                        uname,
                        str(brd.get("bomVersion") or "云备份"),
                        len(preview),
                        today,
                        str(brd.get("notes") or ""),
                        json.dumps(preview, ensure_ascii=False),
                    ),
                )
                if preview:
                    conn.execute(
                        "INSERT INTO board_bom_versions (board_id, label, lines_json, created_at) VALUES (?, ?, ?, ?)",
                        (
                            brd_id,
                            str(brd.get("bomVersion") or "云备份"),
                            json.dumps(preview, ensure_ascii=False),
                            now,
                        ),
                    )
            boards_imported += 1

        for fp in payload.footprints:
            fp_name = str(fp.get("name") or "").strip()
            if not fp_name:
                continue
            if not conn.execute(
                "SELECT 1 FROM footprints WHERE name = ? LIMIT 1", (fp_name,)
            ).fetchone():
                conn.execute(
                    "INSERT INTO footprints VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)",
                    (
                        f"fp-{uuid.uuid4().hex[:10]}",
                        fp_name,
                        str(fp.get("category") or "IC 芯片"),
                        max(1, int(fp.get("pinCount") or 2)),
                        str(fp.get("dimensions") or "-"),
                        str(fp.get("pitch") or "-"),
                        str(fp.get("edaLibrary") or "两者均有"),
                        1 if fp.get("has3dModel", True) else 0,
                        today,
                    ),
                )
                fp_imported += 1

        conn.commit()

    return {
        "ok": True,
        "mode": payload.mode,
        "bomImported": bom_imported,
        "boardsImported": boards_imported,
        "footprintsImported": fp_imported,
    }


# ---------------------------------------------------------------------------
# 2. Private Vault Sharing Links, Third-Party Trade Profile & Approval
# ---------------------------------------------------------------------------


class ProfileUpdate(BaseModel):
    name: str | None = None
    department: str | None = None
    avatarUrl: str | None = None
    contactInfo: str | None = None
    tradePlatform: str | None = None
    tradeHandle: str | None = None
    tradeUrl: str | None = None
    tradeNote: str | None = None


@router.get("/profile")
def get_my_profile(member: dict = Depends(_require_member)) -> dict:
    return member


@router.put("/profile")
def update_my_profile(
    payload: ProfileUpdate, member: dict = Depends(_require_member)
) -> dict:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM members WHERE id = ?", (member["id"],)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="账号不存在")
        keys = row.keys()

        new_name = (
            payload.name.strip()[:40]
            if payload.name is not None and payload.name.strip()
            else row["name"]
        )
        new_initials = new_name[:1].upper() if new_name else row["initials"]
        new_dept = (
            payload.department.strip()[:40]
            if payload.department is not None
            else row["department"]
        )
        new_avatar = row["avatar_url"] if "avatar_url" in keys else ""
        if payload.avatarUrl is not None:
            av = payload.avatarUrl.strip()
            if av:
                if len(av) > 600_000:
                    raise HTTPException(status_code=400, detail="头像图片过大，请控制在 400KB 以内")
                if not (
                    av.startswith("data:image/png;base64,")
                    or av.startswith("data:image/jpeg;base64,")
                    or av.startswith("data:image/webp;base64,")
                    or av.startswith("data:image/gif;base64,")
                    or av.startswith("https://")
                    or av.startswith("/studio/api/media/")
                ):
                    raise HTTPException(status_code=400, detail="不支持的头像格式")
            new_avatar = av

        new_contact = (
            payload.contactInfo.strip()[:160]
            if payload.contactInfo is not None
            else (row["contact_info"] if "contact_info" in keys else "")
        )
        new_plat = (
            (payload.tradePlatform.strip()[:40] or "第三方平台")
            if payload.tradePlatform is not None
            else ((row["trade_platform"] if "trade_platform" in keys else "") or "第三方平台")
        )
        new_handle = (
            payload.tradeHandle.strip()[:80]
            if payload.tradeHandle is not None
            else (row["trade_handle"] if "trade_handle" in keys else "")
        )
        new_url = (
            payload.tradeUrl.strip()[:500]
            if payload.tradeUrl is not None
            else (row["trade_url"] if "trade_url" in keys else "")
        )
        new_note = (
            payload.tradeNote.strip()[:240]
            if payload.tradeNote is not None
            else (row["trade_note"] if "trade_note" in keys else "")
        )

        conn.execute(
            """
            UPDATE members
            SET name = ?, initials = ?, department = ?, avatar_url = ?, contact_info = ?,
                trade_platform = ?, trade_handle = ?, trade_url = ?, trade_note = ?
            WHERE id = ?
            """,
            (
                new_name,
                new_initials,
                new_dept,
                new_avatar,
                new_contact,
                new_plat,
                new_handle,
                new_url,
                new_note,
                member["id"],
            ),
        )
        now_iso = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        conn.execute(
            """
            INSERT INTO member_trade_profiles (
                member_id, wechat_or_im, trade_platform, trade_handle, trade_url,
                shipping_region, trade_notes, visibility_mode, updated_at
            ) VALUES (?, ?, ?, ?, ?, '', ?, 'friends_or_deal', ?)
            ON CONFLICT(member_id) DO UPDATE SET
                wechat_or_im = excluded.wechat_or_im,
                trade_platform = excluded.trade_platform,
                trade_handle = excluded.trade_handle,
                trade_url = excluded.trade_url,
                trade_notes = excluded.trade_notes,
                updated_at = excluded.updated_at
            """,
            (
                member["id"],
                new_contact,
                new_plat,
                new_handle,
                new_url,
                new_note,
                now_iso,
            ),
        )
        conn.commit()
        updated = conn.execute("SELECT * FROM members WHERE id = ?", (member["id"],)).fetchone()
    return _row_to_member_dict(updated)


class TradeProfileUpdate(BaseModel):
    tradePlatform: str = "第三方平台"
    tradeHandle: str = ""
    tradeUrl: str = ""
    tradeNote: str = ""


@router.get("/vault/trade-profile")
def get_my_trade_profile(member: dict = Depends(_require_member)) -> dict:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT trade_platform, trade_handle, trade_url, trade_note FROM members WHERE id = ?",
            (member["id"],),
        ).fetchone()
    return {
        "tradePlatform": (row["trade_platform"] if row else None) or "第三方平台",
        "tradeHandle": (row["trade_handle"] if row else None) or "",
        "tradeUrl": (row["trade_url"] if row else None) or "",
        "tradeNote": (row["trade_note"] if row else None) or "",
    }


@router.put("/vault/trade-profile")
def update_my_trade_profile(
    payload: TradeProfileUpdate, member: dict = Depends(_require_member)
) -> dict:
    plat = payload.tradePlatform.strip() or "第三方平台"
    with get_conn() as conn:
        conn.execute(
            """
            UPDATE members
            SET trade_platform = ?, trade_handle = ?, trade_url = ?, trade_note = ?
            WHERE id = ?
            """,
            (
                plat,
                payload.tradeHandle.strip(),
                payload.tradeUrl.strip(),
                payload.tradeNote.strip(),
                member["id"],
            ),
        )
        conn.commit()
    return {
        "tradePlatform": plat,
        "tradeHandle": payload.tradeHandle.strip(),
        "tradeUrl": payload.tradeUrl.strip(),
        "tradeNote": payload.tradeNote.strip(),
    }


class CreateInviteRequest(BaseModel):
    label: str = "我的私人料库分享"
    hidePrice: bool = True
    maxUses: int = 0


@router.get("/vault/invites")
def list_my_invites(member: dict = Depends(_require_member)) -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM vault_invites WHERE owner_id = ? ORDER BY created_at DESC",
            (member["id"],),
        ).fetchall()
    return [
        {
            "token": r["token"],
            "ownerId": r["owner_id"],
            "label": r["label"],
            "hidePrice": bool(r["hide_price"]),
            "maxUses": r["max_uses"],
            "usedCount": r["used_count"],
            "revoked": bool(r["revoked"]),
            "createdAt": r["created_at"],
        }
        for r in rows
    ]


@router.post("/vault/invites")
def create_invite(
    payload: CreateInviteRequest, member: dict = Depends(_require_member)
) -> dict:
    token = secrets.token_urlsafe(16)
    now = _now_str()
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO vault_invites (token, owner_id, label, hide_price, max_uses, used_count, revoked, created_at)
            VALUES (?, ?, ?, ?, ?, 0, 0, ?)
            """,
            (
                token,
                member["id"],
                payload.label.strip() or "私人料库分享",
                1 if payload.hidePrice else 0,
                max(0, int(payload.maxUses)),
                now,
            ),
        )
        conn.commit()
    return {
        "token": token,
        "ownerId": member["id"],
        "label": payload.label.strip() or "私人料库分享",
        "hidePrice": payload.hidePrice,
        "maxUses": max(0, int(payload.maxUses)),
        "usedCount": 0,
        "revoked": False,
        "createdAt": now,
    }


@router.post("/vault/invites/{token}/revoke")
def revoke_invite(token: str, member: dict = Depends(_require_member)) -> dict:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM vault_invites WHERE token = ? AND owner_id = ?",
            (token, member["id"]),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="分享链接不存在")
        conn.execute("UPDATE vault_invites SET revoked = 1 WHERE token = ?", (token,))
        conn.commit()
    return {"ok": True}


@router.get("/vault/invite-info/{token}")
def get_invite_info(token: str, member: dict = Depends(_require_member)) -> dict:
    with get_conn() as conn:
        inv = conn.execute(
            "SELECT * FROM vault_invites WHERE token = ?", (token,)
        ).fetchone()
        if not inv or inv["revoked"]:
            raise HTTPException(status_code=404, detail="该分享链接不存在或已作废")
        if inv["max_uses"] > 0 and inv["used_count"] >= inv["max_uses"]:
            raise HTTPException(status_code=410, detail="该分享链接已达到使用次数上限")
        owner = conn.execute(
            "SELECT id, username, name, department FROM members WHERE id = ?",
            (inv["owner_id"],),
        ).fetchone()
        if not owner:
            raise HTTPException(status_code=404, detail="料主账号不存在")
        part_count = conn.execute(
            "SELECT COUNT(*) FROM bom_items WHERE owner_id = ?", (owner["id"],)
        ).fetchone()[0]
        existing = conn.execute(
            "SELECT status FROM vault_memberships WHERE vault_owner_id = ? AND guest_id = ?",
            (owner["id"], member["id"]),
        ).fetchone()
    return {
        "token": inv["token"],
        "label": inv["label"],
        "ownerId": owner["id"],
        "ownerName": owner["name"],
        "ownerDepartment": owner["department"],
        "partCount": part_count,
        "isSelf": owner["id"] == member["id"],
        "membershipStatus": existing["status"] if existing else None,
    }


class ApplyVaultRequest(BaseModel):
    token: str
    applyNote: str = ""


@router.post("/vault/apply")
def apply_join_vault(
    payload: ApplyVaultRequest, member: dict = Depends(_require_member)
) -> dict:
    token = payload.token.strip()
    now = _now_str()
    with get_conn() as conn:
        inv = conn.execute(
            "SELECT * FROM vault_invites WHERE token = ?", (token,)
        ).fetchone()
        if not inv or inv["revoked"]:
            raise HTTPException(status_code=404, detail="分享链接不存在或已作废")
        if inv["max_uses"] > 0 and inv["used_count"] >= inv["max_uses"]:
            raise HTTPException(status_code=410, detail="分享链接已达到使用次数上限")
        owner_id = inv["owner_id"]
        if owner_id == member["id"]:
            raise HTTPException(status_code=400, detail="不能申请加入自己的私人料库")

        existing = conn.execute(
            "SELECT * FROM vault_memberships WHERE vault_owner_id = ? AND guest_id = ?",
            (owner_id, member["id"]),
        ).fetchone()
        if existing and existing["status"] == "approved":
            return {"ok": True, "status": "approved", "message": "你已在该料库中"}

        can_view_price = 0 if inv["hide_price"] else 1
        if existing:
            conn.execute(
                """
                UPDATE vault_memberships
                SET status = 'pending', apply_note = ?, can_view_price = ?, updated_at = ?
                WHERE id = ?
                """,
                (payload.applyNote.strip(), can_view_price, now, existing["id"]),
            )
            mid = existing["id"]
        else:
            mid = f"vm-{uuid.uuid4().hex[:12]}"
            conn.execute(
                """
                INSERT INTO vault_memberships (
                    id, vault_owner_id, guest_id, status, apply_note, can_view_price, created_at, updated_at
                ) VALUES (?, ?, ?, 'pending', ?, ?, ?, ?)
                """,
                (
                    mid,
                    owner_id,
                    member["id"],
                    payload.applyNote.strip(),
                    can_view_price,
                    now,
                    now,
                ),
            )
            conn.execute(
                "UPDATE vault_invites SET used_count = used_count + 1 WHERE token = ?",
                (token,),
            )
        conn.commit()
    return {"ok": True, "membershipId": mid, "status": "pending"}


@router.get("/vault/memberships")
def list_memberships(member: dict = Depends(_require_member)) -> dict:
    uid = member["id"]
    with get_conn() as conn:
        incoming_rows = conn.execute(
            """
            SELECT vm.*, m.username AS guest_username, m.name AS guest_name, m.department AS guest_dept
            FROM vault_memberships vm
            JOIN members m ON m.id = vm.guest_id
            WHERE vm.vault_owner_id = ?
            ORDER BY CASE vm.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, vm.updated_at DESC
            """,
            (uid,),
        ).fetchall()

        joined_rows = conn.execute(
            """
            SELECT vm.*, m.username AS owner_username, m.name AS owner_name, m.department AS owner_dept,
                   (SELECT COUNT(*) FROM bom_items b WHERE b.owner_id = vm.vault_owner_id) AS part_count
            FROM vault_memberships vm
            JOIN members m ON m.id = vm.vault_owner_id
            WHERE vm.guest_id = ?
            ORDER BY CASE vm.status WHEN 'approved' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END, vm.updated_at DESC
            """,
            (uid,),
        ).fetchall()

    return {
        "incoming": [
            {
                "id": r["id"],
                "vaultOwnerId": r["vault_owner_id"],
                "guestId": r["guest_id"],
                "guestUsername": r["guest_username"],
                "guestName": r["guest_name"],
                "guestDepartment": r["guest_dept"],
                "status": r["status"],
                "applyNote": r["apply_note"],
                "canViewPrice": bool(r["can_view_price"]),
                "createdAt": r["created_at"],
                "updatedAt": r["updated_at"],
            }
            for r in incoming_rows
        ],
        "joined": [
            {
                "id": r["id"],
                "vaultOwnerId": r["vault_owner_id"],
                "ownerUsername": r["owner_username"],
                "ownerName": r["owner_name"],
                "ownerDepartment": r["owner_dept"],
                "partCount": r["part_count"],
                "status": r["status"],
                "applyNote": r["apply_note"],
                "canViewPrice": bool(r["can_view_price"]),
                "createdAt": r["created_at"],
                "updatedAt": r["updated_at"],
            }
            for r in joined_rows
        ],
    }


class UpdateMembershipRequest(BaseModel):
    status: Literal["approved", "rejected", "revoked"] | None = None
    canViewPrice: bool | None = None


@router.patch("/vault/memberships/{membership_id}")
def update_membership(
    membership_id: str,
    payload: UpdateMembershipRequest,
    member: dict = Depends(_require_member),
) -> dict:
    now = _now_str()
    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM vault_memberships WHERE id = ? AND vault_owner_id = ?",
            (membership_id, member["id"]),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="授权记录不存在")
        new_status = payload.status if payload.status is not None else row["status"]
        new_price = (
            (1 if payload.canViewPrice else 0)
            if payload.canViewPrice is not None
            else row["can_view_price"]
        )
        conn.execute(
            "UPDATE vault_memberships SET status = ?, can_view_price = ?, updated_at = ? WHERE id = ?",
            (new_status, new_price, now, membership_id),
        )
        conn.commit()
    return {"ok": True, "id": membership_id, "status": new_status, "canViewPrice": bool(new_price)}


@router.get("/vault/{owner_id}/bom")
def list_shared_vault_bom(
    owner_id: str, member: dict = Depends(_require_member)
) -> dict:
    with get_conn() as conn:
        owner = conn.execute(
            "SELECT id, name, department, trade_platform, trade_handle, trade_url, trade_note FROM members WHERE id = ?",
            (owner_id,),
        ).fetchone()
        if not owner:
            raise HTTPException(status_code=404, detail="料主不存在")

        can_view_price = owner_id == member["id"]
        if owner_id != member["id"]:
            ms = conn.execute(
                "SELECT * FROM vault_memberships WHERE vault_owner_id = ? AND guest_id = ? AND status = 'approved'",
                (owner_id, member["id"]),
            ).fetchone()
            if not ms:
                raise HTTPException(status_code=403, detail="未获得该私人料库的访问授权")
            can_view_price = bool(ms["can_view_price"])

        rows = conn.execute(
            "SELECT * FROM bom_items WHERE owner_id = ? ORDER BY lcsc_code, id",
            (owner_id,),
        ).fetchall()

    items = []
    for r in rows:
        reserved = int(r["reserved_qty"] or 0)
        qty = int(r["quantity"] or 0)
        items.append(
            {
                "id": r["id"],
                "lcscCode": r["lcsc_code"],
                "mpn": r["mpn"],
                "name": r["name"],
                "category": r["category"],
                "footprintName": r["footprint_name"],
                "quantity": qty,
                "reservedQty": reserved,
                "availableQty": max(0, qty - reserved),
                "location": r["location"] if can_view_price else "料主私人库",
                "unitPrice": r["unit_price"] if can_view_price else None,
                "currency": r["currency"] if can_view_price else None,
            }
        )
    return {
        "ownerId": owner["id"],
        "ownerName": owner["name"],
        "ownerDepartment": owner["department"],
        "canViewPrice": can_view_price,
        "tradeProfile": {
            "tradePlatform": owner["trade_platform"] or "第三方平台",
            "tradeHandle": owner["trade_handle"] or "",
            "tradeUrl": owner["trade_url"] or "",
            "tradeNote": owner["trade_note"] or "",
        },
        "items": items,
    }


# ---------------------------------------------------------------------------
# 3. Material Requests / 料单 (with reserved_qty pre-allocation & fulfillment)
# ---------------------------------------------------------------------------


class MaterialRequestItemIn(BaseModel):
    bomItemId: str
    qty: int = Field(ge=1)


class CreateMaterialRequest(BaseModel):
    vaultOwnerId: str
    boardName: str = ""
    note: str = ""
    tradePlatform: str = "第三方平台"
    transferToRequester: bool = True
    items: list[MaterialRequestItemIn] = Field(min_length=1)


def _are_friends(conn, a: str, b: str) -> bool:
    if a == b:
        return True
    low, high = (a, b) if a < b else (b, a)
    row = conn.execute(
        "SELECT status FROM friendships WHERE user_low_id = ? AND user_high_id = ?",
        (low, high),
    ).fetchone()
    return bool(row and row["status"] == "accepted")


def _member_contact_card(conn, member_id: str, viewer_other_id: str | None = None) -> dict | None:
    row = conn.execute(
        """
        SELECT m.username, m.name, m.department, m.avatar_url, m.contact_info,
               m.trade_platform, m.trade_handle, m.trade_url, m.trade_note,
               tp.wechat_or_im, tp.trade_platform AS tp_platform, tp.trade_handle AS tp_handle,
               tp.trade_url AS tp_url, tp.shipping_region, tp.trade_notes AS tp_notes,
               tp.visibility_mode
        FROM members m
        LEFT JOIN member_trade_profiles tp ON tp.member_id = m.id
        WHERE m.id = ?
        """,
        (member_id,),
    ).fetchone()
    if not row:
        return None
    vis = row["visibility_mode"] or "friends_or_deal"
    if vis == "friends_only" and viewer_other_id and not _are_friends(conn, member_id, viewer_other_id):
        return None
    return {
        "username": row["username"] or row["name"],
        "name": row["name"],
        "department": row["department"],
        "avatarUrl": row["avatar_url"] or "",
        "contactInfo": (row["wechat_or_im"] if row["wechat_or_im"] is not None else row["contact_info"]) or "",
        "tradePlatform": (row["tp_platform"] or row["trade_platform"] or "第三方平台"),
        "tradeHandle": (row["tp_handle"] if row["tp_handle"] is not None else row["trade_handle"]) or "",
        "tradeUrl": (row["tp_url"] if row["tp_url"] is not None else row["trade_url"]) or "",
        "shippingRegion": row["shipping_region"] or "",
        "tradeNote": (row["tp_notes"] if row["tp_notes"] is not None else row["trade_note"]) or "",
    }


def _hydrate_requests(conn, rows) -> list[dict]:
    out = []
    for r in rows:
        item_rows = conn.execute(
            "SELECT * FROM material_request_items WHERE request_id = ? ORDER BY lcsc_code",
            (r["id"],),
        ).fetchall()
        keys = r.keys()
        unlocked = r["status"] in ("approved", "fulfilled")
        owner_account = _member_contact_card(conn, r["vault_owner_id"], r["requester_id"]) if unlocked else None
        requester_account = _member_contact_card(conn, r["requester_id"], r["vault_owner_id"]) if unlocked else None
        raw_link = r["trade_link"] if "trade_link" in keys else ""
        resolved_link = (
            (raw_link or (owner_account["tradeUrl"] if owner_account else ""))
            if (unlocked and owner_account)
            else ""
        )
        out.append(
            {
                "id": r["id"],
                "vaultOwnerId": r["vault_owner_id"],
                "ownerName": r["owner_name"],
                "requesterId": r["requester_id"],
                "requesterName": r["requester_name"],
                "boardName": r["board_name"],
                "note": r["note"],
                "status": r["status"],
                "ownerReply": r["owner_reply"],
                "tradePlatform": (r["trade_platform"] if "trade_platform" in keys else "") or "第三方平台",
                "tradeLink": resolved_link,
                "tradeOrderNo": r["trade_order_no"] if "trade_order_no" in keys else "",
                "contactUnlocked": unlocked,
                "ownerAccount": owner_account,
                "requesterAccount": requester_account,
                "transferToRequester": bool(r["transfer_to_requester"]),
                "createdAt": r["created_at"],
                "updatedAt": r["updated_at"],
                "items": [
                    {
                        "id": it["id"],
                        "bomItemId": it["bom_item_id"],
                        "lcscCode": it["lcsc_code"],
                        "mpn": it["mpn"],
                        "name": it["name"],
                        "footprintName": it["footprint_name"],
                        "requestedQty": it["requested_qty"],
                        "approvedQty": it["approved_qty"],
                    }
                    for it in item_rows
                ],
            }
        )
    return out


@router.get("/material-requests")
def list_material_requests(member: dict = Depends(_require_member)) -> dict:
    uid = member["id"]
    with get_conn() as conn:
        in_rows = conn.execute(
            """
            SELECT * FROM material_requests
            WHERE vault_owner_id = ?
            ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, updated_at DESC
            """,
            (uid,),
        ).fetchall()
        out_rows = conn.execute(
            """
            SELECT * FROM material_requests
            WHERE requester_id = ?
            ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, updated_at DESC
            """,
            (uid,),
        ).fetchall()
        return {
            "incoming": _hydrate_requests(conn, in_rows),
            "outgoing": _hydrate_requests(conn, out_rows),
        }


@router.post("/material-requests")
def create_material_request(
    payload: CreateMaterialRequest, member: dict = Depends(_require_member)
) -> dict:
    now = _now_str()
    owner_id = payload.vaultOwnerId.strip()
    if owner_id == member["id"]:
        raise HTTPException(status_code=400, detail="无需向自己的料库发料单")

    with get_conn() as conn:
        ms = conn.execute(
            "SELECT 1 FROM vault_memberships WHERE vault_owner_id = ? AND guest_id = ? AND status = 'approved'",
            (owner_id, member["id"]),
        ).fetchone()
        if not ms:
            raise HTTPException(status_code=403, detail="需先获料主同意加入私人料库后才能申请用料")
        owner = conn.execute(
            "SELECT id, name, trade_platform, trade_url FROM members WHERE id = ?", (owner_id,)
        ).fetchone()
        if not owner:
            raise HTTPException(status_code=404, detail="料主不存在")

        resolved_items = []
        for entry in payload.items:
            bom = conn.execute(
                "SELECT * FROM bom_items WHERE id = ? AND owner_id = ?",
                (entry.bomItemId, owner_id),
            ).fetchone()
            if not bom:
                raise HTTPException(status_code=404, detail=f"物料不存在：{entry.bomItemId}")
            avail = max(0, int(bom["quantity"]) - int(bom["reserved_qty"] or 0))
            if entry.qty > avail:
                raise HTTPException(
                    status_code=400,
                    detail=f"{bom['lcsc_code']} ({bom['mpn']}) 可用余量不足（可申请 {avail}，申请 {entry.qty}）",
                )
            resolved_items.append((bom, entry.qty))

        req_id = f"mr-{uuid.uuid4().hex[:12]}"
        plat = payload.tradePlatform.strip() or (owner["trade_platform"] or "第三方平台")
        conn.execute(
            """
            INSERT INTO material_requests (
                id, vault_owner_id, requester_id, requester_name, owner_name,
                board_name, note, status, owner_reply, trade_platform, trade_link,
                trade_order_no, transfer_to_requester, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', '', ?, '', '', ?, ?, ?)
            """,
            (
                req_id,
                owner_id,
                member["id"],
                member["name"],
                owner["name"],
                payload.boardName.strip(),
                payload.note.strip(),
                plat,
                1 if payload.transferToRequester else 0,
                now,
                now,
            ),
        )
        for bom, qty in resolved_items:
            conn.execute(
                """
                INSERT INTO material_request_items (
                    id, request_id, bom_item_id, lcsc_code, mpn, name,
                    footprint_name, requested_qty, approved_qty
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    f"mri-{uuid.uuid4().hex[:12]}",
                    req_id,
                    bom["id"],
                    bom["lcsc_code"],
                    bom["mpn"],
                    bom["name"],
                    bom["footprint_name"],
                    qty,
                    qty,
                ),
            )
        conn.commit()
        created = conn.execute(
            "SELECT * FROM material_requests WHERE id = ?", (req_id,)
        ).fetchall()
        return _hydrate_requests(conn, created)[0]


class MaterialRequestDecision(BaseModel):
    action: Literal["approve", "reject", "fulfill", "cancel"]
    ownerReply: str = ""
    tradeLink: str | None = None
    transferToRequester: bool | None = None


class TradeOrderPatch(BaseModel):
    tradePlatform: str | None = None
    tradeLink: str | None = None
    tradeOrderNo: str | None = None


@router.patch("/material-requests/{request_id}/trade")
def patch_material_request_trade(
    request_id: str,
    payload: TradeOrderPatch,
    member: dict = Depends(_require_member),
) -> dict:
    now = _now_str()
    with get_conn() as conn:
        req = conn.execute(
            "SELECT * FROM material_requests WHERE id = ?", (request_id,)
        ).fetchone()
        if not req:
            raise HTTPException(status_code=404, detail="料单不存在")
        if member["id"] not in (req["vault_owner_id"], req["requester_id"]):
            raise HTTPException(status_code=403, detail="无权更新该料单的第三方交易信息")
        new_plat = (
            payload.tradePlatform.strip()
            if payload.tradePlatform is not None and payload.tradePlatform.strip()
            else req["trade_platform"]
        )
        new_link = payload.tradeLink.strip() if payload.tradeLink is not None else req["trade_link"]
        new_order = payload.tradeOrderNo.strip() if payload.tradeOrderNo is not None else req["trade_order_no"]
        conn.execute(
            """
            UPDATE material_requests
            SET trade_platform = ?, trade_link = ?, trade_order_no = ?, updated_at = ?
            WHERE id = ?
            """,
            (new_plat, new_link, new_order, now, request_id),
        )
        conn.commit()
        updated = conn.execute(
            "SELECT * FROM material_requests WHERE id = ?", (request_id,)
        ).fetchall()
        return _hydrate_requests(conn, updated)[0]


@router.post("/material-requests/{request_id}/decision")
def decide_material_request(
    request_id: str,
    payload: MaterialRequestDecision,
    member: dict = Depends(_require_member),
) -> dict:
    now = _now_str()
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        req = conn.execute(
            "SELECT * FROM material_requests WHERE id = ?", (request_id,)
        ).fetchone()
        if not req:
            raise HTTPException(status_code=404, detail="料单不存在")

        is_owner = req["vault_owner_id"] == member["id"]
        is_requester = req["requester_id"] == member["id"]
        if payload.action in ("approve", "reject", "fulfill") and not is_owner:
            raise HTTPException(status_code=403, detail="仅料主可执行此审批/发料操作")
        if payload.action == "cancel" and not (is_owner or is_requester):
            raise HTTPException(status_code=403, detail="无权取消该料单")

        items = conn.execute(
            "SELECT * FROM material_request_items WHERE request_id = ?", (request_id,)
        ).fetchall()
        cur_status = req["status"]

        if payload.action == "approve":
            if cur_status != "pending":
                raise HTTPException(status_code=400, detail="仅待审批料单可同意")
            for it in items:
                bom = conn.execute(
                    "SELECT * FROM bom_items WHERE id = ?", (it["bom_item_id"],)
                ).fetchone()
                if not bom:
                    raise HTTPException(status_code=404, detail=f"料号 {it['lcsc_code']} 已不存在")
                avail = max(0, int(bom["quantity"]) - int(bom["reserved_qty"] or 0))
                need = int(it["approved_qty"] or it["requested_qty"])
                if need > avail:
                    raise HTTPException(
                        status_code=400,
                        detail=f"{it['lcsc_code']} 可用余量不足以预占（余 {avail}/需 {need}）",
                    )
                conn.execute(
                    "UPDATE bom_items SET reserved_qty = reserved_qty + ? WHERE id = ?",
                    (need, bom["id"]),
                )
            new_link = payload.tradeLink.strip() if payload.tradeLink is not None else req["trade_link"]
            conn.execute(
                "UPDATE material_requests SET status = 'approved', owner_reply = ?, trade_link = ?, updated_at = ? WHERE id = ?",
                (payload.ownerReply.strip(), new_link, now, request_id),
            )

        elif payload.action == "reject":
            if cur_status != "pending":
                raise HTTPException(status_code=400, detail="仅待审批料单可拒绝")
            conn.execute(
                "UPDATE material_requests SET status = 'rejected', owner_reply = ?, updated_at = ? WHERE id = ?",
                (payload.ownerReply.strip(), now, request_id),
            )

        elif payload.action == "cancel":
            if cur_status not in ("pending", "approved"):
                raise HTTPException(status_code=400, detail="当前状态不可取消")
            if cur_status == "approved":
                for it in items:
                    need = int(it["approved_qty"] or it["requested_qty"])
                    conn.execute(
                        "UPDATE bom_items SET reserved_qty = MAX(0, reserved_qty - ?) WHERE id = ?",
                        (need, it["bom_item_id"]),
                    )
            conn.execute(
                "UPDATE material_requests SET status = 'cancelled', updated_at = ? WHERE id = ?",
                (now, request_id),
            )

        elif payload.action == "fulfill":
            if cur_status not in ("pending", "approved"):
                raise HTTPException(status_code=400, detail="该料单已完成或已关闭")
            do_transfer = (
                payload.transferToRequester
                if payload.transferToRequester is not None
                else bool(req["transfer_to_requester"])
            )
            for it in items:
                bom = conn.execute(
                    "SELECT * FROM bom_items WHERE id = ?", (it["bom_item_id"],)
                ).fetchone()
                if not bom:
                    continue
                need = int(it["approved_qty"] or it["requested_qty"])
                before_qty = int(bom["quantity"])
                if cur_status == "pending":
                    avail = max(0, before_qty - int(bom["reserved_qty"] or 0))
                    if need > avail:
                        raise HTTPException(
                            status_code=400,
                            detail=f"{it['lcsc_code']} 可用库存不足（余 {avail}/需 {need}）",
                        )
                else:
                    if need > before_qty:
                        raise HTTPException(
                            status_code=400,
                            detail=f"{it['lcsc_code']} 实物库存不足（余 {before_qty}/需 {need}）",
                        )
                after_qty = before_qty - need
                if cur_status == "approved":
                    conn.execute(
                        "UPDATE bom_items SET quantity = ?, reserved_qty = MAX(0, reserved_qty - ?), updated_at = ? WHERE id = ?",
                        (after_qty, need, now, bom["id"]),
                    )
                else:
                    conn.execute(
                        "UPDATE bom_items SET quantity = ?, updated_at = ? WHERE id = ?",
                        (after_qty, now, bom["id"]),
                    )
                conn.execute(
                    """
                    INSERT INTO stock_adjustments (id, item_id, operator_id, reason, before_qty, after_qty, note, created_at)
                    VALUES (?, ?, ?, '料单发料', ?, ?, ?, ?)
                    """,
                    (
                        f"adj-{uuid.uuid4().hex[:12]}",
                        bom["id"],
                        member["id"],
                        before_qty,
                        after_qty,
                        f"发料给 {req['requester_name']}（料单 {request_id}）",
                        now,
                    ),
                )

                if do_transfer:
                    dest = conn.execute(
                        "SELECT id FROM bom_items WHERE owner_id = ? AND UPPER(lcsc_code) = ? LIMIT 1",
                        (req["requester_id"], it["lcsc_code"].upper()),
                    ).fetchone()
                    if dest:
                        conn.execute(
                            "UPDATE bom_items SET quantity = quantity + ?, updated_at = ? WHERE id = ?",
                            (need, now, dest["id"]),
                        )
                    else:
                        conn.execute(
                            """
                            INSERT INTO bom_items (
                                id, owner_id, owner_name, lcsc_code, mpn, name, category,
                                footprint_name, quantity, safe_min, location, updated_at,
                                jlc_stock, unit_price, currency, price_tiers_json, moq,
                                min_increment, jlc_updated_at, sync_status
                            ) VALUES (?, ?, ?, ?, ?, ?, '料单转入', ?, ?, 5, ?, ?, ?, 0, 'CNY', '[]', 1, 1, '来自共享料库', 'pending')
                            """,
                            (
                                f"bom-{uuid.uuid4().hex[:12]}",
                                req["requester_id"],
                                req["requester_name"],
                                bom["lcsc_code"],
                                bom["mpn"],
                                bom["name"],
                                bom["footprint_name"],
                                need,
                                f"来自 {req['owner_name']} 料单",
                                now,
                                bom["jlc_stock"],
                            ),
                        )

            conn.execute(
                """
                UPDATE material_requests
                SET status = 'fulfilled', owner_reply = ?, transfer_to_requester = ?, updated_at = ?
                WHERE id = ?
                """,
                (
                    payload.ownerReply.strip() or req["owner_reply"],
                    1 if do_transfer else 0,
                    now,
                    request_id,
                ),
            )

        conn.commit()
        updated = conn.execute(
            "SELECT * FROM material_requests WHERE id = ?", (request_id,)
        ).fetchall()
        return _hydrate_requests(conn, updated)[0]
