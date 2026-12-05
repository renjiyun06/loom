"""MinerU's hosted PDF parser. Call under the material's ingestion lock."""

import ctypes
import hashlib
import json
import os
import shutil
import time
import zipfile
from ctypes import wintypes
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen


class Pending(Exception):
    """The saved batch can be resumed on the next call."""


class SplitRequired(Exception):
    pass


class BatchExpired(ValueError):
    pass


def token_for(base):
    token = os.environ.get("MINERU_API_TOKEN")
    if token:
        return token
    config = base / "config/mineru.local.json"
    if not config.exists():
        raise ValueError("请配置 MINERU_API_TOKEN 或 config/mineru.local.json 的 credentialFile")
    filename = Path(os.path.expandvars(json.loads(config.read_text("utf-8-sig"))["credentialFile"]))
    encrypted = filename.read_bytes()

    class Blob(ctypes.Structure):
        _fields_ = [("size", wintypes.DWORD), ("data", ctypes.POINTER(ctypes.c_ubyte))]

    buf = (ctypes.c_ubyte * len(encrypted)).from_buffer_copy(encrypted)
    source, dest = Blob(len(buf), buf), Blob()
    if not ctypes.windll.crypt32.CryptUnprotectData(
        ctypes.byref(source), None, None, None, None, 1, ctypes.byref(dest)
    ):
        raise ValueError("当前 Windows 账户无法解密 MinerU 凭据")
    try:
        return ctypes.string_at(dest.data, dest.size).decode("ascii")
    finally:
        ctypes.windll.kernel32.LocalFree(dest.data)


def api(token, path, data=None, *, timeout=40):
    headers = {"Authorization": "Bearer " + token, "Content-Type": "application/json"}
    body = None if data is None else json.dumps(data).encode()
    request = Request("https://mineru.net/api/v4/" + path, data=body, headers=headers)
    try:
        with urlopen(request, timeout=timeout) as response:
            result = json.load(response)
    except HTTPError as exc:
        if exc.code == 404 and path.startswith("extract-results/"):
            raise BatchExpired("MinerU 已无法找到此批次，请用原参数重新收录") from None
        raise ValueError(f"MinerU API HTTP {exc.code}") from None
    if result.get("code") == -60012:
        raise BatchExpired("MinerU 已无法找到此批次，请用原参数重新收录")
    if result.get("code") != 0:
        raise ValueError(f"MinerU API {result.get('code')}: {result.get('msg', '')}")
    return result["data"]


def daily_quota(base):
    checked = int(time.time())
    try:
        daily = api(token_for(base), "extract/status", timeout=8)["daily"]
        def count(key):
            value = daily.get(key)
            return value if type(value) is int and value >= 0 else None
        allowed, used = count("allow_file_num"), count("used_file_num")
        pages, files = count("left"), None if allowed is None or used is None else max(0, allowed - used)
        if pages is not None or files is not None:
            return {"status": "ready", "checkedAt": checked, "pagesLeft": pages, "pagesUsed": count("used"),
                    "filesLeft": files, "filesUsed": used, "filesAllowed": allowed}
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        pass
    return {"status": "unavailable", "checkedAt": checked}


def write_state(file, state):
    tmp = file.with_suffix(".tmp")
    tmp.write_text(json.dumps(state), "utf-8")
    tmp.replace(file)


def download(url, file):
    if urlsplit(url).scheme != "https":
        raise ValueError("无效的 MinerU 结果地址")
    tmp = file.with_suffix(".part")
    try:
        with urlopen(url, timeout=90) as response, tmp.open("wb") as dest:
            shutil.copyfileobj(response, dest)
        with zipfile.ZipFile(tmp) as archive:
            if "layout.json" not in archive.namelist():
                raise ValueError("MinerU 结果缺少 layout.json")
        tmp.replace(file)
    finally:
        tmp.unlink(missing_ok=True)


def reusable_parts(folder, page_count):
    """Existing results and submitted batches can cover newly selected, narrower chapters."""
    parts = []
    for part in folder.iterdir() if folder.is_dir() else ():
        bounds = part.name.split("-")
        if len(bounds) != 2 or not all(bound.isascii() and bound.isdecimal() for bound in bounds):
            continue
        left, right = map(int, bounds)
        if not 1 <= left <= right <= page_count:
            continue
        completed = (part / "result.zip").is_file()
        if not completed:
            job = part / "batch.json"
            if not job.is_file():
                continue
            try:
                saved = json.loads(job.read_text("utf-8"))
            except (OSError, ValueError):
                continue
            if not isinstance(saved, dict) or not saved.get("id") or "upload" in saved:
                continue
        parts.append((not completed, right - left, left, right))
    return [(left, right) for _, _, left, right in sorted(parts)]


