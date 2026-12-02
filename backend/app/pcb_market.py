"""
PCB Plaza (Publish-by-Snapshot), 1-Click Stash Market Demand Generator,
Notice-and-Takedown Abuse Reporting, Safe Media Serving, and
Lightweight Read-Only Federation Endpoints (CFP v1).

Architectural invariants:
1. Private `boards` remain 100% isolated (`owner_id == caller` or HTTP 404).
   Publishing to PCB Plaza deep-copies BOM lines into independent snapshot tables
   (`pcb_listings`, `pcb_listing_bom_items`, `pcb_listing_links`).
2. Strict dual-track origin model:
   - `original`: creator's own hardware with optional SPDX hardware license & cover photo.
   - `curated`: community-organized BOM list; strictly mandates non-empty
     `originalAuthorName` + valid https `originalSourceUrl`; never hosts third-party
     closed-source schematics or Gerber archives.
3. 1-Click Publish to Stash Market reuses caller's real-time stash stock and
   automatically filters out `catalog_matched = 0` non-standard parts so Stash
   Market keeps 100% LCSC catalog code consistency.
4. External links are validated purely via stdlib urlsplit (zero backend outbound fetch).
"""

from __future__ import annotations

import csv
import io
import json
import os
import re
import secrets
import uuid
from datetime import datetime
from typing import Literal

import httpx
import openpyxl
import xlrd
from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile
from pydantic import BaseModel, Field

from app import catalog
from app.anti_abuse import (
    check_honeypot,
    enforce_rate_limit,
    require_verified_token,
)
from app.disposable_domains import validate_email_not_disposable
from app.db import get_conn
from app.market import _find_matching_chefs_for_items, _load_chef_stock_map
from app.planning import group_requirements
from app.security import (
    SAFE_IMAGE_ID_RE,
    get_deployment_profile,
    get_registration_mode,
    read_limited_upload,
    require_community_profile,
    sanitize_and_save_image,
    serve_uploaded_image,
    validate_external_url,
)
from app.social import _optional_member, build_public_profile
from app.vault import _now_str, _require_member

router = APIRouter(tags=["pcb-plaza-and-public"])

ALLOWED_LICENSES = {
    "CERN-OHL-P-2.0",
    "CERN-OHL-W-2.0",
    "CERN-OHL-S-2.0",
    "Solderpad-2.1",
    "CC-BY-SA-4.0",
    "CC-BY-NC-SA-4.0",
    "MIT",
    "Apache-2.0",
    "Custom",
    "",
}


def _now_iso() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _make_slug(title: str) -> str:
    base = re.sub(r"[^a-zA-Z0-9]+", "-", title.strip().lower()).strip("-")[:40]
    if not base:
        base = "pcb"
    return f"{base}-{secrets.token_hex(4)}"


# ---------------------------------------------------------------------------
# Request Schemas
# ---------------------------------------------------------------------------


class PcbBomLineIn(BaseModel):
    lcscCode: str = Field(default="", max_length=40)
    partName: str = Field(..., min_length=1, max_length=160)
    specFootprint: str = Field(default="-", max_length=80)
    qtyPerBoard: int = Field(default=1, ge=1, le=100000)
    designators: str = Field(default="", max_length=400)
    remark: str = Field(default="", max_length=200)


class PcbLinkIn(BaseModel):
    label: str = Field(default="", max_length=60)
    url: str = Field(..., max_length=1000)


class CreatePcbListingIn(BaseModel):
    sourceType: Literal["original", "curated"] = "original"
    sourceBoardId: str = Field(default="", max_length=80)
    title: str = Field(..., min_length=2, max_length=120)
    summary: str = Field(default="", max_length=300)
    generalInfoMd: str = Field(default="", max_length=8000)
    coverImageId: str = Field(default="", max_length=80)
    licenseSpdx: str = Field(default="", max_length=40)
    originalAuthorName: str = Field(default="", max_length=80)
    originalSourceUrl: str = Field(default="", max_length=1000)
    originalLicenseNote: str = Field(default="", max_length=200)
    versionLabel: str = Field(default="v1.0", max_length=32)
    bomItems: list[PcbBomLineIn] = Field(default_factory=list, max_length=500)
    links: list[PcbLinkIn] = Field(default_factory=list, max_length=10)
    verifyToken: str = ""
    hpWebsite: str = ""
    hpCompany: str = ""


class UpdatePcbListingIn(BaseModel):
    title: str | None = Field(default=None, min_length=2, max_length=120)
    summary: str | None = Field(default=None, max_length=300)
    generalInfoMd: str | None = Field(default=None, max_length=8000)
    coverImageId: str | None = Field(default=None, max_length=80)
    licenseSpdx: str | None = Field(default=None, max_length=40)
    originalAuthorName: str | None = Field(default=None, max_length=80)
    originalSourceUrl: str | None = Field(default=None, max_length=1000)
    originalLicenseNote: str | None = Field(default=None, max_length=200)
    versionLabel: str | None = Field(default=None, max_length=32)
    resyncFromSourceBoard: bool = False
    bomItems: list[PcbBomLineIn] | None = Field(default=None, max_length=500)
    links: list[PcbLinkIn] | None = Field(default=None, max_length=10)


class PreviewDemandIn(BaseModel):
    boardSets: int = Field(default=1, ge=1, le=500)
    mode: Literal["full", "deduct_stock"] = "deduct_stock"


class PublishDemandFromPcbIn(BaseModel):
    boardSets: int = Field(default=1, ge=1, le=500)
    mode: Literal["full", "deduct_stock"] = "deduct_stock"
    title: str = Field(default="", max_length=120)
    note: str = Field(default="", max_length=400)
    tradePlatform: str = Field(default="第三方平台", max_length=40)
    selectedLcscCodes: list[str] | None = None


class CreateAbuseReportIn(BaseModel):
    reporterIdentity: str = Field(..., min_length=2, max_length=120)
    evidenceText: str = Field(..., min_length=8, max_length=2000)
    verifyToken: str = ""
    hpWebsite: str = ""
    hpCompany: str = ""


class HandleAbuseReportIn(BaseModel):
    takedownStatus: Literal["open", "takedown", "counter_noticed", "dismissed"]
    adminNote: str = Field(default="", max_length=500)


# ---------------------------------------------------------------------------
# Internal helpers
# ---------------------------------------------------------------------------


