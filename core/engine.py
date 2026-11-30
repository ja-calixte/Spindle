"""The download queue, built on yt-dlp's own command-line option parser.

Every download is described with real yt-dlp command-line flags, which are
turned into API options by yt_dlp.parse_options(). That keeps the behaviour
identical to the yt-dlp command line and lets the app show the exact
command for any download.
"""

import collections
import glob
import os
import re
import subprocess
import threading
import time
import uuid

import yt_dlp
from yt_dlp.postprocessor.common import PostProcessor
from yt_dlp.utils import DownloadCancelled

from . import components, paths, procs, store

URL_PATTERN = re.compile(r"https?://[^\s<>\"'`]+", re.IGNORECASE)
BARE_URL_PATTERN = re.compile(
    r"^(?:www\.|m\.|music\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/\S+$", re.IGNORECASE)

ACTIVE = ("starting", "downloading", "processing")
UNFINISHED = ("queued", "paused") + ACTIVE

PRESETS = {
    "best": {"mode": "video", "quality": "best"},
    "2160": {"mode": "video", "quality": "2160"},
    "1080": {"mode": "video", "quality": "1080"},
    "720": {"mode": "video", "quality": "720"},
    "mp3": {"mode": "audio", "audio_format": "mp3"},
    "audio": {"mode": "audio", "audio_format": "best"},
}
QUALITIES = ["best", "4320", "2160", "1440", "1080", "720", "480", "360", "240", "144"]
STANDARD_RES = [144, 240, 360, 480, 720, 1080, 1440, 2160, 4320]

PP_LABELS = {
    "Merger": "Merging video and audio",
    "FFmpegMerger": "Merging video and audio",
    "FFmpegExtractAudio": "Converting audio",
    "EmbedThumbnail": "Embedding thumbnail",
    "FFmpegThumbnailsConvertor": "Preparing thumbnail",
    "FFmpegMetadata": "Writing metadata",
    "SponsorBlock": "Checking SponsorBlock",
    "ModifyChapters": "Cutting sponsor segments",
    "FFmpegSplitChapters": "Splitting chapters",
    "FFmpegEmbedSubtitle": "Embedding subtitles",
    "FFmpegSubtitlesConvertor": "Converting subtitles",
    "FFmpegVideoRemuxer": "Remuxing",
    "FFmpegVideoConvertor": "Converting video",
    "MoveFiles": "Finishing up",
    "FFmpegFixupM3u8": "Fixing container",
    "FFmpegFixupM4a": "Fixing container",
    "FFmpegFixupStretched": "Fixing aspect ratio",
    "FFmpegFixupTimestamp": "Fixing timestamps",
    "FFmpegFixupDuration": "Fixing duration",
    "FFmpegFixupDuplicateMoov": "Fixing container",
    "FFmpegCopyStream": "Copying streams",
    "FFmpegConcat": "Joining files",
}


class JobStopped(DownloadCancelled):
    msg = "Stopped by the user"


# ---------- helpers ----------

def extract_urls(text):
    urls = []
    for match in URL_PATTERN.findall(text or ""):
        url = match.rstrip(".,;:!?)]}>、。")
        if url not in urls:
            urls.append(url)
    return urls


def normalize_input(text):
    """Return (urls, query). Bare links like youtu.be/x become https:// links."""
    text = (text or "").strip()
    urls = extract_urls(text)
    if urls:
        return urls, None
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    bare = [line for line in lines if BARE_URL_PATTERN.match(line)]
    if bare and len(bare) == len(lines):
        return ["https://" + line for line in bare], None
    return [], text


def clean_error(text):
    text = str(text or "").strip()
    text = re.sub(r"^(?:ERROR:\s*)+", "", text)
    text = re.sub(r"^\[[\w:.\-]+\]\s*(?:[\w\-]+:\s+)?", "", text)
    text = re.split(r";?\s*please report this issue", text, flags=re.IGNORECASE)[0]
    text = text.split("\n")[0].strip()
    return text[:400] or "Something went wrong."


def error_hint(message, components_status=None):
    text = (message or "").lower()
    js_missing = components_status is not None and not components_status.get("js")
    if "sign in to confirm you" in text and "bot" in text:
        return ("YouTube wants proof you're not a bot. Pick your browser under "
                "Settings → Network → Cookies, then try again.")
    if "confirm your age" in text or "age-restricted" in text or "inappropriate for some users" in text:
        return "This video is age-restricted. Use cookies from a browser where you're signed in."
    if "private video" in text or "members-only" in text or "join this channel" in text:
        return "This video needs an account with access. Use cookies from your browser."
    if "requested format is not available" in text or "only images are available" in text:
        if js_missing:
            return "Install the YouTube helper (Deno) in Settings → Components to unlock all formats."
        return "That quality isn't available for this video. Pick another one or use Best."
    if "js runtime" in text or "javascript runtime" in text or "n challenge" in text \
            or "nsig" in text or "signature" in text and "solv" in text:
        return "Install the YouTube helper (Deno) in Settings → Components."
    if "ffmpeg" in text and ("not found" in text or "not installed" in text):
        return "Install ffmpeg in Settings → Components. It's needed to merge HD video and convert audio."
    if "http error 403" in text or "forbidden" in text:
        return "The site refused the download. Update yt-dlp in Settings → Components and try again."
    if "http error 429" in text or "too many requests" in text:
        return "The site is rate-limiting you. Wait a few minutes, or use cookies from your browser."
    if "unsupported url" in text:
        return "This link isn't supported. Make sure it points to a video, song or playlist page."
    if "video unavailable" in text or "has been removed" in text or "not available in your country" in text:
        return "The video is unavailable: removed, private, or blocked where you are."
    if "this live event will begin" in text or "premieres in" in text:
        return "This stream hasn't started yet. Try again when it's live."
    if "cookie" in text and ("could not" in text or "failed" in text or "unable" in text or "decrypt" in text):
        return ("Couldn't read your browser's cookies. Close that browser and retry, "
                "or try Firefox, or export a cookies.txt file.")
    if "no space left" in text or "errno 28" in text:
        return "Your disk is full. Free some space or choose another folder."
    if "permission denied" in text or "errno 13" in text or "access is denied" in text:
        return "Can't write there. Choose another download folder in Settings."
    if "http error 404" in text or "not found" in text and "http error" in text:
        return "Nothing exists at that address (404). Check the link."
    if "getaddrinfo" in text or "timed out" in text or "unable to download webpage" in text \
            or "network is unreachable" in text or "connection" in text and "refused" in text:
        return "Network problem. Check your connection (or proxy) and retry."
    if "is not a valid url" in text:
        return "That doesn't look like a link."
    return None


