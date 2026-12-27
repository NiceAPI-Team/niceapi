"""Convenience entry point for a single Windows x64 package."""
from argparse import ArgumentParser
from pathlib import Path
from distribute import ROOT, assemble

if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("--node", required=True, type=Path)
    parser.add_argument("--license", required=True, type=Path)
    parser.add_argument("--out", type=Path, default=ROOT / "artifacts")
    args = parser.parse_args()
    digest = args.out / "SHA256SUMS"
    if digest.exists():
        raise FileExistsError(digest)
    digest.write_bytes(assemble("windows-x64",args.node,args.license,args.out).encode("ascii"))
