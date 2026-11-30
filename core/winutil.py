"""Small Windows helpers (clipboard, title bar colors, single instance...).

Everything here fails quietly so the app keeps working on other systems
and on older Windows versions.
"""

import ctypes
import os
import shutil
import subprocess
import sys
import time

IS_WINDOWS = sys.platform == "win32"

if IS_WINDOWS:
    from ctypes import wintypes

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    try:
        dwmapi = ctypes.WinDLL("dwmapi")
    except OSError:
        dwmapi = None

    LRESULT = ctypes.c_ssize_t
    CF_UNICODETEXT = 13
    GMEM_MOVEABLE = 0x0002
    ERROR_ALREADY_EXISTS = 183
    WM_NCACTIVATE = 0x0086
    SMTO_ABORTIFHUNG = 0x0002
    SW_RESTORE = 9
    FLASHW_TRAY = 0x00000002
    FLASHW_TIMERNOFG = 0x0000000C

    user32.OpenClipboard.argtypes = [wintypes.HWND]
    user32.OpenClipboard.restype = wintypes.BOOL
    user32.CloseClipboard.argtypes = []
    user32.CloseClipboard.restype = wintypes.BOOL
    user32.EmptyClipboard.argtypes = []
    user32.EmptyClipboard.restype = wintypes.BOOL
    user32.GetClipboardData.argtypes = [wintypes.UINT]
    user32.GetClipboardData.restype = wintypes.HANDLE
    user32.SetClipboardData.argtypes = [wintypes.UINT, wintypes.HANDLE]
    user32.SetClipboardData.restype = wintypes.HANDLE
    user32.IsClipboardFormatAvailable.argtypes = [wintypes.UINT]
    user32.IsClipboardFormatAvailable.restype = wintypes.BOOL
    user32.GetClipboardSequenceNumber.argtypes = []
    user32.GetClipboardSequenceNumber.restype = wintypes.DWORD

    kernel32.GlobalAlloc.argtypes = [wintypes.UINT, ctypes.c_size_t]
    kernel32.GlobalAlloc.restype = wintypes.HGLOBAL
    kernel32.GlobalLock.argtypes = [wintypes.HGLOBAL]
    kernel32.GlobalLock.restype = ctypes.c_void_p
    kernel32.GlobalUnlock.argtypes = [wintypes.HGLOBAL]
    kernel32.GlobalUnlock.restype = wintypes.BOOL
    kernel32.GlobalFree.argtypes = [wintypes.HGLOBAL]
    kernel32.GlobalFree.restype = wintypes.HGLOBAL
    kernel32.CreateMutexW.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR]
    kernel32.CreateMutexW.restype = wintypes.HANDLE
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.CloseHandle.restype = wintypes.BOOL

    EnumWindowsProc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    user32.EnumWindows.argtypes = [EnumWindowsProc, wintypes.LPARAM]
    user32.EnumWindows.restype = wintypes.BOOL
    user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user32.GetWindowThreadProcessId.restype = wintypes.DWORD
    user32.IsWindowVisible.argtypes = [wintypes.HWND]
    user32.IsWindowVisible.restype = wintypes.BOOL
    user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user32.GetWindowTextW.restype = ctypes.c_int
    user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user32.GetClassNameW.restype = ctypes.c_int
    user32.GetForegroundWindow.argtypes = []
    user32.GetForegroundWindow.restype = wintypes.HWND
    user32.SetForegroundWindow.argtypes = [wintypes.HWND]
    user32.SetForegroundWindow.restype = wintypes.BOOL
    user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
    user32.ShowWindow.restype = wintypes.BOOL
    user32.IsIconic.argtypes = [wintypes.HWND]
    user32.IsIconic.restype = wintypes.BOOL
    user32.SendMessageTimeoutW.argtypes = [
        wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM,
        wintypes.UINT, wintypes.UINT, ctypes.POINTER(ctypes.c_size_t)]
    user32.SendMessageTimeoutW.restype = LRESULT
    user32.MessageBoxW.argtypes = [wintypes.HWND, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.UINT]
    user32.MessageBoxW.restype = ctypes.c_int

    class FLASHWINFO(ctypes.Structure):
        _fields_ = [("cbSize", wintypes.UINT), ("hwnd", wintypes.HWND),
                    ("dwFlags", wintypes.DWORD), ("uCount", wintypes.UINT),
                    ("dwTimeout", wintypes.DWORD)]

    user32.FlashWindowEx.argtypes = [ctypes.POINTER(FLASHWINFO)]
    user32.FlashWindowEx.restype = wintypes.BOOL

    if dwmapi is not None:
        dwmapi.DwmSetWindowAttribute.argtypes = [
            wintypes.HWND, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD]
        dwmapi.DwmSetWindowAttribute.restype = ctypes.c_long


# ---------- clipboard ----------

def clipboard_sequence():
    if not IS_WINDOWS:
        return None
    try:
        return int(user32.GetClipboardSequenceNumber())
    except Exception:
        return None


