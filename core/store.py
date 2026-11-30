"""Settings, history and saved-queue storage (small JSON files)."""

import json
import os
import threading
import time

from . import paths


def _atomic_write(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    temp = path + ".tmp"
    with open(temp, "w", encoding="utf-8") as handle:
        json.dump(data, handle, ensure_ascii=False, indent=1)
    for attempt in range(5):
        try:
            os.replace(temp, path)
            return
        except PermissionError:
            # Another program (often antivirus) may hold the file briefly.
            time.sleep(0.1 * (attempt + 1))
    os.replace(temp, path)


def _read_json(path, fallback):
    try:
        with open(path, "r", encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return fallback


# ---------- settings ----------

def _choice(*options):
    def check(value):
        if value not in options:
            raise ValueError
        return value
    return check


def _boolean(value):
    if isinstance(value, bool):
        return value
    raise ValueError


def _int_range(low, high):
    def check(value):
        value = int(value)
        return max(low, min(high, value))
    return check


def _float_range(low, high):
    def check(value):
        if value in ("", None):
            return 0.0
        value = float(value)
        return max(low, min(high, value))
    return check


def _text(limit):
    def check(value):
        if not isinstance(value, str):
            raise ValueError
        return value.strip()[:limit]
    return check


SPONSOR_CATEGORIES = [
    "sponsor", "selfpromo", "interaction", "intro", "outro", "preview",
    "hook", "music_offtopic", "filler",
]


def _categories(value):
    if not isinstance(value, list):
        raise ValueError
    return [item for item in SPONSOR_CATEGORIES if item in value]


def _window(value):
    if not isinstance(value, dict):
        raise ValueError
    width = int(value.get("width", 1180))
    height = int(value.get("height", 780))
    return {"width": max(940, min(width, 4000)),
            "height": max(640, min(height, 3000)),
            "maximized": bool(value.get("maximized", False))}


BROWSERS = ["none", "firefox", "chrome", "edge", "brave", "opera", "vivaldi",
            "chromium", "whale"]
PRESETS = ["best", "2160", "1080", "720", "mp3", "audio"]


def settings_schema():
    return {
        "theme": ("system", _choice("light", "dark", "system")),
        "accent": ("violet", _choice("violet", "ocean", "sunset", "mint", "mono")),
        "folder": (paths.default_download_dir(), _text(500)),
        "preset": ("1080", _choice(*PRESETS)),
        "container": ("mp4", _choice("mp4", "mkv", "webm")),
        "audio_format": ("mp3", _choice("mp3", "m4a", "opus", "flac", "wav", "best")),
        "audio_quality": ("320", _choice("128", "192", "256", "320")),
        "prefer_h264": (True, _boolean),
        "template": ("%(title)s", _text(250)),
        "playlist_folder": (True, _boolean),
        "max_concurrent": (2, _int_range(1, 6)),
        "fragments": (4, _int_range(1, 16)),
        "rate_limit": (0.0, _float_range(0, 100000)),
        "embed_metadata": (True, _boolean),
        "embed_thumbnail": (True, _boolean),
        "write_thumbnail": (False, _boolean),
        "split_chapters": (False, _boolean),
        "sponsorblock": ("off", _choice("off", "remove", "mark")),
        "sponsor_categories": (["sponsor", "selfpromo", "interaction"], _categories),
        "subtitles": ("off", _choice("off", "embed", "file", "both")),
        "sub_langs": ("en", _text(120)),
        "auto_subs": (True, _boolean),
        "use_archive": (False, _boolean),
        "restrict_filenames": (False, _boolean),
        "cookies_browser": ("none", _choice(*BROWSERS)),
        "cookies_file": ("", _text(500)),
        "proxy": ("", _text(300)),
        "retries": (10, _int_range(0, 100)),
        "clipboard": ("ask", _choice("off", "ask", "auto")),
        "notify_sound": (True, _boolean),
        "confirm_close": (True, _boolean),
        "auto_update_check": (True, _boolean),
        "update_channel": ("stable", _choice("stable", "nightly")),
        "restore_queue": (True, _boolean),
        "window": ({"width": 1180, "height": 780, "maximized": False}, _window),
    }


class Settings:
    def __init__(self, path=paths.SETTINGS_FILE):
        self.path = path
        self.lock = threading.RLock()
        self.schema = settings_schema()
        self.values = {key: _copy(default) for key, (default, _) in self.schema.items()}
        saved = _read_json(path, {})
        if isinstance(saved, dict):
            self._apply(saved)

    def _apply(self, partial):
        changed = {}
        for key, value in partial.items():
            if key not in self.schema:
                continue
            _, check = self.schema[key]
            try:
                clean = check(value)
            except (TypeError, ValueError):
                continue
            if self.values.get(key) != clean:
                self.values[key] = clean
                changed[key] = clean
        return changed

    def get(self, key=None):
        with self.lock:
            if key is not None:
                return _copy(self.values[key])
            return _copy(self.values)

    def update(self, partial):
        if not isinstance(partial, dict):
            raise ValueError("Settings must be an object.")
        with self.lock:
            changed = self._apply(partial)
            if changed:
                self.save()
            return _copy(self.values)

    def reset(self):
        with self.lock:
            keep_window = self.values.get("window")
            self.values = {key: _copy(default)
                           for key, (default, _) in self.schema.items()}
            self.values["window"] = keep_window
            self.save()
            return _copy(self.values)

    def save(self):
        with self.lock:
            try:
                _atomic_write(self.path, self.values)
            except OSError:
                pass


def _copy(value):
    return json.loads(json.dumps(value))


# ---------- history ----------

class History:
    LIMIT = 3000

    def __init__(self, path=paths.HISTORY_FILE):
        self.path = path
        self.lock = threading.RLock()
        data = _read_json(path, [])
        self.items = data if isinstance(data, list) else []

    def add(self, entry):
        with self.lock:
            self.items.insert(0, entry)
            del self.items[self.LIMIT:]
            self.save()

    def remove(self, entry_id):
        with self.lock:
            before = len(self.items)
            self.items = [item for item in self.items if item.get("id") != entry_id]
            if len(self.items) != before:
                self.save()

    def clear(self):
        with self.lock:
            self.items = []
            self.save()

    def get(self, entry_id):
        with self.lock:
            for item in self.items:
                if item.get("id") == entry_id:
                    return dict(item)
        return None

    def list(self):
        with self.lock:
            items = [dict(item) for item in self.items]
        for item in items:
            path = item.get("path") or ""
            item["exists"] = bool(path) and os.path.exists(path)
        return items

    def stats(self):
        """Totals used by the home screen tiles."""
        now = time.localtime()
        start_of_day = time.mktime((now.tm_year, now.tm_mon, now.tm_mday,
                                    0, 0, 0, 0, 0, -1))
        with self.lock:
            today = [item for item in self.items
                     if item.get("finished_at", 0) >= start_of_day]
            total_bytes = sum(item.get("size") or 0 for item in self.items)
            last_speed = next((item["speed"] for item in self.items if item.get("speed")), None)
            return {
                "today": len(today),
                "today_bytes": sum(item.get("size") or 0 for item in today),
                "total": len(self.items),
                "total_bytes": total_bytes,
                "last_speed": last_speed,
            }

    def save(self):
        with self.lock:
            try:
                _atomic_write(self.path, self.items)
            except OSError:
                pass


# ---------- unfinished queue ----------

def load_queue(path=paths.QUEUE_FILE):
    data = _read_json(path, [])
    return data if isinstance(data, list) else []


def save_queue(items, path=paths.QUEUE_FILE):
    try:
        _atomic_write(path, items)
    except OSError:
        pass
