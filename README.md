<div align="center">

<img src="docs/logo.png" width="88" alt="">

# Spindle

A clean, fast desktop app for [yt-dlp](https://github.com/yt-dlp/yt-dlp) on Windows.<br>
Paste a link, pick a quality, and it's on your PC.

[Download for Windows](../../releases/latest) · [Features](#features) · [Build from source](#build-from-source)

<br>

<img src="docs/screenshots/home.png" width="900" alt="Spindle in dark mode with a video ready to download">

</div>

## Features

- **Paste and go.** Paste a link, or press Ctrl+V anywhere in the app, to see the title, length and every available quality with its file size. Type words instead of a link to search YouTube.
- **Presets** for best quality, 4K, 1080p, 720p, MP3 and original audio. Video as MP4, MKV or WEBM; audio as MP3, M4A, Opus, FLAC or WAV.
- **Playlists and channels.** Tick the items you want and download them in one go. You can also paste a whole list of links at once.
- **Trim** to download only part of a video, with optional frame-exact cuts.
- **A real queue.** Several downloads at once, with live speed and time left. Pause, resume, reorder, retry. Unfinished downloads come back after a restart.
- **History** of everything you downloaded, searchable, with Open, Show in folder and Download again.
- **Extras:** subtitles (embedded or as files), SponsorBlock (cut out or mark sponsor segments), embedded thumbnails, metadata and chapters, and splitting by chapter.
- **Stays working.** Updates yt-dlp from inside the app (stable or nightly) and installs FFmpeg and the YouTube helper (Deno) with one click each. Downloads are checked against their published checksums.
- **Clipboard watcher.** Copy a link anywhere and the app offers to download it, or downloads it right away if you prefer.
- **Cookies from your browser** for age-restricted or members-only videos, plus a proxy, a speed limit and a download archive that skips things you already have.
- **Copy command** shows the exact yt-dlp command behind any download.
- **Light, dark and system themes** with five accent colors.

### Keyboard shortcuts

| Keys | Action |
| --- | --- |
| Ctrl+V | Paste a link and look it up |
| Enter / Ctrl+Enter | Look up the link / download it right away with the selected preset |
| Ctrl+D | Download what's on screen |
| Ctrl+L or / | Jump to the link box |
| Ctrl+1 to Ctrl+4 | Home, Queue, History, Settings |
| Ctrl+O | Open the downloads folder |

## Screenshots

<table>
  <tr>
    <td><img src="docs/screenshots/queue.png" alt="Queue with three downloads in progress, light mode"></td>
    <td><img src="docs/screenshots/history.png" alt="History grouped by day, dark mode"></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/playlist.png" alt="Choosing items from a playlist, dark mode"></td>
    <td><img src="docs/screenshots/settings.png" alt="Settings, light mode"></td>
  </tr>
</table>

The titles and artwork in the screenshots are made-up demo content.

## Install

1. Download `Spindle.exe` from the [latest release](../../releases/latest).
2. Run it. There's no installer and it doesn't need admin rights.
3. On first launch, the Home page offers to install FFmpeg and the YouTube helper. Click Install on each. You can also do this later in Settings → Components.

You need Windows 10 or 11 (64-bit) with the Microsoft Edge WebView2 Runtime. Windows 11 and up-to-date Windows 10 already have it; if yours doesn't, the app offers to open the download page.

The app isn't code-signed, so Windows SmartScreen may say "Windows protected your PC". Click **More info**, then **Run anyway**. A few antivirus programs wrongly flag apps built with PyInstaller. If you'd rather not trust a downloaded .exe, build it yourself from source; it takes about two minutes.

## Build from source

You need Windows 10 or 11, the WebView2 Runtime, and [Python 3.11 or newer](https://www.python.org/downloads/windows/) from python.org (it includes the `py` launcher the build script uses).

1. Download this repository (green **Code** button → **Download ZIP**, then unzip it) or clone it with Git.
2. Double-click `build.bat`.

The script installs the dependencies, builds `dist\Spindle.exe` and writes `dist\THIRD_PARTY_LICENSES.txt` next to it.

To run the app straight from the source code instead:

```bat
py -m pip install -r requirements.txt
py spindle.py
```

Add `--debug` to start it with the browser developer tools enabled.

## Where your data is stored

Settings, history, the saved queue, the log file and the helper tools (FFmpeg, Deno, yt-dlp updates) live in `%LOCALAPPDATA%\Spindle`. Settings → About → Open takes you there. Delete that folder to reset the app completely. Downloads themselves go to your Downloads folder unless you pick another one.

## Troubleshooting

- **"Sign in to confirm you're not a bot"**: in Settings → Network & accounts, choose your browser under "Use cookies from", make sure you're signed in to YouTube in that browser, and try again. Firefox works most reliably; close Chrome or Edge first if you use them.
- **YouTube fails or only offers low qualities**: install the YouTube helper and update yt-dlp in Settings → Components.
- **HTTP 403 or a site that suddenly stops working**: update yt-dlp in Settings → Components. If a fix isn't out yet, try the Nightly channel.
- **Merging or converting fails**: install FFmpeg in Settings → Components.
- **Anything else**: open the download's ⋯ menu → Details & command to see the full log, or check `%LOCALAPPDATA%\Spindle\app.log`.

## Project layout

```
spindle.py       entry point: starts the window
core/            Python side: download engine, settings, components, Windows helpers
ui/              the interface (HTML, CSS and JavaScript)
assets/          app icon
tools/           build helpers
build.bat        one-click build with PyInstaller
```

## Responsible use

Spindle is a front end for yt-dlp. Only download content you have the right to download, and follow the terms of the sites you use. It doesn't remove DRM.

## License

Spindle is released under the [MIT License](LICENSE).

The released `.exe` also contains open-source components that keep their own licenses, listed in `THIRD_PARTY_LICENSES.txt` on each release. FFmpeg and Deno aren't included; the app downloads their official builds only when you choose to install them.

Built with [yt-dlp](https://github.com/yt-dlp/yt-dlp), [pywebview](https://pywebview.flowrl.com/), [FFmpeg](https://ffmpeg.org/), [Deno](https://deno.com/) and [PyInstaller](https://pyinstaller.org/). Not affiliated with YouTube or the yt-dlp project.
