"""Synthetic fixtures only. No account, native library or Reader service required."""
import base64
from datetime import datetime, timezone
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src" / "runtime"))
from wechat_reader import query as q
from wechat_reader import main
from wechat_reader.account_identity import sender_account_id


def raw(idx, text="hello", stamp=1000, sender="alice", kind=1):
    return dict(local_id=idx, server_id=2**60+idx, local_type=kind,
                create_time=stamp, message_content=text, sender_username=sender)


class Fixture:
    def __init__(self, rows=()):
        self.rows = rows
        self.closed = 0

    def sessions(self):
        return [dict(username="alice", last_timestamp=1, summary="private"),
                dict(username="test@chatroom", last_timestamp=4, unread_count=2)]

    def display_names(self, users):
        return {"alice": {"remark": "艾莉"}, "test@chatroom": "测试群"}

    def group_members(self, talker):
        return [dict(user_name="alice", group_nickname="小艾")]

    def open_cursor(self, talker, start, end):
        return [r for r in self.rows if start <= r["create_time"] <= end]

    def fetch_cursor(self, cursor):
        batch = cursor[:3]
        del cursor[:3]
        return batch, bool(cursor)

    def close_cursor(self, cursor):
        self.closed += 1


def call(reader, operation="messages", **kw):
    if operation in ("members", "messages", "search"):
        kw.setdefault("talker", "test@chatroom")
    request = q.parse(q.encode(dict(operation=operation, **kw)))
    return q.query(reader, request, "owner")


class Tests(unittest.TestCase):
    def test_directory_and_health_do_not_include_messages(self):
        db = Fixture()
        self.assertEqual(set(call(db, "status")), {"ok","operation","readOnly","databaseConnected"})
        page = call(db, "sessions", limit=1)
        self.assertEqual(page["sessions"][0]["sessionType"], "group")
        self.assertEqual(page["nextOffset"], 1)
        self.assertNotIn("private", str(call(db, "sessions")))
        self.assertEqual(call(db,"sessions",query="艾莉")["sessions"][0]["username"], "alice")
        self.assertEqual(call(db,"members",query="小艾")["members"][0]["displayName"], "艾莉")

    def test_account_binding(self):
        config = dict(accountId="owner_ab12",accountDir=r"C:\test\owner_ab12",senderAccountId="owner")
        self.assertEqual(sender_account_id(config), "owner")
        with self.assertRaises(ValueError):
            sender_account_id({**config, "senderAccountId":"someone"})

    def test_aggregate_is_not_a_direct_conversation(self):
        db = Fixture()
        db.sessions = lambda: [{"username":"brandsessionholder"}]
        item = call(db, "sessions")["sessions"][0]
        self.assertEqual(item["sessionType"], "container")
        self.assertEqual(call(db, talker=item["username"])["code"], "SELECT_CONVERSATION")
        self.assertEqual(db.closed, 0)

    def test_message_identity(self):
        rows = [raw(1, "owner:\nhello", sender=None), raw(2, sender="owner")]
        one, two = call(Fixture(rows))["messages"]
        self.assertEqual(one["serverId"], str(2**60+1))
        self.assertEqual(one["senderUsername"], "owner")
        self.assertFalse(one["isSend"])
        self.assertTrue(two["isSend"])
        self.assertEqual(len(call(Fixture(rows),"search",sender="owner")["messages"]),1)

    def test_calendar_dates_are_inclusive_in_china(self):
        start = int(datetime(2026,12,11,16,tzinfo=timezone.utc).timestamp())
        rows = [raw(i,stamp=start+i) for i in (86400,86399,0,-1)]
        got = call(Fixture(rows),start="20261212",end="20261212")
        self.assertEqual([r["localId"] for r in got["messages"]],[86399,0])

    def test_independent_pages_preserve_equal_timestamps(self):
        rows = [raw(i,stamp=900-i//4) for i in range(23)]
        for length in (1,2,3,4,7,20):
            seen, page = [], {}
            for step in range(30):
                db = Fixture(([raw(99)] if step else [])+rows)
                data = call(db, limit=length, **page)
                self.assertEqual(db.closed,1)
                seen += [r["localId"] for r in data["messages"]]
                if not data["hasMore"]:
                    break
                page = data["nextPage"]
            self.assertEqual(seen, list(range(len(rows))))

    def test_empty_search_page_resumes(self):
        rows = [raw(i, "target" if i==5 else "other", stamp=900-i//2) for i in range(7)]
        params = dict(keyword="TARGET",type=1,budget=3)
        page = call(Fixture(rows),"search",**params)
        self.assertEqual(page["messages"],[])
        self.assertEqual(page["nextOffset"],3)
        got = call(Fixture(rows),"search",**params,**page["nextPage"])
        self.assertEqual([r["localId"] for r in got["messages"]],[5])

    @unittest.skipUnless(sys.version_info >= (3,14), "packaged Python 3.14")
    def test_compressed_keyword_search(self):
        from compression.zstd import compress
        data = compress("一份TEST记录".encode())
        rows = [raw(1,data.hex()),raw(2,base64.b64encode(data).decode())]
        found = call(Fixture(rows),"search",keyword="test")["messages"]
        self.assertEqual([r["content"] for r in found],["一份TEST记录"]*2)

    def test_output_limits_preserve_the_match_and_progress(self):
        rows = [raw(i, "来"*19998+"TARGET"+"去"*50) for i in range(8)]
        page = call(Fixture(rows),"search",keyword="target")
        self.assertLessEqual(len(q.encode(page)),q.MAX_RESPONSE)
        self.assertTrue(page["hasMore"])
        self.assertIn("TARGET",page["messages"][0]["content"])
        self.assertTrue(page["messages"][0]["contentTruncated"])
        continued = call(Fixture(rows),"search",keyword="target",**page["nextPage"])
        self.assertEqual(continued["messages"][0]["localId"],len(page["messages"]))

    def test_cursor_closed_on_bad_native_row(self):
        db = Fixture([{**raw(1),"_info":"incomplete"}])
        with self.assertRaises(q.Unavailable):
            call(db)
        self.assertEqual(db.closed,1)

    def test_invalid_queries_never_open_database(self):
        invalid = [b'[]', b'{"operation":"status","operation":"send"}', b' '*17000,
                   b'{"operation":"messages","talker":"x","start":"20261331"}']
        invalid += [q.encode(dict(operation="sessions", **params)) for params in (
            {"accountDir":"other"},{"path":"x"},{"limit":True},{"limit":201},{"offset":-1},{"query":"\x00"})]
        invalid += [q.encode(dict(operation=op)) for op in ("messages","search","members","send","delete")]
        original = main.local_reader
        self.addCleanup(setattr, main, "local_reader", original)
        main.local_reader = lambda: self.fail("invalid query tried to connect")
        for data in invalid:
            self.assertEqual(main.run(data),{"ok":False,"code":"INVALID_QUERY"})

    def test_failure_is_sanitized(self):
        def unavailable():
            raise RuntimeError("must stay local")
        self.addCleanup(setattr, main, "local_reader", main.local_reader)
        main.local_reader = unavailable
        self.assertEqual(main.run(b'{"operation":"status"}'),{"ok":False,"code":"READER_UNAVAILABLE"})


if __name__ == "__main__":
    unittest.main()
