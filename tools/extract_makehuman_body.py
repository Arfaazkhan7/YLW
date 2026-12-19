"""Extract only MakeHuman's declared body faces from its CC0 source OBJ."""
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "assets" / "avatar" / "stage3" / "third_party" / "makehuman" / "base.obj"
OUTPUT = SOURCE.with_name("base-body-only.obj")


def main() -> None:
    keep_faces = False
    result: list[str] = []
    for line in SOURCE.read_text(encoding="utf-8").splitlines(keepends=True):
        if line.startswith("g "):
            keep_faces = line.strip() == "g body"
            if keep_faces:
                result.append(line)
            continue
        if line.startswith("f "):
            if keep_faces:
                result.append(line)
            continue
        # Vertex / UV / normal declarations are shared by the body faces.
        result.append(line)
    OUTPUT.write_text("".join(result), encoding="utf-8", newline="\n")
    print("Extracted", OUTPUT, "bytes", OUTPUT.stat().st_size)


if __name__ == "__main__":
    main()
