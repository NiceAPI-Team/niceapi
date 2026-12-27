"""Package only a reviewed Git tree. Runtime inputs must match a pinned upstream digest."""
from argparse import ArgumentParser
from gzip import GzipFile
from hashlib import sha256
from io import BytesIO
from pathlib import Path, PurePosixPath
from subprocess import check_output
from zipfile import ZipFile, ZIP_DEFLATED, ZipInfo
from tarfile import TarInfo
import json
import re
import tarfile

# https://nodejs.org/dist/v24.19.0/SHASUMS256.txt and the raw v24.19.0 LICENSE blob
NODE = "24.19.0"
HASHES = {
    "darwin-arm64.tar.gz": "8294b7aa9b03997481c06babf1e8b270c859358f27da57a11509afe537ac381d",
    "darwin-x64.tar.gz": "d1b5e999db158c62fe8f7267a4476b035d8bd93b1a605bac24a3f0dd166e3316",
    "linux-arm64.tar.xz": "01443c1e1a29e531ccad5a46fefa6df490d2189c49f7955904aecdbb0fe86fdc",
    "linux-x64.tar.xz": "14b342e71204f811bde6153be8e04b62aef63c236fef92b55f9c83154b409647",
    "win-arm64/node.exe": "3958e4bb3f2d4ef37c938215dfc65a9d3c9d839b5060fec103bd2345fa78e951",
    "win-x64/node.exe": "3602f2bb1a10f2cbab4c36886218a33c1ab3db87290e73b033c46c77147d0237"
}
LICENSE = "148eacf7863ef4329224a29398623077200a27194aa075569faf4a0a85566ca5"
ROOT = Path(__file__).resolve().parents[1]
PREFIX = "NiceAPI/"
INCLUDE = ("src", "public", "docs", "brand", "package.json", ".env.example", "README.md", "CHANGELOG.md",
           "README.en.md", "CONTRIBUTING.md", "SECURITY.md",
           "THIRD_PARTY_NOTICES.md", "NiceAPI.cmd", "NiceAPI-Demo.cmd", "scripts/demo.js",
           "scripts/demo-data.js", "scripts/provider.js", "scripts/backup.js", "scripts/migrate.js",
           "scripts/smoke.js", "scripts/check.js")

def git(*args):
    return check_output(["git", *args], cwd=ROOT)

def verified(file, expected):
    data = Path(file).read_bytes()
    if sha256(data).hexdigest() != expected:
        raise ValueError("Incorrect or unverified runtime input: " + str(file))
    return data


def committed(commit):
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
    return entries

def runtime(target, file, license_path):
    os_name, arch = target.split("-")
    if os_name == "windows":
        blob = "win-" + arch + "/node.exe"
        return blob, verified(file, HASHES[blob]), verified(license_path, LICENSE)
    suffix = "linux-" + arch + ".tar.xz" if os_name == "linux" else "darwin-" + arch + ".tar.gz"
    base = "node-v" + NODE + "-" + suffix.split(".")[0]
    archive = verified(file, HASHES[suffix])
    with tarfile.open(fileobj=BytesIO(archive), mode="r:*") as source:
        def read(name):
            info = source.getmember(base + "/" + name)
            if not info.isfile() or not 1 <= info.size <= 256 * 1024 * 1024:
                raise ValueError("Invalid upstream file " + name)
            return source.extractfile(info).read()
        node = read("bin/node")
        license_data = read("LICENSE")
        if sha256(license_data).hexdigest() != LICENSE:
            raise ValueError("Runtime license does not match the pinned release")
        return suffix, node, license_data


def write_zip(target, entries):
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


def write_tar(target, entries):
    with target.open("xb") as out, GzipFile(filename="", fileobj=out, mode="wb", mtime=0, compresslevel=6) as compressed:
        with tarfile.open(fileobj=compressed, mode="w|") as bundle:
            for key, data in sorted(entries.items()):
                item = TarInfo(PREFIX + key)
                item.mode = 0o755 if key in ("niceapi", "runtime/node") else 0o644
                item.size = len(data)
                bundle.addfile(item, BytesIO(data))
    with tarfile.open(target, "r|gz") as bundle:
        names = set()
        for item in bundle:
            key = item.name[len(PREFIX):]
            if (not item.name.startswith(PREFIX) or not item.isfile() or key in names or
                (key in ("niceapi","runtime/node") and item.mode != 0o755) or
                bundle.extractfile(item).read() != entries[key]):
                raise ValueError("Tar verification failed for " + key)
            names.add(key)
        if names != set(entries):
            raise ValueError("Missing files in archive")


def assemble(target_os, node, license_path, out):
    commit = git("rev-parse", "HEAD").strip().decode("ascii")
    entries = committed(commit)
    version = json.loads(entries["package.json"])["version"]
    if not re.fullmatch(r"\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.[1-9]\d*)?",version):
        raise ValueError("Unexpected package version")
    win = target_os.startswith("windows-")
    name = "NiceAPI-v" + version + "-" + target_os + (".zip" if win else ".tar.gz")
    target = out / name
    out.mkdir(parents=True, exist_ok=True)
    if target.exists():
        raise FileExistsError(target)
    blob, data, license_data = runtime(target_os, node, license_path)
    entries["runtime/LICENSE.txt"] = license_data
    if win:
        entries["runtime/node.exe"] = data
        entries["使用说明.txt"] = entries["docs/windows.md"].decode("utf8").replace("\n", "\r\n").encode("utf-8-sig")
    else:
        entries["runtime/node"] = data
        for launcher in ("NiceAPI.cmd", "NiceAPI-Demo.cmd"):
            del entries[launcher]
        entries["niceapi"] = git("show",commit + ":scripts/launch.sh")
    entries["BUILD.json"] = json.dumps({
        "version":version, "platform":target_os, "commit":commit, "runtime":"node-v"+NODE,
        "distribution_sha256":HASHES[blob],
        "sha256":{key:sha256(value).hexdigest() for key, value in sorted(entries.items())}
    }, indent=2, sort_keys=True).encode("utf8")
    (write_zip if win else write_tar)(target,entries)
    checksum = sha256(target.read_bytes()).hexdigest()
    print(name, len(entries), target.stat().st_size, checksum, flush=True)
    return checksum + "  " + name + "\n"


def inputs(cache, platform):
    system, arch = platform.split("-")
    if system == "windows":
        return cache / ("win-" + arch + "-node.exe")
    base = "node-v"+NODE+"-"
    suffix = "linux-"+arch+".tar.xz" if system == "linux" else "darwin-"+arch+".tar.gz"
    return cache / (base+suffix)


def main():
    choices = [s+"-"+a for s in ("windows","linux","macos") for a in ("x64","arm64")]
    parser = ArgumentParser()
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--out", type=Path, default=ROOT / "artifacts" / "dist")
    parser.add_argument("--target", choices=choices, nargs="+", default=choices)
    args = parser.parse_args()
    digest = args.out / "SHA256SUMS"
    if digest.exists():
        raise FileExistsError(digest)
    hashes = []
    for target in sorted(set(args.target)):
        hashes.append(assemble(target, inputs(args.cache,target), args.cache / "LICENSE", args.out))
    digest.write_bytes("".join(hashes).encode("ascii"))


if __name__ == "__main__":
    main()
