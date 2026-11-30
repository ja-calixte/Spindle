"""Remembers which helper programs (ffmpeg, Deno...) each download thread
started, so Cancel and Pause can stop them immediately instead of waiting
for a long ffmpeg job to finish on its own."""

import subprocess
import threading
import weakref

_lock = threading.Lock()
_children = {}


def install():
    original = subprocess.Popen.__init__
    if getattr(original, "_tracks_children", False):
        return

    def tracking_init(self, *args, **kwargs):
        original(self, *args, **kwargs)
        with _lock:
            _children.setdefault(threading.get_ident(), weakref.WeakSet()).add(self)

    tracking_init._tracks_children = True
    subprocess.Popen.__init__ = tracking_init


def stop_children(thread_id):
    """Kill every program started by that thread that is still running."""
    if thread_id is None:
        return
    with _lock:
        running = list(_children.get(thread_id, ()))
    for proc in running:
        try:
            if proc.poll() is None:
                proc.kill()
        except Exception:
            pass


def forget(thread_id):
    with _lock:
        _children.pop(thread_id, None)
