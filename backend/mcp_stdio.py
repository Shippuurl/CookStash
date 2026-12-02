#!/usr/bin/env python3
"""
Hardware Studio BOM MCP Server (stdio JSON-RPC 2.0).
Talks to the local studio-bom-api FastAPI backend (default http://127.0.0.1:8160).
"""

from __future__ import annotations

import json
import mimetypes
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any

API_BASE = os.environ.get("STUDIO_API_URL", "http://127.0.0.1:8160").rstrip("/")
USERNAME = os.environ.get("STUDIO_USERNAME", "")
PASSWORD = os.environ.get("STUDIO_PASSWORD", "")
TOKEN_ENV = os.environ.get("STUDIO_API_TOKEN", "")

_cached_token: str | None = TOKEN_ENV or None


def _http_json(
    path: str,
    method: str = "GET",
    body: dict[str, Any] | None = None,
    auth: bool = True,
) -> Any:
    headers: dict[str, str] = {}
    data: bytes | None = None
    if body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
    if auth:
        token = _ensure_token()
        headers["Authorization"] = f"Bearer {token}"

    req = urllib.request.Request(
        f"{API_BASE}{path}", data=data, headers=headers, method=method
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        if exc.code == 401 and auth and PASSWORD:
            global _cached_token
            _cached_token = None
            headers["Authorization"] = f"Bearer {_ensure_token()}"
            retry = urllib.request.Request(
                f"{API_BASE}{path}", data=data, headers=headers, method=method
            )
            with urllib.request.urlopen(retry, timeout=20) as resp:
                return json.loads(resp.read().decode("utf-8"))
        detail = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"HTTP {exc.code}: {detail}") from exc


