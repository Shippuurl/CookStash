"""
料场（Component Demand Plaza）与料理人匹配路由。
- 缺料单内的料号强制校验必须存在于立创元件目录中。
- 料场阶段不暴露任何账号联系方式/交易链接，须发送配料单并获对方同意后解锁。
"""

from __future__ import annotations

import json
import uuid

from fastapi import APIRouter, Body, Depends, HTTPException
from pydantic import BaseModel, Field

from app import catalog
from app.db import get_conn
from app.planning import load_selection, stock_plan
from app.vault import _now_str, _require_member

router = APIRouter(prefix="/studio/api/market", tags=["material-market"])


def _load_chef_stock_map(conn, chef_id: str) -> dict[str, dict]:
    """Return lcsc_code -> {avail, bomItemId, mpn, name, footprintName, lots} for a single chef."""
    rows = conn.execute(
        """
        SELECT id, lcsc_code, mpn, name, footprint_name, quantity, COALESCE(reserved_qty, 0) AS reserved_qty
        FROM bom_items
        WHERE owner_id = ?
        ORDER BY (quantity - COALESCE(reserved_qty, 0)) DESC, id
        """,
        (chef_id,),
    ).fetchall()
    result: dict[str, dict] = {}
    for r in rows:
        code = str(r["lcsc_code"]).strip().upper()
        avail = max(0, int(r["quantity"] or 0) - int(r["reserved_qty"] or 0))
        if avail <= 0:
            continue
        lot = {
            "bomItemId": r["id"],
            "avail": avail,
            "mpn": r["mpn"],
            "name": r["name"],
            "footprintName": r["footprint_name"],
        }
        if code not in result:
            result[code] = {
                "avail": avail,
                "bomItemId": r["id"],
                "mpn": r["mpn"],
                "name": r["name"],
                "footprintName": r["footprint_name"],
                "lots": [lot],
            }
        else:
            result[code]["avail"] += avail
            result[code]["lots"].append(lot)
    return result


def _match_demand_against_stock(items: list[dict], stock_map: dict[str, dict]) -> dict:
    total = len(items)
    if total == 0:
        return {
            "totalItems": 0,
            "fullMatchedCount": 0,
            "partialMatchedCount": 0,
            "matchScorePct": 0.0,
            "evaluatedItems": [],
            "suppliedItems": [],
        }

    full_cnt = 0
    partial_cnt = 0
    score_sum = 0.0
    evaluated = []
    supplied = []

    for it in items:
        code = str(it["lcscCode"]).strip().upper()
        need = int(it["needQty"])
        st = stock_map.get(code)
        avail = st["avail"] if st else 0
        if avail >= need:
            full_cnt += 1
            score_sum += 1.0
            state = "full"
        elif avail > 0:
            partial_cnt += 1
            score_sum += avail / need
            state = "partial"
        else:
            state = "none"

        evaluated.append(
            {
                **it,
                "myAvailableQty": avail,
                "myBomItemId": st["bomItemId"] if st else None,
                "matchState": state,
            }
        )
        if avail > 0 and st:
            remaining = min(need, avail)
            for lot in st["lots"]:
                if remaining <= 0:
                    break
                take = min(remaining, lot["avail"])
                if take <= 0:
                    continue
                supplied.append(
                    {
                        "bomItemId": lot["bomItemId"],
                        "lcscCode": code,
                        "mpn": it["mpn"] or lot["mpn"],
                        "name": it["name"] or lot["name"],
                        "footprintName": it["footprintName"] or lot["footprintName"],
                        "needQty": need,
                        "supplyQty": take,
                    }
                )
                remaining -= take

    return {
        "totalItems": total,
        "fullMatchedCount": full_cnt,
        "partialMatchedCount": partial_cnt,
        "matchScorePct": round((score_sum / total) * 100.0, 1),
        "evaluatedItems": evaluated,
        "suppliedItems": supplied,
    }


def _find_matching_chefs_for_items(conn, requester_id: str, items: list[dict]) -> list[dict]:
    """Scan other accounts' inventories to find matched chefs (never returns contact/account info)."""
    if not items:
        return []
    chefs = conn.execute(
        "SELECT id, name, department FROM members WHERE id != ?",
        (requester_id,),
    ).fetchall()
    matched_chefs = []
    for ch in chefs:
        smap = _load_chef_stock_map(conn, ch["id"])
        if not smap:
            continue
        m = _match_demand_against_stock(items, smap)
        if m["fullMatchedCount"] > 0 or m["partialMatchedCount"] > 0:
            matched_chefs.append(
                {
                    "chefId": ch["id"],
                    "chefName": ch["name"],
                    "department": ch["department"],
                    "fullMatchedCount": m["fullMatchedCount"],
                    "partialMatchedCount": m["partialMatchedCount"],
                    "totalItems": m["totalItems"],
                    "matchScorePct": m["matchScorePct"],
                }
            )
    matched_chefs.sort(
        key=lambda x: (x["matchScorePct"], x["fullMatchedCount"]), reverse=True
    )
    return matched_chefs[:10]


