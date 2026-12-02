"""
CookStash Built-in MCP Server (Streamable HTTP JSON-RPC 2.0) + AI Bridge Key & Connection Tracking.

Exposes 28 full-stack hardware engineering tools across 6 domains:
  1. Inventory & LCSC Catalog (7 tools)
  2. Boards & Kit Readiness / Cooking (7 tools)
  3. Procurement Loop (4 tools)
  4. Stash Market & Peer Federation (4 tools)
  5. PCB Plaza & Footprints (4 tools)
  6. Admin Invites & Personal Backup (2 tools)
"""

from __future__ import annotations

import hashlib
import json
import secrets
import uuid
from datetime import datetime
from typing import Any, Literal

import httpx
from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.db import get_conn, resolve_member_row_by_token

router = APIRouter(tags=["mcp"])

MCP_PROTOCOL_VERSION = "2024-11-05"
MCP_SERVER_NAME = "cookstash"
MCP_SERVER_VERSION = "1.0.0"

MCP_CATEGORIES: list[dict[str, Any]] = [
    {
        "id": "inventory",
        "titleEn": "Inventory & LCSC Catalog",
        "titleZh": "库存与立创目录",
        "descEn": "Search stash, add parts, audit stock adjustments, query 480k+ LCSC catalog & live quotes.",
        "descZh": "查个人库存、手动入库、盘点报损、检索 48 万+ 立创目录与历史行情同步。",
    },
    {
        "id": "boards",
        "titleEn": "Boards & Kit Readiness",
        "titleZh": "炒料与板卡齐套",
        "descEn": "Manage board BOMs, calculate single/multi-board build kits, and deduct stock on build.",
        "descZh": "管理板卡档案与 BOM 表格、单板/多板联合算缺料、出板自动扣料。",
    },
    {
        "id": "procurement",
        "titleEn": "Procurement Loop",
        "titleZh": "采购单闭环",
        "descEn": "Export shortages to procurement, track orders, and confirm receipts directly into stash.",
        "descZh": "一键导出缺料到采购单、更新采购状态，确认到货后自动入库累加。",
    },
    {
        "id": "market",
        "titleEn": "Market & Federation",
        "titleZh": "料场与共享节点",
        "descEn": "Browse local shortages, dispatch board shortages to market, and read federated peer nodes.",
        "descZh": "发布缺料到料场、匹配余料报价，跨节点聚合浏览好友自建的共享料场。",
    },
    {
        "id": "plaza",
        "titleEn": "PCB Plaza & Footprints",
        "titleZh": "PCB 广场与封装库",
        "descEn": "Explore community PCB recipes, compare recipes against your stash, and query footprints.",
        "descZh": "浏览开源 PCB 配方快照、对比个人库存一键算缺料，以及检索标准封装库。",
    },
    {
        "id": "workspace",
        "titleEn": "Invites & Backup",
        "titleZh": "邀请码与备份",
        "descEn": "Issue/revoke registration invite codes (admin) and export personal JSON asset snapshots.",
        "descZh": "管理员生成限次/永久邀请码或立即注销，一键导出个人资产 JSON 备份。",
    },
]