def _http_upload(
    path: str,
    file_path: str,
    fields: dict[str, str] | None = None,
) -> Any:
    p = Path(file_path).expanduser().resolve()
    if not p.is_file():
        raise FileNotFoundError(f"文件不存在: {p}")

    boundary = f"----McpBoundary{uuid.uuid4().hex}"
    chunks: list[bytes] = []

    for k, v in (fields or {}).items():
        chunks.append(f"--{boundary}\r\n".encode("utf-8"))
        chunks.append(
            f'Content-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode(
                "utf-8"
            )
        )

    ctype = mimetypes.guess_type(p.name)[0] or "application/octet-stream"
    chunks.append(f"--{boundary}\r\n".encode("utf-8"))
    chunks.append(
        (
            f'Content-Disposition: form-data; name="file"; filename="{p.name}"\r\n'
            f"Content-Type: {ctype}\r\n\r\n"
        ).encode("utf-8")
    )
    chunks.append(p.read_bytes())
    chunks.append(f"\r\n--{boundary}--\r\n".encode("utf-8"))
    payload = b"".join(chunks)

    token = _ensure_token()
    req = urllib.request.Request(
        f"{API_BASE}{path}",
        data=payload,
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": f"multipart/form-data; boundary={boundary}",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"HTTP {exc.code}: {detail}") from exc


def _ensure_token() -> str:
    global _cached_token
    if _cached_token:
        return _cached_token
    if not PASSWORD:
        raise RuntimeError(
            "未配置 STUDIO_PASSWORD 或 STUDIO_API_TOKEN 环境变量，无法登录 studio-bom-api"
        )
    res = _http_json(
        "/studio/api/auth/login",
        method="POST",
        body={"username": USERNAME, "password": PASSWORD},
        auth=False,
    )
    _cached_token = res["token"]
    return _cached_token


TOOLS: list[dict[str, Any]] = [
    {
        "name": "bom_health",
        "description": "检查 Hardware Studio BOM 后端服务健康状态及当前成员、物料、封装、板卡数量。",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "bom_list_inventory",
        "description": "查询当前工作室 BOM 库存列表，支持按料号/型号/器件名搜索及低库存筛选。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {
                    "type": "string",
                    "description": "搜索关键字（C编号/MPN/器件名称/封装）",
                },
                "low_stock_only": {
                    "type": "boolean",
                    "description": "是否仅返回低于安全库存或零库存项",
                },
                "limit": {
                    "type": "integer",
                    "description": "最多返回条数，默认 50",
                },
            },
        },
    },
    {
        "name": "bom_get_price_history",
        "description": "查询指定立创编号（如 C114408）的历史价格与市场库存浮动快照。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "lcsc_code": {"type": "string", "description": "立创商品编号，如 C114408"}
            },
            "required": ["lcsc_code"],
        },
    },
    {
        "name": "bom_sync_jlc",
        "description": "实时同步立创/JLCPCB 库存与阶梯价格，并自动记录到 price_history。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "lcsc_codes": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "要同步的立创编号列表；省略则同步待同步项",
                }
            },
        },
    },
    {
        "name": "bom_restock_file",
        "description": "上传立创商城导出的订单详情(.xls/.xlsx)或补料模板(.csv)进行补料入库（同料号累加库存并记录价格历史）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "file_path": {"type": "string", "description": "本地 .xls/.xlsx/.csv 文件绝对路径"},
                "board_name": {"type": "string", "description": "批次关联板卡说明，可选"},
            },
            "required": ["file_path"],
        },
    },
    {
        "name": "bom_list_boards",
        "description": "列出所有板卡及其所属产品型号、累计出板数、以及实时市场推荐排序（本地可打套数、市场有货率、单板成本、补齐1套成本）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "product_model": {
                    "type": "string",
                    "description": "按产品型号筛选（如 轮足机器人阿尔法），省略返回全部",
                }
            },
        },
    },
    {
        "name": "bom_create_board",
        "description": "新增板卡档案（支持指定所属产品型号），并可选直接关联导入其工作台 BOM CSV。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "name": {"type": "string", "description": "板卡名称，如 A6 六层逻辑板"},
                "revision": {"type": "string", "description": "版本号，默认 V1.0"},
                "product_model": {"type": "string", "description": "所属产品型号，如 轮足机器人阿尔法"},
                "mcu": {"type": "string", "description": "主控/核心芯片"},
                "layers": {"type": "integer", "description": "PCB 层数"},
                "dimensions": {"type": "string", "description": "板框尺寸，如 85 × 55 mm"},
                "notes": {"type": "string", "description": "备注说明"},
                "bom_csv_path": {
                    "type": "string",
                    "description": "可选：创建后立即导入的 BOM CSV 绝对路径",
                },
            },
            "required": ["name"],
        },
    },
    {
        "name": "bom_upload_board_bom",
        "description": "为指定板卡导入或更新 BOM CSV 清单（用于核算可打套数与出板扣料）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "board_id": {"type": "string", "description": "板卡 ID，如 brd-a5-main"},
                "csv_path": {"type": "string", "description": "BOM CSV 文件绝对路径"},
            },
            "required": ["board_id", "csv_path"],
        },
    },
    {
        "name": "bom_delete_board",
        "description": "删除指定板卡档案。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "board_id": {"type": "string", "description": "要删除的板卡 ID"}
            },
            "required": ["board_id"],
        },
    },
    {
        "name": "bom_check_build",
        "description": "按计划出板数量核算指定板卡的 BOM 齐套情况、当前库存与缺料明细。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "board_id": {"type": "string", "description": "板卡 ID"},
                "planned_qty": {"type": "integer", "description": "计划出板套数，默认 1"},
            },
            "required": ["board_id"],
        },
    },
    {
        "name": "bom_record_build",
        "description": "手动记录板卡出板并自动按单板 BOM 用量扣减库存。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "board_id": {"type": "string", "description": "板卡 ID"},
                "qty": {"type": "integer", "description": "出板套数，默认 1"},
                "note": {"type": "string", "description": "出板备注"},
                "allow_negative": {
                    "type": "boolean",
                    "description": "缺料时是否仍强行出板（缺料项扣至 0），默认 false",
                },
            },
            "required": ["board_id"],
        },
    },
    {
        "name": "bom_export_shortage",
        "description": "将指定板卡按计划套数核算出的缺料一键导出到「待确认采购」列表。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "board_id": {"type": "string", "description": "板卡 ID"},
                "planned_qty": {"type": "integer", "description": "计划出板套数，默认 1"},
                "note": {"type": "string", "description": "导出备注"},
            },
            "required": ["board_id"],
        },
    },
    {
        "name": "bom_list_procurement",
        "description": "查询「待确认采购」列表，支持按状态筛选。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "status": {
                    "type": "string",
                    "description": "状态筛选：待确认 / 已确认采购 / 已到货",
                }
            },
        },
    },
    {
        "name": "bom_update_procurement",
        "description": "更新「待确认采购」条目的拟采购数量、状态或备注。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "item_id": {"type": "string", "description": "采购条目 ID"},
                "order_qty": {"type": "integer", "description": "拟采购数量"},
                "status": {"type": "string", "description": "待确认 / 已确认采购 / 已到货"},
                "note": {"type": "string", "description": "备注"},
            },
            "required": ["item_id"],
        },
    },
]


