"""THE SEEDED TEST ORDER the shuffled runners share. The same seed must give the same order on every machine, so a CI
failure replays on a laptop: the key is the POSIX CRC of "<seed>\\n<name>" (what `cksum` prints; awk's rand() differs
between implementations), equal keys falling back to their bytes."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable, List, Sequence

from mobile_tools.context import Context


def _entry(byte: int) -> int:
    crc = byte << 24
    for _ in range(8):
        crc = ((crc << 1) ^ 0x04C11DB7 if crc & 0x80000000 else crc << 1) & 0xFFFFFFFF
    return crc


_TABLE = [_entry(byte) for byte in range(256)]


def posix_cksum(data: bytes) -> int:
    """CRC-32 MSB first over the bytes, then their length (least significant byte first), complemented."""
    length = len(data)
    trailer = length.to_bytes((length.bit_length() + 7) // 8, "little")
    crc = 0
    for byte in data + trailer:
        crc = ((crc << 8) & 0xFFFFFFFF) ^ _TABLE[(crc >> 24) ^ byte]
    return ~crc & 0xFFFFFFFF


def seeded_order(seed: str, names: Iterable[str]) -> List[str]:
    kept = [name for name in names if name]
    return sorted(kept, key=lambda name: (posix_cksum(f"{seed}\n{name}".encode()), name.encode()))


@dataclass(frozen=True)
class Outcome:
    runner: str
    seed: str
    count: int
    failed: Sequence[str]


def report(context: Context, outcome: Outcome) -> int:
    """Says what a shuffled run found; the failing units also go to $ORDER_FAILED_FILE, one a line."""
    if not outcome.failed:
        print(f"{outcome.runner}: all {outcome.count} pass alone under seed {outcome.seed}")
        return 0
    print(f"{outcome.runner}: {len(outcome.failed)} of {outcome.count} fail alone under seed {outcome.seed}:")
    print("".join(f"  {unit}\n" for unit in outcome.failed), end="")
    path = context.environment.get("ORDER_FAILED_FILE")
    if path:
        context.files.write_text(path, "".join(f"{unit}\n" for unit in outcome.failed))
    return 1