def _open_clipboard():
    for _ in range(10):
        if user32.OpenClipboard(None):
            return True
        time.sleep(0.02)
    return False


def get_clipboard():
    if not IS_WINDOWS:
        return _fallback_get_clipboard()
    try:
        if not user32.IsClipboardFormatAvailable(CF_UNICODETEXT):
            return ""
        if not _open_clipboard():
            return ""
        try:
            handle = user32.GetClipboardData(CF_UNICODETEXT)
            if not handle:
                return ""
            pointer = kernel32.GlobalLock(handle)
            if not pointer:
                return ""
            try:
                return ctypes.wstring_at(pointer)
            finally:
                kernel32.GlobalUnlock(handle)
        finally:
            user32.CloseClipboard()
    except Exception:
        return ""


def set_clipboard(text):
    if not IS_WINDOWS:
        return _fallback_set_clipboard(text)
    try:
        data = (text or "").encode("utf-16-le") + b"\x00\x00"
        handle = kernel32.GlobalAlloc(GMEM_MOVEABLE, len(data))
        if not handle:
            return False
        pointer = kernel32.GlobalLock(handle)
        if not pointer:
            kernel32.GlobalFree(handle)
            return False
        ctypes.memmove(pointer, data, len(data))
        kernel32.GlobalUnlock(handle)
        if not _open_clipboard():
            kernel32.GlobalFree(handle)
            return False
        try:
            user32.EmptyClipboard()
            if not user32.SetClipboardData(CF_UNICODETEXT, handle):
                kernel32.GlobalFree(handle)
                return False
            return True  # The clipboard owns the memory now.
        finally:
            user32.CloseClipboard()
    except Exception:
        return False


_memory_clipboard = {"text": ""}


def _fallback_get_clipboard():
    return _memory_clipboard["text"]


def _fallback_set_clipboard(text):
    _memory_clipboard["text"] = text or ""
    return True


# ---------- windows ----------

def find_window(title):
    """Find this process's visible top-level window with the given title."""
    if not IS_WINDOWS:
        return None
    found = []
    pid = os.getpid()

    def callback(hwnd, _):
        owner = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
        if owner.value == pid and user32.IsWindowVisible(hwnd):
            buffer = ctypes.create_unicode_buffer(512)
            user32.GetWindowTextW(hwnd, buffer, 512)
            if buffer.value == title or not title:
                found.append(hwnd)
                return False
        return True

    try:
        user32.EnumWindows(EnumWindowsProc(callback), 0)
    except Exception:
        return None
    return found[0] if found else None


def find_window_any_process(title):
    if not IS_WINDOWS:
        return None
    found = []

    def callback(hwnd, _):
        if user32.IsWindowVisible(hwnd):
            buffer = ctypes.create_unicode_buffer(512)
            user32.GetWindowTextW(hwnd, buffer, 512)
            if buffer.value == title or buffer.value.endswith(" · " + title):
                klass = ctypes.create_unicode_buffer(256)
                user32.GetClassNameW(hwnd, klass, 256)
                if klass.value.startswith("WindowsForms"):  # pywebview's window
                    found.append(hwnd)
                    return False
        return True

    try:
        user32.EnumWindows(EnumWindowsProc(callback), 0)
    except Exception:
        return None
    return found[0] if found else None


def _hex_to_colorref(value):
    value = value.lstrip("#")
    red, green, blue = int(value[0:2], 16), int(value[2:4], 16), int(value[4:6], 16)
    return red | (green << 8) | (blue << 16)


def style_titlebar(hwnd, dark, caption_hex=None, text_hex=None):
    """Dark/light title bar; on Windows 11 also match the caption color."""
    if not IS_WINDOWS or not hwnd or dwmapi is None:
        return False
    try:
        flag = ctypes.c_int(1 if dark else 0)
        for attribute in (20, 19):  # DWMWA_USE_IMMERSIVE_DARK_MODE (new, old)
            if dwmapi.DwmSetWindowAttribute(
                    hwnd, attribute, ctypes.byref(flag), ctypes.sizeof(flag)) == 0:
                break
        if caption_hex:
            color = ctypes.c_uint(_hex_to_colorref(caption_hex))
            dwmapi.DwmSetWindowAttribute(hwnd, 35, ctypes.byref(color), 4)
        if text_hex:
            color = ctypes.c_uint(_hex_to_colorref(text_hex))
            dwmapi.DwmSetWindowAttribute(hwnd, 36, ctypes.byref(color), 4)
        # Nudge Windows into repainting the title bar right away.
        active = user32.GetForegroundWindow() == hwnd
        result = ctypes.c_size_t()
        user32.SendMessageTimeoutW(hwnd, WM_NCACTIVATE, int(not active), 0,
                                   SMTO_ABORTIFHUNG, 200, ctypes.byref(result))
        user32.SendMessageTimeoutW(hwnd, WM_NCACTIVATE, int(active), 0,
                                   SMTO_ABORTIFHUNG, 200, ctypes.byref(result))
        return True
    except Exception:
        return False


def is_foreground(hwnd):
    if not IS_WINDOWS or not hwnd:
        return True
    try:
        return user32.GetForegroundWindow() == hwnd
    except Exception:
        return True