def _call_tool(name: str, args: dict[str, Any]) -> Any:
    if name == "bom_health":
        return _http_json("/studio/api/health", auth=False)

    if name == "bom_list_inventory":
        items = _http_json("/studio/api/bom")
        q = (args.get("query") or "").strip().lower()
        low_only = bool(args.get("low_stock_only", False))
        limit = int(args.get("limit") or 50)
        filtered = []
        for it in items:
            if low_only and it["quantity"] >= it["safeMin"] and it["quantity"] > 0:
                continue
            if q:
                hay = f"{it['lcscCode']} {it['mpn']} {it['name']} {it['footprintName']}".lower()
                if q not in hay:
                    continue
            filtered.append(it)
        return {"total": len(filtered), "items": filtered[:limit]}

    if name == "bom_get_price_history":
        code = urllib.parse.quote(str(args["lcsc_code"]).strip().upper())
        return _http_json(f"/studio/api/price-history/{code}")

    if name == "bom_sync_jlc":
        codes = args.get("lcsc_codes")
        body = {"lcscCodes": codes} if codes else {}
        return _http_json("/studio/api/jlc/sync", method="POST", body=body)

    if name == "bom_restock_file":
        return _http_upload(
            "/studio/api/bom/upload-csv",
            args["file_path"],
            {"board_name": args.get("board_name") or "MCP 补料入库"},
        )

    if name == "bom_list_boards":
        boards = _http_json("/studio/api/boards")
        insights = {
            i["boardId"]: i for i in _http_json("/studio/api/boards/market-insights")
        }
        model_filter = (args.get("product_model") or "").strip()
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
                    "insight": insights.get(b["id"]),
                }
            )
        out.sort(
            key=lambda x: (x["insight"] or {}).get("recommendScore", -9999),
            reverse=True,
        )
        return out

    if name == "bom_create_board":
        created = _http_json(
            "/studio/api/boards",
            method="POST",
            body={
                "name": args["name"],
                "revision": args.get("revision") or "V1.0",
                "productModel": args.get("product_model") or "轮足机器人阿尔法",
                "mcu": args.get("mcu") or "-",
                "layers": int(args.get("layers") or 4),
                "dimensions": args.get("dimensions") or "-",
                "status": "可用",
                "notes": args.get("notes") or "通过 MCP 创建板卡档案。",
            },
        )
        csv_path = args.get("bom_csv_path")
        if csv_path:
            up = _http_upload(
                f"/studio/api/boards/{created['id']}/bom-csv", csv_path
            )
            return {"board": up["board"], "bomLineCount": up["lineCount"]}
        return {"board": created}

    if name == "bom_upload_board_bom":
        return _http_upload(
            f"/studio/api/boards/{args['board_id']}/bom-csv", args["csv_path"]
        )

    if name == "bom_delete_board":
        return _http_json(
            f"/studio/api/boards/{args['board_id']}", method="DELETE"
        )

    if name == "bom_check_build":
        board_id = args["board_id"]
        planned_qty = max(1, int(args.get("planned_qty") or 1))
        boards = _http_json("/studio/api/boards")
        board = next((b for b in boards if b["id"] == board_id), None)
        if not board:
            raise RuntimeError(f"板卡不存在: {board_id}")
        bom = _http_json("/studio/api/bom")
        stock_by_code: dict[str, int] = {}
        for item in bom:
            c = item["lcscCode"].strip().upper()
            stock_by_code[c] = stock_by_code.get(c, 0) + int(item["quantity"])

        lines = [l for l in board.get("bomPreview") or [] if l.get("qtyPerBoard", 0) > 0]
        shortages = []
        ok_count = 0
        for l in lines:
            c = l["lcscCode"].strip().upper()
            need = int(l["qtyPerBoard"]) * planned_qty
            stock = stock_by_code.get(c, 0)
            if stock >= need:
                ok_count += 1
            else:
                shortages.append(
                    {
                        "lcscCode": c,
                        "name": l["name"],
                        "footprint": l["footprint"],
                        "need": need,
                        "stock": stock,
                        "short": need - stock,
                    }
                )
        return {
            "boardId": board_id,
            "boardName": board["name"],
            "plannedQty": planned_qty,
            "totalLines": len(lines),
            "okCount": ok_count,
            "shortageCount": len(shortages),
            "shortages": shortages,
        }

    if name == "bom_record_build":
        return _http_json(
            f"/studio/api/boards/{args['board_id']}/build",
            method="POST",
            body={
                "qty": max(1, int(args.get("qty") or 1)),
                "note": args.get("note") or "",
                "allowNegative": bool(args.get("allow_negative", False)),
            },
        )

    if name == "bom_export_shortage":
        return _http_json(
            "/studio/api/procurement/export-shortage",
            method="POST",
            body={
                "boardId": args["board_id"],
                "plannedQty": max(1, int(args.get("planned_qty") or 1)),
                "note": args.get("note") or "",
            },
        )

    if name == "bom_list_procurement":
        items = _http_json("/studio/api/procurement")
        st = (args.get("status") or "").strip()
        if st:
            items = [i for i in items if i["status"] == st]
        return {"total": len(items), "items": items}

    if name == "bom_update_procurement":
        patch: dict[str, Any] = {}
        if "order_qty" in args and args["order_qty"] is not None:
            patch["orderQty"] = int(args["order_qty"])
        if "status" in args and args["status"] is not None:
            patch["status"] = str(args["status"])
        if "note" in args and args["note"] is not None:
            patch["note"] = str(args["note"])
        return _http_json(
            f"/studio/api/procurement/{args['item_id']}", method="PATCH", body=patch
        )

    raise ValueError(f"Unknown tool: {name}")


