"""Local project material index. The GT entry point resolves material IDs to files."""

import hashlib
import json
import os
import shutil
import sqlite3
import sys
import tempfile
import time
import unicodedata
import uuid
from contextlib import contextmanager
from pathlib import Path

import jieba

import mineru_parser
import material_outline


WORD_INDEX_VERSION = 1


def encoded(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def identifier(*parts):
    return str(uuid.uuid5(uuid.NAMESPACE_URL, encoded(parts)))


def words(text):
    return jieba.cut(unicodedata.normalize("NFKC", text).casefold())


def index_entry(db, rowid, title, body):
    db.execute(
        "INSERT OR REPLACE INTO search(rowid,title,body) VALUES(?,?,?)",
        (rowid, " ".join(words(title)), " ".join(words(body))),
    )


def rebuild_search(db, project=None):
    sql = "SELECT rowid,title,body FROM entries"
    params = ()
    if project is not None:
        sql += " WHERE project=?"
        params = (project,)
    for row in db.execute(sql, params):
        index_entry(db, *row)


def connect(folder):
    folder.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(folder / "index.sqlite", timeout=30)
    db.row_factory = sqlite3.Row
    try:
        initialize_index(db)
    except BaseException:
        db.close()
        raise
    return db


def initialize_index(db):
    # On a fresh store, SQLite can reject simultaneous journal-mode upgrades
    # immediately even with a busy timeout. Once WAL is set, opening is read-only here.
    deadline = time.monotonic() + 30
    while True:
        try:
            if db.execute("PRAGMA journal_mode").fetchone()[0] != "wal":
                db.execute("PRAGMA journal_mode=WAL").fetchone()
            break
        except sqlite3.OperationalError as error:
            if (error.sqlite_errorcode & 255) not in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED) or time.monotonic() >= deadline:
                raise
            time.sleep(.05)
    db.executescript("""
        CREATE TABLE IF NOT EXISTS documents(
            id TEXT PRIMARY KEY, project TEXT NOT NULL, material TEXT NOT NULL,
            digest TEXT NOT NULL, file TEXT NOT NULL, snapshot TEXT NOT NULL, name TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS heads(project TEXT, material TEXT, document TEXT,
            PRIMARY KEY(project,material));
        CREATE TABLE IF NOT EXISTS entries(id TEXT NOT NULL UNIQUE, project TEXT NOT NULL,
            document TEXT, unit INTEGER, title TEXT NOT NULL, body TEXT NOT NULL,
            locator TEXT NOT NULL, blocks TEXT NOT NULL, refs TEXT NOT NULL,
            UNIQUE(document,unit));
        CREATE INDEX IF NOT EXISTS entry_project ON entries(project);
        CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(title,body,tokenize='unicode61');
        CREATE TABLE IF NOT EXISTS index_origins(
            item TEXT NOT NULL, session TEXT NOT NULL, PRIMARY KEY(item,session));
        CREATE TABLE IF NOT EXISTS index_jobs(
            id TEXT PRIMARY KEY, project TEXT NOT NULL, material TEXT NOT NULL, name TEXT NOT NULL,
            session TEXT, state TEXT NOT NULL, detail TEXT NOT NULL, first_page INTEGER,
            last_page INTEGER, indexed INTEGER NOT NULL DEFAULT 0, updated REAL NOT NULL);
    """)
    if db.execute("PRAGMA user_version").fetchone()[0] < WORD_INDEX_VERSION:
        with db:
            db.execute("BEGIN IMMEDIATE")
            # Another session may have finished the migration while we waited for the lock.
            if db.execute("PRAGMA user_version").fetchone()[0] < WORD_INDEX_VERSION:
                rebuild_search(db)
                db.execute(f"PRAGMA user_version={WORD_INDEX_VERSION}")