def _load_demand_items(conn, demand_id: str) -> list[dict]:
    rows = conn.execute(
        "SELECT * FROM market_demand_items WHERE demand_id = ? ORDER BY lcsc_code",
        (demand_id,),
    ).fetchall()
    return [
        {
            "id": r["id"],
            "lcscCode": r["lcsc_code"],
            "mpn": r["mpn"],
            "name": r["name"],
            "footprintName": r["footprint_name"],
            "needQty": r["need_qty"],
        }
        for r in rows
    ]


def _row_to_offer(r) -> dict:
    """Never expose tradeHandle, tradeLink, or contact info in 料场."""
    return {
        "id": r["id"],
        "demandId": r["demand_id"],
        "chefId": r["chef_id"],
        "chefName": r["chef_name"],
        "matchedCount": r["matched_count"],
        "totalItems": r["total_items"],
        "matchRate": r["match_rate"],
        "suppliedItems": json.loads(r["supplied_items_json"] or "[]"),
        "quotedPriceCny": r["quoted_price_cny"],
        "tradePlatform": r["trade_platform"] or "第三方平台",
        "message": r["message"],
        "status": r["status"],
        "materialRequestId": r["material_request_id"],
        "createdAt": r["created_at"],
    }


class ValidateCodesRequest(BaseModel):
    codes: list[str] = Field(default_factory=list)


@router.post("/validate-codes")
def validate_market_codes(
    payload: ValidateCodesRequest, member: dict = Depends(_require_member)
) -> dict:
    cleaned = []
    seen = set()
    for raw in payload.codes:
        c = str(raw).strip().upper()
        if c and c not in seen:
            seen.add(c)
            cleaned.append(c)
    with get_conn() as conn:
        found = catalog.lookup_catalog_codes(cleaned, studio_conn=conn)
    valid = [found[c] for c in cleaned if c in found]
    invalid = [c for c in cleaned if c not in found]
    return {"valid": valid, "invalid": invalid}


class DemandItemIn(BaseModel):
    lcscCode: str
    mpn: str = ""
    name: str = ""
    footprintName: str = "-"
    needQty: int = Field(ge=1)


class CreateDemandRequest(BaseModel):
    title: str = ""
    tradePlatform: str = "第三方平台"
    note: str = ""
    items: list[DemandItemIn] | None = None
    boardId: str | None = None
    plannedQty: int = Field(default=1, ge=1)
    boards: dict[str, int] | None = None
    skipInvalid: bool = False