MCP_TOOLS: list[dict[str, Any]] = [
    # --- 1. Inventory & Catalog (7) ---
    {
        "name": "bom_health",
        "category": "inventory",
        "readOnly": True,
        "titleEn": "Workspace Health",
        "titleZh": "工作台健康状态",
        "description": "Check CookStash backend status, counts (parts, footprints, boards, PCB recipes), and registration/security policy.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "bom_list_inventory",
        "category": "inventory",
        "readOnly": True,
        "titleEn": "Search Inventory",
        "titleZh": "查询个人库存",
        "description": "Search personal BOM inventory by LCSC code, MPN, name, or footprint; optionally filter low/zero stock items.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Keyword (C-code / MPN / part name / footprint)"},
                "low_stock_only": {"type": "boolean", "description": "Only return items below safe minimum or out of stock"},
                "limit": {"type": "integer", "description": "Maximum items to return (default 50, max 200)"},
            },
        },
    },
    {
        "name": "bom_add_item",
        "category": "inventory",
        "readOnly": False,
        "titleEn": "Add Part to Stash",
        "titleZh": "新增元器件入库",
        "description": "Manually add a new component into personal inventory with LCSC code, MPN, footprint, quantity, and bin location.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "lcsc_code": {"type": "string", "description": "LCSC code, e.g. C14663"},
                "mpn": {"type": "string", "description": "Manufacturer part number"},
                "name": {"type": "string", "description": "Component description / value"},
                "category": {"type": "string", "description": "Category label, e.g. 电容 / MCU"},
                "footprint_name": {"type": "string", "description": "Package / footprint, e.g. 0402 / LQFP-48"},
                "quantity": {"type": "integer", "description": "Initial stock quantity (>= 0)"},
                "safe_min": {"type": "integer", "description": "Low-stock alert threshold (default 5)"},
                "location": {"type": "string", "description": "Storage bin / reel location"},
            },
            "required": ["lcsc_code", "name"],
        },
    },
    {
        "name": "bom_adjust_stock",
        "category": "inventory",
        "readOnly": False,
        "titleEn": "Audit / Adjust Stock",
        "titleZh": "盘点或报损调库存",
        "description": "Adjust stock quantity for an owned inventory item with audit trail (reason: 盘点 / 遗失 / 损坏).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "item_id": {"type": "string", "description": "Inventory item ID (from bom_list_inventory)"},
                "reason": {"type": "string", "enum": ["盘点", "遗失", "损坏"], "description": "盘点 sets exact target qty; 遗失/损坏 subtracts qty"},
                "quantity": {"type": "integer", "description": "Target qty (for 盘点) or deducted qty (for 遗失/损坏)"},
                "note": {"type": "string", "description": "Audit note"},
            },
            "required": ["item_id", "reason", "quantity"],
        },
    },
    {
        "name": "bom_search_catalog",
        "category": "inventory",
        "readOnly": True,
        "titleEn": "Search LCSC Catalog",
        "titleZh": "检索立创元件目录",
        "description": "Search the local LCSC / JLCPCB component catalog by C-code, MPN, package, or parametric keywords.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Search query, e.g. STM32G431, C14663, 100nF 0402"},
                "limit": {"type": "integer", "description": "Max results (default 20, max 50)"},
            },
            "required": ["query"],
        },
    },
    {
        "name": "bom_get_price_history",
        "category": "inventory",
        "readOnly": True,
        "titleEn": "Price & Stock History",
        "titleZh": "查询历史价格曲线",
        "description": "Fetch historical LCSC unit price and market stock snapshots for a given C-code.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "lcsc_code": {"type": "string", "description": "LCSC code, e.g. C114408"},
            },
            "required": ["lcsc_code"],
        },
    },
    {
        "name": "bom_sync_jlc",
        "category": "inventory",
        "readOnly": False,
        "titleEn": "Sync Live LCSC Quotes",
        "titleZh": "同步立创实时行情",
        "description": "Refresh live LCSC/JLCPCB market stock and tiered pricing for specified C-codes (or all pending parts).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "lcsc_codes": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Optional list of C-codes to sync; omit to sync pending items",
                }
            },
        },
    },
    # --- 2. Boards & Cooking / Kit Readiness (7) ---
    {
        "name": "bom_list_boards",
        "category": "boards",
        "readOnly": True,
        "titleEn": "List Boards & Insights",
        "titleZh": "列出板卡与成本分析",
        "description": "List all PCB board designs with revision, build count, buildable kits, BOM cost, and recommendation score.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "product_model": {"type": "string", "description": "Optional product model filter"},
            },
        },
    },
    {
        "name": "bom_create_board",
        "category": "boards",
        "readOnly": False,
        "titleEn": "Create Board",
        "titleZh": "新建板卡档案",
        "description": "Create a new PCB board record with revision, MCU, layer count, dimensions, and notes.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "name": {"type": "string", "description": "Board name, e.g. FOC Driver V2"},
                "revision": {"type": "string", "description": "Revision, default V1.0"},
                "product_model": {"type": "string", "description": "Product family / project tag"},
                "mcu": {"type": "string", "description": "Primary MCU / controller"},
                "layers": {"type": "integer", "description": "PCB layer count (default 4)"},
                "dimensions": {"type": "string", "description": "Board outline size, e.g. 60 x 40 mm"},
                "notes": {"type": "string", "description": "Design notes"},
            },
            "required": ["name"],
        },
    },
    {
        "name": "bom_save_board_bom",
        "category": "boards",
        "readOnly": False,
        "titleEn": "Write Structured Board BOM",
        "titleZh": "写入板卡 BOM 清单",
        "description": "Write or update a board's complete BOM lines directly from structured JSON (creates a versioned BOM snapshot).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "board_id": {"type": "string", "description": "Target board ID"},
                "label": {"type": "string", "description": "Version label, e.g. AI 整理 V1"},
                "lines": {
                    "type": "array",
                    "description": "BOM lines for 1 board",
                    "items": {
                        "type": "object",
                        "properties": {
                            "lcscCode": {"type": "string"},
                            "name": {"type": "string"},
                            "footprint": {"type": "string"},
                            "designator": {"type": "string"},
                            "qtyPerBoard": {"type": "integer"},
                        },
                        "required": ["lcscCode", "qtyPerBoard"],
                    },
                },
            },
            "required": ["board_id", "lines"],
        },
    },
    {
        "name": "bom_check_build",
        "category": "boards",
        "readOnly": True,
        "titleEn": "Check Kit Readiness",
        "titleZh": "核算单板齐套与缺料",
        "description": "Compute kit readiness, matched counts, and exact per-part shortages for building N sets of a board.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "board_id": {"type": "string", "description": "Board ID"},
                "planned_qty": {"type": "integer", "description": "Number of boards to build (default 1)"},
            },
            "required": ["board_id"],
        },
    },
    {
        "name": "bom_plan_multi_boards",
        "category": "boards",
        "readOnly": True,
        "titleEn": "Multi-Board Material Plan",
        "titleZh": "多板联合炒料核算",
        "description": "Calculate combined component requirements and shared-part shortages across multiple boards at once.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "boards": {
                    "type": "object",
                    "description": "Map of { board_id: planned_qty }, e.g. {\"brd-1\": 2, \"brd-2\": 3}",
                }
            },
            "required": ["boards"],
        },
    },
    {
        "name": "bom_record_build",
        "category": "boards",
        "readOnly": False,
        "titleEn": "Record Build & Deduct",
        "titleZh": "记录出板并扣减库存",
        "description": "Record a board build run and automatically deduct BOM quantities from personal inventory.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "board_id": {"type": "string", "description": "Board ID"},
                "qty": {"type": "integer", "description": "Number of boards built (default 1)"},
                "note": {"type": "string", "description": "Build note"},
                "allow_negative": {"type": "boolean", "description": "Clamp short items to 0 if stock is insufficient"},
            },
            "required": ["board_id"],
        },
    },
    {
        "name": "bom_delete_board",
        "category": "boards",
        "readOnly": False,
        "titleEn": "Delete Board",
        "titleZh": "删除板卡档案",
        "description": "Delete a board design owned by the current member.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "board_id": {"type": "string", "description": "Board ID to delete"},
            },
            "required": ["board_id"],
        },
    },
    # --- 3. Procurement Loop (4) ---
    {
        "name": "bom_export_shortage",
        "category": "procurement",
        "readOnly": False,
        "titleEn": "Export Shortages to Procurement",
        "titleZh": "导出缺料到采购单",
        "description": "Export calculated shortages for a board (or multi-board map) directly into pending procurement requests.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "board_id": {"type": "string", "description": "Single board ID (omit if using boards map)"},
                "planned_qty": {"type": "integer", "description": "Planned quantity for single board (default 1)"},
                "boards": {"type": "object", "description": "Optional multi-board map { board_id: qty }"},
                "note": {"type": "string", "description": "Export note"},
            },
        },
    },
    {
        "name": "bom_list_procurement",
        "category": "procurement",
        "readOnly": True,
        "titleEn": "List Procurement Queue",
        "titleZh": "查询待确认采购单",
        "description": "List procurement requests with optional status filter (待确认 / 已确认采购 / 已到货).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "status": {"type": "string", "description": "Optional status filter: 待确认 / 已确认采购 / 已到货"},
            },
        },
    },
    {
        "name": "bom_update_procurement",
        "category": "procurement",
        "readOnly": False,
        "titleEn": "Update Procurement Line",
        "titleZh": "更新采购数量与状态",
        "description": "Update order quantity, status, or note for a procurement line item.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "item_id": {"type": "string", "description": "Procurement item ID"},
                "order_qty": {"type": "integer", "description": "Planned order quantity"},
                "status": {"type": "string", "description": "待确认 / 已确认采购 / 已到货"},
                "note": {"type": "string", "description": "Note"},
            },
            "required": ["item_id"],
        },
    },
    {
        "name": "bom_receive_procurement",
        "category": "procurement",
        "readOnly": False,
        "titleEn": "Receive Delivery into Stock",
        "titleZh": "采购到货确认入库",
        "description": "Record partial or full receipt for a confirmed procurement line and automatically add quantity to personal inventory.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "item_id": {"type": "string", "description": "Procurement item ID (status must be 已确认采购)"},
                "quantity": {"type": "integer", "description": "Received quantity (> 0)"},
                "batch_ref": {"type": "string", "description": "Delivery / order batch reference"},
                "location": {"type": "string", "description": "Target bin location (default 采购收货区)"},
            },
            "required": ["item_id", "quantity"],
        },
    },
    # --- 4. Stash Market & Federation (4) ---
    {
        "name": "market_list_demands",
        "category": "market",
        "readOnly": True,
        "titleEn": "Browse Stash Market",
        "titleZh": "浏览料场需求与报价",
        "description": "List open shortage demands in the local Stash Market (both recommended matches for your surplus stock and your own posted demands).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "scope": {"type": "string", "enum": ["all", "recommended", "mine"], "description": "Filter scope (default all)"},
            },
        },
    },
    {
        "name": "market_publish_shortage",
        "category": "market",
        "readOnly": False,
        "titleEn": "Dispatch Board Shortage to Market",
        "titleZh": "一键发缺料到料场",
        "description": "Publish missing components from a board (or custom items list) to the Stash Market so peers with surplus parts can offer them.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "title": {"type": "string", "description": "Demand headline"},
                "board_id": {"type": "string", "description": "Board ID whose shortages should be published"},
                "planned_qty": {"type": "integer", "description": "Board sets (default 1)"},
                "note": {"type": "string", "description": "Additional trade note"},
                "skip_invalid": {"type": "boolean", "description": "Skip non-catalog custom part codes (default true)"},
            },
            "required": ["board_id"],
        },
    },
    {
        "name": "federation_list_peers",
        "category": "market",
        "readOnly": True,
        "titleEn": "List Connected Peer Nodes",
        "titleZh": "列出已接入共享料场",
        "description": "List external federated CookStash ECS nodes connected to this instance.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "federation_browse_feed",
        "category": "market",
        "readOnly": True,
        "titleEn": "Browse Federated Peer Feed",
        "titleZh": "聚合浏览跨节点共享料场",
        "description": "Fetch live public Stash Market demands and PCB recipes from all connected federated peer CookStash nodes.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    # --- 5. PCB Plaza & Footprints (4) ---
    {
        "name": "plaza_list_pcbs",
        "category": "plaza",
        "readOnly": True,
        "titleEn": "Browse PCB Plaza",
        "titleZh": "浏览 PCB 广场配方",
        "description": "List or search open-source original and curated PCB recipes published in the PCB Plaza.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Optional search keyword"},
                "source_type": {"type": "string", "enum": ["all", "original", "curated"], "description": "Recipe track filter"},
            },
        },
    },
    {
        "name": "plaza_get_pcb",
        "category": "plaza",
        "readOnly": True,
        "titleEn": "Inspect PCB Recipe Detail",
        "titleZh": "查看 PCB 配方与 BOM 快照",
        "description": "Get full Markdown guide, license, external links, and immutable BOM snapshot for a specific PCB Plaza listing.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "listing_id": {"type": "string", "description": "PCB listing ID"},
            },
            "required": ["listing_id"],
        },
    },
    {
        "name": "plaza_preview_shortage",
        "category": "plaza",
        "readOnly": True,
        "titleEn": "Compare Recipe vs. My Stash",
        "titleZh": "对比广场配方与个人库存",
        "description": "Compare a PCB Plaza recipe's BOM snapshot against your personal inventory to see which parts you already own and what is missing.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "listing_id": {"type": "string", "description": "PCB listing ID"},
                "board_sets": {"type": "integer", "description": "Number of sets to evaluate (default 1)"},
                "mode": {"type": "string", "enum": ["deduct_stock", "full"], "description": "deduct_stock subtracts your stock; full lists entire BOM"},
            },
            "required": ["listing_id"],
        },
    },
    {
        "name": "footprints_list",
        "category": "plaza",
        "readOnly": True,
        "titleEn": "List Standard Footprints",
        "titleZh": "查询标准封装库",
        "description": "List saved PCB footprints with pin count, dimensions, pitch, EDA library name, and 3D model availability.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Optional footprint keyword filter"},
            },
        },
    },
    # --- 6. Admin Invites & Personal Backup (2) ---
    {
        "name": "admin_manage_invites",
        "category": "workspace",
        "readOnly": False,
        "titleEn": "Manage Registration Invites",
        "titleZh": "管理注册邀请码（管理员）",
        "description": "Admin-only: list registration invite codes, create codes with max uses (0=unlimited) & expiration days (0=never), revoke immediately, or delete.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "action": {"type": "string", "enum": ["list", "create", "revoke", "delete"], "description": "Action to perform"},
                "note": {"type": "string", "description": "Note for created invite code"},
                "max_uses": {"type": "integer", "description": "Max registration uses (1..1000, or 0 for unlimited)"},
                "expires_days": {"type": "integer", "description": "Valid days (0..365, 0 = never expires)"},
                "code": {"type": "string", "description": "Target invite code (required for revoke/delete)"},
            },
            "required": ["action"],
        },
    },
    {
        "name": "backup_export_summary",
        "category": "workspace",
        "readOnly": True,
        "titleEn": "Export Personal Backup Snapshot",
        "titleZh": "导出个人资产快照",
        "description": "Export a summary (or full JSON snapshot) of your personal inventory, boards, and footprints.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "include_items": {"type": "boolean", "description": "Set true to include full arrays; default false returns counts & overview"},
            },
        },
    },
]