@contextmanager
def material_lock(folder):
    folder.mkdir(parents=True, exist_ok=True)
    with (folder / "write.lock").open("a+b") as handle:
        if os.name == "nt":
            import msvcrt

            handle.seek(0)
            try:
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            except OSError:
                raise mineru_parser.Pending("同一份资料正在收录") from None
        else:
            import fcntl

            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise mineru_parser.Pending("同一份资料正在收录") from None
        yield


def snapshot(file, folder):
    with file.open("rb") as src:
        digest = hashlib.file_digest(src, "sha256").hexdigest()
        dest = folder / digest / file.name
        if not dest.exists():
            dest.parent.mkdir(parents=True, exist_ok=True)
            src.seek(0)
            with tempfile.NamedTemporaryFile(dir=dest.parent, delete=False) as tmp:
                temporary = Path(tmp.name)
            try:
                with temporary.open("wb") as out:
                    shutil.copyfileobj(src, out)
                with temporary.open("rb") as saved:
                    if hashlib.file_digest(saved, "sha256").hexdigest() != digest:
                        raise ValueError("资料在读取过程中发生变化，请重新收录")
                temporary.replace(dest)
            finally:
                temporary.unlink(missing_ok=True)
    return digest, dest


def store_entry(
    db, project, entry, title, body, *, document=None, unit=None, locator=None, blocks=(), refs=()
):
    r = db.execute(
        """INSERT INTO entries(id,project,document,unit,title,body,locator,blocks,refs)
        VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,
        body=excluded.body, locator=excluded.locator, blocks=excluded.blocks, refs=excluded.refs
        RETURNING rowid""",
        (entry, project, document, unit, title, body, encoded(locator or {}), encoded(blocks), encoded(refs)),
    ).fetchone()[0]
    index_entry(db, r, title, body)


def block_text(block):
    parts = []
    for key in (
        "text",
        "image_caption",
        "table_caption",
        "table_body",
        "list_items",
        "image_footnote",
        "table_footnote",
        "code_caption",
        "code_body",
    ):
        value = block.get(key, "")
        if isinstance(value, list):
            parts.extend(s for s in value if isinstance(s, str))
        elif isinstance(value, str) and value:
            parts.append(value)
    return "\n".join(parts)


def remember_document(db, project, material, doc, digest, file, copy):
    db.execute(
        "INSERT OR IGNORE INTO documents VALUES(?,?,?,?,?,?,?)",
        (doc, project, material, digest, str(file), str(copy), file.name),
    )
    db.execute(
        "INSERT INTO heads VALUES(?,?,?) ON CONFLICT(project,material) DO UPDATE SET document=excluded.document",
        (project, material, doc),
    )


def record_origin(db, item, session):
    if session:
        db.execute("INSERT OR IGNORE INTO index_origins VALUES(?,?)", (item, session))


def text_units(file):
    data = file.read_bytes()
    charset = "utf-16" if data.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
    text = data.decode(charset)
    lines = text.splitlines()
    start = 0
    for i in range(len(lines) + 1):
        if i == len(lines) or not lines[i].strip():
            if start < i:
                yield start + 1, i, "\n".join(lines[start:i])
            start = i + 1


def missing_ranges(first, last, saved):
    i = first
    while i <= last:
        if i in saved:
            i += 1
            continue
        start = i
        while i <= last and i not in saved:
            i += 1
        yield start, i - 1


