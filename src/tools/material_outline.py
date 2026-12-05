"""Resolve PDF bookmarks and inspect printed contents locally, using original 1-based PDF pages."""

import hashlib
import re
import tempfile
from pathlib import Path


def sections(pdf, version):
    rows = [{"level": level, "title": title.strip(), "first": page, "last": None}
            for level, title, page in pdf.get_toc() if 1 <= page <= len(pdf) and title.strip()]
    if any(b["first"] < a["first"] for a, b in zip(rows, rows[1:])):
        # Non-linear bookmarks can be indexes or cross-references. Keep their destinations
        # for inspection without presenting their order as reliable chapter boundaries.
        return rows
    parents = []
    for i, row in enumerate(rows):
        while parents and parents[-1]["level"] >= row["level"]:
            previous = parents.pop()
            previous["last"] = max(previous["first"], row["first"] - 1)
        row["section"] = f"{version[:16]}/{i + 1}"
        row["last"] = len(pdf)
        parents.append(row)
    return rows


def inspect(base, req, *, needs_range=False):
    import fitz

    file = Path(req["file"])
    if file.suffix.lower() != ".pdf":
        raise ValueError("目录和页码检查适用于 PDF")
    before = file.stat()
    def verify_version():
        after = file.stat()
        if (before.st_size, before.st_mtime_ns, before.st_ino) != (after.st_size, after.st_mtime_ns, after.st_ino):
            raise ValueError("资料在读取目录时已变化，请重新查看")

    with file.open("rb") as stream:
        version = hashlib.file_digest(stream, "sha256").hexdigest()
    with fitz.open(file) as pdf:
        rows = sections(pdf, version)
        result = {"status": "needs_range" if needs_range else "outline", "material": req["material"],
                  "name": file.name, "version": version, "pageCount": len(pdf), "sections": rows,
                  "pageLabels": [{"first": rule["startpage"] + 1, "prefix": rule.get("prefix", ""),
                                  "style": rule.get("style", ""), "startNumber": rule.get("firstpagenum", 1)}
                                 for rule in pdf.get_page_labels()],
                  "instructions": "按目录选 section，或核对原 PDF 起止页后传 first、last。需要看目录或边界原页时用 outline 加 previewPage。明确需要整本时传 whole=true。"}
        if not rows or not rows[0].get("section"):
            candidates = []
            for i in range(min(len(pdf), 32)):
                text = pdf[i].get_text()
                if re.search(r"(?im)^\s*(?:目\s*[录錄]|(?:table\s+of\s+)?contents)\s*$", text):
                    candidates.append({"page": i + 1, "text": text[:2000]})
            result["contentsPages"] = candidates
        if "previewPage" in req:
            page = req["previewPage"]
            if type(page) is not int or not 1 <= page <= len(pdf):
                raise ValueError(f"previewPage 应在原 PDF 的 1 到 {len(pdf)} 页以内")
            original = pdf[page - 1]
            folder = base / "state/material-index/page-previews" / version
            folder.mkdir(parents=True, exist_ok=True)
            target = folder / f"{page}.png"
            if not target.is_file():
                scale = 1600 / max(original.rect.width, original.rect.height)
                image = original.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
                with tempfile.NamedTemporaryFile(dir=folder, suffix=".png", delete=False) as tmp:
                    temporary = Path(tmp.name)
                try:
                    image.save(temporary)
                    verify_version()
                    temporary.replace(target)
                finally:
                    temporary.unlink(missing_ok=True)
            result["preview"] = {"pdfPage": page, "pageLabel": original.get_label(), "text": original.get_text()[:4000],
                                 "imageFile": str(target)}
    verify_version()
    return result


def resolve(pdf, version, req):
    if "version" in req and req["version"] != version:
        raise ValueError("PDF 版本已变化，请重新查看目录再选择页段")
    rows = sections(pdf, version)
    if "section" in req:
        row = next((r for r in rows if r.get("section") and r["section"] == req["section"]), None)
        if row is None:
            raise ValueError("章节不属于当前版本的可用目录，请重新查看目录")
        first, last = row["first"], row["last"]
    elif req.get("whole") is True:
        first, last = 1, len(pdf)
    else:
        first, last = req.get("first"), req.get("last")
        if not all(type(v) is int for v in (first, last)) or not 1 <= first <= last <= len(pdf):
            raise ValueError(f"请给出 1 到 {len(pdf)} 以内的原 PDF 起止页 first 和 last")
    starts = {first, last + 1}
    if "section" in req or req.get("whole") is True:
        starts.update(r["first"] for r in rows if r.get("section") and first < r["first"] <= last)
    boundaries = sorted(starts)
    return first, last, [(a, b - 1) for a, b in zip(boundaries, boundaries[1:])]
