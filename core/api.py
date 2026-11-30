"""The bridge between the window (JavaScript) and Python.

pywebview exposes every public method of Api to the page as
window.pywebview.api.<name>(...). Internal state lives in attributes that
start with an underscore so pywebview doesn't try to expose it.
"""

import collections
import functools
import math
import os
import subprocess
import sys
import threading
import time
import traceback
import webbrowser

import yt_dlp
from yt_dlp.version import __version__ as YTDLP_VERSION

from . import components, engine, paths, store, winutil

LIGHT_BG = "#F4F3FA"
DARK_BG = "#0F0E17"


def log_exception(context=""):
    try:
        if os.path.exists(paths.LOG_FILE) and os.path.getsize(paths.LOG_FILE) > 1_000_000:
            os.remove(paths.LOG_FILE)
        with open(paths.LOG_FILE, "a", encoding="utf-8") as handle:
            handle.write(f"\n[{time.strftime('%Y-%m-%d %H:%M:%S')}] {context}\n")
            handle.write(traceback.format_exc())
    except OSError:
        pass


def _clean(value):
    """NaN/Infinity aren't valid JSON, so the page would never get the answer."""
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, dict):
        return {key: _clean(item) for key, item in value.items()}
    if isinstance(value, (list, tuple, set)):
        return [_clean(item) for item in value]
    return value


def _safe(method):
    @functools.wraps(method)
    def wrapper(self, *args):
        try:
            return _clean(method(self, *args))
        except Exception as error:
            log_exception(method.__name__)
            message = str(error) or type(error).__name__
            return {"error": engine.clean_error(message)}
    return wrapper


SAMPLE_INFO = {
    "id": "aqz-KE-bpKQ", "title": "Big Buck Bunny 60fps 4K", "uploader": "Blender",
    "channel": "Blender", "upload_date": "20141110", "ext": "mp4", "height": 2160,
    "width": 3840, "resolution": "3840x2160", "fps": 60, "duration": 635,
    "extractor": "youtube", "extractor_key": "Youtube", "webpage_url_domain": "youtube.com",
    "playlist_title": "Open Movies", "playlist_index": 3, "view_count": 1000000,
}