def ingest(db, base, folder, req):
    project, material = req["project"], req["material"]
    file = Path(req["file"])
    pdf = file.suffix.lower() == ".pdf"
    if not pdf and file.suffix.lower() not in (".md", ".markdown", ".txt"):
        raise ValueError("支持 PDF、Markdown 和 TXT 资料")
    if not pdf and any(k in req for k in ("first", "last", "section", "whole")):
        raise ValueError("页段仅适用于 PDF")
    local = folder / "materials" / identifier(project, material)
    job = identifier(project, material, req.get("first"), req.get("last"))
    if "section" in req:
        job = identifier(project, material, "section", req["section"])
    # Acquire the material first: a duplicate caller waiting on it does no work.
    with material_lock(local), material_lock(folder / "jobs" / job):
        with db:
            db.execute("""INSERT OR REPLACE INTO index_jobs
                (id,project,material,name,session,state,detail,first_page,last_page,updated)
                VALUES(?,?,?,?,?,'running','正在保存资料快照',?,?,?)""",
                (job, project, material, file.name, req.get("session"), req.get("first"), req.get("last"), time.time()))
        def progress(detail, state="running"):
            with db:
                db.execute("UPDATE index_jobs SET state=?,detail=?,updated=? WHERE id=? AND (state<>? OR detail<>?)",
                           (state, detail, time.time(), job, state, detail))
        try:
            result = ingest_locked(db, base, local, req, job, progress)
        except mineru_parser.Pending:
            # Preserve the last parser report while no local worker is polling the batch.
            with db:
                db.execute("UPDATE index_jobs SET state='pending',updated=? WHERE id=?", (time.time(), job))
            raise
        except Exception as error:
            progress(str(error)[:250], "failed")
            raise
        progress("收录完成", "done")
        return result


def ingest_locked(db, base, local, req, job, progress):
    project, material = req["project"], req["material"]
    file = Path(req["file"])
    pdf = file.suffix.lower() == ".pdf"
    digest, copy = snapshot(file, local)
    doc = identifier(project, material, digest)

    def activate():
        remember_document(db, project, material, doc, digest, file, copy)

    existing = {r[0] for r in db.execute("SELECT unit FROM entries WHERE document=?", (doc,))}
    if not pdf:
        if not existing:
            progress("正在收录文本段落")
            with db:
                activate()
                record_origin(db, doc, req.get("session"))
                for n, (start, end, text) in enumerate(text_units(copy), 1):
                    store_entry(
                        db,
                        project,
                        identifier(doc, n),
                        file.name,
                        text,
                        document=doc,
                        unit=n,
                        locator={"startLine": start, "endLine": end},
                        blocks=[{"type": "text", "block": 1, "text": text}],
                    )
        else:
            with db:
                activate()
    else:
        import fitz

        with fitz.open(copy) as source:
            first, last, segments = material_outline.resolve(source, digest, req)
            with db:
                db.execute("UPDATE index_jobs SET first_page=?,last_page=?,indexed=? WHERE id=?",
                           (first, last, sum(first <= p <= last for p in existing), job))
            ranges = [(begin, end, lo, hi) for lo, hi in segments for begin, end in missing_ranges(lo, hi, existing)]
            saved_parts = mineru_parser.reusable_parts(copy.parent / "mineru-vlm", len(source)) if ranges else []
            deadline = time.monotonic() + 60
            def package(left, right):
                part = copy.parent / "mineru-vlm" / f"{left}-{right}"
                def report(message):
                    progress(f"第 {left}–{right} 页 · {message}")
                report("准备解析")
                try:
                    return mineru_parser.package_for(base, source, left, right, part, deadline, report=report)
                except mineru_parser.Pending:
                    with db:
                        record_origin(db, doc, req.get("session"))
                    raise

            while ranges:
                begin, end, lo, hi = ranges.pop(0)
                # Give a boundary paragraph its neighbours without uploading outside the
                # requested range or replacing blocks already cited by another session.
                left, right = max(lo, begin - 1), min(hi, end + 1)
                if right - left + 1 > 200:
                    cut = left + 198
                    ranges[:0] = [(begin, cut, lo, hi), (cut + 1, end, lo, hi)]
                    continue
                # A prior (possibly pre-outline) upload may already contain this whole range.
                left, right = next(((a, b) for a, b in saved_parts if a <= begin and end <= b), (left, right))
                try:
                    archive = package(left, right)
                except mineru_parser.SplitRequired:
                    if begin < end:
                        mid = (begin + end) // 2
                        ranges[:0] = [(begin, mid, lo, hi), (mid + 1, end, lo, hi)]
                        continue
                    left = right = begin
                    archive = package(left, right)
                progress(f"第 {begin}–{end} 页 · 正在写入索引")
                pages = mineru_parser.page_blocks(archive, right - left + 1)
                with db:
                    activate()
                    record_origin(db, doc, req.get("session"))
                    for page in range(begin, end + 1):
                        blocks = pages[page - left]
                        body = "\n".join(filter(None, (block_text(b) for b in blocks)))
                        locator = {"pdfPage": page, "archive": str(archive)}
                        printed = next(
                            (b.get("text") for b in blocks if b["type"] == "page_number"), None
                        )
                        if printed:
                            locator["printedPage"] = printed
                        store_entry(
                            db,
                            project,
                            identifier(doc, page),
                            file.name,
                            body,
                            document=doc,
                            unit=page,
                            locator=locator,
                            blocks=blocks,
                        )
                    db.execute("UPDATE index_jobs SET indexed=indexed+?,updated=? WHERE id=?",
                               (end - begin + 1, time.time(), job))
                if ranges and time.monotonic() >= deadline:
                    raise mineru_parser.Pending("已保存完成的页段")
            with db:
                activate()
    count = db.execute("SELECT count(*) FROM entries WHERE document=?", (doc,)).fetchone()[0]
    return {
        "status": "ready",
        "document": doc,
        "material": material,
        "indexedUnits": count,
        "added": count - len(existing),
    }


