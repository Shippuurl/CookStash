import asyncio
import hashlib
import json
import os
import re
import sqlite3
import time
from contextlib import closing
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import quote, urlsplit

import httpx
from fastapi import HTTPException
from fastapi.responses import FileResponse

from app.db import get_conn

CATALOG = Path(os.getenv("JLCPCB_DATABASE_PATH", "/catalog/components.sqlite"))
MEDIA = Path(os.getenv("STUDIO_IMAGE_DIR", "/app/data/part-images"))
IMAGE_BASE = "https://assets.lcsc.com/images/lcsc/900x900/"


def catalog_db():
    try:
        conn = sqlite3.connect(CATALOG.resolve().as_uri() + "?mode=ro", uri=True)
    except sqlite3.OperationalError as exc:
        raise HTTPException(503, "本地元件目录暂不可用") from exc
    conn.row_factory = sqlite3.Row
    return conn


PART_COLUMNS = "lcsc, mfr_part AS model, manufacturer, package, category, subcategory, description"


def search_catalog(query):
    term = query.strip()
    if len(term) < 2:
        return []
    pattern = term.replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%"
    with closing(catalog_db()) as db:
        rows = db.execute(f"""SELECT {PART_COLUMNS} FROM components
                 WHERE lcsc LIKE ? ESCAPE '!' OR mfr_part LIKE ? ESCAPE '!'
                 ORDER BY lcsc = ? COLLATE NOCASE DESC, mfr_part = ? COLLATE NOCASE DESC,
                          length(mfr_part), lcsc LIMIT 40""", (pattern, pattern, term, term))
        return [dict(r) for r in rows]


def normalize_code(code):
    code = code.strip().upper()
    if not re.fullmatch(r"C[0-9]{1,16}", code):
        raise HTTPException(404, "无效料号")
    return code


def lookup_catalog_codes(codes: list[str], studio_conn=None) -> dict[str, dict]:
    """Verify which LCSC codes exist in the authoritative LCSC catalog (local DB + supplier_parts)."""
    valid_fmt = sorted(
        {
            str(c).strip().upper()
            for c in codes
            if re.fullmatch(r"C[0-9]{1,16}", str(c).strip().upper())
        }
    )
    if not valid_fmt:
        return {}

    found: dict[str, dict] = {}
    try:
        with closing(catalog_db()) as db:
            for i in range(0, len(valid_fmt), 400):
                chunk = valid_fmt[i : i + 400]
                ph = ",".join("?" * len(chunk))
                rows = db.execute(
                    f"SELECT {PART_COLUMNS} FROM components WHERE lcsc IN ({ph})",
                    chunk,
                ).fetchall()
                for r in rows:
                    d = dict(r)
                    found[str(d["lcsc"]).strip().upper()] = d
    except HTTPException:
        pass

    missing = [c for c in valid_fmt if c not in found]
    if missing:
        def _query_supplier(conn):
            for i in range(0, len(missing), 400):
                chunk = missing[i : i + 400]
                ph = ",".join("?" * len(chunk))
                rows = conn.execute(
                    f"SELECT lcsc_code, model, details_json FROM supplier_parts WHERE lcsc_code IN ({ph})",
                    chunk,
                ).fetchall()
                for r in rows:
                    code = str(r["lcsc_code"]).strip().upper()
                    details = json.loads(r["details_json"] or "{}")
                    found[code] = {
                        "lcsc": code,
                        "model": details.get("model") or r["model"] or code,
                        "manufacturer": details.get("manufacturer") or "",
                        "package": details.get("package") or "-",
                        "category": details.get("category") or "",
                        "subcategory": details.get("subcategory") or "",
                        "description": details.get("description") or "",
                    }

        if studio_conn is not None:
            _query_supplier(studio_conn)
        else:
            with get_conn() as conn:
                _query_supplier(conn)

    return found