class Api:
    def __init__(self):
        paths.ensure_dirs()
        self._lock = threading.RLock()
        self._settings = store.Settings()
        self._history = store.History()
        self._events = collections.deque(maxlen=200)
        self._event_id = 0
        self._comp_version = 0
        self._history_version = 0
        self._history_stats = None
        self._components = components.Components(on_change=self._components_changed)
        self._manager = engine.Manager(self._settings, self._history, self._components,
                                       self._emit)
        self._window = None
        self._hwnd = None
        self._theme = None
        self._close_requested = False
        self._force_close = False
        self._closing = False
        self._exit_prepared = False
        self._clip_seq = None
        self._clip_ignore = None
        self._clip_seen = set()
        self._last_sound = 0
        window = self._settings.get("window")
        self._win_size = (window["width"], window["height"])
        self._maximized = window.get("maximized", False)
        if self._manager.restored:
            self._emit("restored", {"count": self._manager.restored})

    # ---------- wiring (not exposed) ----------

    def _attach(self, window):
        self._window = window
        window.events.closing += self._on_closing
        window.events.shown += self._on_shown
        window.events.closed += self._on_closed
        window.events.resized += self._on_resized
        window.events.maximized += self._on_maximized
        window.events.restored += self._on_restored

    def _initial_theme(self):
        theme = self._settings.get("theme")
        dark = theme == "dark" or (theme == "system" and winutil.system_prefers_dark())
        return dark, (DARK_BG if dark else LIGHT_BG)

    def _on_shown(self):
        self._hwnd = winutil.find_window(None)
        if self._theme is None:
            dark, background = self._initial_theme()
            self._theme = (dark, background, "#F4F3FA" if dark else "#17152B")
        winutil.style_titlebar(self._hwnd, *self._theme)
        threading.Thread(target=self._background, daemon=True, name="background").start()
        if self._settings.get("auto_update_check"):
            threading.Thread(target=self._quiet_update_check, daemon=True).start()

    def _quiet_update_check(self):
        try:
            self._components.check_ytdlp(self._settings.get("update_channel"))
        except Exception:
            pass

    def _on_resized(self, width, height):
        if not self._maximized and width > 300 and height > 300:
            self._win_size = (width, height)

    def _on_maximized(self):
        self._maximized = True

    def _on_restored(self):
        self._maximized = False

    def _on_closing(self):
        if self._force_close:
            self._prepare_exit()
            return True
        stats = self._manager.stats()
        if (stats["active"] or stats["queued"]) and self._settings.get("confirm_close"):
            self._close_requested = True
            return False
        self._prepare_exit()
        return True

    def _on_closed(self):
        self._prepare_exit()

    def _prepare_exit(self):
        if self._exit_prepared:
            return
        self._exit_prepared = True
        self._closing = True
        try:
            width, height = self._win_size
            self._settings.update({"window": {"width": width, "height": height,
                                              "maximized": self._maximized}})
        except Exception:
            pass
        try:
            self._manager.shutdown()
        except Exception:
            log_exception("shutdown")

    def _emit(self, kind, payload):
        with self._lock:
            self._event_id += 1
            event = dict(payload)
            event["id"] = self._event_id
            event["type"] = kind
            self._events.append(event)
            if kind == "history":
                self._history_version += 1
                self._history_stats = None
        if kind == "job_done":
            self._attention()

    def _attention(self):
        if not winutil.is_foreground(self._hwnd):
            winutil.flash(self._hwnd)
        if self._settings.get("notify_sound") and time.time() - self._last_sound > 2:
            self._last_sound = time.time()
            winutil.beep()

    def _components_changed(self):
        with self._lock:
            self._comp_version += 1

    def _background(self):
        last_title = None
        while not self._closing:
            time.sleep(0.7)
            try:
                self._watch_clipboard()
            except Exception:
                log_exception("clipboard")
            try:
                stats = self._manager.stats()
                if stats["active"]:
                    title = f"{int(stats['progress'] or 0)}% · {paths.APP_NAME}"
                else:
                    title = paths.APP_NAME
                if title != last_title and self._window is not None and not self._closing:
                    self._window.title = title
                    last_title = title
            except Exception:
                pass

    def _watch_clipboard(self):
        mode = self._settings.get("clipboard")
        if mode == "off":
            self._clip_seq = None
            return
        sequence = winutil.clipboard_sequence()
        if sequence is None:
            return
        if self._clip_seq is None:
            self._clip_seq = sequence  # ignore whatever was copied before launch
            return
        if sequence == self._clip_seq:
            return
        self._clip_seq = sequence
        text = (winutil.get_clipboard() or "").strip()
        if not text or len(text) > 4000 or text == self._clip_ignore:
            return
        urls = engine.extract_urls(text)
        if len(urls) != 1 or urls[0] != text:
            return
        url = urls[0]
        if url in self._clip_seen or not engine.is_supported(url):
            return
        self._clip_seen.add(url)
        if mode == "auto":
            jobs = self._manager.add([{"url": url}], {})
            self._emit("clip_added", {"url": url, "job": jobs[0]["id"]})
        else:
            self._emit("clipboard", {"url": url})

    def _stats(self):
        stats = self._manager.stats()
        with self._lock:
            if self._history_stats is None:
                self._history_stats = self._history.stats()
            stats.update(self._history_stats)
        return stats

    def _components_status(self):
        status = self._components.status()
        status["comp_version"] = self._comp_version
        return status

    # ---------- startup ----------

    @_safe
    def bootstrap(self):
        settings = self._settings.get()
        with self._lock:
            event_id = self._event_id
            startup = [event for event in self._events if event["type"] == "restored"]
        return {
            "settings": settings,
            "app": {"name": paths.APP_NAME, "version": paths.APP_VERSION,
                    "ytdlp": YTDLP_VERSION, "platform": sys.platform,
                    "data_dir": paths.DATA_DIR},
            "jobs": self._manager.snapshot(),
            "version": self._manager.version,
            "stats": self._stats(),
            "event_id": event_id,
            "startup": startup,
            "history_version": self._history_version,
            "sponsor_categories": store.SPONSOR_CATEGORIES,
            "browsers": store.BROWSERS,
            "disk": winutil.disk_free(settings["folder"]),
        }

    @_safe
    def poll(self, version=-1, event_id=0):
        with self._lock:
            events = [event for event in self._events if event["id"] > event_id]
        result = {
            "version": self._manager.version,
            "stats": self._stats(),
            "events": events,
            "close_requested": self._close_requested,
            "comp_version": self._comp_version,
            "history_version": self._history_version,
        }
        if version != self._manager.version:
            result["jobs"] = self._manager.snapshot()
        return result

    # ---------- settings ----------

    @_safe
    def save_settings(self, partial):
        before = self._settings.get()
        settings = self._settings.update(partial or {})
        if settings["update_channel"] != before["update_channel"]:
            self._components.latest = None
            threading.Thread(target=self._quiet_update_check, daemon=True).start()
        return {"settings": settings, "disk": winutil.disk_free(settings["folder"])}

    @_safe
    def reset_settings(self):
        return {"settings": self._settings.reset()}

    @_safe
    def preview_name(self, template, playlist=False):
        template = (template or "%(title)s").strip()
        if template.endswith(".%(ext)s"):
            template = template[:-len(".%(ext)s")]
        if playlist:
            template = "%(playlist_title)s/%(playlist_index)s - " + template
        options = {"outtmpl": template + ".%(ext)s", "quiet": True,
                   "restrictfilenames": self._settings.get("restrict_filenames"),
                   "logger": engine._QuietLogger()}
        with yt_dlp.YoutubeDL(options) as ydl:
            name = ydl.prepare_filename(dict(SAMPLE_INFO))
        return {"name": name}

    @_safe
    def disk(self, path=None):
        return winutil.disk_free(path or self._settings.get("folder"))

    # ---------- looking up links ----------

    @_safe
    def inspect(self, text, playlist=False):
        urls, query = engine.normalize_input(text)
        if query is not None:
            if not query.strip():
                raise ValueError("Paste a link, or type something to search.")
            return self._search(query.strip())
        if len(urls) > 1:
            return {"kind": "batch", "urls": urls[:500]}
        url = urls[0]
        settings = self._settings.get()
        options = engine.parse_args(engine.base_args(settings))
        logger = engine._QuietLogger()
        options.update({
            "skip_download": True, "extract_flat": "in_playlist",
            "noplaylist": not playlist, "logger": logger, "noprogress": True,
            "ignoreerrors": False,
        })
        try:
            with yt_dlp.YoutubeDL(options) as ydl:
                info = ydl.extract_info(url, download=False)
        except Exception as error:
            message = engine.clean_error(error)
            return {"error": message, "url": url,
                    "hint": engine.error_hint(
                        message, {"js": components.js_runtime()[0] is not None})}
        if not info:
            return {"error": "Nothing was found at that link.", "url": url}
        if info.get("_type") in ("playlist", "multi_video") or "entries" in info:
            entries = info.get("entries")
            info["entries"] = list(entries) if entries is not None else []
            summary = engine.summarize_playlist(info, url)
        else:
            has_list = "list=" in url and not playlist
            summary = engine.summarize_video(info, url, has_list)
        warnings = " ".join(logger.warnings).lower()
        summary["js_missing"] = "javascript runtime" in warnings or "js runtime" in warnings
        return summary

    def _search(self, query):
        settings = self._settings.get()
        options = engine.parse_args(engine.base_args(settings))
        options.update({"skip_download": True, "extract_flat": True,
                        "logger": engine._QuietLogger(), "noprogress": True,
                        "ignoreerrors": False})
        try:
            with yt_dlp.YoutubeDL(options) as ydl:
                info = ydl.extract_info(f"ytsearch24:{query}", download=False)
        except Exception as error:
            message = engine.clean_error(error)
            return {"error": f"Search didn't work: {message}",
                    "hint": engine.error_hint(message) or
                    "Check your connection, or paste a link instead."}
        results = []
        for entry in (info or {}).get("entries") or []:
            if not entry:
                continue
            url = entry.get("url") or ""
            video_id = entry.get("id")
            if entry.get("ie_key") not in (None, "Youtube") and "/watch" not in url \
                    and "/shorts/" not in url:
                continue
            thumbs = [t for t in entry.get("thumbnails") or [] if t.get("url")]
            thumbs.sort(key=lambda t: t.get("width") or 0)
            thumb = thumbs[-1]["url"] if thumbs else (
                f"https://i.ytimg.com/vi/{video_id}/mqdefault.jpg" if video_id else None)
            results.append({
                "id": video_id,
                "url": f"https://www.youtube.com/watch?v={video_id}" if video_id else url,
                "title": entry.get("title") or video_id,
                "uploader": entry.get("channel") or entry.get("uploader"),
                "duration": entry.get("duration"),
                "view_count": entry.get("view_count"),
                "thumbnail": thumb,
                "live": entry.get("live_status") == "is_live",
            })
        return {"kind": "search", "query": query, "results": results}

    # ---------- queue ----------

    @_safe
    def add(self, entries, request=None):
        if isinstance(entries, str):
            entries = [{"url": entries}]
        jobs = self._manager.add(entries, request or {})
        return {"jobs": jobs}

    @_safe
    def job(self, job_id, action):
        if action in ("cancel", "pause", "resume", "retry", "remove", "top"):
            return {"job": self._manager.action(job_id, action)}
        job = self._manager.get(job_id)
        if action == "open":
            path = next((f for f in reversed(job.files) if os.path.exists(f)), None)
            if not path:
                raise ValueError("The file was moved or deleted.")
            winutil.open_path(path)
        elif action == "reveal":
            if job.files:
                winutil.reveal(job.files[-1])
            else:
                folder = job.request["folder"] or self._settings.get("folder")
                winutil.open_path(folder)
        elif action == "copy_link":
            self._copy(job.url)
        elif action == "open_page":
            self.open_url(job.url)
        elif action in ("command", "log"):
            if not job.command:
                try:
                    self._manager.build(job)
                except Exception:
                    pass
            return {"command": job.command, "log": list(job.log), "error": None}
        else:
            raise ValueError(f"Unknown action: {action}")
        return {"ok": True}

    @_safe
    def queue(self, action):
        self._manager.bulk(action)
        return {"ok": True}

    @_safe
    def command_for(self, url, request=None):
        settings = self._settings.get()
        clean = engine.normalize_request(request or {}, settings)
        args, _ = engine.download_args(clean, settings)
        return {"command": engine.command_line(args, url)}

    # ---------- history ----------

    @_safe
    def history_list(self):
        return {"items": self._history.list()[:1500], "version": self._history_version}

    @_safe
    def history(self, entry_id, action):
        if action == "clear":
            self._history.clear()
            self._emit("history", {})
            return {"ok": True}
        entry = self._history.get(entry_id)
        if entry is None:
            raise ValueError("That item is no longer in your history.")
        path = entry.get("path") or ""
        if action == "open":
            if not os.path.exists(path):
                raise ValueError("The file was moved or deleted.")
            winutil.open_path(path)
        elif action == "reveal":
            winutil.reveal(path)
        elif action == "copy_link":
            self._copy(entry.get("url") or "")
        elif action == "open_page":
            self.open_url(entry.get("url") or "")
        elif action == "remove":
            self._history.remove(entry_id)
            self._emit("history", {})
        elif action == "again":
            request = entry.get("request") or {"mode": entry.get("mode") or "video"}
            self._manager.add([{"url": entry["url"], "title": entry.get("title"),
                                "thumbnail": entry.get("thumbnail"),
                                "uploader": entry.get("uploader"),
                                "duration": entry.get("duration")}], request)
        else:
            raise ValueError(f"Unknown action: {action}")
        return {"ok": True}

    # ---------- files & system ----------

    @_safe
    def pick_folder(self, current=None):
        if self._window is None:
            return {"path": None}
        import webview
        dialog = getattr(getattr(webview, "FileDialog", None), "FOLDER", None)
        if dialog is None:
            dialog = webview.FOLDER_DIALOG
        start = current or self._settings.get("folder")
        result = self._window.create_file_dialog(dialog, directory=start if os.path.isdir(start) else "")
        if not result:
            return {"path": None}
        path = result[0] if isinstance(result, (list, tuple)) else result
        return {"path": path}

    @_safe
    def pick_cookies_file(self):
        if self._window is None:
            return {"path": None}
        import webview
        dialog = getattr(getattr(webview, "FileDialog", None), "OPEN", None)
        if dialog is None:
            dialog = webview.OPEN_DIALOG
        result = self._window.create_file_dialog(
            dialog, file_types=("Cookie files (*.txt)", "All files (*.*)"))
        if not result:
            return {"path": None}
        path = result[0] if isinstance(result, (list, tuple)) else result
        return {"path": path}

    @_safe
    def open_folder(self, path=None):
        folder = path or self._settings.get("folder")
        os.makedirs(folder, exist_ok=True)
        winutil.open_path(folder)
        return {"ok": True}

    @_safe
    def open_data_folder(self):
        winutil.open_path(paths.DATA_DIR)
        return {"ok": True}

    @_safe
    def open_url(self, url):
        if not str(url).lower().startswith(("http://", "https://")):
            raise ValueError("Only web links can be opened.")
        webbrowser.open(url)
        return {"ok": True}

    @_safe
    def read_clipboard(self):
        return {"text": winutil.get_clipboard()}

    @_safe
    def write_clipboard(self, text):
        self._copy(text)
        return {"ok": True}

    def _copy(self, text):
        text = str(text or "")
        self._clip_ignore = text.strip()
        winutil.set_clipboard(text)

    @_safe
    def clipboard_dismiss(self, url):
        self._clip_seen.add(url)
        return {"ok": True}

    # ---------- helper programs ----------

    @_safe
    def components_status(self):
        return self._components_status()

    @_safe
    def component(self, name, action):
        channel = self._settings.get("update_channel")
        if action == "cancel":
            self._components.cancel(name)
        elif name == "ytdlp" and action == "check":
            try:
                self._components.check_ytdlp(channel)
            except Exception as error:
                return {"error": f"Couldn't check for updates: {error}",
                        "status": self._components_status()}
        elif name == "ytdlp" and action == "update":
            self._components.update_ytdlp(channel)
        elif name in ("ffmpeg", "deno") and action == "install":
            if not winutil.IS_WINDOWS:
                raise ValueError("Automatic install is only available on Windows.")
            if self._manager.stats()["active"]:
                raise ValueError("Wait for running downloads to finish first.")
            if name == "ffmpeg":
                self._components.install_ffmpeg()
            else:
                self._components.install_deno()
        else:
            raise ValueError("Unknown request.")
        return self._components_status()

    # ---------- window ----------

    @_safe
    def window_theme(self, dark, caption=None, text=None):
        self._theme = (bool(dark), caption or (DARK_BG if dark else LIGHT_BG),
                       text or ("#F4F3FA" if dark else "#17152B"))
        if self._hwnd:
            winutil.style_titlebar(self._hwnd, *self._theme)
        return {"ok": True}

    @_safe
    def quit(self, force=False):
        self._force_close = bool(force)
        self._close_requested = False
        if self._window is not None:
            threading.Thread(target=self._window.destroy, daemon=True).start()
        return {"ok": True}

    @_safe
    def cancel_quit(self):
        self._close_requested = False
        return {"ok": True}

    @_safe
    def restart(self):
        if paths.IS_FROZEN:
            command = [sys.executable] + [a for a in sys.argv[1:] if a != "--restarted"]
        else:
            command = [sys.executable, os.path.abspath(sys.argv[0])] + [
                a for a in sys.argv[1:] if a != "--restarted"]
        command.append("--restarted")
        env = dict(os.environ)
        env["PYINSTALLER_RESET_ENVIRONMENT"] = "1"
        subprocess.Popen(command, env=env, close_fds=True, cwd=paths.app_dir())
        self._force_close = True
        if self._window is not None:
            threading.Thread(target=self._window.destroy, daemon=True).start()
        return {"ok": True}
