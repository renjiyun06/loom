import json
import sqlite3
import sys
import tempfile
import unittest
import zipfile
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from threading import Barrier, Event
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src/tools"))
import material_index as index
import material_index_view as dashboard


class MaterialIndexTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)

    def run_op(self, op, project="one", **fields):
        return index.execute(self.base, dict(operation=op, project=project, **fields))

    def test_words_prefixes_and_mixed_languages(self):
        file = self.base / "geometry.txt"
        file.write_text("三\n\n三角形的面积（Triangle Area）\n\nSimilar triangles", "utf-8")
        self.run_op("ingest", material="examples", file=str(file))

        def lines(query):
            return sorted(hit["startLine"] for hit in self.run_op("search", query=query))

        self.assertEqual(lines("三"), [1])
        self.assertEqual(lines("三角"), [])
        self.assertEqual(lines("三角*"), [3])
        self.assertEqual(lines("三角形 ＴＲＩＡＮＧＬＥ"), [3])
        self.assertEqual(lines("triangle"), [3])
        self.assertEqual(lines("TRIANGLES"), [5])
        self.assertEqual(lines("triang*"), [3, 5])
        self.assertEqual(lines('三 OR "triangles"'), [])
        self.assertEqual(lines("*！？"), [])
        self.run_op("rebuild")
        self.assertEqual(lines("面积 triangle"), [3])

    def test_existing_character_index_migrates_atomically_across_projects(self):
        projects = ("one", "two")
        entries = [
            self.run_op("note", project=project, key="1", title="例", text="三角形")["entry"]
            for project in projects
        ]
        path = self.base / "state/material-index/index.sqlite"
        with closing(sqlite3.connect(path)) as db, db:
            db.execute("UPDATE search SET body='三 角 形'")
            db.execute("PRAGMA user_version=0")

        write_entry = index.index_entry

        def fail_on_second(db, rowid, title, body):
            if rowid == 2:
                raise RuntimeError("interrupted migration")
            write_entry(db, rowid, title, body)

        with patch.object(index, "index_entry", side_effect=fail_on_second), self.assertRaises(RuntimeError):
            self.run_op("search", query="三")
        with closing(sqlite3.connect(path)) as db:
            self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], 0)
            self.assertEqual(db.execute("SELECT count(*) FROM search WHERE search MATCH '三'").fetchone()[0], 2)
        for project, entry in zip(projects, entries):
            self.assertEqual(self.run_op("search", project=project, query="三"), [])
            (hit,) = self.run_op("search", project=project, query="三角形")
            self.assertEqual(hit["entry"], entry)
            self.assertEqual(self.run_op("read", project=project, entry=entry)["text"], "三角形")
        with patch.object(index, "rebuild_search", side_effect=AssertionError("repeated migration")):
            self.run_op("search", query="三角*")

    def test_source_versions_and_project_visibility(self):
        file = self.base / "memo.md"
        file.write_text("# Meeting\n\n第一行提到圆幂。\n第二行记录切线。", "utf-8")
        args = {"material": "memo", "file": str(file)}
        receipt = self.run_op("ingest", **args)
        page = self.run_op("search", query="圆幂 切线")[0]
        self.assertEqual((page["startLine"], page["endLine"]), (3, 4))
        self.assertEqual(self.run_op("ingest", **args)["added"], 0)
        other = self.run_op("ingest", project="two", **args)
        self.assertNotEqual(receipt["document"], other["document"])
        ref = {"entry": page["entry"], "blocks": [1]}
        with self.assertRaises(ValueError):
            self.run_op("note", project="two", key="x", title="x", sources=[ref])
        note = self.run_op("note", key="method", title="切线笔记", text="课堂备课", sources=[ref])
        again = self.run_op("note", key="method", title="圆幂举例", text="课程案例", sources=[ref])
        self.assertEqual(note["entry"], again["entry"])
        self.assertEqual(self.run_op("search", query="课堂备课"), [])
        self.assertEqual(self.run_op("search", query="课程案例")[0]["sources"][0]["startLine"], 3)
        file.write_text("更正后的一段。", "utf-8")
        self.assertEqual(self.run_op("ingest", **args)["added"], 1)
        self.assertEqual([h["kind"] for h in self.run_op("search", query="圆幂")], ["note"])
        self.run_op("rebuild")
        old = self.run_op("read", entry=note["entry"])["sources"][0]
        self.assertIn("第二行", Path(old["snapshot"]).read_text("utf-8"))
        self.assertEqual(old["entry"], self.run_op("read", document=receipt["document"], unit=2)["entry"])
        with self.assertRaises(ValueError):
            self.run_op("read", project="two", entry=note["entry"])

    def test_long_pdf_resumes_after_saved_range_and_keeps_boundary_pages(self):
        import fitz

        file = self.base / "long.pdf"
        with fitz.open() as book:
            for _ in range(204):
                book.new_page()
            book.save(file)
        args = {"material": "long", "file": str(file), "whole": True}
        calls = []

        def package(base, book, first, last, folder, deadline, *, report):
            calls.append((first, last))
            if len(calls) == 2:
                raise index.mineru_parser.Pending("resume")
            return folder / "result.zip"

        def pages(package, count):
            return [[{"type": "text", "block": 1, "text": package.parent.name}] for _ in range(count)]

        with (
            patch.object(index.mineru_parser, "package_for", side_effect=package),
            patch.object(index.mineru_parser, "page_blocks", side_effect=pages),
        ):
            self.assertEqual(self.run_op("ingest", **args)["status"], "pending")
            result = self.run_op("ingest", **args)
        self.assertEqual(calls, [(1, 200), (199, 204), (199, 204)])
        self.assertEqual(result["indexedUnits"], 204)
        for unit, origin in [(199, "1-200"), (200, "199-204")]:
            row = self.run_op("read", document=result["document"], unit=unit)
            self.assertEqual(row["blocks"][0]["text"], origin)

    def test_dashboard_counts_actual_workers_and_preserves_sources_across_retries(self):
        import fitz

        file = self.base / "book.pdf"
        with fitz.open() as book:
            for _ in range(100):
                book.new_page()
            book.save(file)
        ready, release = Barrier(3), Event()
        def hold(*args, report):
            report("正在解析 12/100 页")
            ready.wait(10)
            release.wait(10)
            raise index.mineru_parser.Pending("batch")

        def view():
            return dashboard.view(self.base, "overview")
        with patch.object(index.mineru_parser, "package_for", side_effect=hold), ThreadPoolExecutor(2) as pool:
            tasks = [pool.submit(self.run_op, "ingest", material=name, file=str(file), whole=True, session=session)
                     for name, session in [("a","cedar"), ("b","main")]]
            try:
                ready.wait(10)
                jobs = view()["jobs"]
                self.assertEqual(dashboard.view(self.base, "activity"), {"running": 2})
                self.assertEqual({(j["state"],j["session"]) for j in jobs}, {("running","cedar"),("running","main")})
                self.assertTrue(all(j["last_page"] == 100 and "12/100" in j["detail"] for j in jobs))
                self.assertEqual(self.run_op("ingest", material="a", file=str(file), whole=True)["status"], "pending")
                self.assertEqual(len(view()["jobs"]), 2)
            finally:
                release.set()
            self.assertTrue(all(t.result()["status"] == "pending" for t in tasks))
        self.assertEqual([j["state"] for j in view()["jobs"]], ["pending"] * 2)
        self.assertEqual(dashboard.view(self.base, "activity"), {"running": 0})
        with closing(index.connect(self.base / "state/material-index")) as db, db:
            db.execute("UPDATE index_jobs SET detail=? WHERE material='b'", ("第 1–100 页 · 正在解析",))
        self.assertEqual(next(j["detail"] for j in view()["jobs"] if j["material"] == "b"), "第 1–100 页：正在解析")
        with patch.object(index.mineru_parser, "package_for", return_value=file), patch.object(
                index.mineru_parser, "page_blocks", return_value=[[{"type":"text","text":"几何"}]] * 100):
            self.run_op("ingest", material="a", file=str(file), whole=True, session="cedar")
            self.run_op("ingest", material="a", file=str(file), whole=True, session="main")
        doc, = view()["documents"]
        self.assertEqual((doc["sessions"],doc["pages"],doc["units"]), (["cedar"],[[1,100]],100))
        hit = dashboard.view(self.base, "search", "", "几何")
        self.assertEqual((len(hit["hits"]), hit["more"]), (25, True))
        entry = hit["hits"][0]["entry"]
        note = self.run_op("note", key="n", title="几何笔记", text="说明", session="main", sources=[{"entry":entry}])
        self.assertEqual(view()["notes"][0]["sources"], [{"name":"book.pdf","material":"a"}])
        self.assertEqual(view()["notes"][0]["sessions"], ["main"])
        self.assertEqual(dashboard.view(self.base, "entry", "one", note["entry"])["sources"][0]["entry"], entry)
        self.assertEqual(dashboard.view(self.base, "search", "two", "几何")["hits"], [])
        with closing(index.connect(self.base / "state/material-index")) as db, db:
            db.execute("UPDATE index_jobs SET state='running' WHERE material='b'")
        self.assertIn("interrupted", [j["state"] for j in view()["jobs"]])
        self.assertEqual(dashboard.view(self.base, "activity"), {"running": 0})

    def test_book_outline_selection_and_upload_boundaries(self):
        import fitz

        file = self.base / "chapters.pdf"
        with fitz.open() as book:
            for i in range(12):
                book.new_page().insert_text((30, 50), "Printed page " + str(i + 1))
            book.set_toc([[1,"Part I",2], [2,"Concepts",3], [2,"Practice",6], [1,"Part II",10]])
            book.save(file)
        args = {"material":"book", "file":str(file)}
        uploads = []
        def package(base, pdf, first, last, folder, deadline, *, report):
            uploads.append((first, last))
            return folder / "result.zip"
        with patch.object(index.mineru_parser, "package_for", side_effect=package), patch.object(
                index.mineru_parser, "page_blocks", side_effect=lambda _, n: [[] for _ in range(n)]):
            plan = self.run_op("ingest", **args)
            self.assertEqual(plan["status"], "needs_range")
            self.assertEqual([(s["first"],s["last"]) for s in plan["sections"]], [(2,9),(3,5),(6,9),(10,12)])
            preview = self.run_op("outline", **args, previewPage=3)["preview"]
            self.assertIn("Printed page 3", preview["text"])
            self.assertTrue(Path(preview["imageFile"]).is_file())
            with self.assertRaises(ValueError):
                self.run_op("ingest", **args, section=plan["sections"][0]["section"], whole=True)
            with self.assertRaises(ValueError):
                self.run_op("ingest", **args, first=2, last=4, version="old")
            self.assertEqual(uploads, [])
            self.run_op("ingest", **args, section=plan["sections"][0]["section"])
            self.assertEqual(uploads, [(2,2),(3,5),(6,9)])
            self.assertEqual(self.run_op("ingest", **args, whole=True)["added"], 4)
            self.assertEqual(uploads[-2:], [(1,1),(10,12)])

        local = self.base / "state/material-index/materials" / index.identifier("one", "legacy")
        _, copy = index.snapshot(file, local)
        part = copy.parent / "mineru-vlm/1-12"
        part.mkdir(parents=True)
        with zipfile.ZipFile(part / "result.zip", "w") as bundle:
            bundle.writestr("layout.json", json.dumps({"pdf_info":[{"page_idx":i} for i in range(12)]}))
            bundle.writestr("p_content_list.json", json.dumps([
                {"type":"text","page_idx":i,"text":str(i+1)} for i in range(12)]))
        with patch.object(index.mineru_parser, "api", side_effect=AssertionError("duplicate cloud request")):
            result = self.run_op("ingest", material="legacy", file=str(file), section=plan["sections"][1]["section"])
            self.assertEqual(result["added"], 3)
            self.assertEqual(self.run_op("read", document=result["document"], unit=3)["blocks"][0]["text"], "3")

    def test_unbookmarked_pdf_needs_verified_pages_and_quota_zero_is_real(self):
        import fitz

        file = self.base / "scan.pdf"
        with fitz.open() as book:
            book.new_page().insert_text((30, 50), "Contents\nGeometry ...... 1")
            book.new_page()
            book.save(file)
        args = {"material":"scan", "file":str(file)}
        with patch.object(index.mineru_parser, "package_for", side_effect=AssertionError("unexpected upload")):
            plan = self.run_op("ingest", **args)
            self.assertEqual((plan["status"],plan["sections"],plan["contentsPages"][0]["page"]), ("needs_range",[],1))
            with self.assertRaises(ValueError):
                self.run_op("ingest", **args, first=2)
        with patch.object(index.mineru_parser, "token_for", return_value="fixture"), patch.object(
                index.mineru_parser, "api", return_value={"daily":{"left":0,"allow_file_num":9,"used_file_num":2}}) as api:
            data = dashboard.view(self.base, "quota")
            self.assertEqual((data["status"], data["pagesLeft"], data["filesLeft"]), ("ready", 0, 7))
            api.assert_called_once_with("fixture", "extract/status", timeout=8)
            api.side_effect = TimeoutError()
            self.assertEqual(dashboard.view(self.base, "quota")["status"], "unavailable")

    def test_pdf_span_read_images_and_retry(self):
        import fitz

        file = self.base / "book.pdf"
        with fitz.open() as book:
            for _ in range(4):
                book.new_page()
            book.save(file)
        args = {"material": "book", "file": str(file), "first": 2, "last": 3}

        def result(base, book, first, last, folder, deadline, *, report):
            self.assertEqual((first, last), (2, 3))
            folder.mkdir(parents=True)
            out = folder / "result.zip"
            with zipfile.ZipFile(out, "w") as archive:
                archive.writestr("layout.json", json.dumps({"pdf_info": [{"page_idx": 0}, {"page_idx": 1}]}))
                archive.writestr(
                    "p_content_list.json",
                    json.dumps(
                        [
                            {"page_idx": 0, "type": "text", "text": "命题一"},
                            {"page_idx": 1, "type": "text", "text": "外接圆相切"},
                            {
                                "page_idx": 1,
                                "type": "image",
                                "img_path": "images/diagram.png",
                                "image_caption": ["图一"],
                            },
                        ]
                    ),
                )
                archive.writestr("images/diagram.png", b"figure")
            return out

        with patch.object(
            index.mineru_parser, "package_for", side_effect=index.mineru_parser.Pending("batch")
        ):
            self.assertEqual(self.run_op("ingest", **args)["status"], "pending")
        with patch.object(index.mineru_parser, "package_for", side_effect=result) as parse:
            receipt = self.run_op("ingest", **args)
            self.assertEqual(receipt["added"], 2)
            self.assertEqual(self.run_op("ingest", **args)["added"], 0)
            self.assertEqual(parse.call_count, 1)
        refs = [{"entry": self.run_op("read", document=receipt["document"], unit=n)["entry"]} for n in (2, 3)]
        self.assertEqual(self.run_op("search", query="命题 外接圆"), [])
        self.run_op("note", key="1", title="跨页样例", sources=refs)
        (hit,) = self.run_op("search", query="命题 外接圆")
        sources = self.run_op("read", entry=hit["entry"])["sources"]
        self.assertEqual([s["pdfPage"] for s in sources], [2, 3])
        self.assertEqual(Path(sources[1]["blocks"][1]["imageFile"]).read_bytes(), b"figure")
        with self.assertRaises(ValueError):
            self.run_op("note", key="1", title="bad", sources=[dict(refs[0], blocks=[9])])
        self.assertEqual(self.run_op("read", entry=hit["entry"])["title"], "跨页样例")


if __name__ == "__main__":
    unittest.main()