async def domestic_detail(code, product_id):
    if not re.fullmatch(r"[0-9]{1,16}", str(product_id)):
        return {}
    url = f"https://item.szlcsc.com/{product_id}.html"
    with get_conn() as db:
        cached = db.execute("SELECT domestic_json, domestic_checked_at FROM supplier_parts WHERE lcsc_code=?",
                            (code,)).fetchone()
    previous = json.loads(cached["domestic_json"]) if cached and cached["domestic_json"] else {}
    if cached and time.time() - (cached["domestic_checked_at"] or 0) < 900:
        return previous
    try:
        async with httpx.AsyncClient(timeout=4, headers={"User-Agent": "StudioBOM/1.0", "Accept": "text/html"}) as client:
            response = await client.get(url)
            response.raise_for_status()
        script = re.search(r'<script\b[^>]*\bid="__NEXT_DATA__"[^>]*>(.*?)</script>', response.text, re.S)
        if not script:
            return previous
        web = json.loads(script[1])["props"]["pageProps"]["webData"]
        product = web["productRecord"]
        if product["productCode"] != code or str(product["productId"]) != str(product_id):
            return previous
        smt_stock = web.get("smtStockNumber")
        domestic = {
            "manufacturer": product.get("productGradePlateName"), "package": product.get("encapsulationModel"),
            "subcategory": (web.get("currentCatalog") or {}).get("catalogName"), "description": product.get("remark"),
            "smtStock": smt_stock if type(smt_stock) is int and smt_stock >= 0 else None,
        }
    except (httpx.HTTPError, KeyError, ValueError, TypeError, AttributeError):
        return previous
    with get_conn() as db:
        db.execute("UPDATE supplier_parts SET domestic_json=?, domestic_checked_at=? WHERE lcsc_code=?",
                   (json.dumps(domestic, ensure_ascii=False), time.time(), code))
    return domestic


def valid_image(url):
    if not isinstance(url, str) or len(url) > 2000:
        return False
    try:
        parsed = urlsplit(url)
        return (parsed.scheme == "https" and parsed.netloc == "assets.lcsc.com"
                and parsed.path.startswith("/images/") and not parsed.fragment)
    except ValueError:
        return False


def atomic_write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        staging = Path(tmp.name)
        try:
            tmp.write(data)
            tmp.flush()
            staging.replace(path)
        finally:
            staging.unlink(missing_ok=True)


def record_images(code, urls):
    if not isinstance(urls, list):
        return
    urls = list(dict.fromkeys(u for u in urls if valid_image(u)))[:12]
    path = MEDIA / (normalize_code(code) + ".json")
    if not urls and path.exists():
        return
    atomic_write(path, json.dumps(urls).encode())


def saved_images(code):
    path = MEDIA / (code + ".json")
    try:
        return json.loads(path.read_bytes()), path.stat().st_mtime
    except (FileNotFoundError, ValueError):
        return [], 0


def part_detail(code, supplier):
    code = normalize_code(code)
    try:
        with closing(catalog_db()) as db:
            row = db.execute(f"SELECT {PART_COLUMNS}, image FROM components WHERE lcsc=?", (code,)).fetchone()
    except HTTPException:
        if not supplier:
            raise
        row = None
    urls, _ = saved_images(code)
    if not urls and row and row["image"]:
        image = row["image"]
        if "/" not in image:
            image = IMAGE_BASE + quote(image)
        if valid_image(image):
            record_images(code, [image])
            urls = [image]
    fields = dict(row) if row else {"lcsc": code}
    if supplier:
        fields.update({k: v for k, v in supplier.items() if v is not None})
    fields.pop("image", None)
    fields["images"] = [f"/studio/api/catalog-images/{code}/{i}" for i in range(len(urls))]
    return fields


def raster_type(data):
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return "image/webp"
    return None


IMAGE_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
    ),
    "Referer": "https://www.lcsc.com/",
    "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
}


async def image_file(code, index):
    code = normalize_code(code)
    urls, _ = saved_images(code)
    if not 0 <= index < len(urls) or not valid_image(urls[index]):
        raise HTTPException(404, "暂无商品图")
    url = urls[index]
    path = MEDIA / (hashlib.sha256(url.encode()).hexdigest() + ".img")
    if not path.is_file():
        try:
            async with httpx.AsyncClient(
                timeout=12, headers=IMAGE_HEADERS, follow_redirects=True
            ) as client:
                async with client.stream("GET", url) as response:
                    response.raise_for_status()
                    body = bytearray()
                    async for chunk in response.aiter_bytes():
                        body.extend(chunk)
                        if len(body) > 8 * 1024 * 1024:
                            raise HTTPException(502, "商城图片超过大小限制")
            if not raster_type(body):
                raise HTTPException(502, "商城未返回有效商品图")
            await asyncio.to_thread(atomic_write, path, body)
        except httpx.HTTPError as exc:
            raise HTTPException(502, "商城图片暂时无法读取") from exc
    with path.open("rb") as file:
        mime = raster_type(file.read(16))
    return FileResponse(path, media_type=mime, headers={"Cache-Control": "public, max-age=3600"})
