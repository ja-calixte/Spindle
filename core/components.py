"""Helper programs: yt-dlp updates, ffmpeg and the Deno JavaScript runtime.

Every download is checked against the SHA-256 published by its source
(PyPI for yt-dlp and Deno, the yt-dlp FFmpeg-Builds release for ffmpeg).
"""

import hashlib
import json
import os
import platform
import re
import shutil
import subprocess
import threading
import urllib.request
import zipfile

from . import paths

USER_AGENT = f"{paths.APP_NAME}/{paths.APP_VERSION}"
PYPI_JSON = "https://pypi.org/pypi/{name}/json"
PYPI_VERSION_JSON = "https://pypi.org/pypi/{name}/{version}/json"
PYPI_FILES = "https://files.pythonhosted.org/"
FFMPEG_RELEASE = "https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/"


class Cancelled(Exception):
    pass


def version_tuple(text):
    return tuple(int(part) for part in re.findall(r"\d+", str(text)))


def _is_arm64():
    machine = (platform.machine() or "").lower()
    return "arm64" in machine or "aarch64" in machine


def _request(url):
    return urllib.request.Request(url, headers={"User-Agent": USER_AGENT})


def _get_json(url, timeout=12):
    with urllib.request.urlopen(_request(url), timeout=timeout) as response:
        return json.load(response)


def _get_text(url, timeout=12):
    with urllib.request.urlopen(_request(url), timeout=timeout) as response:
        return response.read().decode("utf-8", "replace")


def _download(url, destination, sha256, allowed_prefix, progress=None, cancel=None):
    if not url.startswith(allowed_prefix):
        raise ValueError("Unexpected download location.")
    os.makedirs(os.path.dirname(destination), exist_ok=True)
    temp = destination + ".part"
    digest = hashlib.sha256()
    try:
        with urllib.request.urlopen(_request(url), timeout=30) as response, \
                open(temp, "wb") as output:
            total = int(response.headers.get("Content-Length") or 0)
            done = 0
            while True:
                if cancel and cancel():
                    raise Cancelled()
                chunk = response.read(1 << 16)
                if not chunk:
                    break
                digest.update(chunk)
                output.write(chunk)
                done += len(chunk)
                if progress:
                    progress(done, total)
        if sha256 and digest.hexdigest().lower() != sha256.lower():
            raise ValueError("The download failed its checksum, so it was discarded.")
        os.replace(temp, destination)
    finally:
        if os.path.exists(temp):
            try:
                os.remove(temp)
            except OSError:
                pass


def _first_line(command):
    try:
        result = subprocess.run(
            command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT, timeout=10)
        text = result.stdout.decode("utf-8", "replace").strip()
        return text.splitlines()[0] if text else None
    except Exception:
        return None


# ---------- ffmpeg ----------

def _exe(name):
    return name + ".exe" if os.name == "nt" else name


def ffmpeg_location():
    """Return (folder or None, source). source: app | local | system | None."""
    own = os.path.join(paths.FFMPEG_DIR, _exe("ffmpeg"))
    if os.path.isfile(own):
        return paths.FFMPEG_DIR, "app"
    local = os.path.join(paths.app_dir(), _exe("ffmpeg"))
    if os.path.isfile(local):
        return paths.app_dir(), "local"
    found = shutil.which("ffmpeg")
    if found:
        return os.path.dirname(found), "system"
    return None, None


def ffmpeg_args():
    folder, source = ffmpeg_location()
    if source in ("app", "local"):
        return ["--ffmpeg-location", folder]
    return []


def has_ffmpeg():
    return ffmpeg_location()[0] is not None


# ---------- JavaScript runtime (needed for full YouTube support) ----------

def deno_path():
    own = os.path.join(paths.BIN_DIR, _exe("deno"))
    if os.path.isfile(own):
        return own, "app"
    found = shutil.which("deno")
    if found:
        return found, "system"
    return None, None