def fmt_seconds(value):
    value = float(value)
    if value.is_integer():
        return str(int(value))
    return f"{value:.3f}".rstrip("0").rstrip(".")


def clock(seconds):
    seconds = int(round(seconds or 0))
    hours, rest = divmod(seconds, 3600)
    minutes, secs = divmod(rest, 60)
    return f"{hours}:{minutes:02d}:{secs:02d}" if hours else f"{minutes}:{secs:02d}"


def safe_name(text):
    text = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", text or "").strip().rstrip(".")
    return text[:180]


def resolution_label(res, fps=None):
    names = {4320: "8K", 2160: "4K", 1440: "1440p"}
    label = names.get(res, f"{res}p")
    if fps and fps > 30 and res not in (4320, 2160):
        label += str(int(round(fps)))
    return label


def normalize_request(request, settings):
    request = dict(request or {})
    preset = PRESETS.get(request.get("preset") or settings["preset"], PRESETS["1080"])
    mode = request.get("mode") or preset["mode"]
    if mode not in ("video", "audio"):
        mode = "video"
    quality = str(request.get("quality") or preset.get("quality") or "best")
    if quality not in QUALITIES:
        quality = "best"
    container = request.get("container") or settings["container"]
    if container not in ("mp4", "mkv", "webm"):
        container = "mp4"
    audio_format = request.get("audio_format") or preset.get("audio_format") \
        or settings["audio_format"]
    if audio_format not in ("mp3", "m4a", "opus", "flac", "wav", "best"):
        audio_format = "mp3"
    audio_quality = str(request.get("audio_quality") or settings["audio_quality"])
    if audio_quality not in ("128", "192", "256", "320"):
        audio_quality = "320"

    def seconds(value):
        if value in (None, ""):
            return None
        value = float(value)
        return max(0.0, value)

    start, end = seconds(request.get("start")), seconds(request.get("end"))
    if start is not None and end is not None and end <= start:
        raise ValueError("The clip end must be after the start.")
    subtitles = request.get("subtitles")
    if subtitles not in (None, "off", "embed", "file", "both"):
        subtitles = None
    sponsorblock = request.get("sponsorblock")
    if sponsorblock not in (None, "off", "remove", "mark"):
        sponsorblock = None
    items = str(request.get("items") or "").strip()
    if items and not re.fullmatch(r"[\d\s,:\-]+", items):
        raise ValueError("Playlist items look like 1,3,5-8.")
    return {
        "mode": mode,
        "quality": quality,
        "container": container,
        "audio_format": audio_format,
        "audio_quality": audio_quality,
        "start": start,
        "end": end,
        "name": safe_name(request.get("name") or ""),
        "folder": str(request.get("folder") or "").strip(),
        "playlist": bool(request.get("playlist")),
        "items": items.replace(" ", ""),
        "subtitles": subtitles,
        "sub_langs": (request.get("sub_langs") or "").strip() or None,
        "sponsorblock": sponsorblock,
        "format_code": (request.get("format_code") or "").strip(),
        "exact_cuts": bool(request.get("exact_cuts")),
    }


def describe(request):
    parts = []
    if request["mode"] == "audio":
        fmt = request["audio_format"]
        if fmt == "best":
            parts.append("Original audio")
        elif fmt in ("flac", "wav"):
            parts.append(fmt.upper())
        else:
            parts.append(f"{fmt.upper()} · {request['audio_quality']} kbps")
    else:
        quality = request["quality"]
        parts.append("Best" if quality == "best" else resolution_label(int(quality)))
        parts.append(request["container"].upper())
    if request.get("start") is not None or request.get("end") is not None:
        start = clock(request.get("start") or 0)
        end = clock(request["end"]) if request.get("end") is not None else "end"
        parts.append(f"{start}–{end}")
    return " · ".join(parts)


# ---------- building yt-dlp options ----------

def base_args(settings):
    args = ["--ignore-config", "--color", "no_color"]
    args += components.ffmpeg_args()
    args += components.js_runtime_args()
    if settings["cookies_file"]:
        args += ["--cookies", settings["cookies_file"]]
    elif settings["cookies_browser"] != "none":
        args += ["--cookies-from-browser", settings["cookies_browser"]]
    if settings["proxy"]:
        args += ["--proxy", settings["proxy"]]
    return args