@router.post("/demands")
def publish_demand(
    payload: CreateDemandRequest, member: dict = Depends(_require_member)
) -> dict:
    now = _now_str()
    candidates: list[dict] = []

    with get_conn() as conn:
        if payload.boards:
            selection = load_selection(conn, payload.boards, member["id"])
            plan = stock_plan(conn, selection, member["id"])
            for line in plan:
                if line["short"] > 0:
                    candidates.append(
                        {
                            "lcscCode": str(line["lcscCode"]).strip().upper(),
                            "mpn": line["name"],
                            "name": line["name"],
                            "footprintName": line["footprint"],
                            "needQty": int(line["short"]),
                        }
                    )
        elif payload.boardId:
            selection = load_selection(conn, {payload.boardId: payload.plannedQty}, member["id"])
            plan = stock_plan(conn, selection, member["id"])
            for line in plan:
                if line["short"] > 0:
                    candidates.append(
                        {
                            "lcscCode": str(line["lcscCode"]).strip().upper(),
                            "mpn": line["name"],
                            "name": line["name"],
                            "footprintName": line["footprint"],
                            "needQty": int(line["short"]),
                        }
                    )
        elif payload.items:
            agg: dict[str, dict] = {}
            for it in payload.items:
                code = it.lcscCode.strip().upper()
                if not code:
                    continue
                if code not in agg:
                    agg[code] = {
                        "lcscCode": code,
                        "mpn": it.mpn.strip() or code,
                        "name": it.name.strip() or it.mpn.strip() or code,
                        "footprintName": it.footprintName.strip() or "-",
                        "needQty": 0,
                    }
                agg[code]["needQty"] += int(it.needQty)
            candidates = list(agg.values())

        if not candidates:
            raise HTTPException(status_code=400, detail="没有需要发布的缺料条目")

        # Strict validation: every item in a demand MUST exist in the LCSC component catalog
        catalog_map = catalog.lookup_catalog_codes(
            [c["lcscCode"] for c in candidates], studio_conn=conn
        )
        invalid_codes = [c["lcscCode"] for c in candidates if c["lcscCode"] not in catalog_map]
        if invalid_codes and not payload.skipInvalid:
            preview = "、".join(invalid_codes[:8])
            more = f" 等 {len(invalid_codes)} 项" if len(invalid_codes) > 8 else ""
            raise HTTPException(
                status_code=400,
                detail=f"缺料单只能发布立创元件目录中存在的物料，以下料号不在目录中：{preview}{more}",
            )

        normalized: list[dict] = []
        for c in candidates:
            cat = catalog_map.get(c["lcscCode"])
            if not cat:
                continue
            model = str(cat.get("model") or c["mpn"] or c["lcscCode"]).strip()
            pkg = str(cat.get("package") or c["footprintName"] or "-").strip() or "-"
            normalized.append(
                {
                    "lcscCode": c["lcscCode"],
                    "mpn": model,
                    "name": model,
                    "footprintName": pkg,
                    "needQty": c["needQty"],
                }
            )

        if not normalized:
            raise HTTPException(
                status_code=400,
                detail="没有在立创元件目录中匹配到的可发布缺料条目",
            )

        title = payload.title.strip() or f"寻料单 · 共 {len(normalized)} 种元器件"
        demand_id = f"md-{uuid.uuid4().hex[:12]}"
        conn.execute(
            """
            INSERT INTO market_demands (
                id, requester_id, requester_name, title, trade_platform, note,
                status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?)
            """,
            (
                demand_id,
                member["id"],
                member["name"],
                title,
                payload.tradePlatform.strip() or "第三方平台",
                payload.note.strip(),
                now,
                now,
            ),
        )
        for it in normalized:
            conn.execute(
                """
                INSERT INTO market_demand_items (
                    id, demand_id, lcsc_code, mpn, name, footprint_name, need_qty
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    f"mdi-{uuid.uuid4().hex[:12]}",
                    demand_id,
                    it["lcscCode"],
                    it["mpn"],
                    it["name"],
                    it["footprintName"],
                    it["needQty"],
                ),
            )
        conn.commit()
        matched_chefs = _find_matching_chefs_for_items(conn, member["id"], normalized)

    return {
        "ok": True,
        "id": demand_id,
        "title": title,
        "itemCount": len(normalized),
        "skippedInvalidCodes": invalid_codes,
        "matchedChefsCount": len(matched_chefs),
        "matchedChefs": matched_chefs,
    }


class FromProcurementRequest(BaseModel):
    title: str = ""
    note: str = ""
    tradePlatform: str = "第三方平台"
    skipInvalid: bool = True


@router.post("/demands/from-procurement")
def publish_demand_from_procurement(
    payload: FromProcurementRequest = Body(default_factory=FromProcurementRequest),
    member: dict = Depends(_require_member),
) -> dict:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM purchase_requests WHERE operator_id = ? AND status = '待确认'",
            (member["id"],),
        ).fetchall()
    if not rows:
        raise HTTPException(status_code=400, detail="当前「待确认采购」里没有待确认缺料")

    items = [
        DemandItemIn(
            lcscCode=r["lcsc_code"],
            mpn=r["name"],
            name=r["name"],
            footprintName=r["footprint"],
            needQty=max(1, int(r["order_qty"] or r["shortage_qty"] or 1)),
        )
        for r in rows
    ]
    return publish_demand(
        CreateDemandRequest(
            title=payload.title.strip() or f"寻料单 · {len(items)} 种元器件",
            tradePlatform=payload.tradePlatform,
            note=payload.note.strip(),
            items=items,
            skipInvalid=payload.skipInvalid,
        ),
        member=member,
    )


@router.get("/demands/recommended")
def list_recommended_demands(
    only_matched: bool = False,
    member: dict = Depends(_require_member),
) -> list[dict]:
    """Smart-ranked demands pushed to the current user as a 料理人."""
    uid = member["id"]
    with get_conn() as conn:
        my_stock = _load_chef_stock_map(conn, uid)
        demand_rows = conn.execute(
            """
            SELECT * FROM market_demands
            WHERE status = 'open' AND requester_id != ?
            ORDER BY created_at DESC
            """,
            (uid,),
        ).fetchall()

        results = []
        for d in demand_rows:
            items = _load_demand_items(conn, d["id"])
            match = _match_demand_against_stock(items, my_stock)
            if only_matched and match["matchScorePct"] <= 0:
                continue
            offer_count = conn.execute(
                "SELECT COUNT(*) FROM market_offers WHERE demand_id = ?", (d["id"],)
            ).fetchone()[0]
            my_offer_row = conn.execute(
                "SELECT * FROM market_offers WHERE demand_id = ? AND chef_id = ?",
                (d["id"], uid),
            ).fetchone()
            results.append(
                {
                    "id": d["id"],
                    "requesterId": d["requester_id"],
                    "requesterName": d["requester_name"],
                    "title": d["title"],
                    "tradePlatform": d["trade_platform"] or "第三方平台",
                    "note": d["note"],
                    "status": d["status"],
                    "createdAt": d["created_at"],
                    "offerCount": offer_count,
                    "totalItems": match["totalItems"],
                    "fullMatchedCount": match["fullMatchedCount"],
                    "partialMatchedCount": match["partialMatchedCount"],
                    "matchScorePct": match["matchScorePct"],
                    "items": match["evaluatedItems"],
                    "myOffer": _row_to_offer(my_offer_row) if my_offer_row else None,
                }
            )

    results.sort(
        key=lambda x: (x["matchScorePct"], x["fullMatchedCount"], x["createdAt"]),
        reverse=True,
    )
    return results


@router.get("/demands/mine")
def list_my_demands(member: dict = Depends(_require_member)) -> list[dict]:
    uid = member["id"]
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT * FROM market_demands
            WHERE requester_id = ?
            ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'matched' THEN 1 ELSE 2 END, created_at DESC
            """,
            (uid,),
        ).fetchall()
        out = []
        for d in rows:
            items = _load_demand_items(conn, d["id"])
            offer_rows = conn.execute(
                "SELECT * FROM market_offers WHERE demand_id = ? ORDER BY match_rate DESC, created_at DESC",
                (d["id"],),
            ).fetchall()
            auto_chefs = (
                _find_matching_chefs_for_items(conn, uid, items)
                if d["status"] == "open"
                else []
            )
            out.append(
                {
                    "id": d["id"],
                    "title": d["title"],
                    "tradePlatform": d["trade_platform"] or "第三方平台",
                    "note": d["note"],
                    "status": d["status"],
                    "createdAt": d["created_at"],
                    "updatedAt": d["updated_at"],
                    "items": items,
                    "offers": [_row_to_offer(o) for o in offer_rows],
                    "autoMatchedChefs": auto_chefs,
                }
            )
    return out