def flash(hwnd):
    if not IS_WINDOWS or not hwnd:
        return
    try:
        info = FLASHWINFO(ctypes.sizeof(FLASHWINFO), hwnd,
                          FLASHW_TRAY | FLASHW_TIMERNOFG, 3, 0)
        user32.FlashWindowEx(ctypes.byref(info))
    except Exception:
        pass


def focus(hwnd):
    if not IS_WINDOWS or not hwnd:
        return
    try:
        if user32.IsIconic(hwnd):
            user32.ShowWindow(hwnd, SW_RESTORE)
        user32.SetForegroundWindow(hwnd)
    except Exception:
        pass


def beep():
    if not IS_WINDOWS:
        return
    try:
        import winsound
        winsound.PlaySound("Notification.Default",
                           winsound.SND_ALIAS | winsound.SND_ASYNC)
    except Exception:
        try:
            import winsound
            winsound.MessageBeep(winsound.MB_ICONASTERISK)
        except Exception:
            pass


def message_box(text, title="Spindle", kind="info", ask=False):
    """Show a native message box. Returns True for OK/Yes."""
    if not IS_WINDOWS:
        print(f"{title}: {text}", file=sys.__stderr__ or sys.stderr)
        return not ask
    icon = {"info": 0x40, "warning": 0x30, "error": 0x10}.get(kind, 0x40)
    buttons = 0x04 if ask else 0x00  # MB_YESNO / MB_OK
    try:
        result = user32.MessageBoxW(None, text, title, icon | buttons | 0x00010000)
        return result in (1, 6)  # IDOK, IDYES
    except Exception:
        return not ask


# ---------- files ----------

def open_path(path):
    if IS_WINDOWS:
        os.startfile(path)  # noqa: S606 - opening the user's own file
    elif sys.platform == "darwin":
        subprocess.Popen(["open", path])
    else:
        subprocess.Popen(["xdg-open", path])


def reveal(path):
    """Open the folder and highlight the file."""
    if not os.path.exists(path):
        folder = os.path.dirname(path)
        if os.path.isdir(folder):
            open_path(folder)
            return
        raise FileNotFoundError(path)
    if IS_WINDOWS:
        subprocess.Popen(f'explorer /select,"{os.path.normpath(path)}"')
    elif sys.platform == "darwin":
        subprocess.Popen(["open", "-R", path])
    else:
        open_path(os.path.dirname(path) if os.path.isfile(path) else path)


def disk_free(path):
    probe = path
    while probe and not os.path.exists(probe):
        parent = os.path.dirname(probe)
        if parent == probe:
            break
        probe = parent
    try:
        usage = shutil.disk_usage(probe or os.path.expanduser("~"))
        return {"free": usage.free, "total": usage.total}
    except OSError:
        return {"free": None, "total": None}


# ---------- system ----------

def system_prefers_dark():
    if not IS_WINDOWS:
        return False
    try:
        import winreg
        key = winreg.OpenKey(
            winreg.HKEY_CURRENT_USER,
            r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize")
        value, _ = winreg.QueryValueEx(key, "AppsUseLightTheme")
        winreg.CloseKey(key)
        return value == 0
    except OSError:
        return False


def webview2_available():
    """Same check pywebview uses to decide on Edge WebView2."""
    if not IS_WINDOWS:
        return True
    try:
        import platform
        import winreg
        keys = ["{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
                "{2CD8A007-E189-409D-A2C8-9AF4EF3C72AA}",
                "{0D50BFEC-CD6A-4F9A-964C-C7416E3ACB10}",
                "{65C35B14-6C1D-4122-AC46-7148CC9D6497}"]
        for key in keys:
            for hive in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
                if platform.machine() == "x86" or hive == winreg.HKEY_CURRENT_USER:
                    sub = rf"SOFTWARE\Microsoft\EdgeUpdate\Clients\{key}"
                else:
                    sub = rf"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{key}"
                try:
                    with winreg.OpenKey(hive, sub) as handle:
                        build, _ = winreg.QueryValueEx(handle, "pv")
                    if build and str(build).split(".")[0].isdigit() \
                            and int(str(build).split(".")[0]) >= 86:
                        return True
                except OSError:
                    continue
        return False
    except Exception:
        return True


class SingleInstance:
    """A named mutex so only one copy of the app runs at a time."""

    def __init__(self, name):
        self.name = name
        self.handle = None

    def acquire(self, wait=0.0):
        if not IS_WINDOWS:
            return True
        deadline = time.time() + wait
        while True:
            handle = kernel32.CreateMutexW(None, False, self.name)
            error = ctypes.get_last_error()
            if handle and error != ERROR_ALREADY_EXISTS:
                self.handle = handle
                return True
            if handle:
                kernel32.CloseHandle(handle)
            if time.time() >= deadline:
                return False
            time.sleep(0.25)

    def release(self):
        if IS_WINDOWS and self.handle:
            kernel32.CloseHandle(self.handle)
            self.handle = None
