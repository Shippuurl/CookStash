"""
Security & Hardening Utilities for CookStash:
- 7-step Pillow image upload verification & pixel re-encoding sanitizer
- ASGI streaming body size limit middleware
- Stdlib urllib.parse SSRF-safe external URL validator
- Deployment profile & registration mode policy helpers
"""

from __future__ import annotations

import io
import ipaddress
import os
import re
import tempfile
import uuid
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from PIL import Image, ImageOps, UnidentifiedImageError

# Step 3 baseline: hard ceiling on decoded pixel count (25 MP)
MAX_IMAGE_BYTES = 5 * 1024 * 1024  # 5 MiB
MAX_IMAGE_PIXELS = 25_000_000
Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS

UPLOAD_MEDIA_DIR = Path(os.environ.get("STUDIO_UPLOAD_DIR", "/app/data/user-uploads"))

SAFE_IMAGE_ID_RE = re.compile(r"^[a-f0-9]{32}\.(jpg|png|webp)$")

_PLATFORM_DOMAINS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("bilibili", ("bilibili.com", "b23.tv")),
    ("douyin", ("douyin.com", "iesdouyin.com")),
    ("github", ("github.com", "gist.github.com")),
    ("oshwhub", ("oshwhub.com", "lceda.cn", "jlcpcb.com", "szlcsc.com")),
    ("youtube", ("youtube.com", "youtu.be")),
)


def get_deployment_profile() -> str:
    raw = os.environ.get("STUDIO_DEPLOYMENT_PROFILE", "community").strip().lower()
    return "personal_private" if raw == "personal_private" else "community"


def get_registration_mode() -> str:
    """
    Resolve effective registration mode with backward compatibility:
    - open
    - invite_only
    - approval_required
    - closed
    """
    explicit = os.environ.get("STUDIO_REGISTRATION_MODE", "").strip().lower()
    if explicit in ("open", "invite_only", "approval_required", "closed"):
        return explicit
    allow_reg = os.environ.get("STUDIO_ALLOW_REGISTER", "1").strip() == "1"
    if not allow_reg:
        return "closed"
    if os.environ.get("STUDIO_REGISTER_INVITE_CODE", "").strip():
        return "invite_only"
    return "open"


def require_community_profile() -> None:
    if get_deployment_profile() == "personal_private":
        raise HTTPException(
            status_code=403,
            detail="当前服务器处于个人私有工作台模式（personal_private），已关闭公开社区广场",
        )


class ImageBodySizeLimitMiddleware:
    """
    Step 1: ASGI streaming body size limit on image upload endpoints.
    Checks both Content-Length header and cumulative streamed chunk bytes
    to stop chunked-transfer bypasses with HTTP 413 before full buffering.
    """

    def __init__(self, app, protected_paths: tuple[str, ...], max_bytes: int = MAX_IMAGE_BYTES + 128 * 1024):
        self.app = app
        self.protected_paths = protected_paths
        self.max_bytes = max_bytes

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        path = scope.get("path", "")
        method = scope.get("method", "").upper()
        if method != "POST" or path not in self.protected_paths:
            await self.app(scope, receive, send)
            return

        for k, v in scope.get("headers") or []:
            if k.lower() == b"content-length":
                try:
                    if int(v.decode("ascii")) > self.max_bytes:
                        resp = JSONResponse(
                            status_code=413,
                            content={"detail": "图片文件超过 5 MiB 大小限制"},
                        )
                        await resp(scope, receive, send)
                        return
                except ValueError:
                    pass

        received = 0
        exceeded = False

        async def limited_receive():
            nonlocal received, exceeded
            msg = await receive()
            if msg["type"] == "http.request":
                body = msg.get("body", b"")
                received += len(body)
                if received > self.max_bytes:
                    exceeded = True
                    raise _PayloadTooLargeError()
            return msg

        try:
            await self.app(scope, limited_receive, send)
        except _PayloadTooLargeError:
            if exceeded:
                resp = JSONResponse(
                    status_code=413,
                    content={"detail": "图片文件超过 5 MiB 大小限制"},
                )
                await resp(scope, receive, send)