_MCP_TOOL_DESC_ZH: dict[str, str] = {
    "bom_health": "检查后端运行状态、库存/封装/板卡/配方统计及注册与安全策略。",
    "bom_list_inventory": "按 C 编号、型号、名称或封装检索个人 BOM 库存，支持筛选低库存与零库存项。",
    "bom_add_item": "手动录入新元器件到个人料库，支持设置封装、数量、安全库存与仓位。",
    "bom_adjust_stock": "按盘点、遗失或损坏调整个人库存数量，并自动写入审计记录。",
    "bom_search_catalog": "搜索本地 48 万+ 立创/JLCPCB 元件目录（支持 C 编号、MPN、封装与参数）。",
    "bom_get_price_history": "查询指定立创编号的历史单价与市场库存浮动曲线。",
    "bom_sync_jlc": "实时刷新指定或待同步料号的立创/JLCPCB 市场库存与阶梯报价。",
    "bom_list_boards": "列出全部板卡档案、版本号、出板次数、单板成本与可打样推荐排序。",
    "bom_create_board": "新建板卡档案，记录版本号、所属项目、主控芯片、层数与板框尺寸。",
    "bom_save_board_bom": "直接以结构化 JSON 写入或更新板卡 BOM 清单，自动生成版本快照。",
    "bom_check_build": "按计划套数核算指定板卡的齐套率、库存余量与精确缺料明细。",
    "bom_plan_multi_boards": "多板卡联合算料，汇总共用元器件总需求与合并缺料清单。",
    "bom_record_build": "记录板卡出板打样，并按单板 BOM 用量自动扣减个人库存。",
    "bom_delete_board": "永久删除本人名下的指定板卡档案。",
    "bom_export_shortage": "将单板或多板组合的缺料清单一键导出到「待确认采购」。",
    "bom_list_procurement": "查询待确认采购列表，支持按待确认 / 已确认采购 / 已到货筛选。",
    "bom_update_procurement": "修改采购条目的拟采购数量、状态或备注信息。",
    "bom_receive_procurement": "登记已确认采购条目的部分或全部到货，并自动累加进入个人库存。",
    "market_list_demands": "查看本地料场求料单（包括可匹配你余料的推荐单与本人发布单）。",
    "market_publish_shortage": "将指定板卡的缺料清单一键发布到料场，让持有余料的伙伴报价。",
    "federation_list_peers": "列出当前节点已接入的外部 CookStash 共享料场节点。",
    "federation_browse_feed": "实时聚合浏览所有已接入共享料场节点的公开需求与 PCB 配方。",
    "plaza_list_pcbs": "浏览或检索 PCB 广场的开源原创与整理类 PCB 配方卡片。",
    "plaza_get_pcb": "查看指定 PCB 广场配方的完整图文说明、协议外链与 BOM 快照。",
    "plaza_preview_shortage": "将 PCB 广场任意配方与你当前个人库存对比，一键算出已有与缺料清单。",
    "footprints_list": "检索标准封装库，查看引脚数、尺寸、间距、EDA 库及 3D 模型状态。",
    "admin_manage_invites": "仅管理员：查看、生成（可设限次/永久）、立即注销或删除注册邀请码。",
    "backup_export_summary": "导出本人料库、板卡与封装的 JSON 备份摘要或完整快照。",
}