@router.post("/demands/{demand_id}/close")
def close_my_demand(demand_id: str, member: dict = Depends(_require_member)) -> dict:
    now = _now_str()
    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM market_demands WHERE id = ? AND requester_id = ?",
            (demand_id, member["id"]),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="料场需求单不存在")
        conn.execute(
            "UPDATE market_demands SET status = 'closed', updated_at = ? WHERE id = ?",
            (now, demand_id),
        )
        conn.commit()
    return {"ok": True}


class CreateOfferRequest(BaseModel):
    quotedPriceCny: float | None = None
    message: str = ""


@router.post("/demands/{demand_id}/offer")
def submit_chef_offer(
    demand_id: str,
    payload: CreateOfferRequest,
    member: dict = Depends(_require_member),
) -> dict:
    now = _now_str()
    uid = member["id"]
    with get_conn() as conn:
        demand = conn.execute(
            "SELECT * FROM market_demands WHERE id = ?", (demand_id,)
        ).fetchone()
        if not demand or demand["status"] != "open":
            raise HTTPException(status_code=404, detail="该料场需求单不存在或已关闭")
        if demand["requester_id"] == uid:
            raise HTTPException(status_code=400, detail="不能接自己发布的缺料单")

        items = _load_demand_items(conn, demand_id)
        my_stock = _load_chef_stock_map(conn, uid)
        match = _match_demand_against_stock(items, my_stock)
        if not match["suppliedItems"]:
            raise HTTPException(status_code=400, detail="你的库存中暂未匹配到该需求单的任何现货")

        me_row = conn.execute(
            "SELECT trade_platform FROM members WHERE id = ?",
            (uid,),
        ).fetchone()
        plat = (me_row["trade_platform"] if me_row else None) or demand["trade_platform"] or "第三方平台"

        existing = conn.execute(
            "SELECT id FROM market_offers WHERE demand_id = ? AND chef_id = ?",
            (demand_id, uid),
        ).fetchone()
        supplied_json = json.dumps(match["suppliedItems"], ensure_ascii=False)
        if existing:
            offer_id = existing["id"]
            conn.execute(
                """
                UPDATE market_offers
                SET matched_count = ?, total_items = ?, match_rate = ?,
                    supplied_items_json = ?, quoted_price_cny = ?,
                    trade_platform = ?, trade_handle = '', trade_link = '',
                    message = ?, status = 'offered'
                WHERE id = ?
                """,
                (
                    match["fullMatchedCount"] + match["partialMatchedCount"],
                    match["totalItems"],
                    match["matchScorePct"],
                    supplied_json,
                    payload.quotedPriceCny,
                    plat,
                    payload.message.strip(),
                    offer_id,
                ),
            )
        else:
            offer_id = f"mo-{uuid.uuid4().hex[:12]}"
            conn.execute(
                """
                INSERT INTO market_offers (
                    id, demand_id, chef_id, chef_name, matched_count, total_items,
                    match_rate, supplied_items_json, quoted_price_cny,
                    trade_platform, trade_handle, trade_link, message, status,
                    material_request_id, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, 'offered', '', ?)
                """,
                (
                    offer_id,
                    demand_id,
                    uid,
                    member["name"],
                    match["fullMatchedCount"] + match["partialMatchedCount"],
                    match["totalItems"],
                    match["matchScorePct"],
                    supplied_json,
                    payload.quotedPriceCny,
                    plat,
                    payload.message.strip(),
                    now,
                ),
            )
        conn.commit()
        row = conn.execute("SELECT * FROM market_offers WHERE id = ?", (offer_id,)).fetchone()
    return _row_to_offer(row)


