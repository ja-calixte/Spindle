"""Spindle: a friendly desktop app for yt-dlp.

Run it with `py spindle.py` (add --debug for developer tools), or build the
.exe with build.bat.
"""

import json
import os
import subprocess
import sys

# A windowed .exe has no stdout/stderr, which breaks libraries that print.
if sys.stdout is None:
    sys.stdout = open(os.devnull, "w")
if sys.stderr is None:
    sys.stderr = open(os.devnull, "w")

# Stop console windows (ffmpeg, Deno) from flashing up on Windows.
if sys.platform == "win32":
    _original_popen_init = subprocess.Popen.__init__

    def _quiet_popen_init(self, *args, **kwargs):
        kwargs["creationflags"] = (
            kwargs.get("creationflags", 0) | subprocess.CREATE_NO_WINDOW)
        _original_popen_init(self, *args, **kwargs)

    subprocess.Popen.__init__ = _quiet_popen_init

from core import paths, procs  # noqa: E402  (neither imports yt-dlp)

procs.install()  # lets Cancel/Pause stop ffmpeg right away
paths.migrate_legacy_data()  # the app used to be called Downloader


def _wanted_wheels():
    """Wheels the in-app updater asked for (see core/components.py)."""
    try:
        with open(paths.WHEELS_FILE, "r", encoding="utf-8") as handle:
            names = json.load(handle)
        wheels = [os.path.join(paths.LIB_DIR, os.path.basename(names[key]))
                  for key in ("ejs", "yt_dlp") if names.get(key)]
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        wheels = [paths.LEGACY_WHEEL]
    wheels = [wheel for wheel in wheels if os.path.isfile(wheel)]
    # Tidy up older downloads that are no longer used.
    try:
        for name in os.listdir(paths.LIB_DIR):
            full = os.path.join(paths.LIB_DIR, name)
            if name.endswith((".whl", ".part")) and full not in wheels:
                os.remove(full)
    except OSError:
        pass
    return wheels


def load_ytdlp():
    """Prefer yt-dlp updates downloaded by the app over the bundled copy."""
    added = []
    for wheel in _wanted_wheels():
        sys.path.insert(0, wheel)
        added.append(wheel)
    try:
        import yt_dlp  # noqa: F401
    except Exception:
        # A broken update must never stop the app from starting.
        for wheel in added:
            if wheel in sys.path:
                sys.path.remove(wheel)
        for name in [m for m in sys.modules
                     if m.split(".")[0] in ("yt_dlp", "yt_dlp_ejs")]:
            del sys.modules[name]
        for wheel in added + [paths.WHEELS_FILE]:
            try:
                os.remove(wheel)
            except OSError:
                pass
        import yt_dlp  # noqa: F401


load_ytdlp()


def main():
    if "--version" in sys.argv:
        from yt_dlp.version import __version__
        print(f"{paths.APP_NAME} {paths.APP_VERSION} (yt-dlp {__version__})")
        return

    from core import winutil

    instance = winutil.SingleInstance(f"Local\\{paths.APP_NAME}.ytdlp.app")
    if not instance.acquire(wait=15 if "--restarted" in sys.argv else 0):
        winutil.focus(winutil.find_window_any_process(paths.APP_NAME))
        return

    if not winutil.webview2_available():
        if winutil.message_box(
                f"{paths.APP_NAME} needs the Microsoft Edge WebView2 Runtime, which "
                "doesn't seem to be installed.\n\nOpen the download page now?\n"
                "(Choose No to try starting anyway.)", kind="warning", ask=True):
            import webbrowser
            webbrowser.open("https://developer.microsoft.com/microsoft-edge/webview2/")
            return

    import webview

    from core.api import Api
    from core.ui import build_html

    api = Api()
    dark, background = api._initial_theme()
    settings = api._settings.get()
    html = build_html({"dark": dark, "theme": settings["theme"],
                       "accent": settings["accent"]})
    size = settings["window"]
    window = webview.create_window(
        paths.APP_NAME, html=html, js_api=api,
        width=size["width"], height=size["height"], min_size=(940, 640),
        background_color=background, text_select=True,
        maximized=bool(size.get("maximized")))
    api._attach(window)
    options = {"gui": "edgechromium" if sys.platform == "win32" else None,
               "debug": "--debug" in sys.argv, "private_mode": True}
    icon = os.path.join(paths.resource_dir(), "assets", "icon.ico")
    if not paths.IS_FROZEN and os.path.isfile(icon):
        options["icon"] = icon  # the .exe already carries its own icon
    webview.start(**options)
    api._prepare_exit()
    instance.release()


if __name__ == "__main__":
    try:
        main()
    except Exception:
        from core.api import log_exception
        log_exception("startup")
        try:
            from core import winutil
            winutil.message_box(
                f"{paths.APP_NAME} couldn't start.\n\nDetails were saved to:\n" + paths.LOG_FILE,
                kind="error")
        except Exception:
            pass
        raise
