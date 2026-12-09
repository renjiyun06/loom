"""Fixed-origin, read-only Möbius queries for Loom. Pairing is a local CLI operation."""

import getpass
import http.client
from datetime import datetime, timezone
from http.cookies import SimpleCookie
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import re
import sys
from tempfile import NamedTemporaryFile
from urllib.parse import quote

from windows_dpapi import dpapi


HOST = "8.134.166.10"
PORT = 10088
ORIGIN = f"https://{HOST}:{PORT}"
COOKIE = "__Host-mobius-mobile"
ACCOUNTS = ("klein", "renjiyun")
STATE = Path(__file__).resolve().parents[2] / "state" / "mobius"
SESSION = "/api/mobile/auth/session"
SIZE_LIMIT = 32 * 1024 * 1024
LISTS = {
    "projects": ("projects", "id name description access openTodoCount openIssueCount"),
    "docs": ("documents", "id title format description updatedAt tags"),
    "issues": ("issues", "id title kind status priority updatedAt"),
    "journal": ("entries", "id title type occurredAt"),
    "credentials": ("entries", "path name kind byteSize updatedAt"),
    "publications": ("publications", "id name protocol publicEndpoint updatedAt"),
}


class ReaderError(Exception):
    pass


def account_id(value):
    if value not in ACCOUNTS:
        raise ReaderError("请选择 klein 或 renjiyun。")
    return value


def segment(value):
    if (not isinstance(value, str) or not value or len(value) > 255 or value in (".", "..")
            or any(c in "/\\?#%" or ord(c) < 32 or ord(c) == 127 for c in value)):
        raise ReaderError("需要来自目录的单个有效 ID。")
    return quote(value, safe="")


def request(path, cookie=None, code=None):
    headers = {"Accept": "application/json, text/html", "Cache-Control": "no-store"}
    body = None
    if cookie is not None:
        headers["Cookie"] = f"{COOKIE}={cookie}"
    if code is not None:
        headers.update({"Content-Type": "application/json", "Origin": ORIGIN})
        body = json.dumps({"code": code}).encode()
    conn = http.client.HTTPSConnection(HOST, PORT, timeout=18)
    try:
        conn.request("POST" if body is not None else "GET", path, body, headers)
        resp = conn.getresponse()
        if resp.status == 401:
            raise ReaderError("设备码无效或已使用。" if code is not None else "登录已失效，需要为该账号重新配对。")
        if resp.status == 500 and path.endswith("/credentials"):
            try:
                reason = json.loads(resp.read(8192)).get("code", "")
            except (ValueError, AttributeError):
                reason = ""
            if isinstance(reason, str) and reason.startswith("EACCES:"):
                raise ReaderError("Möbius 服务端没有权限读取该凭据目录。")
        if resp.status != 200:
            raise ReaderError(f"Möbius 返回 HTTP {resp.status}。")
        data = resp.read(SIZE_LIMIT + 1)
        if len(data) > SIZE_LIMIT:
            raise ReaderError("响应超过组件单次读取上限。")
        if code is not None:
            jar = SimpleCookie()
            for key, value in resp.getheaders():
                if key.lower() == "set-cookie":
                    jar.load(value)
            if COOKIE not in jar or not jar[COOKIE].value:
                raise ReaderError("配对响应缺少会话 Cookie。")
            return jar[COOKIE].value
        if path.endswith("/rendered"):
            return data.decode("utf-8")
        return json.loads(data)
    finally:
        conn.close()


def identity(account, cookie):
    result = request(SESSION, cookie)
    if result.get("authenticated") is not True or result.get("user", {}).get("id") != account:
        raise ReaderError("服务端身份与所选账号不符。")
    return {"authenticated": True, "user": {"id": account}}


def save_binding(account, cookie):
    account_id(account)
    identity(account, cookie)
    sealed = dpapi(json.dumps({"account": account, "cookie": cookie}).encode(), True)
    STATE.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=STATE, delete=False) as tmp:
        name = Path(tmp.name)
    try:
        name.write_bytes(sealed)
        os.replace(name, STATE / (account + ".dpapi"))
    finally:
        name.unlink(missing_ok=True)
    return {"account": account, "paired": True}


def get_binding(account):
    path = STATE / (account_id(account) + ".dpapi")
    try:
        entry = json.loads(dpapi(path.read_bytes(), False))
    except FileNotFoundError:
        raise ReaderError("此账号尚未给组件配对，需要新的设备码。") from None
    if entry.get("account") != account or not entry.get("cookie"):
        raise ReaderError("组件绑定与账号不匹配，需要重新配对。")
    return entry["cookie"]


