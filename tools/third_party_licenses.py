"""Write THIRD_PARTY_LICENSES.txt for the built Spindle.exe.

build.bat runs this right after PyInstaller. It looks up every package that
ends up inside the .exe (yt-dlp with its default extras, pywebview, and all of
their dependencies for this machine), and copies each one's license text from
the installed package metadata. Ship the file next to the .exe, for example as
a second asset on a GitHub release.

    py tools\\third_party_licenses.py dist\\THIRD_PARTY_LICENSES.txt
"""

import argparse
import datetime
import os
import re
import sys
from importlib import metadata

try:
    from packaging.markers import default_environment
    from packaging.requirements import Requirement
except ImportError:  # PyInstaller depends on packaging, but pip always has a copy
    from pip._vendor.packaging.markers import default_environment
    from pip._vendor.packaging.requirements import Requirement


ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# What spindle.py imports at runtime. Build tools that only run during the
# build (PyInstaller's own dependencies) are not bundled and not listed.
BUNDLED_ROOTS = ["yt-dlp[default]", "pywebview"]

LICENSE_FILE = re.compile(r"^(licen[cs]e|copying|notice|copyright)", re.IGNORECASE)

# Packages whose wheels carry no license file. Text copied from the project's
# own repository.
FALLBACK_TEXTS = {
    "proxy-tools": """\
The BSD License (BSD)

Copyright (c) 2013 Armin Ronacher
Copyright (c) 2014 Jonathan Tushman

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

  * Redistributions of source code must retain the above copyright
    notice, this list of conditions and the following disclaimer.
  * Redistributions in binary form must reproduce the above copyright
    notice, this list of conditions and the following disclaimer in the
    documentation and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
ARE DISCLAIMED. IN NO EVENT SHALL <COPYRIGHT HOLDER> BE LIABLE FOR ANY
DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND
ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF
THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
""",
}

# pywebview ships these Microsoft DLLs (Microsoft.Web.WebView2.Core.dll,
# Microsoft.Web.WebView2.WinForms.dll, WebView2Loader.dll) without their
# license, which is the LICENSE.txt of the Microsoft.Web.WebView2 NuGet package.
WEBVIEW2_SDK_LICENSE = """\
Copyright (C) Microsoft Corporation. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

   * Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.
   * Redistributions in binary form must reproduce the above
copyright notice, this list of conditions and the following disclaimer
in the documentation and/or other materials provided with the
distribution.
   * The name of Microsoft Corporation, or the names of its contributors
may not be used to endorse or promote products derived from this
software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
"""

RULE = "=" * 78


def canonical(name):
    return re.sub(r"[-_.]+", "-", name).lower()


def app_info(field, fallback):
    """APP_NAME or APP_VERSION from core/paths.py (without importing the app)."""
    try:
        with open(os.path.join(ROOT, "core", "paths.py"), encoding="utf-8") as f:
            match = re.search(field + r'\s*=\s*"([^"]+)"', f.read())
        return match.group(1) if match else fallback
    except OSError:
        return fallback


def marker_environment(assume_windows):
    env = default_environment()
    if assume_windows:  # only for checking the output on another OS
        env.update(sys_platform="win32", platform_system="Windows", os_name="nt")
    return env


def collect(roots, env):
    """Every installed distribution needed by `roots`, dependencies first-come."""
    found = {}
    missing = []
    queue = [Requirement(r) for r in roots]
    seen = set()
    while queue:
        req = queue.pop(0)
        key = (canonical(req.name), tuple(sorted(req.extras)))
        if key in seen:
            continue
        seen.add(key)
        try:
            dist = metadata.distribution(req.name)
        except metadata.PackageNotFoundError:
            missing.append(req.name)
            continue
        found.setdefault(canonical(dist.metadata["Name"]), dist)
        for line in dist.requires or []:
            try:
                dep = Requirement(line)
            except Exception:  # unparsable legacy metadata: nothing to follow
                continue
            if dep.marker is not None:
                extras = list(req.extras) or [""]
                try:
                    wanted = any(dep.marker.evaluate({**env, "extra": extra}) for extra in extras)
                except Exception:
                    wanted = True  # when unsure, list it rather than leave it out
                if not wanted:
                    continue
            queue.append(dep)
    return found, missing


