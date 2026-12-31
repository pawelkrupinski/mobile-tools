"""A TCP relay that lives exactly as long as one command: a phone on the LAN reaches a server that binds
only loopback. Single-threaded asyncio, so Stop (SIGTERM to the process group) ends both at once."""
from __future__ import annotations

import asyncio
import signal
from pathlib import Path
from typing import Sequence


async def _pipe(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    try:
        while True:
            data = await reader.read(65536)
            if not data:
                break
            writer.write(data)
            await writer.drain()
    except OSError:
        pass  # either side hung up; the other is closed below
    finally:
        writer.close()


async def _serve(cwd: Path, cmd: Sequence[str], host: str, listen_port: int, target_port: int) -> int:
    async def forward(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            back_reader, back_writer = await asyncio.open_connection("127.0.0.1", target_port)
        except OSError:
            writer.close()  # the server is not up (yet)
            return
        await asyncio.gather(_pipe(reader, back_writer), _pipe(back_reader, writer))

    server = await asyncio.start_server(forward, host, listen_port)
    print(f"  phones on this network reach it at {host}:{listen_port}", flush=True)
    try:
        child = await asyncio.create_subprocess_exec(*cmd, cwd=str(cwd))
        # Stop signals this process; without this the server would be left running.
        asyncio.get_running_loop().add_signal_handler(signal.SIGTERM, child.terminate)
        return await child.wait()
    finally:
        server.close()


def run(cwd: Path, cmd: Sequence[str], host: str, listen_port: int, target_port: int) -> int:
    return asyncio.run(_serve(cwd, cmd, host, listen_port, target_port))