def source_entry(db, project, ref):
    row = db.execute(
        """SELECT e.*, d.material, d.digest, d.file, d.snapshot
        FROM entries e JOIN documents d ON d.id=e.document WHERE e.project=? AND e.id=?""",
        (project, ref["entry"]),
    ).fetchone()
    if row is None:
        raise ValueError("找不到本项目的原文条目")
    blocks = json.loads(row["blocks"])
    if "blocks" in ref:
        ids = ref["blocks"]
        if (
            not isinstance(ids, list)
            or not ids
            or any(type(i) is not int or not 1 <= i <= len(blocks) for i in ids)
        ):
            raise ValueError("引用了不存在的内容块")
        blocks = [blocks[i - 1] for i in sorted(set(ids))]
    return {
        "entry": row["id"],
        "material": row["material"],
        "title": row["title"],
        "version": row["digest"],
        "file": row["file"],
        "snapshot": row["snapshot"],
        **json.loads(row["locator"]),
        "blocks": blocks,
    }


def save_note(db, req):
    project = req["project"]
    key, title = req["key"].strip(), req["title"].strip()
    note = req.get("text", "").strip()
    refs = req.get("sources", [])
    if not key or not title or not (note or refs):
        raise ValueError("请输入笔记 key、标题及正文或出处")
    entry = identifier(project, "note", key)
    with db:
        sources = [source_entry(db, project, ref) for ref in refs]
        passages = [block_text(b) for source in sources for b in source["blocks"]]
        body = "\n".join(filter(None, [note, *passages]))
        store_entry(db, project, entry, title, body, locator={"note": note}, refs=refs)
        record_origin(db, entry, req.get("session"))
    return {"entry": entry, "title": title, "sources": len(refs)}


def read(db, project, entry):
    row = db.execute("SELECT * FROM entries WHERE project=? AND id=?", (project, entry)).fetchone()
    if row is None:
        raise ValueError("找不到本项目的索引条目")
    if row["document"]:
        return source_entry(db, project, {"entry": entry})
    return {
        "entry": entry,
        "title": row["title"],
        "text": json.loads(row["locator"])["note"],
        "sources": [source_entry(db, project, ref) for ref in json.loads(row["refs"])],
    }