def js_runtime():
    """Return (name, path, source) of the runtime yt-dlp will use."""
    path, source = deno_path()
    if path:
        return "deno", path, source
    node = shutil.which("node")
    if node:
        return "node", node, "system"
    return None, None, None


def js_runtime_args():
    name, path, source = js_runtime()
    if name == "deno" and source == "app":
        return ["--js-runtimes", f"deno:{path}"]
    if name == "node":
        return ["--js-runtimes", "node"]
    return []


# ---------- status ----------

class Components:
    """Tracks helper programs and runs installs/updates in the background."""

    def __init__(self, on_change=None):
        self.lock = threading.RLock()
        self.on_change = on_change or (lambda: None)
        self.tasks = {}
        self.latest = None
        self.latest_error = None
        self._versions = {}
        self._cancel = {}

    # ----- versions (cached, because they run a subprocess) -----

    def _version_of(self, key, command, pattern):
        if key in self._versions:
            return self._versions[key]
        line = _first_line(command)
        version = None
        if line:
            match = re.search(pattern, line)
            version = match.group(1) if match else line[:40]
        self._versions[key] = version
        return version

    def forget_versions(self):
        self._versions.clear()

    def status(self):
        import yt_dlp
        from yt_dlp.version import __version__ as ytdlp_version
        try:
            import yt_dlp_ejs
            ejs_version = getattr(yt_dlp_ejs, "version", None)
        except Exception:
            ejs_version = None

        folder, source = ffmpeg_location()
        ffmpeg_version = None
        if folder:
            ffmpeg_version = self._version_of(
                "ffmpeg:" + folder, [os.path.join(folder, _exe("ffmpeg")), "-version"],
                r"ffmpeg version (\S+)")

        runtime, runtime_path, runtime_source = js_runtime()
        runtime_version = None
        if runtime_path:
            runtime_version = self._version_of(
                "js:" + runtime_path, [runtime_path, "--version"],
                r"(?:deno\s+)?v?(\d[\w.\-]*)")

        updated = os.path.abspath(getattr(yt_dlp, "__file__", "")).startswith(
            os.path.abspath(paths.LIB_DIR))
        latest = self.latest
        with self.lock:
            tasks = json.loads(json.dumps(self.tasks))
        return {
            "ytdlp": {
                "version": ytdlp_version,
                "ejs": ejs_version,
                "source": "updated" if updated else "bundled",
                "latest": latest["version"] if latest else None,
                "update_available": bool(
                    latest and version_tuple(latest["version"]) > version_tuple(ytdlp_version)),
                "restart_needed": tasks.get("ytdlp", {}).get("state") == "done",
                "error": self.latest_error,
            },
            "ffmpeg": {
                "installed": bool(folder),
                "source": source,
                "path": folder,
                "version": ffmpeg_version,
            },
            "js": {
                "installed": bool(runtime),
                "name": runtime,
                "source": runtime_source,
                "path": runtime_path,
                "version": runtime_version,
            },
            "tasks": tasks,
            "windows": os.name == "nt",
        }

    # ----- background tasks -----

    def _set_task(self, name, **values):
        with self.lock:
            task = self.tasks.setdefault(name, {})
            task.update(values)
        self.on_change()

    def busy(self, name):
        with self.lock:
            return self.tasks.get(name, {}).get("state") == "running"

    def cancel(self, name):
        self._cancel[name] = True

    def _run(self, name, work):
        if self.busy(name):
            return False
        self._cancel[name] = False
        self._set_task(name, state="running", progress=0, message="Starting…",
                       done=0, total=0)

        def progress(done, total):
            self._set_task(name, progress=(done / total) if total else 0,
                           done=done, total=total, message="Downloading…")

        def cancelled():
            return self._cancel.get(name, False)

        def runner():
            try:
                message = work(progress, cancelled)
                self.forget_versions()
                self._set_task(name, state="done", progress=1, message=message or "Done")
            except Cancelled:
                self._set_task(name, state="idle", progress=0, message="Cancelled")
            except Exception as error:  # report anything to the UI
                self._set_task(name, state="error", progress=0, message=str(error))

        threading.Thread(target=runner, daemon=True, name=f"install-{name}").start()
        return True

    # ----- yt-dlp -----

    def check_ytdlp(self, channel="stable"):
        try:
            self.latest = fetch_latest_ytdlp(channel)
            self.latest_error = None
        except Exception as error:
            self.latest_error = str(error) or "Couldn't reach PyPI."
            raise
        finally:
            self.on_change()
        return self.latest

    def update_ytdlp(self, channel="stable"):
        def work(progress, cancelled):
            latest = self.latest or fetch_latest_ytdlp(channel)
            self._set_task("ytdlp", message=f"Downloading yt-dlp {latest['version']}…")
            os.makedirs(paths.LIB_DIR, exist_ok=True)
            current = {"yt_dlp": f"yt_dlp-{latest['version']}.whl"}
            _download(latest["url"], os.path.join(paths.LIB_DIR, current["yt_dlp"]),
                      latest["sha256"], PYPI_FILES, progress, cancelled)
            if latest.get("ejs"):
                ejs = latest["ejs"]
                current["ejs"] = f"yt_dlp_ejs-{ejs['version']}.whl"
                _download(ejs["url"], os.path.join(paths.LIB_DIR, current["ejs"]),
                          ejs["sha256"], PYPI_FILES, None, cancelled)
            temp = paths.WHEELS_FILE + ".tmp"
            with open(temp, "w", encoding="utf-8") as handle:
                json.dump(current, handle)
            os.replace(temp, paths.WHEELS_FILE)
            return f"Updated to {latest['version']}. Restart to use it."
        return self._run("ytdlp", work)

    # ----- ffmpeg -----

    def install_ffmpeg(self):
        def work(progress, cancelled):
            arch = "winarm64" if _is_arm64() else "win64"
            name = f"ffmpeg-master-latest-{arch}-gpl-shared.zip"
            sums = _get_text(FFMPEG_RELEASE + "checksums.sha256")
            expected = None
            for line in sums.splitlines():
                parts = line.split()
                if len(parts) == 2 and parts[1].lstrip("*") == name:
                    expected = parts[0]
            if not expected:
                raise ValueError("Couldn't find the ffmpeg checksum.")
            archive = os.path.join(paths.DATA_DIR, name)
            _download(FFMPEG_RELEASE + name, archive, expected, FFMPEG_RELEASE,
                      progress, cancelled)
            self._set_task("ffmpeg", message="Unpacking…", progress=1)
            try:
                _install_ffmpeg_zip(archive)
            finally:
                try:
                    os.remove(archive)
                except OSError:
                    pass
            return "ffmpeg is ready."
        return self._run("ffmpeg", work)

    # ----- Deno -----

    def install_deno(self):
        def work(progress, cancelled):
            data = _get_json(PYPI_JSON.format(name="deno"))
            wheel = None
            for item in data.get("urls", []):
                if item["filename"].endswith("win_amd64.whl"):
                    wheel = item
            if wheel is None:
                raise ValueError("No Windows build of Deno was found.")
            archive = os.path.join(paths.DATA_DIR, wheel["filename"])
            _download(wheel["url"], archive, wheel["digests"]["sha256"], PYPI_FILES,
                      progress, cancelled)
            self._set_task("deno", message="Unpacking…", progress=1)
            try:
                _install_deno_wheel(archive)
            finally:
                try:
                    os.remove(archive)
                except OSError:
                    pass
            return f"Deno {data['info']['version']} is ready."
        return self._run("deno", work)