def download_args(request, settings):
    """Return (args, extra) where extra holds API-only tweaks."""
    extra = {}
    args = base_args(settings)
    retries = str(settings["retries"])
    args += ["--retries", retries, "--fragment-retries", retries,
             "--concurrent-fragments", str(settings["fragments"]), "--no-mtime"]
    if settings["rate_limit"]:
        args += ["--limit-rate", f"{settings['rate_limit']:g}M"]

    folder = request["folder"] or settings["folder"]
    args += ["--paths", folder]
    template = request["name"] or settings["template"] or "%(title)s"
    if template.endswith(".%(ext)s"):
        template = template[:-len(".%(ext)s")]
    if request["playlist"]:
        prefix = "%(playlist_index)s - "
        if settings["playlist_folder"]:
            prefix = "%(playlist_title,playlist|Playlist)s/" + prefix
        template = prefix + template
        args.append("--yes-playlist")
        if request["items"]:
            args += ["--playlist-items", request["items"]]
    else:
        args.append("--no-playlist")
    args += ["--output", template + ".%(ext)s"]
    if settings["restrict_filenames"]:
        args.append("--restrict-filenames")
    if settings["use_archive"]:
        args += ["--download-archive", paths.ARCHIVE_FILE]

    audio = request["mode"] == "audio"
    container = request["container"]
    audio_format = request["audio_format"]
    if audio:
        args += ["--extract-audio", "--audio-format", audio_format]
        if audio_format in ("mp3", "m4a", "opus"):
            args += ["--audio-quality", f"{request['audio_quality']}K"]
        if request["format_code"]:
            args += ["--format", request["format_code"]]
        elif audio_format == "m4a":
            args += ["--format", "ba[acodec^=mp4a]/ba/b"]
        elif audio_format == "opus":
            args += ["--format", "ba[acodec=opus]/ba/b"]
        else:
            args += ["--format", "ba/b"]
    else:
        quality = request["quality"]
        sort = ["res" if quality == "best" else f"res:{quality}"]
        if container == "webm":
            sort += ["vcodec:vp9", "acodec:opus"]
        elif settings["prefer_h264"]:
            sort += ["vcodec:h264", "acodec:aac"]
        args += ["--format", request["format_code"] or "bv*+ba/b",
                 "--format-sort", ",".join(sort),
                 "--merge-output-format", container]
        if container in ("mp4", "mkv"):
            args += ["--remux-video", container]

    clipped = request["start"] is not None or request["end"] is not None
    if clipped:
        start = fmt_seconds(request["start"] or 0)
        end = fmt_seconds(request["end"]) if request["end"] is not None else "inf"
        args += ["--download-sections", f"*{start}-{end}"]
        # Exact cuts re-encode the whole clip, which is slow, so they're opt-in.
        # A clip that starts at 0:00 never needs them.
        if request.get("exact_cuts") and (request["start"] or 0) > 0:
            args.append("--force-keyframes-at-cuts")
            if not audio and container in ("mp4", "mkv"):
                args += ["--downloader-args", "ffmpeg_o:-preset veryfast -crf 18"]

    if settings["embed_metadata"]:
        args.append("--embed-metadata")
    can_embed_thumb = not (not audio and container == "webm") and not (
        audio and audio_format == "wav")
    if settings["embed_thumbnail"] and can_embed_thumb:
        args.append("--embed-thumbnail")
    if settings["write_thumbnail"]:
        args += ["--write-thumbnail", "--convert-thumbnails", "jpg"]
    if settings["split_chapters"] and not clipped:
        args += ["--split-chapters", "--output",
                 "chapter:%(title)s/%(section_number)02d - %(section_title)s.%(ext)s"]

    sponsorblock = request["sponsorblock"] or settings["sponsorblock"]
    categories = ",".join(settings["sponsor_categories"]) or "sponsor"
    if sponsorblock == "remove" and not clipped:
        args += ["--sponsorblock-remove", categories]
    elif sponsorblock == "mark":
        args += ["--sponsorblock-mark", categories]

    subtitles = request["subtitles"] or settings["subtitles"]
    if audio and subtitles != "off":
        subtitles = "file" if subtitles in ("file", "both") else "off"
    if subtitles != "off":
        args += ["--sub-langs", request["sub_langs"] or settings["sub_langs"] or "en"]
        if settings["auto_subs"]:
            args.append("--write-auto-subs")
        if subtitles in ("file", "both"):
            args.append("--write-subs")
        args += ["--convert-subs", "vtt" if (not audio and container == "webm") else "srt"]
        if subtitles in ("embed", "both"):
            args.append("--embed-subs")
        if subtitles == "embed":
            # Include creator-made subtitles too, and delete the files after embedding.
            extra["writesubtitles"] = True
    return args, extra


def parse_args(args):
    try:
        return yt_dlp.parse_options(args).ydl_opts
    except SystemExit as error:
        raise ValueError(f"Invalid option: {error}")
    except Exception as error:
        message = str(error).strip().splitlines()[-1] if str(error).strip() else str(error)
        raise ValueError(message.split("error:")[-1].strip() or "Invalid option.")


def command_line(args, url):
    shown = []
    skip = 0
    for index, arg in enumerate(args):
        if skip:
            skip -= 1
            continue
        if arg == "--ignore-config":
            continue
        if arg == "--color":
            skip = 1
            continue
        shown.append(arg)
    return "yt-dlp " + subprocess.list2cmdline(shown + [url])


# ---------- info / search ----------

def _size(fmt):
    return fmt.get("filesize") or fmt.get("filesize_approx") or 0


def _snap(res):
    for standard in STANDARD_RES:
        if res <= standard * 1.06:
            return standard
    return res


def _best_thumbnail(info):
    if info.get("thumbnail"):
        return info["thumbnail"]
    thumbs = [t for t in info.get("thumbnails") or [] if t.get("url")]
    if not thumbs:
        return None
    thumbs.sort(key=lambda t: (t.get("width") or 0, t.get("preference") or 0))
    return thumbs[-1]["url"]


