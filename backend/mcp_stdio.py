#!/usr/bin/env python3
"""
CookStash MCP Server (stdio JSON-RPC 2.0 bridge).

Proxies all 28 built-in tools from the CookStash backend (`/studio/api/mcp`) and adds
2 local-filesystem upload helpers (`bom_restock_file`, `bom_upload_board_bom`),
so stdio MCP clients (Claude Code, Cursor, Antigravity, Cline, Windsurf, etc.)
get all 30 tools and automatically register live AI bridge status in CookStash.

Env vars:
  STUDIO_API_URL   (default http://127.0.0.1:8160, or https://your-cookstash-domain)
  STUDIO_API_TOKEN (recommended: personal csk_... MCP key generated in CookStash)
  STUDIO_USERNAME / STUDIO_PASSWORD (optional fallback if STUDIO_API_TOKEN is unset)
"""

from __future__ import annotations

import json
import mimetypes
import os
import sys
import urllib.error
import urllib.request
import uuid
from pathlib import Path
from typing import Any

API_BASE = os.environ.get("STUDIO_API_URL", "http://127.0.0.1:8160").rstrip("/")
USERNAME = os.environ.get("STUDIO_USERNAME", "")
PASSWORD = os.environ.get("STUDIO_PASSWORD", "")
TOKEN_ENV = os.environ.get("STUDIO_API_TOKEN", "")

_cached_token: str | None = TOKEN_ENV or None
_client_name: str = "stdio MCP Client"

LOCAL_FILE_TOOLS: list[dict[str, Any]] = [
    {
        "name": "bom_restock_file",
        "description": "Upload a local LCSC order (.xls/.xlsx) or restock CSV file to add parts into inventory and record price history.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "file_path": {"type": "string", "description": "Absolute path to local .xls/.xlsx/.csv file"},
                "board_name": {"type": "string", "description": "Optional batch / board label"},
            },
            "required": ["file_path"],
        },
    },
    {
        "name": "bom_upload_board_bom",
        "description": "Upload a local BOM CSV file directly to a specified board for kit readiness and build deduction.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "board_id": {"type": "string", "description": "Target board ID"},
                "csv_path": {"type": "string", "description": "Absolute path to local BOM CSV file"},
            },
            "required": ["board_id", "csv_path"],
        },
    },
]


def _ensure_token() -> str:
    global _cached_token
    if _cached_token:
        return _cached_token
    if not PASSWORD:
        raise RuntimeError("请配置 STUDIO_API_TOKEN（推荐 csk_...）或 STUDIO_USERNAME + STUDIO_PASSWORD")
    req = urllib.request.Request(
        f"{API_BASE}/studio/api/auth/login",
        data=json.dumps({"username": USERNAME, "password": PASSWORD}).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    _cached_token = data["token"]
    return _cached_token


def _forward_rpc(payload: dict[str, Any]) -> dict[str, Any]:
    token = _ensure_token()
    raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
        "X-CookStash-MCP-Transport": "stdio",
        "X-CookStash-MCP-Client": _client_name,
    }
    req = urllib.request.Request(f"{API_BASE}/studio/api/mcp", data=raw, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        if exc.code == 401 and PASSWORD and not TOKEN_ENV:
            global _cached_token
            _cached_token = None
            headers["Authorization"] = f"Bearer {_ensure_token()}"
            retry = urllib.request.Request(f"{API_BASE}/studio/api/mcp", data=raw, headers=headers, method="POST")
            with urllib.request.urlopen(retry, timeout=30) as resp:
                return json.loads(resp.read().decode("utf-8"))
        detail = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"HTTP {exc.code}: {detail}") from exc


def _http_upload(path: str, file_path: str, fields: dict[str, str] | None = None) -> Any:
    p = Path(file_path).expanduser().resolve()
    if not p.is_file():
        raise FileNotFoundError(f"文件不存在: {p}")
    boundary = f"----CookStashMcp{uuid.uuid4().hex}"
    chunks: list[bytes] = []
    for k, v in (fields or {}).items():
        chunks.append(f"--{boundary}\r\n".encode("utf-8"))
        chunks.append(f'Content-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode("utf-8"))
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

    req = urllib.request.Request(
        f"{API_BASE}{path}",
        data=payload,
        headers={
            "Authorization": f"Bearer {_ensure_token()}",
            "Content-Type": f"multipart/form-data; boundary={boundary}",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _write_msg(msg: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(msg, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def main() -> None:
    global _client_name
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

        if method == "initialize":
            info = params.get("clientInfo") if isinstance(params, dict) else None
            if isinstance(info, dict) and info.get("name"):
                _client_name = str(info["name"])

        if method == "notifications/initialized" or req_id is None:
            try:
                _forward_rpc(req)
            except Exception:
                pass
            continue

        try:
            if method == "tools/call" and params.get("name") in ("bom_restock_file", "bom_upload_board_bom"):
                tname = params["name"]
                targs = params.get("arguments") or {}
                if tname == "bom_restock_file":
                    out = _http_upload(
                        "/studio/api/bom/upload-csv",
                        targs["file_path"],
                        {"board_name": targs.get("board_name") or "MCP 补料入库"},
                    )
                else:
                    out = _http_upload(
                        f"/studio/api/boards/{targs['board_id']}/bom-csv",
                        targs["csv_path"],
                    )
                _write_msg(
                    {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "content": [{"type": "text", "text": json.dumps(out, ensure_ascii=False, indent=2)}]
                        },
                    }
                )
                continue

            resp = _forward_rpc(req)
            if method == "tools/list" and isinstance(resp.get("result"), dict):
                tools = list(resp["result"].get("tools") or [])
                tools.extend(LOCAL_FILE_TOOLS)
                resp["result"]["tools"] = tools
            _write_msg(resp)
        except Exception as exc:
            if method == "tools/call":
                _write_msg(
                    {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {"isError": True, "content": [{"type": "text", "text": str(exc)}]},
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
