"""Verify that protected Observer and VRMA inputs still match the manifest.

Run with: python tools/verify_observer_assets.py
The verifier is read-only and exits non-zero if an asset is missing or changed.
"""

from __future__ import annotations

import hashlib
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
EXPECTED = {
    "assets/avatar/Observer.vrm": (1223568, "e86e141c9db1140c653dff16eb0a0d3c6c57c16651d27798af0dd50e677ac20f"),
    "assets/animations/dance/disco.vrma": (178496, "a602db0502c19c1945dc03cd56af73bd4b947864647ff111104b6347021fda2c"),
    "assets/animations/dance/hip-hop.vrma": (178500, "dd02c4550222d7911f02d426e416f4d84ce82ec3616c7298ff9555ee3a60ff28"),
    "assets/animations/dance/samba.vrma": (566116, "3433ab7de8404136672acebfa02d5e5f3a21a827f016f635cedc0f7901a93895"),
    "assets/animations/dance/wave-dance.vrma": (457520, "3c764aee738446a14d92d1674c9d119184123c472df84807b74004057bce5e1a"),
    "assets/animations/greetings/salute.vrma": (117416, "70264c2e70f0109cb7177441dcaa23aa21b1586e5d7f6f146e9b076e43d32e04"),
    "assets/animations/greetings/wave.vrma": (117416, "933d123f8664753e458798c4a3ebba99f056f413d90e9b66ca3368d9293587e9"),
    "assets/animations/greetings/wave-with-both-hands.vrma": (117424, "26e2c8e861aaFE3E3BB8F5C42BDB39EC0F4EA39586FC5A1F07F4F328F69B1035".lower()),
    "assets/animations/idle/arms-crossed.vrma": (117428, "9f9814ea51fb22da783f297758a093a6ae0270cfb9e89ab9083bb4748b7e3d30"),
    "assets/animations/idle/happy-idle.vrma": (91080, "4f1ae1dde447a26de6228955b28b71bff628f87365b8c2ca26822854d998ce65"),
    "assets/animations/moves/backflip.vrma": (71564, "9014c648cb996390da027f66c471bc2e1dd486502150e7f8319db3b6687b8dab"),
    "assets/animations/moves/run-and-flip.vrma": (73268, "de72c5b3ceb228afa5b266838e59f468ea48b99baa1b0dcf0363bf61232ac978"),
    "assets/animations/moves/sit-down.vrma": (117420, "1f777380bbf125407b270612dd6c1fd3966159991ca5b63179e8e939669e9157"),
    "assets/animations/moves/walk.vrma": (46068, "05392c4eddd6da2cced3a996e867c306e3400d7d953583de30f2b95cee20bb77"),
    "assets/animations/reaction/clap.vrma": (117416, "3bcc38765318fcf61fc34dfba4e9344ce1ec3a5fe6652c03b39e787386c60f56"),
    "assets/animations/reaction/facepalm.vrma": (117420, "4efd7974c40f2f196cd29dd4933b7de294336658518e7f1dd3588e9cbf100722"),
    "assets/animations/reaction/happy.vrma": (270924, "2b1eff3bf3d30eab55bbe2f11136a6b31e05702e804e51aebc0dafd26b99eb25"),
    "assets/animations/reaction/laugh.vrma": (117416, "f2f19f8721452886d3cf304242b90200278b510d36733c148c5c0221192d8fca"),
    "assets/animations/reaction/nod-yes.vrma": (117416, "e4ab56fafa56eecd13db9715a9b0af7a7a069fc8178bc7188960feceafe9af89"),
    "assets/animations/reaction/shake-head-no.vrma": (117420, "276367b5b68d12ba7474abaabcac6ec6322438bcf91276908250f047f608264b"),
    "assets/animations/reaction/surprised.vrma": (117420, "095771e60a1f2ceadd008b67c409ec9d8337deb45d5e7ac796bbf3016ea90ed1"),
    "assets/animations/reaction/thinking.vrma": (117420, "b102d8588dd4256d91c18984047eb6016b6f59ec1470f649d92b840a900cb35d"),
}


def digest(path: Path) -> str:
    value = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            value.update(chunk)
    return value.hexdigest()


def main() -> None:
    problems: list[str] = []
    for relative, (size, expected_hash) in EXPECTED.items():
        path = ROOT / relative
        if not path.is_file():
            problems.append(f"missing: {relative}")
            continue
        if path.stat().st_size != size:
            problems.append(f"size changed: {relative}")
            continue
        if digest(path) != expected_hash:
            problems.append(f"hash changed: {relative}")
    if problems:
        raise SystemExit("Observer asset verification failed:\n" + "\n".join(problems))
    print(f"Verified {len(EXPECTED)} protected Observer/VRMA assets.")


if __name__ == "__main__":
    main()
