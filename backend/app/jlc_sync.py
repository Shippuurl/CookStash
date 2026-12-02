import math
import re
from datetime import datetime

import httpx


JLC_HEADERS = {"Accept": "application/json", "User-Agent": "StudioBOM/1.0", "Referer": "https://jlcpcb.com/"}


async def product_detail(code, client):
    response = await client.get("https://wmsc.lcsc.com/ftps/wm/product/detail", params={"productCode": code})
    response.raise_for_status()
    payload = response.json()
    if not isinstance(payload, dict) or payload.get("code") != 200 or "result" not in payload:
        raise ValueError("商城接口未返回有效结果")
    data = payload["result"]
    if data is not None and (not isinstance(data, dict) or data.get("productCode") != code):
        raise ValueError("商城返回的料号不匹配")
    return data


def parse_lcsc_quote(code: str, payload: dict) -> dict | None:
    data = payload.get("result")
    if payload.get("code") != 200 or not isinstance(data, dict) or data.get("productCode") != code:
        return None
    stock = data.get("stockNumber")
    if type(stock) is not int or stock < 0:
        return None
    tiers = []
    for tier in data.get("productPriceList") or []:
        qty = int(tier["ladder"])
        price = float(tier["usdPrice"])
        if qty > 0 and math.isfinite(price) and price > 0:
            tiers.append({"qty": qty, "price": price})
    tiers.sort(key=lambda t: t["qty"])
    if stock and not tiers:
        return None
    return {
        "jlc_stock": stock,
        "unit_price": tiers[0]["price"] if tiers else 0,
        "currency": "USD",
        "price_tiers": tiers,
        "moq": max(1, int(data.get("minBuyNumber") or (tiers[0]["qty"] if tiers else 1))),
        "min_increment": 1,
        "updated_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "sync_status": "stale" if stock == 0 else "synced",
        "source": "lcsc_sync",
        "images": data.get("productImages"),
        "details": {
            "lcsc": code, "model": data.get("productModel"), "manufacturer": data.get("brandNameEn"),
            "package": data.get("encapStandard"), "category": data.get("parentCatalogName"),
            "subcategory": data.get("catalogName"), "description": data.get("productIntroEn"),
            "productId": data.get("productId"),
        },
    }


async def fetch_jlc_part_quote(code: str, client: httpx.AsyncClient, *, strict=False) -> dict | None:
    if not re.fullmatch(r"C[0-9]+", code):
        return None
    try:
        data = await product_detail(code, client)
        if data:
            quote = parse_lcsc_quote(code, {"code": 200, "result": data})
            if not quote and strict:
                raise ValueError("商城报价字段不完整")
            return quote
    except (httpx.HTTPError, KeyError, ValueError, TypeError, OverflowError):
        if strict:
            raise
    return None


async def discover_gateway(client: httpx.AsyncClient, previous_port: int | None) -> tuple[int | None, str | None]:
    ports = list(range(49620, 49630))
    if previous_port in ports:
        ports.remove(previous_port)
        ports.insert(0, previous_port)
    listening = None
    for port in ports:
        try:
            response = await client.get(f"http://127.0.0.1:{port}/health")
            response.raise_for_status()
            data = response.json()
        except (httpx.HTTPError, ValueError):
            continue
        if not isinstance(data, dict) or data.get("service") != "easyeda-bridge" or data.get("status") != "ok":
            continue
        listening = listening or port
        window = data.get("activeWindowId")
        if data.get("edaConnected") is True and isinstance(window, str) and window:
            return port, window
    return listening, None