class DocumentText(HTMLParser):
    """Read the rendered Markdown main element, excluding navigation and page chrome."""

    def __init__(self):
        super().__init__()
        self.parts = []
        self.in_main = False
        self.found = False
        self.skip = 0

    def handle_starttag(self, tag, attrs):
        if tag == "main":
            self.in_main = self.found = True
        if self.in_main and tag in ("script", "style", "nav"):
            self.skip += 1
        if self.in_main and not self.skip and tag == "br":
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in ("script", "style", "nav") and self.skip:
            self.skip -= 1
        if self.in_main and not self.skip:
            if tag in ("tr", "p", "div", "li", "pre", "h1", "h2", "h3", "h4", "h5", "h6"):
                self.parts.append("\n")
            elif tag in ("td", "th"):
                self.parts.append("\t")
        if tag == "main":
            self.in_main = False

    def handle_data(self, data):
        if self.in_main and not self.skip:
            self.parts.append(data)


def read_path(op, spec):
    if op == "projects":
        return "/api/projects"
    if op == "credentials" and "project" not in spec:
        return "/api/global/credentials"
    root = "/api/projects/" + segment(spec.get("project"))
    if op == "project":
        return root
    if op == "document":
        return root + "/docs/" + segment(spec.get("id")) + "/rendered"
    section = {"issue": "issues", "event": "journal"}.get(op, op)
    return root + "/" + section


def window(spec, default, maximum):
    start, size = spec.get("offset", 0), spec.get("limit", default)
    if type(start) is not int or start < 0 or type(size) is not int or not 1 <= size <= maximum:
        raise ReaderError(f"offset 须为非负整数，limit 须为 1–{maximum}。")
    return start, size


def journal_time(row):
    value = datetime.fromisoformat(row["occurredAt"].replace("Z", "+00:00"))
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def present(op, doc, spec):
    if op == "project":
        return doc
    if op == "document":
        parser = DocumentText()
        parser.feed(doc)
        parser.close()
        if not parser.found:
            raise ReaderError("此文档未返回支持的 Markdown 正文。")
        text = re.sub(r"\n[ \t]*\n(?:[ \t]*\n)+", "\n\n", "".join(parser.parts)).strip()
        start, size = window(spec, 12000, 32000)
        return {"id": spec["id"], "length": len(text), "offset": start, "text": text[start:start + size]}
    if op in ("issue", "event"):
        rows = doc["issues" if op == "issue" else "entries"]
        for row in rows:
            if row.get("id") == spec["id"]:
                return {k: v for k, v in row.items() if k != "searchText"}
        raise ReaderError("该条目不在所选项目的目录中。")
    key, fields = LISTS[op]
    query = spec.get("query", "").casefold()
    rows = []
    for item in doc[key]:
        row = {k: item[k] for k in fields.split() if k in item}
        if op == "publications":
            row["lifecycle"] = (item.get("runtime") or {}).get("lifecycle")
        if not query or query in json.dumps(row, ensure_ascii=False).casefold():
            rows.append(row)
    if op == "journal":
        rows.sort(key=journal_time, reverse=True)
    start, size = window(spec, 40, 100)
    result = {"total": len(rows), "offset": start, "items": rows[start:start + size]}
    if op == "journal" and doc.get("issues"):
        result["invalidEntries"] = len(doc["issues"])
    return result


def read(spec):
    if not isinstance(spec, dict):
        raise ReaderError("查询参数须为字典。")
    account, op = account_id(spec.get("account")), spec.get("operation")
    if op not in (*LISTS, "identity", "project", "document", "issue", "event"):
        raise ReaderError("不支持此操作。组件仅提供登记的读取操作。")
    fields = {"account", "operation"}
    if op not in ("identity", "projects"):
        fields.add("project")
    if op in LISTS or op == "document":
        fields.update(("offset", "limit"))
    if op in LISTS:
        fields.add("query")
    if op in ("document", "issue", "event"):
        fields.add("id")
        segment(spec.get("id"))
    if set(spec) - fields or not isinstance(spec.get("query", ""), str):
        raise ReaderError("此操作含有不支持的参数。")
    path = SESSION if op == "identity" else read_path(op, spec)
    cookie = get_binding(account)
    user = identity(account, cookie)
    data = user if op == "identity" else present(op, request(path, cookie), spec)
    return {"account": account, "operation": op, "source": ORIGIN + path, "data": data}


def main():
    try:
        if len(sys.argv) == 3 and sys.argv[1] == "pair":
            account = account_id(sys.argv[2])
            code = (getpass.getpass("Möbius device code: ") if sys.stdin.isatty() else sys.stdin.readline()).strip()
            if not re.fullmatch(r"[A-Z0-9]{4}-[A-Z0-9]{4}", code):
                raise ReaderError("设备码格式不正确。")
            result = save_binding(account, request("/api/mobile/auth/pair", code=code))
        elif len(sys.argv) == 1:
            result = read(json.load(sys.stdin))
        else:
            raise ReaderError("用法：mobius_reader.py [pair klein|renjiyun]")
        print(json.dumps(result, ensure_ascii=False))
    except ReaderError as error:
        sys.exit(str(error))
    except (OSError, http.client.HTTPException, ValueError, KeyError, TypeError):
        sys.exit("无法读取 Möbius 响应或本机加密绑定，请检查连接、登录和返回格式。")


if __name__ == "__main__":
    main()