def _write_msg(msg: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(msg, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def main() -> None:
    for line in sys.stdin:
        raw = line.strip()
        if not raw:
            continue
        try:
            req = json.loads(raw)
        except json.JSONDecodeError:
            continue

        req_id = req.get("id")
        method = req.get("method")
        params = req.get("params") or {}

        if method == "notifications/initialized" or req_id is None:
            continue

        try:
            if method == "initialize":
                result = {
                    "protocolVersion": params.get("protocolVersion") or "2024-11-05",
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": "studio-bom", "version": "0.1.0"},
                }
            elif method == "ping":
                result = {}
            elif method == "tools/list":
                result = {"tools": TOOLS}
            elif method == "tools/call":
                tool_name = params.get("name", "")
                tool_args = params.get("arguments") or {}
                out = _call_tool(tool_name, tool_args)
                result = {
                    "content": [
                        {
                            "type": "text",
                            "text": json.dumps(out, ensure_ascii=False, indent=2),
                        }
                    ]
                }
            else:
                _write_msg(
                    {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "error": {"code": -32601, "message": f"Method not found: {method}"},
                    }
                )
                continue

            _write_msg({"jsonrpc": "2.0", "id": req_id, "result": result})
        except Exception as exc:
            if method == "tools/call":
                _write_msg(
                    {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "isError": True,
                            "content": [{"type": "text", "text": str(exc)}],
                        },
                    }
                )
            else:
                _write_msg(
                    {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "error": {"code": -32000, "message": str(exc)},
                    }
                )


if __name__ == "__main__":
    main()