def license_name(dist):
    meta = dist.metadata
    expression = meta.get("License-Expression")
    if expression:
        return expression.strip()
    text = (meta.get("License") or "").strip()
    if text and "\n" not in text and len(text) <= 80:
        return text
    first_line = text.splitlines()[0].strip() if text else ""
    if "licen" in first_line.lower() and len(first_line) <= 60:
        return first_line  # a full license text whose first line is its name
    classifiers = [c.split("::")[-1].strip() for c in meta.get_all("Classifier") or []
                   if c.startswith("License ::") and c.split("::")[-1].strip() != "OSI Approved"]
    if classifiers:
        return ", ".join(classifiers)
    return first_line[:80] or "see license text"


def project_url(dist):
    meta = dist.metadata
    urls = {}
    for entry in meta.get_all("Project-URL") or []:
        label, _, url = entry.partition(",")
        urls[label.strip().lower()] = url.strip()
    for label in ("source", "repository", "code", "source code", "homepage", "home", "documentation"):
        if urls.get(label):
            return urls[label]
    return meta.get("Home-page") or next(iter(urls.values()), "")


def license_texts(dist):
    """(file name, text) pairs from the package's .dist-info folder."""
    files = [f for f in dist.files or [] if ".dist-info/" in str(f).replace("\\", "/")]
    declared = {name.replace("\\", "/") for name in dist.metadata.get_all("License-File") or []}
    picked = []
    for f in files:
        path = str(f).replace("\\", "/")
        inside = path.split(".dist-info/", 1)[1]
        relative = inside[len("licenses/"):] if inside.startswith("licenses/") else inside
        base = relative.rsplit("/", 1)[-1]
        if relative in declared or inside.startswith("licenses/") or LICENSE_FILE.match(base):
            picked.append((relative, f))
    texts = []
    for relative, f in sorted(picked, key=lambda item: item[0].lower()):
        try:
            text = f.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError, ValueError):
            try:
                with open(f.locate(), encoding="utf-8", errors="replace") as handle:
                    text = handle.read()
            except OSError:
                continue
        if text and text.strip():
            texts.append((relative, text.strip("\n") + "\n"))
    if not texts and canonical(dist.metadata["Name"]) in FALLBACK_TEXTS:
        texts.append(("LICENSE (from the project's repository)",
                      FALLBACK_TEXTS[canonical(dist.metadata["Name"])]))
    return texts


def python_license():
    for candidate in (os.path.join(sys.base_prefix, "LICENSE.txt"),
                      os.path.join(sys.base_prefix, "LICENSE"),
                      os.path.join(sys.base_prefix, "lib", f"python{sys.version_info[0]}.{sys.version_info[1]}", "LICENSE.txt")):
        if os.path.isfile(candidate):
            with open(candidate, encoding="utf-8", errors="replace") as f:
                return f.read().strip("\n") + "\n"
    return None