_MCP_DESTRUCTIVE_TOOLS = {
    "bom_delete_board",
    "bom_record_build",
    "bom_adjust_stock",
    "market_publish_shortage",
    "admin_manage_invites",
}

for _tool in MCP_TOOLS:
    _tool["descriptionZh"] = _MCP_TOOL_DESC_ZH.get(_tool["name"], _tool["description"])
    _tool["destructive"] = _tool["name"] in _MCP_DESTRUCTIVE_TOOLS

_MCP_TOOL_MAP: dict[str, dict[str, Any]] = {t["name"]: t for t in MCP_TOOLS}


def _now_ts() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _require_member_mcp(authorization: str | None = Header(default=None)) -> tuple[dict, str]:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="缺少 Bearer 鉴权凭证")
    token = authorization.removeprefix("Bearer ").strip()
    if not token:
        raise HTTPException(status_code=401, detail="无效鉴权凭证")
    with get_conn() as conn:
        row = resolve_member_row_by_token(conn, token)
    if not row:
        raise HTTPException(status_code=401, detail="凭证无效或已失效")
    keys = row.keys()
    key_scope = str(row["key_scope"]) if "key_scope" in keys and row["key_scope"] else "read_write"
    return (
        {
            "id": row["id"],
            "username": row["username"] or row["name"],
            "name": row["name"],
            "isAdmin": bool(row["is_admin"]),
            "mcpScope": key_scope,
        },
        authorization,
    )


def _record_mcp_audit(
    member_id: str,
    client_name: str,
    transport: str,
    tool_name: str,
    tool_args: dict[str, Any],
    is_error: bool,
    result_summary: str,
) -> None:
    try:
        args_str = json.dumps(tool_args, ensure_ascii=False)
    except Exception:
        args_str = "{}"
    if len(args_str) > 220:
        args_str = args_str[:217] + "..."
    clean_res = (result_summary or "").strip().replace("\n", " ")[:220]
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO mcp_audit_logs (
                id, member_id, client_name, transport, tool_name,
                args_summary, is_error, result_summary, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                f"mcpa-{uuid.uuid4().hex[:12]}",
                member_id,
                (client_name or "AI MCP Client")[:64],
                "stdio" if (transport or "").lower() == "stdio" else "http",
                tool_name[:64],
                args_str,
                1 if is_error else 0,
                clean_res,
                _now_ts(),
            ),
        )
        conn.execute(
            """
            DELETE FROM mcp_audit_logs
            WHERE member_id = ? AND id NOT IN (
                SELECT id FROM mcp_audit_logs WHERE member_id = ?
                ORDER BY created_at DESC LIMIT 60
            )
            """,
            (member_id, member_id),
        )
        conn.commit()


