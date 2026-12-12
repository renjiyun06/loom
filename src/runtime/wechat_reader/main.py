"""Loom's private subprocess. One JSON request on stdin, one bounded reply on stdout."""
from contextlib import closing
import json
from pathlib import Path
import sys

from wechat_reader.account_identity import sender_account_id
from wechat_reader.native_reader import NativeReader
from wechat_reader.query import MAX_INPUT, MAX_RESPONSE, encode, parse, query
from windows_dpapi import dpapi

ROOT = Path(__file__).resolve().parents[3]
NATIVE = ROOT / "runtime" / "wechat-reader" / "native"
PROFILE = ROOT / "state" / "wechat-reader" / "private" / "profile.dpapi"


def local_reader():
    binding = json.loads(dpapi(PROFILE.read_bytes(), False))
    if binding.get("version") != 1 or not binding.get("decryptKey"):
        raise ValueError
    owner = sender_account_id(binding)
    directory = Path(binding["accountDir"])
    if not owner or not directory.is_absolute() or directory.drive.startswith("\\\\"):
        raise ValueError
    return NativeReader(NATIVE, directory, binding["decryptKey"], owner), owner


def run(data):
    try:
        spec = parse(data)
    except (ValueError, OverflowError, RecursionError):
        return {"ok": False, "code": "INVALID_QUERY"}
    try:
        reader, owner = local_reader()
        with closing(reader):
            return query(reader, spec, owner)
    except Exception:
        # Never return exception strings, native output, paths or profile data.
        return {"ok": False, "code": "READER_UNAVAILABLE"}


if __name__ == "__main__":
    try:
        reply = encode(run(sys.stdin.buffer.read(MAX_INPUT+1)))
        if len(reply) > MAX_RESPONSE:
            reply = b'{"ok":false,"code":"RESULT_TOO_LARGE"}'
    except Exception:
        reply = b'{"ok":false,"code":"READER_UNAVAILABLE"}'
    sys.stdout.buffer.write(reply)