@router.post("/offers/{offer_id}/accept")
def accept_chef_offer(offer_id: str, member: dict = Depends(_require_member)) -> dict:
    """Requester selects a chef -> sends a pending material request; contacts unlock only after chef approves."""
    now = _now_str()
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        offer = conn.execute(
            "SELECT * FROM market_offers WHERE id = ?", (offer_id,)
        ).fetchone()
        if not offer:
            raise HTTPException(status_code=404, detail="接单响应不存在")
        demand = conn.execute(
            "SELECT * FROM market_demands WHERE id = ? AND requester_id = ?",
            (offer["demand_id"], member["id"]),
        ).fetchone()
        if not demand:
            raise HTTPException(status_code=403, detail="仅需求发布者可选定料理人")
        if offer["status"] == "accepted" and offer["material_request_id"]:
            return {
                "ok": True,
                "materialRequestId": offer["material_request_id"],
                "demandId": demand["id"],
            }

        supplied = json.loads(offer["supplied_items_json"] or "[]")
        if not supplied:
            raise HTTPException(status_code=400, detail="该料理人响应中无可供应明细")

        req_id = f"mr-{uuid.uuid4().hex[:12]}"
        conn.execute(
            """
            INSERT INTO material_requests (
                id, vault_owner_id, requester_id, requester_name, owner_name,
                board_name, note, status, owner_reply, trade_platform, trade_link,
                trade_order_no, transfer_to_requester, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', '', ?, '', '', 1, ?, ?)
            """,
            (
                req_id,
                offer["chef_id"],
                member["id"],
                member["name"],
                offer["chef_name"],
                demand["title"],
                offer["message"] or "来自料场配料请求",
                offer["trade_platform"] or "第三方平台",
                now,
                now,
            ),
        )
        for it in supplied:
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
                    it["bomItemId"],
                    it["lcscCode"],
                    it["mpn"],
                    it["name"],
                    it["footprintName"],
                    int(it["supplyQty"]),
                    int(it["supplyQty"]),
                ),
            )

        conn.execute(
            "UPDATE market_offers SET status = 'accepted', material_request_id = ? WHERE id = ?",
            (req_id, offer_id),
        )
        conn.execute(
            "UPDATE market_demands SET status = 'matched', updated_at = ? WHERE id = ?",
            (now, demand["id"]),
        )
        conn.commit()

    return {
        "ok": True,
        "materialRequestId": req_id,
        "demandId": demand["id"],
    }