def _record_mcp_connection(
    member_id: str,
    client_name: str,
    client_version: str = "",
    transport: str = "http",
    tool_name: str = "",
    increment_calls: bool = False,
) -> None:
    clean_name = (client_name or "AI MCP Client").strip()[:64] or "AI MCP Client"
    clean_ver = (client_version or "").strip()[:32]
    clean_transport = "stdio" if (transport or "").lower() == "stdio" else "http"
    now = _now_ts()
    with get_conn() as conn:
        existing = conn.execute(
            """
            SELECT id, call_count, last_tool, client_version
            FROM mcp_connections
            WHERE member_id = ? AND client_name = ? AND transport = ?
            """,
            (member_id, clean_name, clean_transport),
        ).fetchone()
        if existing:
            next_calls = int(existing["call_count"] or 0) + (1 if increment_calls else 0)
            next_tool = tool_name or existing["last_tool"] or ""
            next_ver = clean_ver or existing["client_version"] or ""
            conn.execute(
                """
                UPDATE mcp_connections
                SET client_version = ?, last_tool = ?, call_count = ?, last_seen_at = ?
                WHERE id = ?
                """,
                (next_ver, next_tool, next_calls, now, existing["id"]),
            )
        else:
            conn.execute(
                """
                INSERT INTO mcp_connections (
                    id, member_id, client_name, client_version, transport,
                    last_tool, call_count, connected_at, last_seen_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    f"mcpc-{uuid.uuid4().hex[:12]}",
                    member_id,
                    clean_name,
                    clean_ver,
                    clean_transport,
                    tool_name or "",
                    1 if increment_calls else 0,
                    now,
                    now,
                ),
            )
        conn.commit()


def _infer_client_name(
    request: Request,
    params: dict[str, Any],
    member_id: str = "",
    transport: str = "http",
) -> tuple[str, str]:
    info = params.get("clientInfo") if isinstance(params, dict) else None
    if isinstance(info, dict) and info.get("name"):
        return str(info.get("name")), str(info.get("version") or "")
    hdr = (request.headers.get("x-cookstash-mcp-client") or "").strip()
    if hdr:
        return hdr, ""
    if member_id:
        clean_transport = "stdio" if (transport or "").lower() == "stdio" else "http"
        with get_conn() as conn:
            prev = conn.execute(
                """
                SELECT client_name, client_version FROM mcp_connections
                WHERE member_id = ? AND transport = ?
                ORDER BY last_seen_at DESC LIMIT 1
                """,
                (member_id, clean_transport),
            ).fetchone()
        if prev and prev["client_name"]:
            return str(prev["client_name"]), str(prev["client_version"] or "")
    ua = (request.headers.get("user-agent") or "").strip()
    if ua:
        lower = ua.lower()
        for known, label in (
            ("claude", "Claude"),
            ("cursor", "Cursor"),
            ("antigravity", "Antigravity"),
            ("windsurf", "Windsurf"),
            ("cline", "Cline"),
            ("cherry", "Cherry Studio"),
            ("openai", "ChatGPT"),
            ("mcp", "MCP Client"),
        ):
            if known in lower:
                return label, ""
        return ua.split("/")[0][:40], ""
    return "AI MCP Client", ""


class CreateMcpKeyIn(BaseModel):
    label: str = Field(default="AI Bridge", max_length=60)
    scope: Literal["read_only", "read_write"] = "read_only"


@router.get("/studio/api/mcp/status")
def get_mcp_status(auth: tuple[dict, str] = Depends(_require_member_mcp)) -> dict:
    member, _ = auth
    with get_conn() as conn:
        key_row = conn.execute(
            """
            SELECT id, key_prefix, label, scope, created_at, last_used_at
            FROM mcp_api_keys
            WHERE member_id = ? AND revoked = 0
            ORDER BY created_at DESC LIMIT 1
            """,
            (member["id"],),
        ).fetchone()
        conn_rows = conn.execute(
            """
            SELECT id, client_name, client_version, transport, last_tool,
                   call_count, connected_at, last_seen_at
            FROM mcp_connections
            WHERE member_id = ?
            ORDER BY last_seen_at DESC, call_count DESC, rowid DESC LIMIT 12
            """,
            (member["id"],),
        ).fetchall()
        audit_rows = conn.execute(
            """
            SELECT id, client_name, transport, tool_name, args_summary,
                   is_error, result_summary, created_at
            FROM mcp_audit_logs
            WHERE member_id = ?
            ORDER BY created_at DESC, rowid DESC LIMIT 30
            """,
            (member["id"],),
        ).fetchall()

    active_clients = [
        {
            "id": r["id"],
            "clientName": r["client_name"],
            "clientVersion": r["client_version"],
            "transport": r["transport"],
            "lastTool": r["last_tool"],
            "callCount": int(r["call_count"] or 0),
            "connectedAt": r["connected_at"],
            "lastSeenAt": r["last_seen_at"],
        }
        for r in conn_rows
    ]
    recent_audit_logs = [
        {
            "id": r["id"],
            "clientName": r["client_name"],
            "transport": r["transport"],
            "toolName": r["tool_name"],
            "argsSummary": r["args_summary"],
            "isError": bool(r["is_error"]),
            "resultSummary": r["result_summary"],
            "createdAt": r["created_at"],
        }
        for r in audit_rows
    ]
    total_calls = sum(c["callCount"] for c in active_clients)
    last_seen = active_clients[0]["lastSeenAt"] if active_clients else ""

    return {
        "connected": len(active_clients) > 0,
        "endpoint": "/studio/api/mcp",
        "protocolVersion": MCP_PROTOCOL_VERSION,
        "serverName": MCP_SERVER_NAME,
        "serverVersion": MCP_SERVER_VERSION,
        "toolCount": len(MCP_TOOLS),
        "categories": MCP_CATEGORIES,
        "tools": MCP_TOOLS,
        "hasApiKey": key_row is not None,
        "apiKeyPrefix": key_row["key_prefix"] if key_row else "",
        "apiKeyScope": (key_row["scope"] or "read_write") if key_row else "read_only",
        "apiKeyCreatedAt": key_row["created_at"] if key_row else "",
        "apiKeyLastUsedAt": key_row["last_used_at"] if key_row else "",
        "activeClients": active_clients,
        "recentAuditLogs": recent_audit_logs,
        "totalCalls": total_calls,
        "lastSeenAt": last_seen,
    }


@router.post("/studio/api/mcp/key")
def create_or_rotate_mcp_key(
    payload: CreateMcpKeyIn | None = None,
    auth: tuple[dict, str] = Depends(_require_member_mcp),
) -> dict:
    member, _ = auth
    label = (payload.label.strip() if payload and payload.label else "AI Bridge") or "AI Bridge"
    scope = payload.scope if payload else "read_only"
    raw_key = f"csk_{secrets.token_urlsafe(30)}"
    key_hash = hashlib.sha256(raw_key.encode("utf-8")).hexdigest()
    key_prefix = f"{raw_key[:10]}…{raw_key[-4:]}"
    now = _now_ts()

    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute(
            "UPDATE mcp_api_keys SET revoked = 1 WHERE member_id = ? AND revoked = 0",
            (member["id"],),
        )
        conn.execute(
            """
            INSERT INTO mcp_api_keys (
                id, member_id, key_hash, key_prefix, label, scope, revoked, created_at, last_used_at
            ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, '')
            """,
            (f"mcpk-{uuid.uuid4().hex[:12]}", member["id"], key_hash, key_prefix, label, scope, now),
        )
        conn.commit()

    return {
        "ok": True,
        "apiKey": raw_key,
        "apiKeyPrefix": key_prefix,
        "scope": scope,
        "createdAt": now,
    }


@router.delete("/studio/api/mcp/key")
def revoke_mcp_key(auth: tuple[dict, str] = Depends(_require_member_mcp)) -> dict:
    member, _ = auth
    with get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute(
            "UPDATE mcp_api_keys SET revoked = 1 WHERE member_id = ?",
            (member["id"],),
        )
        conn.execute("DELETE FROM mcp_connections WHERE member_id = ?", (member["id"],))
        conn.commit()
    return {"ok": True}


@router.post("/studio/api/mcp/disconnect")
def disconnect_mcp_clients(auth: tuple[dict, str] = Depends(_require_member_mcp)) -> dict:
    member, _ = auth
    with get_conn() as conn:
        conn.execute("DELETE FROM mcp_connections WHERE member_id = ?", (member["id"],))
        conn.commit()
    return {"ok": True}


async def _call_internal(
    client: httpx.AsyncClient,
    method: str,
    path: str,
    auth_header: str,
    *,
    json_body: Any = None,
    params: dict[str, Any] | None = None,
) -> Any:
    headers = {"Authorization": auth_header}
    resp = await client.request(method, path, headers=headers, json=json_body, params=params)
    if resp.status_code >= 400:
        try:
            detail = resp.json().get("detail", resp.text)
        except Exception:
            detail = resp.text
        raise RuntimeError(f"HTTP {resp.status_code}: {detail}")
    return resp.json()


async def _dispatch_tool(
    app: Any,
    auth_header: str,
    name: str,
    args: dict[str, Any],
) -> Any:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://cookstash-internal", timeout=30.0) as client:
        # --- 1. Inventory & Catalog ---
        if name == "bom_health":
            return await _call_internal(client, "GET", "/studio/api/health", auth_header)

        if name == "bom_list_inventory":
            items = await _call_internal(client, "GET", "/studio/api/bom", auth_header)
            q = str(args.get("query") or "").strip().lower()
            low_only = bool(args.get("low_stock_only", False))
            limit = max(1, min(200, int(args.get("limit") or 50)))
            filtered = []
            for it in items:
                if low_only and int(it.get("quantity", 0)) >= int(it.get("safeMin", 0)) and int(it.get("quantity", 0)) > 0:
                    continue
                if q:
                    hay = f"{it.get('lcscCode','')} {it.get('mpn','')} {it.get('name','')} {it.get('footprintName','')} {it.get('location','')}".lower()
                    if q not in hay:
                        continue
                filtered.append(it)
            return {"total": len(filtered), "items": filtered[:limit]}

        if name == "bom_add_item":
            code = str(args["lcsc_code"]).strip().upper()
            return await _call_internal(
                client,
                "POST",
                "/studio/api/bom/item",
                auth_header,
                json_body={
                    "lcscCode": code,
                    "mpn": str(args.get("mpn") or code).strip(),
                    "name": str(args["name"]).strip(),
                    "category": str(args.get("category") or "MCP 入库").strip(),
                    "footprintName": str(args.get("footprint_name") or "-").strip(),
                    "quantity": max(0, int(args.get("quantity") or 0)),
                    "safeMin": max(1, int(args.get("safe_min") or 5)),
                    "location": str(args.get("location") or "个人料盒").strip(),
                },
            )

        if name == "bom_adjust_stock":
            item_id = str(args["item_id"]).strip()
            items = await _call_internal(client, "GET", "/studio/api/bom", auth_header)
            target = next((it for it in items if it["id"] == item_id), None)
            if not target:
                raise RuntimeError(f"未找到库存条目: {item_id}")
            adj_id = str(uuid.uuid4())
            return await _call_internal(
                client,
                "PUT",
                f"/studio/api/bom/item/{item_id}/adjustments/{adj_id}",
                auth_header,
                json_body={
                    "reason": str(args["reason"]),
                    "quantity": max(0, int(args["quantity"])),
                    "expectedQuantity": int(target["quantity"]),
                    "note": str(args.get("note") or "MCP 调整")[:240],
                },
            )

        if name == "bom_search_catalog":
            q = str(args["query"]).strip()
            limit = max(1, min(50, int(args.get("limit") or 20)))
            return await _call_internal(
                client, "GET", "/studio/api/catalog", auth_header, params={"q": q, "limit": limit}
            )

        if name == "bom_get_price_history":
            code = str(args["lcsc_code"]).strip().upper()
            return await _call_internal(client, "GET", f"/studio/api/price-history/{code}", auth_header)

        if name == "bom_sync_jlc":
            codes = args.get("lcsc_codes")
            body = {"lcscCodes": codes} if isinstance(codes, list) and codes else {}
            return await _call_internal(client, "POST", "/studio/api/jlc/sync", auth_header, json_body=body)

        # --- 2. Boards & Cooking ---
        if name == "bom_list_boards":
            boards = await _call_internal(client, "GET", "/studio/api/boards", auth_header)
            insights_list = await _call_internal(client, "GET", "/studio/api/boards/market-insights", auth_header)
            insights = {i["boardId"]: i for i in insights_list}
            model_filter = str(args.get("product_model") or "").strip()
            out = []
            for b in boards:
                if model_filter and b.get("productModel") != model_filter:
                    continue
                out.append(
                    {
                        "id": b["id"],
                        "name": b["name"],
                        "revision": b["revision"],
                        "productModel": b.get("productModel"),
                        "mcu": b["mcu"],
                        "layers": b["layers"],
                        "dimensions": b["dimensions"],
                        "totalLines": len(b.get("bomPreview") or []),
                        "builtCount": b.get("builtCount", 0),
                        "bomVersionId": b.get("bomVersionId"),
                        "insight": insights.get(b["id"]),
                    }
                )
            out.sort(key=lambda x: (x["insight"] or {}).get("recommendScore", -9999), reverse=True)
            return out

        if name == "bom_create_board":
            return await _call_internal(
                client,
                "POST",
                "/studio/api/boards",
                auth_header,
                json_body={
                    "name": str(args["name"]).strip(),
                    "revision": str(args.get("revision") or "V1.0").strip(),
                    "productModel": str(args.get("product_model") or "个人项目").strip(),
                    "mcu": str(args.get("mcu") or "-").strip(),
                    "layers": max(1, int(args.get("layers") or 4)),
                    "dimensions": str(args.get("dimensions") or "-").strip(),
                    "status": "可用",
                    "notes": str(args.get("notes") or "通过 MCP 创建"),
                },
            )

        if name == "bom_save_board_bom":
            board_id = str(args["board_id"]).strip()
            boards = await _call_internal(client, "GET", "/studio/api/boards", auth_header)
            board = next((b for b in boards if b["id"] == board_id), None)
            if not board:
                raise RuntimeError(f"板卡不存在: {board_id}")
            raw_lines = args.get("lines") or []
            norm_lines = [
                {
                    "lcscCode": str(l.get("lcscCode") or l.get("lcsc_code") or "").strip().upper(),
                    "name": str(l.get("name") or l.get("lcscCode") or "").strip(),
                    "footprint": str(l.get("footprint") or "-").strip(),
                    "designator": str(l.get("designator") or "-").strip(),
                    "qtyPerBoard": max(1, int(l.get("qtyPerBoard") or l.get("qty_per_board") or 1)),
                }
                for l in raw_lines
            ]
            return await _call_internal(
                client,
                "PUT",
                f"/studio/api/boards/{board_id}/bom",
                auth_header,
                json_body={
                    "baseVersionId": board.get("bomVersionId"),
                    "label": str(args.get("label") or "MCP 更新 BOM"),
                    "lines": norm_lines,
                },
            )

        if name == "bom_check_build":
            board_id = str(args["board_id"]).strip()
            planned_qty = max(1, int(args.get("planned_qty") or 1))
            boards = await _call_internal(client, "GET", "/studio/api/boards", auth_header)
            board = next((b for b in boards if b["id"] == board_id), None)
            if not board:
                raise RuntimeError(f"板卡不存在: {board_id}")
            plan = await _call_internal(
                client,
                "POST",
                "/studio/api/material-plan",
                auth_header,
                json_body={"boards": {board_id: planned_qty}},
            )
            shortages = [line for line in plan if int(line.get("short", 0)) > 0]
            return {
                "boardId": board_id,
                "boardName": board["name"],
                "plannedQty": planned_qty,
                "totalLines": len(plan),
                "okCount": len(plan) - len(shortages),
                "shortageCount": len(shortages),
                "shortages": shortages,
            }

        if name == "bom_plan_multi_boards":
            board_map = {str(k): max(1, int(v)) for k, v in (args.get("boards") or {}).items()}
            if not board_map:
                raise RuntimeError("boards 映射不能为空")
            plan = await _call_internal(
                client,
                "POST",
                "/studio/api/material-plan",
                auth_header,
                json_body={"boards": board_map},
            )
            shortages = [line for line in plan if int(line.get("short", 0)) > 0]
            return {
                "boards": board_map,
                "totalUniqueParts": len(plan),
                "shortageCount": len(shortages),
                "lines": plan,
            }

        if name == "bom_record_build":
            board_id = str(args["board_id"]).strip()
            return await _call_internal(
                client,
                "POST",
                f"/studio/api/boards/{board_id}/build",
                auth_header,
                json_body={
                    "qty": max(1, int(args.get("qty") or 1)),
                    "note": str(args.get("note") or ""),
                    "allowNegative": bool(args.get("allow_negative", False)),
                },
            )

        if name == "bom_delete_board":
            return await _call_internal(client, "DELETE", f"/studio/api/boards/{args['board_id']}", auth_header)

        # --- 3. Procurement ---
        if name == "bom_export_shortage":
            body: dict[str, Any] = {"note": str(args.get("note") or "MCP 缺料导出")}
            if args.get("boards"):
                body["boards"] = {str(k): max(1, int(v)) for k, v in args["boards"].items()}
            elif args.get("board_id"):
                body["boardId"] = str(args["board_id"])
                body["plannedQty"] = max(1, int(args.get("planned_qty") or 1))
            else:
                raise RuntimeError("请提供 board_id 或 boards")
            return await _call_internal(client, "POST", "/studio/api/procurement/export-shortage", auth_header, json_body=body)

        if name == "bom_list_procurement":
            items = await _call_internal(client, "GET", "/studio/api/procurement", auth_header)
            st = str(args.get("status") or "").strip()
            if st:
                items = [i for i in items if i.get("status") == st]
            return {"total": len(items), "items": items}

        if name == "bom_update_procurement":
            patch: dict[str, Any] = {}
            if args.get("order_qty") is not None:
                patch["orderQty"] = int(args["order_qty"])
            if args.get("status") is not None:
                patch["status"] = str(args["status"])
            if args.get("note") is not None:
                patch["note"] = str(args["note"])
            return await _call_internal(
                client, "PATCH", f"/studio/api/procurement/{args['item_id']}", auth_header, json_body=patch
            )

        if name == "bom_receive_procurement":
            return await _call_internal(
                client,
                "POST",
                f"/studio/api/procurement/{args['item_id']}/receive",
                auth_header,
                json_body={
                    "batchRef": str(args.get("batch_ref") or f"MCP-{datetime.now().strftime('%Y%m%d%H%M')}"),
                    "quantity": max(1, int(args["quantity"])),
                    "location": str(args.get("location") or "采购收货区"),
                },
            )

        # --- 4. Stash Market & Federation ---
        if name == "market_list_demands":
            scope = str(args.get("scope") or "all")
            out: dict[str, Any] = {}
            if scope in ("all", "recommended"):
                out["recommended"] = await _call_internal(client, "GET", "/studio/api/market/demands/recommended", auth_header)
            if scope in ("all", "mine"):
                out["mine"] = await _call_internal(client, "GET", "/studio/api/market/demands/mine", auth_header)
            return out

        if name == "market_publish_shortage":
            return await _call_internal(
                client,
                "POST",
                "/studio/api/market/demands",
                auth_header,
                json_body={
                    "title": str(args.get("title") or "").strip(),
                    "boardId": str(args["board_id"]).strip(),
                    "plannedQty": max(1, int(args.get("planned_qty") or 1)),
                    "note": str(args.get("note") or "").strip(),
                    "skipInvalid": bool(args.get("skip_invalid", True)),
                },
            )

        if name == "federation_list_peers":
            return await _call_internal(client, "GET", "/studio/api/federation/peers", auth_header)

        if name == "federation_browse_feed":
            return await _call_internal(client, "GET", "/studio/api/federation/feed", auth_header)

        # --- 5. PCB Plaza & Footprints ---
        if name == "plaza_list_pcbs":
            params: dict[str, Any] = {}
            if args.get("query"):
                params["q"] = str(args["query"]).strip()
            if args.get("source_type") and args["source_type"] != "all":
                params["source_type"] = str(args["source_type"])
            return await _call_internal(client, "GET", "/studio/api/pcb-market/listings", auth_header, params=params)

        if name == "plaza_get_pcb":
            return await _call_internal(
                client, "GET", f"/studio/api/pcb-market/listings/{args['listing_id']}", auth_header
            )

        if name == "plaza_preview_shortage":
            return await _call_internal(
                client,
                "POST",
                f"/studio/api/pcb-market/listings/{args['listing_id']}/preview-demand",
                auth_header,
                json_body={
                    "boardSets": max(1, int(args.get("board_sets") or 1)),
                    "mode": str(args.get("mode") or "deduct_stock"),
                },
            )

        if name == "footprints_list":
            fps = await _call_internal(client, "GET", "/studio/api/footprints", auth_header)
            q = str(args.get("query") or "").strip().lower()
            if q:
                fps = [
                    f
                    for f in fps
                    if q in f"{f.get('name','')} {f.get('category','')} {f.get('edaLibrary','')}".lower()
                ]
            return {"total": len(fps), "footprints": fps}

        # --- 6. Admin Invites & Personal Backup ---
        if name == "admin_manage_invites":
            act = str(args["action"])
            if act == "list":
                return await _call_internal(client, "GET", "/studio/api/admin/register-invites", auth_header)
            if act == "create":
                return await _call_internal(
                    client,
                    "POST",
                    "/studio/api/admin/register-invites",
                    auth_header,
                    json_body={
                        "note": str(args.get("note") or ""),
                        "count": 1,
                        "maxUses": max(0, min(1000, int(args["max_uses"]) if args.get("max_uses") is not None else 1)),
                        "expiresDays": max(0, min(365, int(args["expires_days"]) if args.get("expires_days") is not None else 7)),
                    },
                )
            code = str(args.get("code") or "").strip().upper()
            if not code:
                raise RuntimeError("请提供邀请码 code")
            if act == "revoke":
                return await _call_internal(
                    client, "POST", f"/studio/api/admin/register-invites/{code}/revoke", auth_header
                )
            if act == "delete":
                return await _call_internal(
                    client, "DELETE", f"/studio/api/admin/register-invites/{code}", auth_header
                )
            raise RuntimeError(f"不支持的邀请码操作: {act}")

        if name == "backup_export_summary":
            snap = await _call_internal(client, "GET", "/studio/api/backup/export", auth_header)
            if bool(args.get("include_items", False)):
                return snap
            return {
                "exportedAt": snap.get("exportedAt"),
                "bomCount": len(snap.get("bomItems") or []),
                "boardCount": len(snap.get("boards") or []),
                "footprintCount": len(snap.get("footprints") or []),
            }

    raise ValueError(f"Unknown MCP tool: {name}")


async def _handle_mcp_rpc(
    request: Request,
    auth: tuple[dict, str],
) -> JSONResponse:
    member, auth_header = auth
    try:
        payload = await request.json()
    except Exception:
        return JSONResponse(
            status_code=400,
            content={"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Invalid JSON"}},
        )

    if not isinstance(payload, dict):
        return JSONResponse(
            status_code=400,
            content={"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "Invalid Request"}},
        )

    req_id = payload.get("id")
    method = str(payload.get("method") or "")
    params = payload.get("params") if isinstance(payload.get("params"), dict) else {}
    is_ui_probe = request.headers.get("x-cookstash-ui-probe") == "1"
    transport = request.headers.get("x-cookstash-mcp-transport") or "http"
    client_name, client_ver = _infer_client_name(request, params, member["id"], transport)

    # JSON-RPC notification (no id)
    if method == "notifications/initialized" or (req_id is None and method.startswith("notifications/")):
        if not is_ui_probe:
            _record_mcp_connection(member["id"], client_name, client_ver, transport)
        return JSONResponse(status_code=202, content={"ok": True})

    try:
        if method == "initialize":
            if not is_ui_probe:
                _record_mcp_connection(member["id"], client_name, client_ver, transport)
            result = {
                "protocolVersion": str(params.get("protocolVersion") or MCP_PROTOCOL_VERSION),
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": {"name": MCP_SERVER_NAME, "version": MCP_SERVER_VERSION},
                "instructions": (
                    "CookStash hardware workbench MCP server. Use bom_* / market_* / plaza_* / "
                    "federation_* tools to inspect inventory, check board kit readiness, manage "
                    "procurement, browse PCB recipes, and collaborate across federated stashes."
                ),
            }
        elif method == "ping":
            result = {}
        elif method == "tools/list":
            if not is_ui_probe:
                _record_mcp_connection(member["id"], client_name, client_ver, transport)
            result = {
                "tools": [
                    {
                        "name": t["name"],
                        "description": t["description"],
                        "inputSchema": t["inputSchema"],
                        "annotations": {
                            "readOnlyHint": bool(t.get("readOnly", False)),
                            "destructiveHint": bool(t.get("destructive", False)),
                        },
                    }
                    for t in MCP_TOOLS
                ]
            }
        elif method == "tools/call":
            tool_name = str(params.get("name") or "")
            tool_args = params.get("arguments") if isinstance(params.get("arguments"), dict) else {}
            tool_meta = _MCP_TOOL_MAP.get(tool_name)
            if not is_ui_probe:
                _record_mcp_connection(
                    member["id"],
                    client_name,
                    client_ver,
                    transport,
                    tool_name=tool_name,
                    increment_calls=True,
                )
            if (
                member.get("mcpScope") == "read_only"
                and tool_meta is not None
                and not bool(tool_meta.get("readOnly", False))
            ):
                err_msg = (
                    f"当前 MCP 密钥为只读权限（read_only），已拦截写操作 {tool_name}。"
                    "请在 CookStash「MCP 助手」切换为「读写协作」密钥后再试。"
                )
                if not is_ui_probe:
                    _record_mcp_audit(member["id"], client_name, transport, tool_name, tool_args, True, err_msg)
                return JSONResponse(
                    content={
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "isError": True,
                            "content": [{"type": "text", "text": err_msg}],
                        },
                    }
                )
            out = await _dispatch_tool(request.app, auth_header, tool_name, tool_args)
            serialized = json.dumps(out, ensure_ascii=False, indent=2)
            if not is_ui_probe:
                _record_mcp_audit(member["id"], client_name, transport, tool_name, tool_args, False, serialized)
            result = {
                "content": [
                    {
                        "type": "text",
                        "text": serialized,
                    }
                ]
            }
        else:
            return JSONResponse(
                content={
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {"code": -32601, "message": f"Method not found: {method}"},
                }
            )

        return JSONResponse(content={"jsonrpc": "2.0", "id": req_id, "result": result})
    except Exception as exc:
        if method == "tools/call":
            return JSONResponse(
                content={
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "isError": True,
                        "content": [{"type": "text", "text": str(exc)}],
                    },
                }
            )
        return JSONResponse(
            content={
                "jsonrpc": "2.0",
                "id": req_id,
                "error": {"code": -32000, "message": str(exc)},
            }
        )


@router.post("/studio/api/mcp")
async def mcp_http_endpoint(
    request: Request,
    auth: tuple[dict, str] = Depends(_require_member_mcp),
) -> JSONResponse:
    return await _handle_mcp_rpc(request, auth)


@router.post("/mcp")
async def mcp_http_endpoint_alias(
    request: Request,
    auth: tuple[dict, str] = Depends(_require_member_mcp),
) -> JSONResponse:
    return await _handle_mcp_rpc(request, auth)
