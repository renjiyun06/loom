"""From the local WeChatReader native client. Only message and directory reads."""
from __future__ import annotations
import ctypes
import json
import os
from pathlib import Path
import threading

class NativeError(RuntimeError):
    def __init__(self, operation: str, code: int):
        self.operation, self.code = operation, int(code)
        super().__init__(f'{operation} failed ({code})')

class NativeReader:
    def __init__(self, directory: Path, account_dir: Path, key: str, account_id: str):
        self.lock = threading.RLock()
        self._directory_handle = os.add_dll_directory(str(directory.resolve()))
        self._dependencies = [ctypes.CDLL(str(directory / n)) for n in ('WCDB.dll', 'SDL2.dll')]
        self.lib = ctypes.CDLL(str(directory / 'wcdb_api.dll'))
        self.handle = 0
        self.account_dir = account_dir.resolve()
        self._bind('wcdb_init', [])
        self._bind('wcdb_shutdown', [])
        self._bind('wcdb_open_account', [ctypes.c_char_p, ctypes.c_char_p, ctypes.POINTER(ctypes.c_int64)])
        self._bind('wcdb_close_account', [ctypes.c_int64])
        self._bind('wcdb_free_string', [ctypes.c_void_p], None)
        self._set_identity = 'wcdb_set_my_account_id' if hasattr(self.lib, 'wcdb_set_my_account_id') else 'wcdb_set_my_wxid'
        self._bind(self._set_identity, [ctypes.c_int64, ctypes.c_char_p])
        self._bind('wcdb_get_sessions', [ctypes.c_int64, ctypes.POINTER(ctypes.c_void_p)])
        self._bind('wcdb_get_group_members', [ctypes.c_int64, ctypes.c_char_p, ctypes.POINTER(ctypes.c_void_p)])
        self._bind('wcdb_get_display_names', [ctypes.c_int64, ctypes.c_char_p, ctypes.POINTER(ctypes.c_void_p)])
        self._bind('wcdb_open_message_cursor', [ctypes.c_int64, ctypes.c_char_p, ctypes.c_int32, ctypes.c_int32, ctypes.c_int32, ctypes.c_int32, ctypes.POINTER(ctypes.c_int64)])
        self._bind('wcdb_fetch_message_batch', [ctypes.c_int64, ctypes.c_int64, ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(ctypes.c_int32)])
        self._bind('wcdb_close_message_cursor', [ctypes.c_int64, ctypes.c_int64])
        result = self.lib.wcdb_init()
        if result != 0: raise NativeError('initialize', result)
        storage = account_dir / 'db_storage'
        candidates = []
        for current, dirs, files in os.walk(storage):
            if len(Path(current).relative_to(storage).parts) >= 5: dirs[:] = []
            candidates.extend(Path(current) / n for n in files if n.casefold() == 'session.db')
        if len(candidates) != 1:
            self.lib.wcdb_shutdown()
            raise NativeError('resolve-session-database', -3)
        handle = ctypes.c_int64()
        result = self.lib.wcdb_open_account(str(candidates[0]).encode('utf-8'), key.encode('ascii'), ctypes.byref(handle))
        if result != 0 or handle.value <= 0:
            self.lib.wcdb_shutdown()
            raise NativeError('open-account', result or -3003)
        self.handle = handle.value
        if account_id: getattr(self.lib, self._set_identity)(self.handle, account_id.encode('utf-8'))

    def _bind(self, name, arguments, result=ctypes.c_int32):
        fn = getattr(self.lib, name)
        fn.argtypes, fn.restype = arguments, result

    def _decode(self, pointer):
        if not pointer.value: raise NativeError('missing-native-result', -3004)
        try:
            data = ctypes.string_at(pointer.value)
            if len(data) > 64 * 1024 * 1024: raise NativeError('native-result-too-large', -3005)
            return json.loads(data.decode('utf-8'))
        finally:
            self.lib.wcdb_free_string(pointer)

    def _json(self, name, *args):
        with self.lock:
            output = ctypes.c_void_p()
            result = getattr(self.lib, name)(self.handle, *args, ctypes.byref(output))
            if result != 0:
                if output.value: self.lib.wcdb_free_string(output)
                raise NativeError(name, result)
            return self._decode(output)

    def sessions(self): return self._json('wcdb_get_sessions')
    def group_members(self, talker): return self._json('wcdb_get_group_members', talker.encode('utf-8'))
    def display_names(self, usernames):
        return self._json('wcdb_get_display_names', json.dumps(usernames, ensure_ascii=False).encode('utf-8')) if usernames else {}

    def open_cursor(self, talker, start=0, end=0):
        with self.lock:
            cursor = ctypes.c_int64()
            rc = self.lib.wcdb_open_message_cursor(self.handle, talker.encode('utf-8'), 200, 0, start, end, ctypes.byref(cursor))
            if rc != 0 or cursor.value <= 0: raise NativeError('open-message-cursor', rc or -3003)
            return cursor.value

    def fetch_cursor(self, cursor):
        with self.lock:
            output, more = ctypes.c_void_p(), ctypes.c_int32()
            rc = self.lib.wcdb_fetch_message_batch(self.handle, cursor, ctypes.byref(output), ctypes.byref(more))
            if rc != 0:
                if output.value: self.lib.wcdb_free_string(output)
                raise NativeError('fetch-message-cursor', rc)
            rows = self._decode(output)
            if not isinstance(rows, list) or any(not isinstance(r, dict) or '_error' in r for r in rows):
                raise NativeError('message-schema', -3004)
            return rows, bool(more.value)

    def close_cursor(self, cursor):
        with self.lock: self.lib.wcdb_close_message_cursor(self.handle, cursor)

    def close(self):
        with self.lock:
            if self.handle:
                self.lib.wcdb_close_account(self.handle)
                self.handle = 0
                self.lib.wcdb_shutdown()