def _snapshot_bom_from_private_board(conn, board_id: str, owner_id: str) -> list[dict]:
    """Deep-copy BOM lines from caller's own private board; 404 if not owned."""
    board = conn.execute(
        "SELECT * FROM boards WHERE id = ? AND owner_id = ?",
        (board_id, owner_id),
    ).fetchone()
    if not board:
        raise HTTPException(status_code=404, detail="私有 PCB 不存在或无权引用")

    grouped = group_requirements([(board, 1)])
    out: list[dict] = []
    if grouped:
        for line in grouped:
            code = str(line.get("lcscCode") or "").strip().upper()
            out.append(
                {
                    "lcscCode": code,
                    "partName": str(line.get("name") or line.get("mpn") or code or "Unnamed Part").strip()[:160],
                    "specFootprint": str(line.get("footprint") or "-").strip()[:80],
                    "qtyPerBoard": max(1, int(line.get("qtyPerBoard") or line.get("requiredQty") or 1)),
                    "designators": str(line.get("designator") or "").strip()[:400],
                    "remark": "",
                }
            )
    else:
        raw_preview = json.loads(board["bom_preview_json"] or "[]")
        for row in raw_preview:
            if not isinstance(row, dict):
                continue
            code = str(row.get("lcscCode") or row.get("lcsc") or "").strip().upper()
            name = str(row.get("name") or row.get("comment") or row.get("mpn") or code or "Unnamed Part").strip()
            qty = max(1, int(row.get("qty") or row.get("qtyPerBoard") or 1))
            out.append(
                {
                    "lcscCode": code,
                    "partName": name[:160],
                    "specFootprint": str(row.get("footprint") or "-").strip()[:80],
                    "qtyPerBoard": qty,
                    "designators": str(row.get("designator") or "").strip()[:400],
                    "remark": "",
                }
            )
    return out


def _normalize_bom_and_match_catalog(conn, raw_lines: list[dict]) -> list[dict]:
    if not raw_lines:
        raise HTTPException(status_code=400, detail="PCB 配料表至少需要 1 条元件记录")

    codes = [
        str(x.get("lcscCode") or "").strip().upper()
        for x in raw_lines
        if str(x.get("lcscCode") or "").strip()
    ]
    matched_map = catalog.lookup_catalog_codes(codes, studio_conn=conn)

    normalized: list[dict] = []
    for idx, x in enumerate(raw_lines):
        code = str(x.get("lcscCode") or "").strip().upper()
        cat = matched_map.get(code)
        is_matched = 1 if (code and cat is not None) else 0
        part_name = str(x.get("partName") or "").strip()
        if not part_name and cat:
            part_name = str(cat.get("model") or cat.get("description") or code)
        if not part_name:
            part_name = code or f"Part-{idx + 1}"
        spec = str(x.get("specFootprint") or "").strip()
        if (not spec or spec == "-") and cat and cat.get("package"):
            spec = str(cat["package"])
        normalized.append(
            {
                "lcscCode": code,
                "partName": part_name[:160],
                "specFootprint": (spec or "-")[:80],
                "qtyPerBoard": max(1, int(x.get("qtyPerBoard") or 1)),
                "designators": str(x.get("designators") or "").strip()[:400],
                "catalogMatched": is_matched,
                "remark": str(x.get("remark") or "").strip()[:200],
                "sortOrder": idx,
            }
        )
    return normalized


def _validate_links(links: list[PcbLinkIn]) -> list[dict]:
    cleaned: list[dict] = []
    for idx, lk in enumerate(links):
        if not lk.url.strip():
            continue
        url, platform = validate_external_url(lk.url)
        label = lk.label.strip() or platform
        cleaned.append(
            {
                "platform": platform,
                "label": label[:60],
                "url": url,
                "sortOrder": idx,
            }
        )
    return cleaned


def _hydrate_listing(conn, row, viewer_id: str | None = None, include_bom: bool = False) -> dict:
    lid = row["id"]
    bom_rows = conn.execute(
        "SELECT * FROM pcb_listing_bom_items WHERE listing_id = ? ORDER BY sort_order, id",
        (lid,),
    ).fetchall()
    link_rows = conn.execute(
        "SELECT * FROM pcb_listing_links WHERE listing_id = ? ORDER BY sort_order, id",
        (lid,),
    ).fetchall()

    total_lines = len(bom_rows)
    matched_lines = sum(1 for b in bom_rows if int(b["catalog_matched"] or 0) == 1)

    try:
        author_pub = build_public_profile(conn, row["author_id"], viewer_id=viewer_id).model_dump()
    except HTTPException:
        author_pub = {
            "memberId": row["author_id"],
            "username": row["author_name"],
            "name": row["author_name"],
            "department": "",
            "initials": row["author_name"][:1].upper() if row["author_name"] else "U",
            "avatarUrl": "",
            "bio": "",
            "tags": [],
            "socialLinks": [],
            "stats": {"originalPcbCount": 0, "curatedPcbCount": 0, "fulfilledDealsCount": 0},
            "friendshipStatus": "none",
            "canViewTradeProfile": False,
            "updatedAt": "",
        }

    cover_id = (row["cover_image_id"] or "").strip()
    data = {
        "id": lid,
        "slug": row["slug"],
        "authorId": row["author_id"],
        "authorName": row["author_name"],
        "authorProfile": author_pub,
        "sourceType": row["source_type"],
        "title": row["title"],
        "summary": row["summary"],
        "generalInfoMd": row["general_info_md"],
        "coverImageId": cover_id,
        "coverImageUrl": f"/studio/api/media/{cover_id}" if cover_id else "",
        "licenseSpdx": row["license_spdx"],
        "originalAuthorName": row["original_author_name"],
        "originalSourceUrl": row["original_source_url"],
        "originalLicenseNote": row["original_license_note"],
        "versionLabel": row["version_label"],
        "status": row["status"],
        "totalBomLines": total_lines,
        "catalogMatchedLines": matched_lines,
        "nonCatalogLines": total_lines - matched_lines,
        "links": [
            {
                "id": lk["id"],
                "platform": lk["platform"],
                "label": lk["label"],
                "url": lk["url"],
            }
            for lk in link_rows
        ],
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }
    if include_bom:
        data["bomItems"] = [
            {
                "id": b["id"],
                "lcscCode": b["lcsc_code"],
                "partName": b["part_name"],
                "specFootprint": b["spec_footprint"],
                "qtyPerBoard": int(b["qty_per_board"]),
                "designators": b["designators"],
                "catalogMatched": bool(b["catalog_matched"]),
                "remark": b["remark"],
            }
            for b in bom_rows
        ]
    return data