def qualities_from_formats(formats):
    audio_sizes = [_size(f) for f in formats
                   if f.get("vcodec") == "none" and f.get("acodec") not in (None, "none")]
    best_audio = max(audio_sizes, default=0)
    buckets = {}
    for fmt in formats:
        if fmt.get("vcodec") == "none":
            continue
        width, height = fmt.get("width"), fmt.get("height")
        if not width and not height:
            continue
        res = min(width, height) if width and height else (height or width)
        if not res or res < 100:
            continue
        res = _snap(res)
        entry = buckets.setdefault(res, {"res": res, "fps": 0, "hdr": False, "size": 0})
        entry["fps"] = max(entry["fps"], fmt.get("fps") or 0)
        if (fmt.get("dynamic_range") or "SDR") not in ("SDR", None):
            entry["hdr"] = True
        size = _size(fmt)
        if size:
            if fmt.get("acodec") in (None, "none"):
                size += best_audio
            entry["size"] = max(entry["size"], size)
    result = []
    for res in sorted(buckets, reverse=True):
        entry = buckets[res]
        result.append({
            "value": str(res),
            "label": resolution_label(res, entry["fps"]),
            "res": res,
            "fps": entry["fps"] or None,
            "hdr": entry["hdr"],
            "size": entry["size"] or None,
        })
    return result, best_audio or None


def summarize_video(info, url, playlist_available=False):
    formats = info.get("formats") or []
    qualities, audio_size = qualities_from_formats(formats)
    # Unknown codecs (None) count as video; only "none" means audio-only.
    has_video = bool(qualities) or not formats or any(
        f.get("vcodec") != "none" for f in formats)
    manual = sorted(k for k in (info.get("subtitles") or {}) if k != "live_chat")
    automatic = info.get("automatic_captions") or {}
    auto_main = sorted({k[:-5] for k in automatic if k.endswith("-orig")})
    if not auto_main and len(automatic) <= 12:
        auto_main = sorted(automatic)
    upload_date = info.get("upload_date") or ""
    if len(upload_date) == 8:
        upload_date = f"{upload_date[:4]}-{upload_date[4:6]}-{upload_date[6:]}"
    site = _site_name(info, url)
    return {
        "kind": "video",
        "url": info.get("webpage_url") or url,
        "id": info.get("id"),
        "title": info.get("title") or info.get("id") or url,
        "uploader": info.get("uploader") or info.get("channel") or info.get("creator"),
        "thumbnail": _best_thumbnail(info),
        "duration": info.get("duration"),
        "view_count": info.get("view_count"),
        "like_count": info.get("like_count"),
        "upload_date": upload_date or None,
        "site": site,
        "is_youtube": (info.get("extractor_key") or "").lower().startswith("youtube"),
        "live": info.get("live_status") in ("is_live", "is_upcoming"),
        "qualities": qualities,
        "has_video": has_video,
        "audio_size": audio_size,
        "subtitles": manual,
        "auto_subtitles": auto_main,
        "auto_count": len(automatic),
        "chapters": len(info.get("chapters") or []),
        "playlist_available": playlist_available,
    }


def summarize_playlist(info, url):
    entries = []
    for index, entry in enumerate(info.get("entries") or [], start=1):
        if not entry:
            continue
        video_id = entry.get("id")
        thumb = _best_thumbnail(entry)
        entry_url = entry.get("webpage_url") or entry.get("url") or ""
        if not thumb and video_id and "youtube" in (entry.get("ie_key") or "").lower():
            thumb = f"https://i.ytimg.com/vi/{video_id}/mqdefault.jpg"
        entries.append({
            "index": entry.get("playlist_index") or index,
            "id": video_id,
            "title": entry.get("title") or video_id or entry_url,
            "url": entry_url,
            "duration": entry.get("duration"),
            "uploader": entry.get("uploader") or entry.get("channel"),
            "thumbnail": thumb,
        })
        if len(entries) >= 5000:
            break
    thumb = _best_thumbnail(info) or next(
        (e["thumbnail"] for e in entries if e["thumbnail"]), None)
    site = _site_name(info, url)
    return {
        "kind": "playlist",
        "url": info.get("webpage_url") or url,
        "title": info.get("title") or "Playlist",
        "uploader": info.get("uploader") or info.get("channel"),
        "thumbnail": thumb,
        "count": len(entries),
        "entries": entries,
        "site": site,
        "is_youtube": "youtube" in (info.get("extractor_key") or "").lower(),
    }


SITE_NAMES = {
    "youtube": "YouTube", "youtubetab": "YouTube", "youtubeshorts": "YouTube",
    "tiktok": "TikTok", "instagram": "Instagram", "twitter": "X", "twitch": "Twitch",
    "soundcloud": "SoundCloud", "vimeo": "Vimeo", "reddit": "Reddit",
    "facebook": "Facebook", "dailymotion": "Dailymotion", "bilibili": "Bilibili",
    "bandcamp": "Bandcamp", "kick": "Kick", "rumble": "Rumble", "bluesky": "Bluesky",
}


def _site_name(info, url):
    key = (info.get("extractor_key") or "").lower()
    for prefix, name in SITE_NAMES.items():
        if key.startswith(prefix):
            return name
    if key and key not in ("generic", "html5mediaembed"):
        return info.get("extractor_key")
    domain = info.get("webpage_url_domain") or ""
    if not domain:
        match = re.match(r"https?://([^/:]+)", url or "")
        domain = match.group(1) if match else ""
    return domain[4:] if domain.startswith("www.") else domain


