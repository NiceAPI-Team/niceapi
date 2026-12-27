"""Assemble NiceAPI from a committed tree and an independently verified Node distribution."""
from argparse import ArgumentParser
from hashlib import sha256
from io import BytesIO
from pathlib import Path, PurePosixPath
from subprocess import check_output
from zipfile import ZipFile, ZIP_DEFLATED, ZipInfo
import json

# https://nodejs.org/dist/v24.19.0/SHASUMS256.txt (win-x64/node.exe)
# https://github.com/nodejs/node/blob/v24.19.0/LICENSE (raw blob)
NODE = "3602f2bb1a10f2cbab4c36886218a33c1ab3db87290e73b033c46c77147d0237"
LICENSE = "148eacf7863ef4329224a29398623077200a27194aa075569faf4a0a85566ca5"
ROOT = Path(__file__).resolve().parents[1]
PREFIX = "NiceAPI/"
INCLUDE = ("src", "public", "docs", "brand", "package.json", ".env.example", "README.md",
           "THIRD_PARTY_NOTICES.md", "NiceAPI.cmd", "NiceAPI-Demo.cmd", "scripts/demo.js",
           "scripts/demo-data.js", "scripts/provider.js", "scripts/backup.js", "scripts/migrate.js",
           "scripts/smoke.js")
def git(*args):
    return check_output(["git", *args], cwd=ROOT)

def verified(file, expected):
    data = Path(file).read_bytes()
    if sha256(data).hexdigest() != expected:
        raise ValueError("Incorrect or unverified runtime input: " + str(file))
    return data

def assemble():
    parser = ArgumentParser()
    parser.add_argument("--node", required=True, type=Path)
    parser.add_argument("--license", required=True, type=Path)
    parser.add_argument("--out", type=Path, default=ROOT / "artifacts")
    args = parser.parse_args()
    commit = git("rev-parse", "HEAD").strip().decode("ascii")
    name = "NiceAPI-win-x64-" + commit[:8]
    args.out.mkdir(parents=True, exist_ok=True)
    target = args.out / (name + ".zip")
    digest = target.with_suffix(".zip.sha256")
    if target.exists() or digest.exists():
        raise FileExistsError("Choose a new output directory")
    tree = git("archive", "--format=zip", commit, "--", *INCLUDE)
    entries = {}
    with ZipFile(BytesIO(tree)) as source:
        for entry in source.infolist():
            if entry.is_dir():
                continue
            path = PurePosixPath(entry.filename)
            if (path.is_absolute() or ".." in path.parts or "\\" in entry.filename or
                (entry.external_attr >> 28) == 10 or
                (path.name.startswith(".env") and path.name != ".env.example") or
                path.suffix.lower() in {".key", ".log", ".db", ".sqlite", ".pem"}):
                raise ValueError("Unexpected archived file " + entry.filename)
            data = source.read(entry)
            if path.suffix == ".cmd":
                data = data.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
            entries[entry.filename] = data
    for required in INCLUDE:
        if "." in PurePosixPath(required).name and required not in entries:
            raise FileNotFoundError(required)
    entries["runtime/node.exe"] = verified(args.node, NODE)
    entries["runtime/LICENSE.txt"] = verified(args.license, LICENSE)
    entries["使用说明.txt"] = entries["docs/windows.md"].decode("utf8").replace("\n", "\r\n").encode("utf-8-sig")
    entries["BUILD.json"] = json.dumps({
        "commit":commit, "runtime":"node-v24.19.0-win-x64",
        "sha256":{key:sha256(value).hexdigest() for key, value in sorted(entries.items())}
    }, indent=2, sort_keys=True).encode("utf8")
    with ZipFile(target, "x", compression=ZIP_DEFLATED) as bundle:
        for key, value in sorted(entries.items()):
            item = ZipInfo(PREFIX + key, date_time=(2026, 1, 1, 0, 0, 0))
            item.create_system = 0
            item.external_attr = 32
            bundle.writestr(item, value, compress_type=ZIP_DEFLATED, compresslevel=6)
    with ZipFile(target) as bundle:
        for key, value in entries.items():
            if bundle.read(PREFIX + key) != value:
                raise ValueError("Zip verification failed for " + key)
    checksum = sha256(target.read_bytes()).hexdigest()
    digest.write_bytes((checksum + "  " + target.name + "\n").encode("ascii"))
    print(target, len(entries), target.stat().st_size, checksum)

if __name__ == "__main__":
    assemble()