def _compute_demand_preview(conn, listing_id: str, viewer_id: str, board_sets: int, mode: str) -> dict:
    listing = conn.execute(
        "SELECT * FROM pcb_listings WHERE id = ? AND status = 'published'",
        (listing_id,),
    ).fetchone()
    if not listing:
        raise HTTPException(status_code=404, detail="PCB 卡片不存在或已下架")

    bom_rows = conn.execute(
        "SELECT * FROM pcb_listing_bom_items WHERE listing_id = ? ORDER BY sort_order, id",
        (listing_id,),
    ).fetchall()

    stock_map = _load_chef_stock_map(conn, viewer_id) if mode == "deduct_stock" else {}

    # Aggregate catalog-matched rows by lcsc_code so duplicate codes merge cleanly
    agg_matched: dict[str, dict] = {}
    non_catalog: list[dict] = []

    for b in bom_rows:
        need_total = int(b["qty_per_board"]) * board_sets
        code = (b["lcsc_code"] or "").strip().upper()
        if int(b["catalog_matched"] or 0) == 1 and code:
            if code not in agg_matched:
                agg_matched[code] = {
                    "lcscCode": code,
                    "partName": b["part_name"],
                    "specFootprint": b["spec_footprint"],
                    "requiredQty": need_total,
                    "designators": b["designators"],
                }
            else:
                agg_matched[code]["requiredQty"] += need_total
                if b["designators"]:
                    prev = agg_matched[code]["designators"]
                    agg_matched[code]["designators"] = f"{prev}, {b['designators']}" if prev else b["designators"]
        else:
            non_catalog.append(
                {
                    "lcscCode": code,
                    "partName": b["part_name"],
                    "specFootprint": b["spec_footprint"],
                    "requiredQty": need_total,
                    "remark": b["remark"] or "非立创标准编码件，需自行采购",
                }
            )

    ready_to_publish: list[dict] = []
    covered_by_stock: list[dict] = []

    for code, entry in agg_matched.items():
        req_qty = entry["requiredQty"]
        my_avail = stock_map.get(code, {}).get("avail", 0) if mode == "deduct_stock" else 0
        shortage = max(0, req_qty - my_avail) if mode == "deduct_stock" else req_qty
        row_out = {
            **entry,
            "myAvailableQty": my_avail,
            "shortageQty": shortage,
        }
        if shortage > 0:
            ready_to_publish.append(row_out)
        else:
            covered_by_stock.append(row_out)

    return {
        "listingId": listing["id"],
        "listingTitle": listing["title"],
        "boardSets": board_sets,
        "mode": mode,
        "readyToPublish": ready_to_publish,
        "coveredByMyStock": covered_by_stock,
        "nonCatalogItems": non_catalog,
        "summary": {
            "totalCatalogCodes": len(agg_matched),
            "readyCount": len(ready_to_publish),
            "coveredCount": len(covered_by_stock),
            "nonCatalogCount": len(non_catalog),
        },
    }


# ---------------------------------------------------------------------------
# Safe uploaded media serving
# ---------------------------------------------------------------------------


@router.get("/studio/api/media/{image_id}")
def get_uploaded_media(image_id: str):
    return serve_uploaded_image(image_id)


# ---------------------------------------------------------------------------
# PCB Plaza endpoints (/studio/api/pcb-market/*)
# ---------------------------------------------------------------------------


@router.post("/studio/api/pcb-market/cover-image")
async def upload_pcb_cover_image(
    file: UploadFile = File(...),
    member: dict = Depends(_require_member),
) -> dict:
    require_community_profile()
    raw = await read_limited_upload(file)
    image_id = sanitize_and_save_image(raw, max_edge=1920)
    return {
        "imageId": image_id,
        "imageUrl": f"/studio/api/media/{image_id}",
    }


def _decode_bom_text(raw: bytes) -> str:
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        return raw.decode("utf-16", errors="replace")
    for enc in ("utf-8-sig", "utf-8", "gb18030"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def _read_pcb_bom_table(filename: str, raw: bytes) -> list[list[str]]:
    lower = (filename or "").lower()
    if lower.endswith(".xls"):
        try:
            wb = xlrd.open_workbook(file_contents=raw)
            sh = wb.sheet_by_index(0)
            return [
                [str(sh.cell_value(r, c)).strip() for c in range(sh.ncols)]
                for r in range(sh.nrows)
            ]
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"无法解析 .xls 文件：{exc}") from exc
    if lower.endswith(".xlsx"):
        try:
            wb = openpyxl.load_workbook(io.BytesIO(raw), data_only=True)
            sh = wb.active
            return [
                ["" if v is None else str(v).strip() for v in row]
                for row in sh.iter_rows(values_only=True)
            ]
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"无法解析 .xlsx 文件：{exc}") from exc

    text = _decode_bom_text(raw)
    sample = "\n".join(text.splitlines()[:10])
    delimiter = ","
    if "\t" in sample and sample.count("\t") >= sample.count(","):
        delimiter = "\t"
    elif ";" in sample and sample.count(";") > sample.count(","):
        delimiter = ";"
    return [[c.strip() for c in row] for row in csv.reader(io.StringIO(text), delimiter=delimiter)]


