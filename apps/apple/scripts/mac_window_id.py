#!/usr/bin/env python3
"""Print the CGWindowID of the main window owned by a PID (for `screencapture -l`).

Run without a system PyObjC:
  uv run --with pyobjc-framework-Quartz python -I scripts/mac_window_id.py <pid> [--size] [--timeout 20]

Prints `<id>` (or `<id> <width> <height>` with --size, bounds in points). Exits 1 with a message
on stderr if no window appears in time, so callers never pass an empty id to screencapture.
"""
import sys
import time


def pick_window(windows, pid):
    """Largest layer-0 window owned by `pid`, or None. Pure: takes CGWindowList-style dicts."""
    best = None
    best_area = 0
    for w in windows:
        if w.get("kCGWindowOwnerPID") != pid or w.get("kCGWindowLayer", 0) != 0:
            continue
        bounds = w.get("kCGWindowBounds") or {}
        area = float(bounds.get("Width", 0)) * float(bounds.get("Height", 0))
        if area > best_area:
            best, best_area = w, area
    return best


def main(argv):
    import argparse

    parser = argparse.ArgumentParser(description="Print the window id owned by a PID.")
    parser.add_argument("pid", type=int)
    parser.add_argument("--size", action="store_true", help="also print width and height in points")
    parser.add_argument("--timeout", type=float, default=20.0)
    opts = parser.parse_args(argv[1:])
    pid, timeout = opts.pid, opts.timeout
    import Quartz  # needs pyobjc-framework-Quartz; see docstring

    deadline = time.monotonic() + timeout
    while True:
        windows = Quartz.CGWindowListCopyWindowInfo(Quartz.kCGWindowListOptionOnScreenOnly, 0) or []
        win = pick_window(windows, pid)
        if win is not None:
            out = str(win["kCGWindowNumber"])
            if opts.size:
                b = win["kCGWindowBounds"]
                out += f" {int(b['Width'])} {int(b['Height'])}"
            print(out)
            return 0
        if time.monotonic() >= deadline:
            print(f"no on-screen window for pid {pid} after {timeout:.0f}s", file=sys.stderr)
            return 1
        time.sleep(0.5)


if __name__ == "__main__":
    sys.exit(main(sys.argv))
