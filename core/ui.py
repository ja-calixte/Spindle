"""Builds the single HTML page shown in the window from the ui/ folder."""

import json
import os

from . import paths


def _read(name):
    with open(os.path.join(paths.resource_dir(), "ui", name), "r", encoding="utf-8") as handle:
        return handle.read()


def build_html(boot):
    """Inline the stylesheet and script so the page is fully self-contained."""
    html = _read("index.html")
    css = _read("style.css")
    script = _read("app.js")
    boot_json = json.dumps(boot).replace("</", "<\\/")
    html = html.replace("{{THEME}}", "dark" if boot.get("dark") else "light")
    html = html.replace("{{ACCENT}}", boot.get("accent", "violet"))
    html = html.replace('<link rel="stylesheet" href="style.css">',
                        "<style>\n" + css + "\n</style>")
    html = html.replace('<script src="app.js"></script>',
                        "<script>window.__BOOT__ = " + boot_json + ";</script>\n"
                        "<script>\n" + script + "\n</script>")
    return html