def fetch_latest_ytdlp(channel="stable"):
    """Return the newest yt-dlp wheel (and the matching yt-dlp-ejs wheel)."""
    data = _get_json(PYPI_JSON.format(name="yt-dlp"))
    version = data["info"]["version"]
    if channel == "nightly":
        candidates = [
            name for name, files in data.get("releases", {}).items()
            if any(f.get("packagetype") == "bdist_wheel" and not f.get("yanked")
                   for f in files)]
        if candidates:
            newest = max(candidates, key=version_tuple)
            if version_tuple(newest) > version_tuple(version):
                version = newest
                data = _get_json(PYPI_VERSION_JSON.format(name="yt-dlp", version=version))
    wheel = next((f for f in data["urls"] if f["packagetype"] == "bdist_wheel"), None)
    if wheel is None:
        raise ValueError("No wheel found on PyPI.")
    ejs = None
    for requirement in data["info"].get("requires_dist") or []:
        match = re.match(r"\s*yt-dlp-ejs\s*==\s*([\w.]+)", requirement)
        if match and "default" in requirement:
            ejs_version = match.group(1)
            ejs_data = _get_json(PYPI_VERSION_JSON.format(name="yt-dlp-ejs",
                                                          version=ejs_version))
            ejs_wheel = next((f for f in ejs_data["urls"]
                              if f["packagetype"] == "bdist_wheel"), None)
            if ejs_wheel:
                ejs = {"version": ejs_version, "url": ejs_wheel["url"],
                       "sha256": ejs_wheel["digests"]["sha256"]}
            break
    return {"version": version, "url": wheel["url"],
            "sha256": wheel["digests"]["sha256"], "ejs": ejs}


