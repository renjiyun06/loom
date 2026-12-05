"""Read-only views of the shared material index for the authenticated business canvas."""

import json
import re
import sqlite3
import sys
from contextlib import closing
from pathlib import Path

def job_is_running(folder, job_id):
    # A process can disappear without executing its exception handler. OS locks cannot.
    lock = folder / "jobs" / job_id
    if not (lock / "write.lock").is_file():
        return False
    import material_index as index
    try:
        with index.material_lock(lock):
            return False
    except index.mineru_parser.Pending:
        return True


def overview(db, folder):
    tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    origins = {}
    if "index_origins" in tables:
        for item, session in db.execute("SELECT item,session FROM index_origins ORDER BY session"):
            origins.setdefault(item, []).append(session)
    documents = []
    for row in db.execute("""SELECT d.id,d.project,d.material,d.name,count(e.id) AS units
            FROM heads h JOIN documents d ON d.id=h.document LEFT JOIN entries e ON e.document=d.id
            GROUP BY d.id ORDER BY d.project,d.name,d.id"""):
        doc = dict(row)
        doc["sessions"] = origins.get(doc["id"], [])
        doc["pages"] = []
        documents.append(doc)
    by_id = {doc["id"]: doc for doc in documents}
    for doc, first, last in db.execute("""WITH pages AS (
            SELECT e.document,e.unit,e.unit-row_number() OVER(PARTITION BY e.document ORDER BY e.unit) AS span
            FROM heads h JOIN entries e ON e.document=h.document WHERE json_type(e.locator,'$.pdfPage')='integer')
            SELECT document,min(unit),max(unit) FROM pages GROUP BY document,span ORDER BY document,min(unit)"""):
        by_id[doc]["pages"].append([first, last])
    notes = []
    for row in db.execute("SELECT id,project,title FROM entries WHERE document IS NULL ORDER BY project,title,id"):
        notes.append({**dict(row), "sessions": origins.get(row["id"], []), "sources": []})
    by_note = {note["id"]: note for note in notes}
    for note, title, material in db.execute("""SELECT DISTINCT n.id,d.name,d.material
            FROM entries n, json_each(n.refs) r JOIN entries e ON e.id=json_extract(r.value,'$.entry')
            JOIN documents d ON d.id=e.document WHERE n.document IS NULL ORDER BY d.name"""):
        by_note[note]["sources"].append({"name": title, "material": material})
    jobs = []
    if "index_jobs" in tables:
        for row in db.execute("""SELECT * FROM index_jobs WHERE state IN ('running','pending')
                UNION ALL SELECT * FROM (SELECT * FROM index_jobs WHERE state NOT IN ('running','pending')
                ORDER BY updated DESC LIMIT 20) ORDER BY updated DESC"""):
            job = dict(row)
            if job["detail"]:
                job["detail"] = re.sub(r"^(第 \d+–\d+ 页) · ", r"\1：", job["detail"])
            if job["state"] == "running" and not job_is_running(folder, job["id"]):
                job.update(state="interrupted", detail="收录进程已结束，未收到完成回执")
            jobs.append(job)
    return {"documents": documents, "notes": notes, "jobs": jobs}


def entry_view(db, project, entry):
    row = db.execute("SELECT title,body,locator,refs,document FROM entries WHERE project=? AND id=?",
                     (project, entry)).fetchone()
    if row is None:
        return None
    locator = json.loads(row["locator"])
    public_locator = {k: locator[k] for k in ("pdfPage", "printedPage", "startLine", "endLine") if k in locator}
    sources = []
    for ref in json.loads(row["refs"]):
        source = db.execute("SELECT title,locator FROM entries WHERE id=? AND project=?", (ref["entry"], project)).fetchone()
        if source:
            loc = json.loads(source["locator"])
            sources.append({"entry": ref["entry"], "title": source["title"],
                            **{k: loc[k] for k in ("pdfPage", "startLine", "endLine") if k in loc}})
    return {"title": row["title"], "text": row["body"] if row["document"] else locator.get("note", ""),
            "sources": sources, **public_locator}


def view(base, mode, project="", value="", offset=0):
    if mode == "quota":
        import mineru_parser
        return mineru_parser.daily_quota(base)
    folder = base / "state/material-index"
    file = folder / "index.sqlite"
    if not file.exists():
        return {"activity": {"running": 0}, "overview": {"documents": [], "notes": [], "jobs": []},
                "search": {"hits": [], "more": False}, "entry": None}[mode]
    with closing(sqlite3.connect(file.as_uri() + "?mode=ro", uri=True, timeout=5)) as db:
        db.row_factory = sqlite3.Row
        db.execute("BEGIN")  # All counts, coverage and citations come from one committed snapshot.
        if mode == "activity":
            if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='index_jobs'").fetchone():
                return {"running": 0}
            candidates = db.execute("SELECT id FROM index_jobs WHERE state='running'")
            return {"running": sum(job_is_running(folder, row["id"]) for row in candidates)}
        if mode == "overview":
            return overview(db, folder)
        if mode == "entry":
            return entry_view(db, project, value)
        if mode == "search":
            import material_index as index
            rows = index.search(db, {"query": value, "project": project, "limit": 26},
                                all_projects=not project, offset=offset)
            return {"hits": rows[:25], "more": len(rows) > 25}
        raise ValueError("未知的资料索引视图")


if __name__ == "__main__":
    base, mode, project, value, offset = sys.argv[1:]
    print(json.dumps(view(Path(base).resolve(), mode, project, value, int(offset)), ensure_ascii=False))
