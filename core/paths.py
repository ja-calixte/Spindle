"""Where the app keeps its files."""

import json
import os
import sys
import time

APP_NAME = "Spindle"
APP_VERSION = "2.0.0"
IS_FROZEN = getattr(sys, "frozen", False)
IS_WINDOWS = sys.platform == "win32"


def data_dir():
    base = os.environ.get("LOCALAPPDATA") or os.path.join(
        os.path.expanduser("~"), ".local", "share")
    return os.path.join(base, APP_NAME)


def app_dir():
    """Folder that holds the .exe (or this source tree)."""
    if IS_FROZEN:
        return os.path.dirname(sys.executable)
    return os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def resource_dir():
    """Folder that holds bundled read-only files such as the ui/ folder."""
    if IS_FROZEN:
        return getattr(sys, "_MEIPASS", app_dir())
    return app_dir()


DATA_DIR = data_dir()
# Before it was renamed to Spindle, the app kept its files here.
LEGACY_DATA_DIR = os.path.join(os.path.dirname(DATA_DIR), "Downloader")
LIB_DIR = os.path.join(DATA_DIR, "lib")
BIN_DIR = os.path.join(DATA_DIR, "bin")
FFMPEG_DIR = os.path.join(DATA_DIR, "ffmpeg")
SETTINGS_FILE = os.path.join(DATA_DIR, "settings.json")
HISTORY_FILE = os.path.join(DATA_DIR, "history.json")
QUEUE_FILE = os.path.join(DATA_DIR, "queue.json")
ARCHIVE_FILE = os.path.join(DATA_DIR, "archive.txt")
LOG_FILE = os.path.join(DATA_DIR, "app.log")

# The in-app updater drops newer yt-dlp wheels here (one file per version, so
# the copy in use is never overwritten) and names the ones to load in
# current.json. They're loaded instead of the copies bundled in the .exe.
WHEELS_FILE = os.path.join(LIB_DIR, "current.json")
LEGACY_WHEEL = os.path.join(LIB_DIR, "yt_dlp.whl")  # written by the old app


def default_download_dir():
    home = os.path.expanduser("~")
    if IS_WINDOWS:
        try:
            import winreg
            key = winreg.OpenKey(
                winreg.HKEY_CURRENT_USER,
                r"Software\Microsoft\Windows\CurrentVersion\Explorer\Shell Folders")
            value, _ = winreg.QueryValueEx(
                key, "{374DE290-123F-4565-9164-39C4925E467B}")
            winreg.CloseKey(key)
            if value and os.path.isdir(value):
                return value
        except OSError:
            pass
    return os.path.join(home, "Downloads")


def ensure_dirs():
    for path in (DATA_DIR, LIB_DIR, BIN_DIR):
        os.makedirs(path, exist_ok=True)


_MOVED_NOTE = "MOVED TO SPINDLE.txt"
# In-app yt-dlp updates (lib) stay behind on purpose: a new build bundles a
# newer yt-dlp anyway, and an old update would otherwise be loaded instead.
_FROM_LEGACY = ("settings.json", "history.json", "queue.json", "archive.txt",
                "ffmpeg", "bin")


def migrate_legacy_data():
    """Move settings, history, the saved queue and the helper tools (FFmpeg,
    Deno) over from the folder the app used when it was called Downloader.

    Call it before anything else touches DATA_DIR. Anything still in use, for
    example by an old copy that's running, stays put and is tried again on the
    next start. Returns the names of the items that moved.
    """
    legacy = LEGACY_DATA_DIR
    if not os.path.isdir(legacy) or os.path.normcase(legacy) == os.path.normcase(DATA_DIR):
        return []
    if not (os.path.isfile(os.path.join(legacy, _MOVED_NOTE)) or _looks_like_ours(legacy)):
        return []  # some other program's "Downloader" folder: leave it alone
    moved = []
    for name in _FROM_LEGACY:
        source = os.path.join(legacy, name)
        target = os.path.join(DATA_DIR, name)
        if not os.path.exists(source) or os.path.exists(target):
            continue
        try:
            os.makedirs(DATA_DIR, exist_ok=True)
            os.replace(source, target)
            moved.append(name)
        except OSError:
            pass
    if moved:
        try:
            with open(os.path.join(legacy, _MOVED_NOTE), "w", encoding="utf-8") as note:
                note.write(f"Downloader is now called {APP_NAME}. Its settings, history and "
                           f"helper tools now live in:\n{DATA_DIR}\n")
            with open(LOG_FILE, "a", encoding="utf-8") as log:
                log.write(f"\n[{time.strftime('%Y-%m-%d %H:%M:%S')}] Moved from {legacy}: "
                          f"{', '.join(moved)}\n")
        except OSError:
            pass
    return moved


def _looks_like_ours(folder):
    try:
        with open(os.path.join(folder, "settings.json"), encoding="utf-8") as handle:
            settings = json.load(handle)
    except (OSError, ValueError):
        return False
    return isinstance(settings, dict) and "preset" in settings and "max_concurrent" in settings