class _QuietLogger:
    def __init__(self):
        self.warnings = []
        self.errors = []

    def debug(self, message):
        pass

    def info(self, message):
        pass

    def warning(self, message):
        self.warnings.append(message)

    def error(self, message):
        self.errors.append(message)


_extractors = None
_extractors_lock = threading.Lock()


def is_supported(url):
    """True if a dedicated yt-dlp extractor (not the generic one) handles url."""
    global _extractors
    with _extractors_lock:
        if _extractors is None:
            from yt_dlp.extractor import gen_extractor_classes
            _extractors = [ie for ie in gen_extractor_classes() if ie.ie_key() != "Generic"]
    for extractor in _extractors:
        try:
            if extractor.suitable(url):
                return True
        except Exception:
            continue
    return False


# ---------- jobs ----------

class Job:
    def __init__(self, url, request, meta):
        self.id = uuid.uuid4().hex[:12]
        self.url = url
        self.request = request
        self.title = meta.get("title") or url
        self.uploader = meta.get("uploader")
        self.thumbnail = meta.get("thumbnail")
        self.duration = meta.get("duration")
        self.status = "queued"
        self.stage = "Waiting"
        self.progress = 0.0
        self.speed = None
        self.timed_bytes = 0
        self.timed_seconds = 0.0
        self.stream_started = None
        self.eta = None
        self.downloaded = 0
        self.total = None
        self.item_index = None
        self.item_count = meta.get("count") if request["playlist"] else None
        self.items_done = 0
        self.items_skipped = 0
        self.current_title = None
        self.files = []
        self.size = 0
        self.error = None
        self.hint = None
        self.note = None
        self.log = collections.deque(maxlen=400)
        self.added_at = meta.get("added_at") or time.time()
        self.started_at = None
        self.finished_at = None
        self.label = describe(request)
        self.command = None
        # internal
        self.stop = None
        self.remove_after = False
        self.thread_id = None
        self.clip = False
        self.clip_expected = None
        self.clip_token = None
        self.dest = None
        self.temp_files = set()
        self.item_expected = 0
        self.item_done_bytes = 0
        self.last_info = {}

    @property
    def playlist(self):
        return self.request["playlist"]

    def to_dict(self):
        return {
            "id": self.id, "url": self.url, "title": self.title,
            "uploader": self.uploader, "thumbnail": self.thumbnail,
            "duration": self.duration, "status": self.status, "stage": self.stage,
            "progress": round(self.progress, 2), "speed": self.speed, "eta": self.eta,
            "downloaded": self.downloaded, "total": self.total,
            "item_index": self.item_index, "item_count": self.item_count,
            "items_done": self.items_done, "items_skipped": self.items_skipped,
            "current_title": self.current_title, "files": list(self.files),
            "size": self.size or None,
            "file": self.files[-1] if self.files else None,
            "error": self.error, "hint": self.hint, "note": self.note,
            "added_at": self.added_at, "started_at": self.started_at,
            "finished_at": self.finished_at, "label": self.label,
            "mode": self.request["mode"], "playlist": self.playlist,
            "clip": self.clip,
            "folder": self.request["folder"] or None,
        }

    def to_saved(self):
        return {
            "url": self.url, "request": self.request, "title": self.title,
            "uploader": self.uploader, "thumbnail": self.thumbnail,
            "duration": self.duration, "count": self.item_count,
            "added_at": self.added_at,
        }


class _JobLogger:
    def __init__(self, manager, job):
        self.manager = manager
        self.job = job

    def _add(self, level, message):
        message = str(message)
        self.job.log.append(f"{level}{message}")
        if "has already been recorded in the archive" in message:
            self.job.items_skipped += 1
            self.job.note = "Already downloaded before (skipped)"
            self.manager._touch()

    def debug(self, message):
        message = str(message)
        if message.startswith("[debug] "):
            return
        if message.startswith("[download] Destination: "):
            self.job.dest = message[len("[download] Destination: "):].strip()
            self.job.temp_files.add(self.job.dest + ".part")
        self._add("", message)

    def info(self, message):
        self._add("", message)

    def warning(self, message):
        self._add("WARNING: ", message)
        lowered = str(message).lower()
        if "javascript runtime" in lowered or "js runtime" in lowered:
            self.job.hint = ("Install the YouTube helper (Deno) in Settings → "
                             "Components for every format.")

    def error(self, message):
        self._add("", message)
        self.job.error = clean_error(message)


class _CapturePP(PostProcessor):
    """Runs right before each video downloads and after it's fully done."""

    def __init__(self, ydl, callback):
        super().__init__(ydl)
        self._callback = callback

    def run(self, info):
        self._callback(info)
        return [], info