def build(output, assume_windows=False):
    env = marker_environment(assume_windows)
    found, missing = collect(BUNDLED_ROOTS, env)
    order = sorted(found.values(), key=lambda d: canonical(d.metadata["Name"]))
    try:
        pyinstaller = metadata.distribution("pyinstaller")
    except metadata.PackageNotFoundError:
        pyinstaller = None

    entries = []  # (title, version, license, url, [(file, text)], note)
    for dist in order:
        name = dist.metadata["Name"]
        note = ""
        texts = license_texts(dist)
        lic = license_name(dist)
        if lic == "see license text" and texts:
            first_line = texts[0][1].strip().splitlines()[0].strip()
            if "licen" in first_line.lower() and len(first_line) <= 60:
                lic = first_line
        if canonical(name) == "pywebview":
            note = ("Includes the Microsoft Edge WebView2 SDK (Microsoft.Web.WebView2.Core.dll, "
                    "Microsoft.Web.WebView2.WinForms.dll, WebView2Loader.dll). Its license is "
                    "listed under \"Microsoft Edge WebView2 SDK\" below.")
        entries.append((name, dist.version, lic, project_url(dist), texts, note))
    if any(canonical(d.metadata["Name"]) == "pywebview" for d in order):
        entries.append(("Microsoft Edge WebView2 SDK", "(in pywebview)", "BSD-style (Microsoft)",
                        "https://www.nuget.org/packages/Microsoft.Web.WebView2",
                        [("LICENSE.txt", WEBVIEW2_SDK_LICENSE)], ""))
    if pyinstaller is not None:
        entries.append(("PyInstaller bootloader", pyinstaller.version,
                        "GPL-2.0-or-later with the bootloader exception",
                        project_url(pyinstaller) or "https://pyinstaller.org",
                        license_texts(pyinstaller),
                        "The bootloader exception lets PyInstaller-built programs use any license."))
    py_text = python_license()
    py_version = ".".join(map(str, sys.version_info[:3]))
    entries.append(("Python", py_version, "PSF-2.0, and the licenses of the libraries it includes",
                    "https://www.python.org/", [("LICENSE.txt", py_text)] if py_text else [],
                    "" if py_text else "License text: https://docs.python.org/3/license.html"))

    name = app_info("APP_NAME", "Spindle")
    width = max(len(f"{e[0]} {e[1]}") for e in entries) + 2
    out = []
    out.append("THIRD-PARTY SOFTWARE NOTICES AND LICENSES")
    out.append(f"{name} {app_info('APP_VERSION', '?')}, built {datetime.date.today().isoformat()}")
    out.append("")
    out.append(f"{name}.exe is built with PyInstaller and contains the open-source")
    out.append(f"components listed below, each under its own license. {name}'s own")
    out.append("code is released under the MIT License.")
    out.append("")
    out.append("The source code of every component is available from the project page")
    out.append("listed with it, and from PyPI (https://pypi.org/project/<name>/<version>/).")
    out.append("")
    out.append("FFmpeg and Deno are not part of the .exe. When you install them from inside")
    out.append(f"the app, {name} downloads the official builds (FFmpeg from")
    out.append("https://github.com/yt-dlp/FFmpeg-Builds, Deno from https://pypi.org/project/deno/)")
    out.append("and they keep their own licenses.")
    out.append("")
    out.append("Components")
    out.append("----------")
    for title, version, lic, _url, _texts, _note in entries:
        label = f"{title} {version}".strip()
        out.append(f"  {label.ljust(width)}{lic}")
    out.append("")

    shown = {}
    for title, version, lic, url, texts, note in entries:
        out.append(RULE)
        out.append(f"{title} {version}".strip())
        out.append(f"License: {lic}")
        if url:
            out.append(f"Project: {url}")
        if note:
            out.append(note)
        out.append(RULE)
        out.append("")
        if not texts:
            out.append("(No license file is included with this package. See the project page.)")
            out.append("")
        for file_name, text in texts:
            fingerprint = re.sub(r"\s+", " ", text).strip()
            if fingerprint in shown:
                out.append(f"--- {file_name}: same text as {shown[fingerprint]} above.")
                out.append("")
                continue
            shown[fingerprint] = f"{title} ({file_name})"
            out.append(f"--- {file_name}")
            out.append("")
            out.append(text.rstrip("\n"))
            out.append("")
    content = "\n".join(out).rstrip("\n") + "\n"

    folder = os.path.dirname(os.path.abspath(output))
    os.makedirs(folder, exist_ok=True)
    with open(output, "w", encoding="utf-8", newline="\r\n") as f:
        f.write(content)
    return entries, missing


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("output", nargs="?", default=os.path.join(ROOT, "dist", "THIRD_PARTY_LICENSES.txt"))
    parser.add_argument("--assume-windows", action="store_true",
                        help="evaluate dependency markers as on Windows (for testing elsewhere)")
    args = parser.parse_args()
    entries, missing = build(args.output, args.assume_windows)
    print(f"  Wrote {args.output} ({len(entries)} components).")
    if missing:
        print("  Not installed, so not listed: " + ", ".join(sorted(set(missing))))


if __name__ == "__main__":
    main()
