"""Freeing a TCP port: find who listens on it, ask them to go, then make them."""
from __future__ import annotations

import os
import signal
from typing import Callable, List

from host import Context, say


def listeners(ctx: Context, port: int) -> List[int]:
    output = ctx.host.capture(["lsof", "-ti", f"tcp:{port}", "-sTCP:LISTEN"])[1]
    return [int(token) for token in output.split() if token.isdigit()]


def _signal(pids: List[int], sig: int) -> None:
    for pid in pids:
        try:
            os.kill(pid, sig)
        except (ProcessLookupError, PermissionError):
            pass  # already gone, or not ours to stop


def _terminate(ctx: Context, find_pids: Callable[[], List[int]]) -> None:
    """SIGTERM, wait up to ~2s for the pids to go, then SIGKILL what's left."""
    _signal(find_pids(), signal.SIGTERM)
    pids: List[int] = []
    for _ in range(6):
        ctx.host.sleep(0.3)
        pids = find_pids()
        if not pids:
            return
    _signal(pids, signal.SIGKILL)


def free_port(ctx: Context, port: int) -> None:
    """Kill whatever LISTENs on <port> so a fresh server can bind it."""
    pids = listeners(ctx, port)
    if pids:
        say(f"  freeing :{port} (killing {' '.join(map(str, pids))})")
        _terminate(ctx, lambda: listeners(ctx, port))