class _PayloadTooLargeError(Exception):
    pass


async def read_limited_upload(upload: UploadFile, max_bytes: int = MAX_IMAGE_BYTES) -> bytes:
    """Step 1 (handler layer): accumulate upload chunks with strict 5 MiB cap -> HTTP 413."""
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = await upload.read(64 * 1024)
        if not chunk:
            break
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(status_code=413, detail="图片文件超过 5 MiB 大小限制")
        chunks.append(chunk)
    if total == 0:
        raise HTTPException(status_code=400, detail="上传文件为空")
    return b"".join(chunks)


def sanitize_and_save_image(raw: bytes, max_edge: int = 1920) -> str:
    """
    7-step Pillow image upload hardening pipeline:
    1. Size limit (5 MiB -> HTTP 413)
    2. Magic-byte format whitelist JPEG/PNG/WEBP only; blocks SVG/HTML/GIF (-> HTTP 415)
    3. Decompression bomb check w*h > 25_000_000 before .load() (-> HTTP 422)
    4. Multi-frame animated image rejection (-> HTTP 422)
    5. Full decode + EXIF orientation transpose (-> HTTP 400 on corrupt/truncated)
    6. Raw pixel re-encode via Image.frombytes() stripping all EXIF/GPS/ICC/tEXt chunks
    7. Random UUID filename saved outside public static dir
    """
    # Step 1
    if len(raw) == 0:
        raise HTTPException(status_code=400, detail="上传文件为空")
    if len(raw) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="图片文件超过 5 MiB 大小限制")

    # Step 2: Magic-byte whitelist (ignore filename & Content-Type completely)
    try:
        img = Image.open(io.BytesIO(raw), formats=["JPEG", "PNG", "WEBP"])
    except Image.DecompressionBombError as exc:
        raise HTTPException(status_code=422, detail="图片像素尺寸超出安全上限") from exc
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise HTTPException(
            status_code=415, detail="仅支持 JPEG / PNG / WEBP 静态图片，拒绝 SVG 或未知格式"
        ) from exc

    detected_format = (img.format or "").upper()
    if detected_format not in ("JPEG", "PNG", "WEBP"):
        raise HTTPException(status_code=415, detail="仅支持 JPEG / PNG / WEBP 静态图片")

    # Step 3: Explicit pixel-count bomb guard BEFORE .load()
    w, h = img.size
    if w <= 0 or h <= 0 or (w * h) > MAX_IMAGE_PIXELS:
        raise HTTPException(status_code=422, detail="图片分辨率超出 2500 万像素安全限制")

    # Step 4: Reject multi-frame / animated images
    if getattr(img, "n_frames", 1) > 1 or getattr(img, "is_animated", False):
        raise HTTPException(status_code=422, detail="不支持多帧动态图片，请上传静态图")

    # Step 5: EXIF orientation transpose + full pixel decode inside try/except
    try:
        img.load()
        img = ImageOps.exif_transpose(img)
        if img.width <= 0 or img.height <= 0 or (img.width * img.height) > MAX_IMAGE_PIXELS:
            raise HTTPException(status_code=422, detail="图片分辨率超出安全限制")
        if max_edge > 0 and max(img.width, img.height) > max_edge:
            img.thumbnail((max_edge, max_edge), Image.Resampling.LANCZOS)
    except HTTPException:
        raise
    except Image.DecompressionBombError as exc:
        raise HTTPException(status_code=422, detail="图片像素尺寸超出安全上限") from exc
    except Exception as exc:
        raise HTTPException(status_code=400, detail="图片数据损坏或解码失败") from exc

    # Step 6: Pure pixel re-encode stripping ALL EXIF / GPS / ICC / text metadata chunks
    has_alpha = img.mode in ("RGBA", "LA", "PA") or (
        img.mode == "P" and "transparency" in img.info
    )
    if detected_format == "JPEG":
        mode = "RGB"
        ext = "jpg"
        out_format = "JPEG"
        save_kwargs: dict = {"quality": 88, "optimize": True}
    elif detected_format == "PNG":
        mode = "RGBA" if has_alpha else "RGB"
        ext = "png"
        out_format = "PNG"
        save_kwargs = {"optimize": True}
    else:
        mode = "RGBA" if has_alpha else "RGB"
        ext = "webp"
        out_format = "WEBP"
        save_kwargs = {"quality": 86, "method": 4}

    converted = img.convert(mode)
    clean_img = Image.frombytes(mode, converted.size, converted.tobytes())

    out_buf = io.BytesIO()
    clean_img.save(out_buf, format=out_format, **save_kwargs)
    cleaned_bytes = out_buf.getvalue()

    # Step 7: Random UUID filename stored outside static web root via atomic replace
    UPLOAD_MEDIA_DIR.mkdir(parents=True, exist_ok=True)
    image_id = f"{uuid.uuid4().hex}.{ext}"
    target = UPLOAD_MEDIA_DIR / image_id
    with tempfile.NamedTemporaryFile(dir=UPLOAD_MEDIA_DIR, delete=False) as tmp:
        tmp.write(cleaned_bytes)
        tmp_path = Path(tmp.name)
    os.replace(tmp_path, target)
    return image_id