class Manager:
    def __init__(self, settings, history, comps, notify):
        self.settings = settings
        self.history = history
        self.components = comps
        self.notify = notify
        self.lock = threading.RLock()
        self.jobs = collections.OrderedDict()
        self.version = 0
        self.session_done = 0
        self._save_timer = None
        self.restored = self._restore()

    # ----- bookkeeping -----

    def _touch(self, persist=False):
        self.version += 1
        if persist:
            self._schedule_save()

    def _schedule_save(self):
        with self.lock:
            if self._save_timer is not None:
                return
            self._save_timer = threading.Timer(1.0, self.save_queue)
            self._save_timer.daemon = True
            self._save_timer.start()

    def save_queue(self):
        with self.lock:
            self._save_timer = None
            items = [job.to_saved() for job in self.jobs.values()
                     if job.status in UNFINISHED and not job.remove_after]
        store.save_queue(items)

    def _restore(self):
        if not self.settings.get("restore_queue"):
            return 0
        count = 0
        for saved in store.load_queue():
            try:
                request = saved["request"]
                job = Job(saved["url"], request, saved)
                job.status = "paused"
                job.stage = "Paused"
                self.jobs[job.id] = job
                count += 1
            except (KeyError, TypeError, ValueError):
                continue
        return count

    def snapshot(self):
        with self.lock:
            return [job.to_dict() for job in self.jobs.values()]

    def stats(self):
        with self.lock:
            jobs = list(self.jobs.values())
        active = [job for job in jobs if job.status in ACTIVE]
        return {
            "active": len(active),
            "queued": sum(1 for job in jobs if job.status == "queued"),
            "paused": sum(1 for job in jobs if job.status == "paused"),
            "failed": sum(1 for job in jobs if job.status == "error"),
            "done": sum(1 for job in jobs if job.status == "done"),
            "speed": sum(job.speed or 0 for job in active),
            "progress": (sum(job.progress for job in active) / len(active)) if active else None,
            "session_done": self.session_done,
        }

    # ----- adding & scheduling -----

    def add(self, entries, request):
        settings = self.settings.get()
        clean = normalize_request(request, settings)
        added = []
        with self.lock:
            for entry in entries or []:
                url = (entry.get("url") or "").strip()
                if not URL_PATTERN.match(url):
                    continue
                job = Job(url, dict(clean), entry)
                self.jobs[job.id] = job
                added.append(job)
            self._touch(persist=True)
        if not added:
            raise ValueError("No valid links to download.")
        self.pump()
        return [job.to_dict() for job in added]

    def pump(self):
        with self.lock:
            limit = self.settings.get("max_concurrent")
            running = sum(1 for job in self.jobs.values() if job.status in ACTIVE)
            for job in list(self.jobs.values()):
                if running >= limit:
                    break
                if job.status != "queued":
                    continue
                job.status = "starting"
                job.stage = "Fetching info…"
                job.stop = None
                job.timed_bytes, job.timed_seconds, job.stream_started = 0, 0.0, None
                job.error = job.hint = None
                job.started_at = time.time()
                job.finished_at = None
                threading.Thread(target=self._run, args=(job,), daemon=True,
                                 name=f"job-{job.id}").start()
                running += 1
            self._touch(persist=True)

    # ----- running a job -----

    def build(self, job):
        settings = self.settings.get()
        args, extra = download_args(job.request, settings)
        opts = parse_args(args)
        opts.update(extra)
        job.command = command_line(args, job.url)
        return opts

    def _run(self, job):
        job.thread_id = threading.get_ident()
        try:
            self._run_inner(job)
        finally:
            job.clip_token = None
            procs.forget(job.thread_id)
            job.thread_id = None

    def _run_inner(self, job):
        outcome, error = "done", None
        try:
            opts = self.build(job)
            opts.update({
                "logger": _JobLogger(self, job),
                "progress_hooks": [lambda d: self._on_progress(job, d)],
                "postprocessor_hooks": [lambda d: self._on_postprocess(job, d)],
                "noprogress": True,
                "ignoreerrors": True if job.playlist else False,
            })
            folder = job.request["folder"] or self.settings.get("folder")
            os.makedirs(folder, exist_ok=True)
            with yt_dlp.YoutubeDL(opts) as ydl:
                ydl.add_post_processor(
                    _CapturePP(ydl, lambda info: self._on_item_start(job, info)),
                    when="before_dl")
                ydl.add_post_processor(
                    _CapturePP(ydl, lambda info: self._on_item_done(job, info)),
                    when="after_move")
                retcode = ydl.download([job.url])
            if job.stop:
                outcome = "paused" if job.stop == "pause" else "cancelled"
            elif job.playlist:
                failed = max(0, (job.item_count or 0) - job.items_done - job.items_skipped)
                if job.items_done == 0 and job.items_skipped == 0:
                    outcome, error = "error", job.error or "Nothing could be downloaded."
                elif failed:
                    job.note = f"{failed} of {job.item_count} couldn't be downloaded"
            elif retcode and not job.files and not job.items_skipped:
                outcome, error = "error", job.error or "The download failed."
        except DownloadCancelled:
            outcome = "paused" if job.stop == "pause" else "cancelled"
        except Exception as exc:  # DownloadError and friends
            if job.stop:
                outcome = "paused" if job.stop == "pause" else "cancelled"
            else:
                outcome, error = "error", clean_error(exc)
        self._finish(job, outcome, error)

    def _finish(self, job, outcome, error=None):
        with self.lock:
            job.speed = job.eta = None
            job.finished_at = time.time()
            if outcome == "done":
                job.status = "done"
                job.progress = 100.0
                job.stage = "Done"
                job.error = None
                self.session_done += 1
            elif outcome == "paused":
                job.status = "paused"
                job.stage = "Paused"
            elif outcome == "cancelled":
                job.status = "cancelled"
                job.stage = "Cancelled"
                job.progress = 0.0
            else:
                job.status = "error"
                job.stage = "Failed"
                job.error = error or job.error or "The download failed."
                comps = {"js": components.js_runtime()[0] is not None}
                job.hint = error_hint(job.error, comps) or job.hint
            job.stop = None
            remove = job.remove_after
            self._touch(persist=True)
        if outcome == "cancelled" or (remove and outcome != "done"):
            self._cleanup(job)
        if remove:
            with self.lock:
                self.jobs.pop(job.id, None)
                self._touch(persist=True)
        elif outcome == "done":
            self.notify("job_done", {"job": job.id, "title": job.title,
                                     "file": job.files[-1] if job.files else None,
                                     "note": job.note})
        elif outcome == "error":
            self.notify("job_error", {"job": job.id, "title": job.title,
                                      "error": job.error, "hint": job.hint})
        self.pump()

    def _on_item_start(self, job, info):
        with self.lock:
            formats = info.get("requested_formats") or [info]
            job.item_expected = sum(_size(f) for f in formats)
            job.item_done_bytes = 0
            start, end = info.get("section_start"), info.get("section_end")
            job.clip = start is not None or end is not None
            if job.clip:
                # yt-dlp hands clips to ffmpeg, which reports no progress, so
                # estimate it from the size of the file being written.
                length = (end or job.duration or 0) - (start or 0)
                bitrate = sum((f.get("tbr") or 0) for f in formats)  # kbit/s
                expected = None
                if bitrate and length > 0:
                    expected = bitrate * 125 * length
                elif job.item_expected and job.duration and length > 0:
                    expected = job.item_expected * length / job.duration
                job.clip_expected = expected
                job.dest = None
                job.clip_token = token = object()
                threading.Thread(target=self._watch_clip, args=(job, token),
                                 daemon=True).start()
            job.last_info = {
                "id": info.get("id"),
                "title": info.get("title"),
                "url": info.get("webpage_url") or info.get("original_url") or job.url,
                "uploader": info.get("uploader") or info.get("channel"),
                "thumbnail": info.get("thumbnail"),
                "duration": info.get("duration"),
            }
            self._apply_meta(job, info)
            if job.status == "starting":
                job.status = "downloading"
            job.stage = "Downloading"
            self._touch()

    def _on_item_done(self, job, info):
        path = info.get("filepath") or info.get("_filename")
        with self.lock:
            if path and path not in job.files:
                job.files.append(path)
            job.items_done += 1
            if job.playlist and job.item_count:
                job.progress = min(100.0, (job.items_done + job.items_skipped)
                                   / job.item_count * 100)
            meta = dict(job.last_info)
            average = (job.timed_bytes / job.timed_seconds
                       if job.timed_bytes and job.timed_seconds >= 0.5 else None)
            self._touch()
        size = None
        try:
            size = os.path.getsize(path) if path else None
        except OSError:
            pass
        with self.lock:
            job.size += size or 0
        self.history.add({
            "id": uuid.uuid4().hex[:12],
            "url": meta.get("url") or job.url,
            "title": info.get("title") or meta.get("title") or job.title,
            "uploader": meta.get("uploader"),
            "thumbnail": meta.get("thumbnail") or job.thumbnail,
            "duration": info.get("duration") or meta.get("duration"),
            "path": path,
            "size": size,
            "mode": job.request["mode"],
            "label": job.label,
            "speed": round(average) if average else None,
            "request": {key: value for key, value in job.request.items()
                        if key not in ("start", "end", "items", "playlist", "name")},
            "finished_at": time.time(),
        })
        self.notify("history", {})

    def _apply_meta(self, job, info):
        if job.playlist:
            count = info.get("n_entries")
            position = info.get("playlist_autonumber")
            if count:
                job.item_count = count
            if position:
                job.item_index = position
            if info.get("title"):
                job.current_title = info["title"]
            playlist_title = info.get("playlist_title") or info.get("playlist")
            if playlist_title and (job.title == job.url or not job.title):
                job.title = playlist_title
            if not job.thumbnail and info.get("thumbnail"):
                job.thumbnail = info["thumbnail"]
        else:
            if info.get("title"):
                job.title = info["title"]
            if info.get("thumbnail") and not job.thumbnail:
                job.thumbnail = info["thumbnail"]
            if not job.uploader:
                job.uploader = info.get("uploader") or info.get("channel")
            if not job.duration and info.get("duration"):
                job.duration = info.get("duration")

    def _on_progress(self, job, data):
        if job.stop:
            raise JobStopped()
        status = data.get("status")
        with self.lock:
            info = data.get("info_dict") or {}
            if info:
                self._apply_meta(job, info)
            for key in ("tmpfilename", "filename"):
                if data.get(key):
                    job.temp_files.add(data[key])
            if status == "downloading":
                job.status = "downloading"
                job.stage = "Downloading"
                done = data.get("downloaded_bytes") or 0
                total = data.get("total_bytes") or data.get("total_bytes_estimate")
                fraction = None
                if job.item_expected and total:
                    denominator = max(job.item_expected, job.item_done_bytes + total)
                    fraction = (job.item_done_bytes + done) / denominator
                    job.total = int(denominator)
                elif total:
                    fraction = done / total
                    job.total = int(job.item_done_bytes + total)
                elif data.get("fragment_count"):
                    fraction = (data.get("fragment_index") or 0) / data["fragment_count"]
                job.downloaded = int(job.item_done_bytes + done)
                job.speed = data.get("speed")
                job.eta = data.get("eta")
                if job.stream_started is None:
                    job.stream_started = time.time()
                if fraction is not None:
                    fraction = max(0.0, min(1.0, fraction))
                    if job.playlist and job.item_count:
                        position = (job.item_index or (job.items_done + 1)) - 1
                        job.progress = min(100.0, (position + fraction) / job.item_count * 100)
                    else:
                        job.progress = fraction * 100
            elif status == "finished":
                job.clip_token = None
                finished_bytes = data.get("total_bytes") or data.get("downloaded_bytes") or 0
                job.item_done_bytes += finished_bytes
                if job.stream_started is not None:
                    # Average speed = bytes / time actually spent downloading.
                    job.timed_bytes += finished_bytes
                    job.timed_seconds += max(0.001, time.time() - job.stream_started)
                    job.stream_started = None
                job.speed = job.eta = None
                job.stage = "Processing…"
            self._touch()

    def _watch_clip(self, job, token):
        last_time, last_size = time.time(), 0
        while True:
            time.sleep(0.5)
            if job.clip_token is not token or job.stop or job.status not in ACTIVE:
                return
            size = None
            if job.dest:
                for candidate in (job.dest + ".part", job.dest):
                    try:
                        size = os.path.getsize(candidate)
                        break
                    except OSError:
                        continue
            with self.lock:
                if job.clip_token is not token:
                    return
                job.status = "downloading"
                job.stage = "Cutting the clip"
                if size is not None:
                    now = time.time()
                    if now - last_time >= 1.0:
                        job.speed = max(0.0, (size - last_size) / (now - last_time)) or None
                        last_time, last_size = now, size
                        if job.stream_started is None:
                            job.stream_started = now
                    job.downloaded = size
                    expected = job.clip_expected
                    if expected:
                        job.total = int(max(expected, size))
                        fraction = min(0.99, size / expected)
                        if job.playlist and job.item_count:
                            position = (job.item_index or (job.items_done + 1)) - 1
                            job.progress = min(100.0, (position + fraction) / job.item_count * 100)
                        else:
                            job.progress = fraction * 100
                        job.eta = ((expected - size) / job.speed
                                   if job.speed and expected > size else None)
                self._touch()

    def _on_postprocess(self, job, data):
        if job.stop == "cancel":
            raise JobStopped()
        if data.get("status") == "started":
            with self.lock:
                job.status = "processing"
                job.stage = PP_LABELS.get(data.get("postprocessor"), "Processing…")
                job.speed = job.eta = None
                self._touch()

    def _cleanup(self, job):
        """Delete partial files left by a cancelled download."""
        for path in list(job.temp_files):
            candidates = {path, path + ".part", path + ".ytdl"}
            part = path if path.endswith(".part") else path + ".part"
            candidates.update(glob.glob(glob.escape(part) + "-Frag*"))
            candidates.add(part[:-5] + ".ytdl" if part.endswith(".part") else part + ".ytdl")
            for candidate in candidates:
                name = os.path.basename(candidate)
                partial = (name.endswith(".part") or ".part-Frag" in name
                           or name.endswith(".ytdl")
                           or re.search(r"\.f[\w\-]+\.\w+(?:\.part)?$", name))
                if partial and os.path.isfile(candidate) and candidate not in job.files:
                    try:
                        os.remove(candidate)
                    except OSError:
                        pass
        job.temp_files.clear()

    # ----- actions -----

    def get(self, job_id):
        with self.lock:
            job = self.jobs.get(job_id)
        if job is None:
            raise ValueError("That download is gone.")
        return job

    def action(self, job_id, action):
        job = self.get(job_id)
        with self.lock:
            if action == "cancel":
                if job.status in ACTIVE:
                    job.stop = "cancel"
                    job.stage = "Cancelling…"
                    procs.stop_children(job.thread_id)
                elif job.status in ("queued", "paused"):
                    job.status = "cancelled"
                    job.stage = "Cancelled"
                    job.progress = 0.0
                    threading.Thread(target=self._cleanup, args=(job,), daemon=True).start()
            elif action == "pause":
                if job.status in ACTIVE:
                    job.stop = "pause"
                    job.stage = "Pausing…"
                    procs.stop_children(job.thread_id)
                elif job.status == "queued":
                    job.status = "paused"
                    job.stage = "Paused"
            elif action in ("resume", "retry"):
                if job.status in ("paused", "cancelled", "error", "done"):
                    if job.status in ("cancelled", "error", "done"):
                        job.progress = 0.0
                        job.files = []
                        job.size = 0
                        job.items_done = job.items_skipped = 0
                        job.note = None
                    job.status = "queued"
                    job.stage = "Waiting"
                    job.error = job.hint = None
            elif action == "remove":
                if job.status in ACTIVE:
                    job.stop = "cancel"
                    job.remove_after = True
                    procs.stop_children(job.thread_id)
                else:
                    self.jobs.pop(job.id, None)
                    if job.status in ("paused", "queued", "cancelled"):
                        threading.Thread(target=self._cleanup, args=(job,), daemon=True).start()
            elif action == "top":
                if job.status == "queued":
                    self.jobs.move_to_end(job.id, last=False)
            else:
                raise ValueError(f"Unknown action: {action}")
            self._touch(persist=True)
        self.pump()
        return job.to_dict()

    def bulk(self, action):
        with self.lock:
            jobs = list(self.jobs.values())
        for job in jobs:
            try:
                if action == "pause_all" and job.status in ACTIVE + ("queued",):
                    self.action(job.id, "pause")
                elif action == "resume_all" and job.status == "paused":
                    self.action(job.id, "resume")
                elif action == "cancel_all" and job.status in UNFINISHED:
                    self.action(job.id, "cancel")
                elif action == "retry_failed" and job.status == "error":
                    self.action(job.id, "retry")
                elif action == "clear_finished" and job.status in ("done", "cancelled", "error"):
                    with self.lock:
                        self.jobs.pop(job.id, None)
            except ValueError:
                continue
        with self.lock:
            self._touch(persist=True)
        self.pump()

    def shutdown(self):
        with self.lock:
            for job in self.jobs.values():
                if job.status in ACTIVE:
                    job.stop = "pause"
                    procs.stop_children(job.thread_id)  # no ffmpeg left running after quitting
            # Save running downloads as paused so they can resume next time.
            items = [job.to_saved() for job in self.jobs.values()
                     if job.status in UNFINISHED and not job.remove_after]
        store.save_queue(items)