def _parse_pcb_bom_rows(rows: list[list[str]]) -> list[dict]:
    col_aliases: dict[str, list[str]] = {
        "lcscCode": [
            "嘉立创编号",
            "立创编号",
            "立创料号",
            "商品编号",
            "供应商编号",
            "供应商料号",
            "c编号",
            "lcsc part",
            "lcsc",
            "supplier part",
            "lcsccode",
            "jlcpcb part",
        ],
        "partName": [
            "器件名称",
            "元件名称",
            "商品名称",
            "器件",
            "名称",
            "厂家型号",
            "目录料号",
            "型号",
            "规格型号",
            "mpn",
            "manufacturer part",
            "comment",
            "value",
            "part name",
            "partname",
            "name",
            "description",
        ],
        "specFootprint": [
            "封装",
            "规格封装",
            "封装规格",
            "footprint",
            "package",
            "specfootprint",
            "spec",
        ],
        "qtyPerBoard": [
            "单板用量",
            "单套用量",
            "1套用量",
            "用量",
            "数量",
            "quantity",
            "qty",
            "qtyperboard",
            "count",
        ],
        "designators": [
            "位号",
            "designator",
            "designators",
            "reference",
            "refdes",
            "ref",
        ],
        "remark": [
            "备注",
            "说明",
            "remark",
            "note",
            "notes",
        ],
    }

    def match_columns(header_row: list[str]) -> dict[str, int]:
        norm = [c.strip().lower() for c in header_row]
        found: dict[str, int] = {}
        for field, aliases in col_aliases.items():
            idx = -1
            for alias in aliases:
                if alias in norm:
                    idx = norm.index(alias)
                    break
            if idx == -1:
                for i, cell in enumerate(norm):
                    if cell and any(alias in cell for alias in aliases):
                        if i not in found.values():
                            idx = i
                            break
            if idx >= 0:
                found[field] = idx
        return found

    header_idx = -1
    col_map: dict[str, int] = {}
    for idx, row in enumerate(rows[:25]):
        if not any(c.strip() for c in row):
            continue
        candidate = match_columns(row)
        has_id = "lcscCode" in candidate or "partName" in candidate
        if has_id and len(candidate) >= 2:
            header_idx = idx
            col_map = candidate
            break

    if header_idx < 0:
        raise HTTPException(
            status_code=400,
            detail="未识别到有效 BOM 表头（需至少包含「立创编号 / 器件名称」与「数量 / 封装 / 位号」等列）",
        )

    parsed: list[dict] = []
    for row in rows[header_idx + 1 :]:
        if not row or not any(c.strip() for c in row):
            continue

        def cell(field: str) -> str:
            i = col_map.get(field)
            if i is None or i >= len(row):
                return ""
            return row[i].strip()

        raw_code = cell("lcscCode").upper()
        m_code = re.search(r"\bC\d{4,10}\b", raw_code)
        lcsc_code = m_code.group(0) if m_code else raw_code
        part_name = cell("partName")
        spec_fp = cell("specFootprint")
        designators = cell("designators")
        remark = cell("remark")

        if not lcsc_code and not part_name:
            continue
        # Skip footer summary rows like "合计 / Total"
        joined_first = (row[0] if row else "").strip().lower()
        if joined_first in ("合计", "总计", "total", "summary") and not lcsc_code:
            continue

        qty_raw = cell("qtyPerBoard")
        m_qty = re.search(r"(\d+(?:\.\d+)?)", qty_raw)
        if m_qty:
            qty = max(1, int(round(float(m_qty.group(1)))))
        elif designators:
            qty = max(1, len([d for d in re.split(r"[,;\s]+", designators) if d]))
        else:
            qty = 1

        parsed.append(
            {
                "lcscCode": lcsc_code[:40],
                "partName": (part_name or lcsc_code)[:160],
                "specFootprint": (spec_fp or "-")[:80],
                "qtyPerBoard": qty,
                "designators": designators[:400],
                "remark": remark[:200],
            }
        )
        if len(parsed) >= 500:
            break

    if not parsed:
        raise HTTPException(status_code=400, detail="文件中未解析到任何有效元件行")
    return parsed


@router.post("/studio/api/pcb-market/parse-bom")
async def parse_pcb_bom_upload(
    file: UploadFile = File(...),
    member: dict = Depends(_require_member),
) -> dict:
    require_community_profile()
    _ = member
    filename = file.filename or "bom.csv"
    raw = await read_limited_upload(file)
    table_rows = _read_pcb_bom_table(filename, raw)
    raw_items = _parse_pcb_bom_rows(table_rows)
    with get_conn() as conn:
        normalized = _normalize_bom_and_match_catalog(conn, raw_items)
    matched_count = sum(1 for item in normalized if item["catalogMatched"])
    return {
        "ok": True,
        "filename": filename,
        "totalLines": len(normalized),
        "catalogMatchedCount": matched_count,
        "items": [
            {
                "lcscCode": item["lcscCode"],
                "partName": item["partName"],
                "specFootprint": item["specFootprint"],
                "qtyPerBoard": item["qtyPerBoard"],
                "designators": item["designators"],
                "remark": item["remark"],
                "catalogMatched": bool(item["catalogMatched"]),
            }
            for item in normalized
        ],
    }


@router.get("/studio/api/pcb-market/listings")
def list_pcb_listings(
    q: str = Query(default="", max_length=80),
    sourceType: str = Query(default="all", max_length=20),
    authorId: str = Query(default="", max_length=80),
    limit: int = Query(default=30, ge=1, le=100),
    viewer: dict | None = Depends(_optional_member),
) -> dict:
    require_community_profile()
    viewer_id = viewer["id"] if viewer else None
    clauses = ["status = 'published'"]
    params: list = []

    if sourceType in ("original", "curated"):
        clauses.append("source_type = ?")
        params.append(sourceType)
    if authorId.strip():
        clauses.append("author_id = ?")
        params.append(authorId.strip())

    # Search handles hyphenated part numbers (ESP32-S3) and 2-char Chinese words (电容) cleanly
    term = q.strip()
    if term:
        tokens = [t for t in re.split(r"[\s\-_/]+", term) if t]
        if not tokens:
            tokens = [term]
        for tok in tokens[:5]:
            like = f"%{tok}%"
            clauses.append(
                """(
                    title LIKE ? OR summary LIKE ? OR general_info_md LIKE ?
                    OR original_author_name LIKE ? OR author_name LIKE ?
                    OR EXISTS (
                        SELECT 1 FROM pcb_listing_bom_items bi
                        WHERE bi.listing_id = pcb_listings.id
                          AND (bi.lcsc_code LIKE ? OR bi.part_name LIKE ? OR bi.spec_footprint LIKE ?)
                    )
                )"""
            )
            params.extend([like, like, like, like, like, like, like, like])

    where_sql = " AND ".join(clauses)
    with get_conn() as conn:
        rows = conn.execute(
            f"SELECT * FROM pcb_listings WHERE {where_sql} ORDER BY created_at DESC, id DESC LIMIT ?",
            (*params, limit),
        ).fetchall()
        items = [_hydrate_listing(conn, r, viewer_id=viewer_id, include_bom=False) for r in rows]
    return {"items": items, "total": len(items)}


@router.get("/studio/api/pcb-market/listings/{listing_id}")
def get_pcb_listing_detail(
    listing_id: str,
    viewer: dict | None = Depends(_optional_member),
) -> dict:
    require_community_profile()
    viewer_id = viewer["id"] if viewer else None
    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM pcb_listings WHERE id = ? OR slug = ?",
            (listing_id, listing_id),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="PCB 卡片不存在")
        if row["status"] != "published" and (not viewer_id or (viewer_id != row["author_id"] and not viewer.get("isAdmin"))):
            raise HTTPException(status_code=404, detail="PCB 卡片不存在或已下架")
        return _hydrate_listing(conn, row, viewer_id=viewer_id, include_bom=True)


