"""Read-only inventory of the bundled VRM and VRMA files.

Run with: python tools/inspect_vrm_assets.py
This tool never writes, moves, or deletes source assets.
"""

from __future__ import annotations

import json
import struct
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "assets"
CATEGORIES = ("dance", "greetings", "idle", "moves", "reaction")


def glb_json(path: Path) -> dict:
    blob = path.read_bytes()
    if len(blob) < 20 or blob[:4] != b"glTF":
        raise ValueError("not a binary glTF file")
    version, _length, json_size, json_type = struct.unpack_from("<4I", blob, 4)
    if version != 2 or json_type != 0x4E4F534A or json_size > len(blob) - 20:
        raise ValueError("invalid glTF 2 JSON chunk")
    return json.loads(blob[20:20 + json_size].decode("utf-8"))


def duration(document: dict) -> float | None:
    seconds = 0.0
    has_duration = False
    accessors = document.get("accessors", [])
    for animation in document.get("animations", []):
        for sampler in animation.get("samplers", []):
            index = sampler.get("input")
            if isinstance(index, int) and index < len(accessors):
                maximum = accessors[index].get("max")
                if isinstance(maximum, list) and maximum and isinstance(maximum[0], (int, float)):
                    seconds = max(seconds, maximum[0])
                    has_duration = True
    return round(seconds, 3) if has_duration else None


def main() -> None:
    avatar = ASSETS / "avatar" / "Observer.vrm"
    document = glb_json(avatar)
    extensions = document.get("extensions", {})
    version = "1.0" if "VRMC_vrm" in extensions else "0.x" if "VRM" in extensions else "invalid"
    print(f"Observer.vrm: VRM {version}")
    issues: list[str] = []
    for category in CATEGORIES:
        directory = ASSETS / "animations" / category
        if not directory.is_dir():
            issues.append(f"missing category: {category}")
            continue
        for asset in sorted(directory.rglob("*.vrma")):
            try:
                animation = glb_json(asset)
                if "VRMC_vrm_animation" not in animation.get("extensions", {}):
                    raise ValueError("missing VRMC_vrm_animation extension")
                clip_duration = duration(animation)
                print(f"{category:10} {asset.name:28} {clip_duration if clip_duration is not None else 'unknown'} s")
            except (OSError, ValueError, UnicodeDecodeError, json.JSONDecodeError) as error:
                issues.append(f"invalid {asset.relative_to(ASSETS / 'animations')}: {error}")
    print("Issues:")
    print("  none" if not issues else "\n".join(f"  {issue}" for issue in issues))


if __name__ == "__main__":
    main()