def package_for(base, pdf, first, last, folder, deadline, *, report=None):
    import fitz

    folder.mkdir(parents=True, exist_ok=True)
    package = folder / "result.zip"
    if package.exists():
        return package
    job = folder / "batch.json"
    upload = folder / "input.pdf"
    token = token_for(base)
    if job.exists():
        state = json.loads(job.read_text("utf-8"))
    else:
        # A part always starts at local PDF page 1. Retain its original offset separately.
        with fitz.open() as part:
            part.insert_pdf(pdf, from_page=first - 1, to_page=last - 1)
            part.save(upload, garbage=4, deflate=True)
        if upload.stat().st_size > 200_000_000:
            upload.unlink()
            if first == last:
                raise ValueError(f"原 PDF 第 {first} 页单独超过 200 MB")
            raise SplitRequired()
        data = api(
            token,
            "file-urls/batch",
            {
                "model_version": "vlm",
                "enable_formula": True,
                "language": "ch",
                "files": [{"name": "material.pdf"}],
            },
        )
        state = {"id": data["batch_id"], "upload": data["file_urls"][0]}
        write_state(job, state)
    if "upload" in state:
        if report:
            report("正在上传")
        url = state["upload"]
        if urlsplit(url).scheme != "https":
            raise ValueError("无效的 MinerU 上传地址")
        # Supply an empty header rather than urllib's form-encoded default.
        with upload.open("rb") as data:
            req = Request(
                url,
                method="PUT",
                data=data,
                headers={"Content-Length": str(upload.stat().st_size), "Content-Type": ""},
            )
            try:
                with urlopen(req, timeout=120):
                    pass
            except HTTPError as exc:
                if exc.code in (401, 403):
                    job.unlink(missing_ok=True)
                raise ValueError(f"MinerU 上传 HTTP {exc.code}，可用相同请求重试") from None
        write_state(job, {"id": state["id"]})
    while True:
        try:
            info = api(token, "extract-results/batch/" + state["id"])["extract_result"]
        except BatchExpired:
            job.unlink(missing_ok=True)
            raise
        row = info[0] if info else {}
        if report:
            progress = row.get("extract_progress") or {}
            done, total = progress.get("extracted_pages"), progress.get("total_pages")
            phase = {"running":"正在解析", "pending":"等待解析", "converting":"正在转换",
                     "done":"正在下载结果"}.get(row.get("state"), "等待解析服务")
            report(f"{phase} {done}/{total} 页" if type(done) is int and type(total) is int else phase)
        if row.get("state") == "done":
            download(row["full_zip_url"], package)
            upload.unlink(missing_ok=True)
            return package
        if row.get("state") == "failed":
            job.unlink(missing_ok=True)
            raise ValueError("MinerU 解析失败：" + str(row.get("err_msg", ""))[:250])
        if time.monotonic() >= deadline:
            raise Pending(state["id"])
        time.sleep(2)


def page_blocks(package, count):
    """Keep original block order, normalized bounding boxes and accessible image files."""
    with zipfile.ZipFile(package) as archive:
        layout = json.loads(archive.read("layout.json"))
        if [p.get("page_idx") for p in layout["pdf_info"]] != list(range(count)):
            raise ValueError("MinerU 返回的页号与提交的页段不一致")
        names = [n for n in archive.namelist() if n.endswith("_content_list.json")]
        if len(names) != 1:
            raise ValueError("MinerU 缺少唯一的内容块清单")
        pages = [[] for _ in range(count)]
        for raw in json.loads(archive.read(names[0])):
            page = raw["page_idx"]
            if not 0 <= page < count:
                raise ValueError("MinerU 内容块页号超出范围")
            block = dict(raw)
            if block.get("img_path"):
                member = block["img_path"]
                suffix = Path(member).suffix.lower()
                if suffix not in (".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"):
                    suffix = ".bin"
                image = package.parent / (hashlib.sha256(member.encode()).hexdigest() + suffix)
                if not image.exists():
                    tmp = image.with_suffix(".part")
                    with archive.open(member) as src, tmp.open("wb") as dest:
                        shutil.copyfileobj(src, dest)
                    tmp.replace(image)
                block["imageFile"] = str(image)
            block["block"] = len(pages[page]) + 1
            pages[page].append(block)
        return pages