def search(db, req, *, all_projects=False, offset=0):
    terms = []
    literals = []
    for word in words(req["query"]):
        if word == "*" and literals and not literals[-1].endswith("*"):
            literals[-1] += "*"
        elif any(ch.isalnum() or unicodedata.category(ch) == "Co" for ch in word):
            terms.append(word)
            literals.append('"' + word.replace('"', '""') + '"')
    if not literals:
        return []
    expr = " AND ".join(literals)
    rows = db.execute(
        """SELECT e.id,e.project,e.document,e.title,e.body,e.locator,e.refs FROM search
        JOIN entries e ON e.rowid=search.rowid LEFT JOIN heads h ON h.document=e.document
        WHERE search MATCH ? AND (? IS NULL OR e.project=?) AND (e.document IS NULL OR h.document IS NOT NULL)
        ORDER BY bm25(search,3,1), e.id LIMIT ? OFFSET ?""",
        (expr, None if all_projects else req["project"], None if all_projects else req["project"],
         max(1, min(100, int(req.get("limit", 20)))), offset),
    )
    hits = []
    for row in rows:
        body = row["body"]
        offsets = [body.casefold().find(t.casefold()) for t in terms]
        start = max(0, min((i for i in offsets if i >= 0), default=0) - 35)
        locator = json.loads(row["locator"]) if row["document"] else {}
        hit = {
            "entry": row["id"],
            "project": row["project"],
            "title": row["title"],
            "kind": "source" if row["document"] else "note",
            "snippet": body[start : start + 220],
            **{k: v for k, v in locator.items() if k != "archive"},
        }
        if not row["document"]:
            hit["sources"] = []
            for ref in json.loads(row["refs"]):
                source = db.execute(
                    "SELECT title,locator FROM entries WHERE project=? AND id=?",
                    (row["project"], ref["entry"]),
                ).fetchone()
                position = json.loads(source["locator"])
                hit["sources"].append(
                    {
                        "entry": ref["entry"],
                        "title": source["title"],
                        **{k: v for k, v in position.items() if k != "archive"},
                    }
                )
        hits.append(hit)
    return hits


def execute(base, req):
    folder = base / "state/material-index"
    op = req["operation"]
    if op == "quota":
        return mineru_parser.daily_quota(base)
    if op == "outline":
        return material_outline.inspect(base, req)
    if op == "ingest" and Path(req["file"]).suffix.lower() == ".pdf":
        if "whole" in req and type(req["whole"]) is not bool:
            raise ValueError("whole 必须为布尔值")
        if ("first" in req) != ("last" in req):
            raise ValueError("请同时给出原 PDF 的起止页 first 和 last")
        modes = sum(("first" in req or "last" in req, "section" in req, req.get("whole") is True))
        if modes > 1:
            raise ValueError("请选择章节、起止页或整本中的一种范围")
        if modes == 0:
            plan = material_outline.inspect(base, req, needs_range=True)
            if plan["pageCount"] != 1:
                return plan
            req = {**req, "first": 1, "last": 1, "version": req.get("version", plan["version"])}
    db = connect(folder)
    try:
        if op == "ingest":
            try:
                return ingest(db, base, folder, req)
            except mineru_parser.Pending as error:
                return {"status": "pending", "detail": str(error)}
        if op == "note":
            return save_note(db, req)
        if op == "search":
            return search(db, req)
        if op == "read":
            entry = req["entry"] if "entry" in req else identifier(req["document"], req["unit"])
            return read(db, req["project"], entry)
        if op == "rebuild":
            with db:
                db.execute("BEGIN IMMEDIATE")
                rebuild_search(db, req["project"])
            return {"status": "ready"}
        raise ValueError("未知的索引操作")
    finally:
        db.close()


if __name__ == "__main__":
    try:
        print(json.dumps(execute(Path(__file__).resolve().parents[2], json.load(sys.stdin))))
    except (ValueError, TypeError, KeyError, OSError, sqlite3.Error, ImportError, RuntimeError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