@router.post("/studio/api/pcb-market/listings")
def create_pcb_listing(
    payload: CreatePcbListingIn,
    request: Request,
    member: dict = Depends(_require_member),
) -> dict:
    require_community_profile()
    ip = enforce_rate_limit(request, "publish")
    check_honeypot(ip, "publish", payload.hpWebsite, payload.hpCompany)
    require_verified_token(request, "publish", payload.verifyToken)
    uid = member["id"]
    src_type = payload.sourceType

    # Validate cover image ID if provided
    cover_id = payload.coverImageId.strip()
    if cover_id and not SAFE_IMAGE_ID_RE.fullmatch(cover_id):
        raise HTTPException(status_code=400, detail="封面图片 ID 无效")

    orig_author = payload.originalAuthorName.strip()
    orig_url = ""
    if src_type == "curated":
        if not orig_author:
            raise HTTPException(status_code=400, detail="整理他人 PCB 卡片必须填写原作者署名")
        if not payload.originalSourceUrl.strip():
            raise HTTPException(status_code=400, detail="整理他人 PCB 卡片必须提供原工程/原视频 https 链接")
        orig_url, _ = validate_external_url(payload.originalSourceUrl)
        if payload.sourceBoardId.strip():
            raise HTTPException(status_code=400, detail="整理他人配料模式不支持直接绑定私有 PCB 工程")
    else:
        if payload.originalSourceUrl.strip():
            orig_url, _ = validate_external_url(payload.originalSourceUrl)

    license_spdx = payload.licenseSpdx.strip()
    if license_spdx and license_spdx not in ALLOWED_LICENSES:
        license_spdx = "Custom"

    cleaned_links = _validate_links(payload.links)
    now = _now_iso()
    lid = f"pcb-{uuid.uuid4().hex[:12]}"
    slug = _make_slug(payload.title)

    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        raw_bom: list[dict] = []
        if src_type == "original" and payload.sourceBoardId.strip():
            raw_bom = _snapshot_bom_from_private_board(conn, payload.sourceBoardId.strip(), uid)
        if payload.bomItems:
            raw_bom = [b.model_dump() for b in payload.bomItems]
        bom_lines = _normalize_bom_and_match_catalog(conn, raw_bom)

        conn.execute(
            """
            INSERT INTO pcb_listings (
                id, slug, author_id, author_name, source_type, source_board_id,
                title, summary, general_info_md, cover_image_id, license_spdx,
                original_author_name, original_source_url, original_license_note,
                version_label, status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, ?)
            """,
            (
                lid,
                slug,
                uid,
                member["name"],
                src_type,
                payload.sourceBoardId.strip() if src_type == "original" else "",
                payload.title.strip(),
                payload.summary.strip(),
                payload.generalInfoMd.strip(),
                cover_id,
                license_spdx,
                orig_author,
                orig_url,
                payload.originalLicenseNote.strip(),
                payload.versionLabel.strip() or "v1.0",
                now,
                now,
            ),
        )
        for line in bom_lines:
            conn.execute(
                """
                INSERT INTO pcb_listing_bom_items (
                    id, listing_id, lcsc_code, part_name, spec_footprint,
                    qty_per_board, designators, catalog_matched, remark, sort_order
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    f"pbi-{uuid.uuid4().hex[:12]}",
                    lid,
                    line["lcscCode"],
                    line["partName"],
                    line["specFootprint"],
                    line["qtyPerBoard"],
                    line["designators"],
                    line["catalogMatched"],
                    line["remark"],
                    line["sortOrder"],
                ),
            )
        for lk in cleaned_links:
            conn.execute(
                """
                INSERT INTO pcb_listing_links (id, listing_id, platform, label, url, sort_order)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    f"plk-{uuid.uuid4().hex[:12]}",
                    lid,
                    lk["platform"],
                    lk["label"],
                    lk["url"],
                    lk["sortOrder"],
                ),
            )
        row = conn.execute("SELECT * FROM pcb_listings WHERE id = ?", (lid,)).fetchone()
        conn.commit()
        return _hydrate_listing(conn, row, viewer_id=uid, include_bom=True)