def _install_ffmpeg_zip(archive):
    staging = paths.FFMPEG_DIR + ".new"
    shutil.rmtree(staging, ignore_errors=True)
    os.makedirs(staging)
    with zipfile.ZipFile(archive) as bundle:
        for member in bundle.infolist():
            parts = member.filename.replace("\\", "/").split("/")
            name = parts[-1].lower()
            if len(parts) < 2 or parts[-2] != "bin" or not name:
                continue
            if name in ("ffmpeg.exe", "ffprobe.exe") or name.endswith(".dll"):
                with bundle.open(member) as source, \
                        open(os.path.join(staging, parts[-1]), "wb") as target:
                    shutil.copyfileobj(source, target, 1 << 20)
    if not os.path.isfile(os.path.join(staging, "ffmpeg.exe")):
        shutil.rmtree(staging, ignore_errors=True)
        raise ValueError("ffmpeg.exe was missing from the download.")
    old = paths.FFMPEG_DIR + ".old"
    shutil.rmtree(old, ignore_errors=True)
    if os.path.isdir(paths.FFMPEG_DIR):
        try:
            os.replace(paths.FFMPEG_DIR, old)
        except OSError:
            shutil.rmtree(staging, ignore_errors=True)
            raise ValueError("ffmpeg is in use. Wait for downloads to finish and try again.")
    os.replace(staging, paths.FFMPEG_DIR)
    shutil.rmtree(old, ignore_errors=True)


def _install_deno_wheel(archive):
    os.makedirs(paths.BIN_DIR, exist_ok=True)
    target = os.path.join(paths.BIN_DIR, "deno.exe")
    temp = target + ".new"
    with zipfile.ZipFile(archive) as bundle:
        member = next((name for name in bundle.namelist()
                       if name.replace("\\", "/").endswith("/scripts/deno.exe")), None)
        if member is None:
            member = next((name for name in bundle.namelist()
                           if name.lower().endswith("deno.exe")), None)
        if member is None:
            raise ValueError("deno.exe was missing from the download.")
        with bundle.open(member) as source, open(temp, "wb") as output:
            shutil.copyfileobj(source, output, 1 << 20)
    try:
        os.replace(temp, target)
    except OSError:
        os.remove(temp)
        raise ValueError("Deno is in use. Wait for downloads to finish and try again.")