def serve_uploaded_image(image_id: str) -> FileResponse:
    if not SAFE_IMAGE_ID_RE.fullmatch(image_id):
        raise HTTPException(status_code=404, detail="图片不存在")
    path = (UPLOAD_MEDIA_DIR / image_id).resolve()
    base = UPLOAD_MEDIA_DIR.resolve()
    if base not in path.parents or not path.is_file():
        raise HTTPException(status_code=404, detail="图片不存在")
    ext = image_id.rsplit(".", 1)[-1]
    media_type = {"jpg": "image/jpeg", "png": "image/png", "webp": "image/webp"}[ext]
    return FileResponse(
        path,
        media_type=media_type,
        headers={
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "public, max-age=31536000, immutable",
        },
    )


def detect_link_platform(hostname: str) -> str:
    h = hostname.lower().rstrip(".")
    for platform, domains in _PLATFORM_DOMAINS:
        for d in domains:
            if h == d or h.endswith("." + d):
                return platform
    return "other"


def validate_external_url(raw_url: str, *, allow_empty: bool = False) -> tuple[str, str]:
    """
    SSRF-safe external URL validator using stdlib urllib.parse.urlsplit only.
    Returns (normalized_url, detected_platform). Never makes outbound network calls.
    """
    text = (raw_url or "").strip()
    if not text:
        if allow_empty:
            return "", "other"
        raise HTTPException(status_code=400, detail="外链地址不能为空")
    if len(text) > 1000:
        raise HTTPException(status_code=400, detail="外链长度不能超过 1000 字符")

    try:
        parsed = urlsplit(text)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="外链格式无效") from exc

    if parsed.scheme.lower() != "https":
        raise HTTPException(status_code=400, detail="外链仅允许使用 https:// 协议")
    if parsed.username is not None or parsed.password is not None or "@" in parsed.netloc:
        raise HTTPException(status_code=400, detail="外链不允许包含认证段（@）")

    host = (parsed.hostname or "").strip().lower().rstrip(".")
    if not host or "." not in host:
        raise HTTPException(status_code=400, detail="外链必须使用有效的公开域名")

    if host in ("localhost", "localhost.localdomain") or host.endswith(
        (".local", ".internal", ".lan", ".home", ".arpa")
    ):
        raise HTTPException(status_code=400, detail="外链禁止指向内网或本地域名")

    try:
        ipaddress.ip_address(host)
        raise HTTPException(status_code=400, detail="外链须使用公开域名，禁止直接填写 IP 地址")
    except ValueError:
        pass

    platform = detect_link_platform(host)
    return text, platform