@router.put("/studio/api/pcb-market/listings/{listing_id}")
def update_pcb_listing(
    listing_id: str,
    payload: UpdatePcbListingIn,
    member: dict = Depends(_require_member),
) -> dict:
    require_community_profile()
    uid = member["id"]
    now = _now_iso()

    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT * FROM pcb_listings WHERE id = ?", (listing_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="PCB 卡片不存在")
        if row["author_id"] != uid and not member.get("isAdmin"):
            raise HTTPException(status_code=403, detail="仅作者或管理员可编辑此卡片")

        new_title = payload.title.strip() if payload.title is not None else row["title"]
        new_summary = payload.summary.strip() if payload.summary is not None else row["summary"]
        new_md = payload.generalInfoMd.strip() if payload.generalInfoMd is not None else row["general_info_md"]
        new_cover = row["cover_image_id"]
        if payload.coverImageId is not None:
            cv = payload.coverImageId.strip()
            if cv and not SAFE_IMAGE_ID_RE.fullmatch(cv):
                raise HTTPException(status_code=400, detail="封面图片 ID 无效")
            new_cover = cv

        new_lic = row["license_spdx"]
        if payload.licenseSpdx is not None:
            lv = payload.licenseSpdx.strip()
            new_lic = lv if lv in ALLOWED_LICENSES else "Custom"

        new_orig_author = payload.originalAuthorName.strip() if payload.originalAuthorName is not None else row["original_author_name"]
        new_orig_url = row["original_source_url"]
        if payload.originalSourceUrl is not None:
            if payload.originalSourceUrl.strip():
                new_orig_url, _ = validate_external_url(payload.originalSourceUrl)
            else:
                new_orig_url = ""
        if row["source_type"] == "curated" and (not new_orig_author or not new_orig_url):
            raise HTTPException(status_code=400, detail="整理他人 PCB 卡片必须保留原作者署名与原出处 https 链接")

        new_orig_lic_note = payload.originalLicenseNote.strip() if payload.originalLicenseNote is not None else row["original_license_note"]
        new_ver = payload.versionLabel.strip() if payload.versionLabel is not None else row["version_label"]

        conn.execute(
            """
            UPDATE pcb_listings
            SET title = ?, summary = ?, general_info_md = ?, cover_image_id = ?,
                license_spdx = ?, original_author_name = ?, original_source_url = ?,
                original_license_note = ?, version_label = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                new_title,
                new_summary,
                new_md,
                new_cover,
                new_lic,
                new_orig_author,
                new_orig_url,
                new_orig_lic_note,
                new_ver or "v1.0",
                now,
                listing_id,
            ),
        )

        # Optional BOM snapshot update
        new_bom_raw: list[dict] | None = None
        if payload.resyncFromSourceBoard and row["source_board_id"]:
            new_bom_raw = _snapshot_bom_from_private_board(conn, row["source_board_id"], row["author_id"])
        elif payload.bomItems is not None:
            new_bom_raw = [b.model_dump() for b in payload.bomItems]

        if new_bom_raw is not None:
            bom_lines = _normalize_bom_and_match_catalog(conn, new_bom_raw)
            conn.execute("DELETE FROM pcb_listing_bom_items WHERE listing_id = ?", (listing_id,))
            for line in bom_lines:
                conn.execute(
                    """
                    INSERT INTO pcb_listing_bom_items (
                        id, listing_id, lcsc_code, part_name, spec_footprint,
                        qty_per_board, designators, catalog_matched, remark, sort_order
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        f"pbi-{uuid.uuid4().hex[:12]}",
                        listing_id,
                        line["lcscCode"],
                        line["partName"],
                        line["specFootprint"],
                        line["qtyPerBoard"],
                        line["designators"],
                        line["catalogMatched"],
                        line["remark"],
                        line["sortOrder"],
                    ),
                )

        if payload.links is not None:
            cleaned_links = _validate_links(payload.links)
            conn.execute("DELETE FROM pcb_listing_links WHERE listing_id = ?", (listing_id,))
            for lk in cleaned_links:
                conn.execute(
                    """
                    INSERT INTO pcb_listing_links (id, listing_id, platform, label, url, sort_order)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (
                        f"plk-{uuid.uuid4().hex[:12]}",
                        listing_id,
                        lk["platform"],
                        lk["label"],
                        lk["url"],
                        lk["sortOrder"],
                    ),
                )

        updated = conn.execute("SELECT * FROM pcb_listings WHERE id = ?", (listing_id,)).fetchone()
        conn.commit()
        return _hydrate_listing(conn, updated, viewer_id=uid, include_bom=True)


@router.delete("/studio/api/pcb-market/listings/{listing_id}")
def delete_pcb_listing(
    listing_id: str,
    member: dict = Depends(_require_member),
) -> dict:
    require_community_profile()
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT id, author_id FROM pcb_listings WHERE id = ?", (listing_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="PCB 卡片不存在")
        if row["author_id"] != member["id"] and not member.get("isAdmin"):
            raise HTTPException(status_code=403, detail="仅作者或管理员可删除此卡片")
        conn.execute("DELETE FROM pcb_listings WHERE id = ?", (listing_id,))
        conn.commit()
    return {"ok": True, "deletedId": listing_id}


# ---------------------------------------------------------------------------
# 1-Click Publish Recipe / Shortage from PCB Card to Stash Market
# ---------------------------------------------------------------------------


@router.post("/studio/api/pcb-market/listings/{listing_id}/preview-demand")
def preview_demand_from_pcb(
    listing_id: str,
    payload: PreviewDemandIn,
    member: dict = Depends(_require_member),
) -> dict:
    require_community_profile()
    with get_conn() as conn:
        return _compute_demand_preview(conn, listing_id, member["id"], payload.boardSets, payload.mode)


@router.post("/studio/api/pcb-market/listings/{listing_id}/publish-demand")
def publish_demand_from_pcb(
    listing_id: str,
    payload: PublishDemandFromPcbIn,
    member: dict = Depends(_require_member),
) -> dict:
    require_community_profile()
    uid = member["id"]
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        preview = _compute_demand_preview(conn, listing_id, uid, payload.boardSets, payload.mode)
        candidates = preview["readyToPublish"]
        if payload.selectedLcscCodes is not None:
            allowed_set = {c.strip().upper() for c in payload.selectedLcscCodes if c.strip()}
            candidates = [c for c in candidates if c["lcscCode"] in allowed_set]

        if not candidates:
            raise HTTPException(
                status_code=400,
                detail="没有可推送到料场的立创标准缺料项（可能现货已齐套，或均为非标自采件）",
            )

        # Double-verify LCSC catalog presence for 100% Stash Market integrity
        cat_map = catalog.lookup_catalog_codes([c["lcscCode"] for c in candidates], studio_conn=conn)
        verified_items: list[dict] = []
        for c in candidates:
            info = cat_map.get(c["lcscCode"])
            if not info:
                continue
            verified_items.append(
                {
                    "lcscCode": c["lcscCode"],
                    "mpn": str(info.get("model") or c["partName"] or c["lcscCode"]),
                    "name": str(c["partName"] or info.get("description") or info.get("model") or c["lcscCode"]),
                    "footprintName": str(c["specFootprint"] or info.get("package") or "-"),
                    "needQty": int(c["shortageQty"]),
                }
            )
        if not verified_items:
            raise HTTPException(status_code=400, detail="所选料号均未命中立创标准元件目录，无法发布至料场")

        plat = payload.tradePlatform.strip() or "第三方平台"
        if plat in ("闲鱼", "咸鱼"):
            plat = "第三方平台"
        mode_tag = "扣库存缺料" if payload.mode == "deduct_stock" else "全量配料"
        title = payload.title.strip() or f"{preview['listingTitle']} × {payload.boardSets}套（{mode_tag}）"
        note = payload.note.strip() or f"来自 PCB 广场卡片 #{listing_id}（{payload.boardSets} 套）"
        now = _now_str()
        demand_id = f"md-{uuid.uuid4().hex[:12]}"

        conn.execute(
            """
            INSERT INTO market_demands (
                id, requester_id, requester_name, title, trade_platform, note, status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?)
            """,
            (demand_id, uid, member["name"], title[:120], plat, note[:400], now, now),
        )
        for it in verified_items:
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
        matched_chefs = _find_matching_chefs_for_items(conn, uid, verified_items)
        conn.commit()

    return {
        "ok": True,
        "demandId": demand_id,
        "title": title,
        "publishedCount": len(verified_items),
        "skippedNonCatalogCount": len(preview["nonCatalogItems"]),
        "coveredByStockCount": len(preview["coveredByMyStock"]),
        "matchedChefs": matched_chefs,
    }


# ---------------------------------------------------------------------------
# Compliance: Notice-and-Takedown Abuse Reports (Civil Code Art. 1195-1197)
# ---------------------------------------------------------------------------


@router.post("/studio/api/pcb-market/listings/{listing_id}/report")
def report_pcb_listing(
    listing_id: str,
    payload: CreateAbuseReportIn,
    request: Request,
    viewer: dict | None = Depends(_optional_member),
) -> dict:
    require_community_profile()
    ip = enforce_rate_limit(request, "report")
    check_honeypot(ip, "report", payload.hpWebsite, payload.hpCompany)
    require_verified_token(request, "report", payload.verifyToken)
    # Block disposable email if reporterIdentity contains an email address
    email_match = re.search(r"[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,24}", payload.reporterIdentity)
    if email_match:
        try:
            validate_email_not_disposable(email_match.group(0))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
    now = _now_iso()
    rid = f"rpt-{uuid.uuid4().hex[:12]}"
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        exists = conn.execute("SELECT id FROM pcb_listings WHERE id = ?", (listing_id,)).fetchone()
        if not exists:
            raise HTTPException(status_code=404, detail="目标 PCB 卡片不存在")
        reporter = payload.reporterIdentity.strip()
        if viewer:
            reporter = f"{reporter} (uid:{viewer['id']})"
        conn.execute(
            """
            INSERT INTO abuse_reports (
                id, target_type, target_id, reporter_identity, evidence_text,
                takedown_status, admin_note, created_at, handled_at
            ) VALUES (?, 'pcb_listing', ?, ?, ?, 'open', '', ?, '')
            """,
            (rid, listing_id, reporter[:200], payload.evidenceText.strip(), now),
        )
        conn.commit()
    return {
        "ok": True,
        "reportId": rid,
        "status": "open",
        "message": "侵权/违规申诉已记录，管理员将依据通知—删除流程核查处理",
    }


@router.get("/studio/api/pcb-market/reports")
def list_abuse_reports(member: dict = Depends(_require_member)) -> list[dict]:
    if not member.get("isAdmin"):
        raise HTTPException(status_code=403, detail="仅管理员可查看合规申诉队列")
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM abuse_reports ORDER BY created_at DESC LIMIT 100").fetchall()
        return [
            {
                "id": r["id"],
                "targetType": r["target_type"],
                "targetId": r["target_id"],
                "reporterIdentity": r["reporter_identity"],
                "evidenceText": r["evidence_text"],
                "takedownStatus": r["takedown_status"],
                "adminNote": r["admin_note"],
                "createdAt": r["created_at"],
                "handledAt": r["handled_at"],
            }
            for r in rows
        ]


@router.patch("/studio/api/pcb-market/reports/{report_id}")
def handle_abuse_report(
    report_id: str,
    payload: HandleAbuseReportIn,
    member: dict = Depends(_require_member),
) -> dict:
    if not member.get("isAdmin"):
        raise HTTPException(status_code=403, detail="仅管理员可处置合规申诉")
    now = _now_iso()
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT * FROM abuse_reports WHERE id = ?", (report_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="申诉记录不存在")
        conn.execute(
            """
            UPDATE abuse_reports
            SET takedown_status = ?, admin_note = ?, handled_at = ?
            WHERE id = ?
            """,
            (payload.takedownStatus, payload.adminNote.strip(), now, report_id),
        )
        if row["target_type"] == "pcb_listing":
            if payload.takedownStatus == "takedown":
                conn.execute(
                    "UPDATE pcb_listings SET status = 'takedown', updated_at = ? WHERE id = ?",
                    (now, row["target_id"]),
                )
            elif payload.takedownStatus == "counter_noticed":
                conn.execute(
                    "UPDATE pcb_listings SET status = 'published', updated_at = ? WHERE id = ?",
                    (now, row["target_id"]),
                )
        conn.commit()
    return {"ok": True, "reportId": report_id, "takedownStatus": payload.takedownStatus}


# ---------------------------------------------------------------------------
# Lightweight Read-Only Federation Endpoints (CFP v1)
# ---------------------------------------------------------------------------


@router.get("/.well-known/cookstash-node.json")
def federation_node_manifest() -> dict:
    profile = get_deployment_profile()
    with get_conn() as conn:
        pub_pcbs = (
            conn.execute("SELECT COUNT(*) FROM pcb_listings WHERE status = 'published'").fetchone()[0]
            if profile == "community"
            else 0
        )
        open_demands = (
            conn.execute("SELECT COUNT(*) FROM market_demands WHERE status = 'open'").fetchone()[0]
            if profile == "community"
            else 0
        )
    return {
        "protocol": "cookstash-federation/v1",
        "siteName": os.environ.get("STUDIO_SITE_NAME", "CookStash Node"),
        "deploymentProfile": profile,
        "registrationMode": get_registration_mode(),
        "publicPcbCount": int(pub_pcbs or 0),
        "openDemandCount": int(open_demands or 0),
        "endpoints": {
            "pcbs": "/studio/api/public/pcbs",
            "market": "/studio/api/public/market",
        }
        if profile == "community"
        else {},
    }


@router.get("/studio/api/public/pcbs")
def public_federation_pcbs(limit: int = Query(default=20, ge=1, le=50)) -> dict:
    require_community_profile()
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM pcb_listings WHERE status = 'published' ORDER BY created_at DESC LIMIT ?",
            (limit,),
        ).fetchall()
        items = [_hydrate_listing(conn, r, viewer_id=None, include_bom=False) for r in rows]
    return {"protocol": "cookstash-federation/v1", "items": items}



@router.get("/studio/api/public/market")
def public_federation_market(limit: int = Query(default=20, ge=1, le=50)) -> dict:
    """Public read-only shortage summaries (strictly ZERO trade handles/contact info)."""
    require_community_profile()
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT id, requester_name, title, trade_platform, note, created_at
            FROM market_demands
            WHERE status = 'open'
            ORDER BY created_at DESC
            LIMIT ?
            """,
            (limit,),
        ).fetchall()
        items = []
        for r in rows:
            item_rows = conn.execute(
                "SELECT lcsc_code, mpn, name, footprint_name, need_qty FROM market_demand_items WHERE demand_id = ? ORDER BY lcsc_code",
                (r["id"],),
            ).fetchall()
            items.append(
                {
                    "id": r["id"],
                    "requesterName": r["requester_name"],
                    "title": r["title"],
                    "tradePlatform": r["trade_platform"] or "第三方平台",
                    "note": r["note"],
                    "createdAt": r["created_at"],
                    "items": [
                        {
                            "lcscCode": it["lcsc_code"],
                            "mpn": it["mpn"],
                            "name": it["name"],
                            "footprintName": it["footprint_name"],
                            "needQty": int(it["need_qty"]),
                        }
                        for it in item_rows
                    ],
                }
            )
    return {"protocol": "cookstash-federation/v1", "items": items}


