"""One validated, read-only request. Adapted from the local WeChatReader query layer."""
import base64
from datetime import datetime, timedelta, timezone
import json
import re
import time

CHINA = timezone(timedelta(hours=8))
MAX_INPUT = 16384
MAX_RESPONSE = 256 * 1024
MAX_PAGE = MAX_RESPONSE - 512  # fixed response fields, including continuation
MAX_TEXT = 20000
CONTAINERS = {"brandsessionholder", "folded_chats"}
FIELDS = {
    "status": set(),
    "sessions": {"query"},
    "members": {"talker", "query"},
    "messages": {"talker", "start", "end"},
    "search": {"talker", "start", "end", "keyword", "sender", "type", "budget"},
}


class InvalidRequest(ValueError):
    pass


class Unavailable(RuntimeError):
    pass


def encode(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")


def unique(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise InvalidRequest
    return result


def bound(value, end=False):
    if isinstance(value, str) and re.fullmatch(r"[0-9]{8}", value):
        moment = datetime.strptime(value, "%Y%m%d").replace(tzinfo=CHINA)
        value = int(moment.timestamp()) + (86399 if end else 0)
    if type(value) is not int or not 0 < value <= 2147483647:
        raise InvalidRequest
    return value


def parse(data):
    if len(data) > MAX_INPUT:
        raise InvalidRequest
    spec = json.loads(data.decode("utf-8"), object_pairs_hook=unique)
    if not isinstance(spec, dict) or not isinstance(spec.get("operation"), str):
        raise InvalidRequest
    op = spec["operation"]
    if op not in FIELDS or set(spec) - FIELDS[op] - {"operation", "offset", "limit"}:
        raise InvalidRequest
    if op == "status":
        if len(spec) != 1:
            raise InvalidRequest
        return spec
    for name, low, high in (("offset", 0, 2147483647), ("limit", 1, 200),
                            ("type", 0, 0xffffffff), ("budget", 1, 20000)):
        if name in spec and (type(spec[name]) is not int or not low <= spec[name] <= high):
            raise InvalidRequest
    for name in ("talker", "query", "sender", "keyword"):
        if name in spec:
            text = spec[name]
            if (not isinstance(text, str) or not text.strip() or len(text) > 500
                    or any(ord(ch) < 32 for ch in text)):
                raise InvalidRequest
            text.encode("utf-8")
    if op != "sessions" and "talker" not in spec:
        raise InvalidRequest
    if op == "members" and not spec["talker"].endswith("@chatroom"):
        raise InvalidRequest
    if op == "search" and not {"keyword", "sender", "type"}.intersection(spec):
        raise InvalidRequest
    for name in ("start", "end"):
        if name in spec:
            spec[name] = bound(spec[name], name == "end")
    if spec.get("start", 0) > spec.get("end", 2147483647):
        raise InvalidRequest
    spec.setdefault("limit", 20)
    spec.setdefault("offset", 0)
    return spec


def rows_of(value):
    if not isinstance(value, list) or any(
        not isinstance(r, dict) or "_error" in r or "_info" in r for r in value
    ):
        raise Unavailable
    return value


def label(names, user, fallback=""):
    name = names.get(user) if isinstance(names, dict) else None
    if isinstance(name, dict):
        name = name.get("remark") or name.get("nickname") or name.get("displayName")
    return str(name or fallback or user)[:500]


def directory(reader, spec):
    sessions = spec["operation"] == "sessions"
    raw = rows_of(reader.sessions() if sessions else reader.group_members(spec["talker"]))
    users = [str(r.get("username") or r.get("user_name") or r.get("wxid") or "") for r in raw]
    names = reader.display_names([u for u in users if u])
    entries = []
    needle = spec.get("query", "").casefold()
    for user, row in zip(users, raw):
        if not user:
            continue
        entry = {"username": user, "displayName": label(names, user, row.get("display_name"))}
        if sessions:
            kind = "group" if user.endswith("@chatroom") else "contact"
            entry.update(sessionType="container" if user in CONTAINERS else kind,
                         lastTimestamp=int(row.get("last_timestamp") or 0),
                         unreadCount=int(row.get("unread_count") or 0))
        else:
            entry.update(nickname=str(row.get("nickname") or "")[:500],
                         groupNickname=str(row.get("group_nickname") or row.get("display_name") or "")[:500])
        if not needle or any(needle in entry.get(k, "").casefold()
                             for k in ("username", "displayName", "nickname", "groupNickname")):
            entries.append(entry)
    if sessions:
        entries.sort(key=lambda e: (-e["lastTimestamp"], e["username"]))
    offset = spec["offset"]
    output, size = [], 0
    for item in entries[offset:offset+spec["limit"]]:
        size += len(encode(item)) + 1
        if size > MAX_PAGE:
            if not output:
                raise Unavailable
            break
        output.append(item)
    more = offset + len(output) < len(entries)
    return {spec["operation"]: output, "total": len(entries), "hasMore": more,
            "nextOffset": offset + len(output) if more else None}


def content_of(raw):
    text = str(raw.get("message_content") or raw.get("compress_content") or "")
    data = None
    if text.lower().startswith("28b52ffd") and len(text) % 2 == 0 and re.fullmatch("[0-9a-fA-F]+", text):
        data = bytes.fromhex(text)
    elif text.startswith("KLUv/"):
        try:
            data = base64.b64decode(text, validate=True)
        except ValueError:
            pass
    if data and data.startswith(b"\x28\xb5\x2f\xfd"):
        from compression.zstd import ZstdDecompressor
        decoder = ZstdDecompressor()
        body = decoder.decompress(data, max_length=1000001)
        if not decoder.eof or len(body) > 1000000:
            raise Unavailable
        return body.decode("utf-8", errors="replace")
    return text


def message(raw, spec, owner):
    created = int(raw.get("create_time") or 0)
    if created < spec.get("start", 0) or created > spec.get("end", 2147483647):
        return None
    kind = int(raw.get("local_type") or 0) & 0xffffffff
    sender = raw.get("sender_username") or ""
    if ("type" in spec and spec["type"] != kind) or ("sender" in spec and spec["sender"] != sender):
        return None
    text = content_of(raw)
    begin = 0
    if "keyword" in spec:
        hit = re.search(re.escape(spec["keyword"]), text, re.IGNORECASE)
        if not hit:
            return None
        if hit.end() > MAX_TEXT:
            begin = max(0, min(hit.start()-300, len(text)-MAX_TEXT))
    # Group prefixes may supply display context, never proof of identity.
    shown = sender
    if not shown and spec["talker"].endswith("@chatroom"):
        prefix = re.match(r"^([^\r\n:]{1,200}):\r?\n", text)
        if prefix:
            shown = prefix[1]
    return {"localId": int(raw.get("local_id") or 0), "serverId": str(raw.get("server_id") or ""),
            "createTime": created, "localType": kind, "senderUsername": shown or None,
            "isSend": bool(sender and sender == owner), "content": text[begin:begin+MAX_TEXT],
            "contentTruncated": len(text) > MAX_TEXT}


def history(reader, spec, owner):
    """Offsets count consumed native rows, even on a page without matches."""
    offset, limit = spec["offset"], spec["limit"]
    budget = spec.get("budget", 2000)
    output, scanned, size = [], 0, 0
    end = spec.get("end", int(time.time()))
    spec = {**spec, "end": end}
    if spec.get("start", 0) > end:
        return {"messages": [], "hasMore": False, "scanned": 0, "end": end,
                "nextOffset": None, "nextPage": None}
    # The native cursor is newest first and its end second is inclusive. Seek
    # the last consumed second, skipping precisely its consumed rows on resume.
    last, at_last, ordered = end, 0, True
    started = time.monotonic()
    cursor = reader.open_cursor(spec["talker"], spec.get("start", 0), end)
    try:
        skipped, more = 0, True
        while more and len(output) < limit and scanned < budget:
            if time.monotonic() - started >= 15:
                if not scanned:
                    raise Unavailable
                break
            batch, more = reader.fetch_cursor(cursor)
            if more and not batch:
                raise Unavailable
            for raw in rows_of(batch):
                if len(output) == limit or scanned == budget:
                    more = True
                    break
                item = message(raw, spec, owner) if skipped == offset else None
                if item is not None:
                    size += len(encode(item)) + 1
                    if size > MAX_PAGE:
                        if not output:
                            raise Unavailable
                        more = True
                        break
                    output.append(item)
                stamp = int(raw.get("create_time") or 0)
                ordered = ordered and 0 < stamp <= last
                at_last = at_last + 1 if stamp == last else 1
                last = stamp
                if skipped < offset:
                    skipped += 1
                else:
                    scanned += 1
            else:
                continue
            break
    finally:
        reader.close_cursor(cursor)
    resume = {"offset": offset+scanned, "end": end}
    if ordered and last >= spec.get("start", 0):
        resume = {"offset": at_last, "end": last}
    return {"messages": output, "hasMore": bool(more), "scanned": scanned, "end": end,
            "nextOffset": offset+scanned if more else None, "nextPage": resume if more else None}


def query(reader, spec, owner):
    op = spec["operation"]
    if op == "status":
        rows_of(reader.sessions())
        result = {"readOnly": True, "databaseConnected": True}
    elif op in ("sessions", "members"):
        result = directory(reader, spec)
    elif spec["talker"] in CONTAINERS:
        return {"ok": False, "code": "SELECT_CONVERSATION"}
    else:
        result = history(reader, spec, owner)
    return {"ok": True, "operation": op, **result}
