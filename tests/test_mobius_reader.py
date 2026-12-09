import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src" / "runtime"))
import mobius_reader as reader


class MobiusReaderTest(unittest.TestCase):
    def test_publications_expose_only_readable_service_metadata(self):
        entry = {"id": "portal", "name": "Portal", "publicEndpoint": "https://example.org",
                 "runtime": {"lifecycle": "active", "backendPort": 8080}}
        page = reader.present("publications", {"publications": [entry]}, {})
        self.assertEqual(page["items"], [{"id": "portal", "name": "Portal", "publicEndpoint": "https://example.org",
                                         "lifecycle": "active"}])

    def test_credential_permission_error_omits_private_paths(self):
        with patch.object(reader.http.client, "HTTPSConnection") as connect:
            response = connect.return_value.getresponse.return_value
            response.status = 500
            response.read.return_value = b'{"code":"EACCES: permission denied, scandir /private-path"}'
            with self.assertRaisesRegex(reader.ReaderError, "^Möbius 服务端没有权限读取该凭据目录。$"):
                reader.request("/api/projects/nry/credentials", "fixture")

    def test_invalid_operations_never_open_a_binding(self):
        for spec in [
            {"operation": "pair"}, {"operation": "POST"},
            {"operation": "projects", "url": "https://example.com"},
            {"operation": "document", "project": "../global", "id": "x"},
            {"operation": "document", "project": "p", "id": "x%2fy"},
            {"operation": "credentials", "project": "p", "id": "file"},
        ]:
            with self.subTest(spec=spec), patch.object(reader, "get_binding") as binding:
                with self.assertRaises(reader.ReaderError):
                    reader.read(dict(spec, account="klein"))
                binding.assert_not_called()

    def test_credentials_only_list_metadata(self):
        entry = {"path": "test", "name": "test", "kind": "file", "content": "fixture"}
        self.assertEqual(reader.read_path("credentials", {}), "/api/global/credentials")
        self.assertEqual(reader.read_path("credentials", {"project": "nry"}), "/api/projects/nry/credentials")
        values = reader.present("credentials", {"entries": [entry]}, {})
        self.assertNotIn("content", values["items"][0])

    def test_mismatched_account_stops_before_project_read(self):
        with patch.object(reader, "get_binding", return_value="fixture"), patch.object(
                reader, "request", return_value={"authenticated": True, "user": {"id": "klein"}}) as request:
            with self.assertRaises(reader.ReaderError):
                reader.read({"account": "renjiyun", "operation": "projects"})
            request.assert_called_once_with(reader.SESSION, "fixture")

    def test_bindings_are_independent_and_failed_rebind_keeps_previous(self):
        with TemporaryDirectory() as td, patch.object(reader, "STATE", Path(td)), patch.object(
                reader, "identity") as identify:
            reader.save_binding("renjiyun", "fixture-ren")
            reader.save_binding("klein", "fixture-klein")
            self.assertNotIn(b"fixture", (Path(td) / "klein.dpapi").read_bytes())
            identify.side_effect = reader.ReaderError("wrong account")
            with self.assertRaises(reader.ReaderError):
                reader.save_binding("renjiyun", "invalid")
            self.assertEqual(reader.get_binding("renjiyun"), "fixture-ren")
            self.assertEqual(reader.get_binding("klein"), "fixture-klein")

    def test_document_uses_rendered_body_and_pages_unicode_text(self):
        html = "<nav>menu</nav><main><nav>skip</nav><h1>项目</h1><p>A &amp; B</p></main><footer>skip</footer>"
        with patch.object(reader, "get_binding", return_value="fixture"), patch.object(
                reader, "request", side_effect=[{"authenticated": True, "user": {"id": "renjiyun"}}, html]) as req:
            result = reader.read({"account": "renjiyun", "operation": "document",
                                  "project": "nry", "id": "a", "limit": 3})
            self.assertEqual(req.call_args.args, ("/api/projects/nry/docs/a/rendered", "fixture"))
            self.assertEqual(result["data"]["text"], "项目\n")
            self.assertEqual(result["data"]["length"], len("项目\nA & B"))

    def test_issue_and_journal_detail_use_the_selected_id(self):
        record = {"id": "a", "title": "例", "plan": "处理", "searchText": "index"}
        self.assertEqual(reader.present("issue", {"issues": [record]}, {"id": "a"})["plan"], "处理")
        self.assertNotIn("searchText", reader.present("event", {"entries": [record]}, {"id": "a"}))
        with self.assertRaises(reader.ReaderError):
            reader.present("issue", {"issues": [record]}, {"id": "b"})

    def test_list_search_and_journal_timezones(self):
        rows = [{"id": "date-only", "title": "项目", "occurredAt": "2026-10-27"},
                {"id": "older", "title": "项目", "occurredAt": "2026-10-28T14:00:00+08:00"},
                {"id": "newer", "title": "项目", "occurredAt": "2026-10-28T07:00:00Z"}]
        result = reader.present("journal", {"entries": rows, "issues": [{}]}, {"query": "项目", "limit": 1})
        self.assertEqual([result["total"], result["invalidEntries"], result["items"][0]["id"]], [3, 1, "newer"])
        self.assertNotIn("older", json.dumps(result))


if __name__ == "__main__":
    unittest.main()