# ---------------------------------------------------------------------------
# Connected Peer ECS Nodes (Browse Other Servers' Shared Markets & PCB Plazas)
# ---------------------------------------------------------------------------

MAX_PEER_RESPONSE_BYTES = 1024 * 1024  # 1 MiB safety cap per remote peer


class AddFederationPeerIn(BaseModel):
    peerUrl: str = Field(..., min_length=8, max_length=300)
    displayName: str = Field(default="", max_length=80)


def _normalize_peer_origin(raw_url: str) -> str:
    url, _ = validate_external_url(raw_url)
    # Strip trailing path/slash to keep canonical origin (https://host[:port])
    from urllib.parse import urlsplit
    p = urlsplit(url)
    return f"{p.scheme.lower()}://{p.netloc}".rstrip("/")


async def _fetch_peer_json(client: httpx.AsyncClient, url: str) -> dict | None:
    try:
        async with client.stream("GET", url) as resp:
            if resp.status_code != 200:
                return None
            chunks: list[bytes] = []
            total = 0
            async for chunk in resp.aiter_bytes(16384):
                total += len(chunk)
                if total > MAX_PEER_RESPONSE_BYTES:
                    return None
                chunks.append(chunk)
            return json.loads(b"".join(chunks).decode("utf-8"))
    except Exception:
        return None


