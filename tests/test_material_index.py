import json
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src/tools"))
import material_index as index


class MaterialIndexTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)

    def run_op(self, op, project="one", **fields):
        return index.execute(self.base, dict(operation=op, project=project, **fields))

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
        args = {"material": "long", "file": str(file)}
        calls = []

        def package(base, book, first, last, folder, deadline):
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

    def test_pdf_span_read_images_and_retry(self):
        import fitz

        file = self.base / "book.pdf"
        with fitz.open() as book:
            for _ in range(4):
                book.new_page()
            book.save(file)
        args = {"material": "book", "file": str(file), "first": 2, "last": 3}

        def result(base, book, first, last, folder, deadline):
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