@router.get("/studio/api/federation/peers")
def list_federation_peers(member: dict = Depends(_require_member)) -> list[dict]:
    _ = member
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM federation_peers ORDER BY created_at DESC"
        ).fetchall()
    return [
        {
            "id": r["id"],
            "peerUrl": r["peer_url"],
            "displayName": r["display_name"],
            "trustStatus": r["trust_status"],
            "lastSyncedAt": r["last_synced_at"],
            "createdAt": r["created_at"],
        }
        for r in rows
    ]


@router.post("/studio/api/federation/peers")
async def add_federation_peer(
    payload: AddFederationPeerIn,
    member: dict = Depends(_require_member),
) -> dict:
    _ = member
    origin = _normalize_peer_origin(payload.peerUrl)
    async with httpx.AsyncClient(timeout=3.5, follow_redirects=False) as client:
        manifest = await _fetch_peer_json(client, f"{origin}/.well-known/cookstash-node.json")

    if not manifest or manifest.get("protocol") != "cookstash-federation/v1":
        raise HTTPException(
            status_code=400,
            detail="无法识别为有效的 CookStash 节点（需开放 /.well-known/cookstash-node.json）",
        )
    if manifest.get("deploymentProfile") == "personal_private":
        raise HTTPException(
            status_code=400,
            detail="目标服务器处于私有工作台模式，未对外开放共享料场",
        )

    name = payload.displayName.strip() or str(manifest.get("siteName") or origin)
    now = _now_iso()
    pid = f"peer-{uuid.uuid4().hex[:10]}"
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        existing = conn.execute(
            "SELECT id FROM federation_peers WHERE peer_url = ?",
            (origin,),
        ).fetchone()
        if existing:
            conn.execute(
                """
                UPDATE federation_peers
                SET display_name = ?, trust_status = 'allowed', last_synced_at = ?
                WHERE id = ?
                """,
                (name[:80], now, existing["id"]),
            )
            pid = existing["id"]
        else:
            conn.execute(
                """
                INSERT INTO federation_peers (
                    id, peer_url, display_name, public_key_ed25519, trust_status, last_synced_at, created_at
                ) VALUES (?, ?, ?, '', 'allowed', ?, ?)
                """,
                (pid, origin, name[:80], now, now),
            )
        conn.commit()
    return {
        "ok": True,
        "id": pid,
        "peerUrl": origin,
        "displayName": name[:80],
        "publicPcbCount": int(manifest.get("publicPcbCount") or 0),
        "openDemandCount": int(manifest.get("openDemandCount") or 0),
    }


@router.delete("/studio/api/federation/peers/{peer_id}")
def delete_federation_peer(
    peer_id: str,
    member: dict = Depends(_require_member),
) -> dict:
    _ = member
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT id FROM federation_peers WHERE id = ?", (peer_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="友邻节点不存在")
        conn.execute("DELETE FROM federation_peers WHERE id = ?", (peer_id,))
        conn.commit()
    return {"ok": True, "deletedId": peer_id}


@router.get("/studio/api/federation/feed")
async def fetch_federation_feed(member: dict = Depends(_require_member)) -> dict:
    """Aggregate live public Stash Market demands & PCB Plaza listings from trusted peer ECS nodes."""
    _ = member
    with get_conn() as conn:
        peers = conn.execute(
            "SELECT * FROM federation_peers WHERE trust_status = 'allowed' ORDER BY created_at DESC LIMIT 12"
        ).fetchall()

    remote_demands: list[dict] = []
    remote_pcbs: list[dict] = []
    peer_statuses: list[dict] = []

    async with httpx.AsyncClient(timeout=3.5, follow_redirects=False) as client:
        for p in peers:
            origin = p["peer_url"].rstrip("/")
            mkt = await _fetch_peer_json(client, f"{origin}/studio/api/public/market?limit=20")
            pcb = await _fetch_peer_json(client, f"{origin}/studio/api/public/pcbs?limit=20")
            ok = mkt is not None or pcb is not None
            peer_statuses.append(
                {
                    "id": p["id"],
                    "peerUrl": origin,
                    "displayName": p["display_name"],
                    "online": ok,
                    "demandCount": len((mkt or {}).get("items") or []),
                    "pcbCount": len((pcb or {}).get("items") or []),
                }
            )
            for d in (mkt or {}).get("items") or []:
                remote_demands.append({**d, "peerUrl": origin, "peerName": p["display_name"]})
            for c in (pcb or {}).get("items") or []:
                remote_pcbs.append({**c, "peerUrl": origin, "peerName": p["display_name"]})

    return {
        "peers": peer_statuses,
        "demands": remote_demands,
        "pcbs": remote_pcbs,
    }
