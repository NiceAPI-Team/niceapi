"""Build an allowlisted native release archive with bundled dependency notices."""
from argparse import ArgumentParser
from gzip import GzipFile, decompress
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from subprocess import check_output, run as execute
from zipfile import ZipFile, ZIP_DEFLATED, ZipInfo
import json
import os
import re
import struct
import tarfile
import tempfile
import time

ROOT = Path(__file__).resolve().parents[2]
os.chdir(ROOT)
VERSION = re.search(r'^version\s*=\s*"([^"]+)"', Path('Cargo.toml').read_text(), re.M)[1]
PLATFORMS = {'linux': 'linux', 'apple-darwin': 'macos', 'windows': 'windows'}
ARCH = {'aarch64': 'arm64', 'x86_64': 'x64'}
TARGETS = {f'{p}-{a}' for p in PLATFORMS.values() for a in ARCH.values()}


def run(*args):
    return check_output(args, text=True, encoding='utf-8').strip()


def target_name(host):
    os_name = next((name for part, name in PLATFORMS.items() if part in host), None)
    arch = ARCH.get(host.split('-')[0])
    if not os_name or not arch:
        raise ValueError('Unsupported native host ' + host)
    return f'{os_name}-{arch}'


def verify_binary(image, target):
    """Check the archive label against the compiled file, including MSVC deployment requirements."""
    os_name, arch = target.split('-')
    aarch64 = arch == 'arm64'
    machines = {'linux': (62, 183), 'macos': (0x01000007, 0x0100000C), 'windows': (0x8664, 0xAA64)}
    if os_name == 'linux':
        if image[:6] != b'\x7fELF\x02\x01':
            raise ValueError('Expected 64-bit little-endian ELF')
        machine, = struct.unpack_from('<H', image, 18)
    elif os_name == 'macos':
        magic, machine = struct.unpack_from('<II', image)
        if magic != 0xFEEDFACF:
            raise ValueError('Expected native 64-bit Mach-O')
    else:
        pe, = struct.unpack_from('<I', image, 60)
        if image[:2] != b'MZ' or image[pe:pe+4] != b'PE\0\0':
            raise ValueError('Expected a Windows PE file')
        machine, = struct.unpack_from('<H', image, pe + 4)
        # The loader stores imported DLL names as null-terminated ASCII in PE images.
        if re.search(rb'(?:vcruntime|msvcp|msvcr)\d[^.\0]{0,18}\.dll\0', image, re.I):
            raise ValueError('Windows archive requires a separate Visual C++ runtime. Build with +crt-static.')
    if machine != machines[os_name][aarch64]:
        raise ValueError('Wrong binary architecture for ' + target)


def notices(host, sql):
    metadata = json.loads(run('cargo', 'metadata', '--locked', '--offline', '--format-version', '1',
                              '--filter-platform', host, *(['--features', 'sql-store'] if sql else [])))
    sections = ['NiceAPI · Rust build dependencies and notices',
                'This inventory includes build and test dependencies for completeness.']
    license_pattern = re.compile(r'^(licen[cs]e|copying|notice|copyright|unlicense)', re.I)
    for pkg in sorted(metadata['packages'], key=lambda p: (p['name'], p['version'])):
        if not pkg['source']:
            continue
        path = Path(pkg['manifest_path']).parent
        files = [p for p in sorted(path.iterdir()) if license_pattern.match(p.name) and p.is_file()]
        if pkg.get('license_file') and Path(pkg['license_file']) not in files:
            item = (path / pkg['license_file']).resolve()
            if item.parent == path and item.is_file():
                files.append(item)
        sections.append(f"{pkg['name']} {pkg['version']} · {pkg['license']}\n"
                        f"https://crates.io/crates/{pkg['name']}/{pkg['version']}")
        for file in files:
            sections.append(file.name + '\n' + file.read_text(encoding='utf8', errors='replace').strip())
        if not files:
            sections.append('See the published crate and its repository for license text.')
    runtime = Path(run('rustc', '--print', 'sysroot')) / 'share/doc/rust/licenses'
    for file in sorted(runtime.glob('LICENSE-*')):
        if file.is_file():
            sections.append('Rust · ' + file.name + '\n' + file.read_text(encoding='utf8', errors='replace'))
    sections.append(decompress(Path('web/dist/licenses.txt.gz').read_bytes()).decode('utf8'))
    return ('\n\n' + '-' * 72 + '\n\n').join(sections).encode('utf8')


def checksums(directory):
    names = sorted(f'NiceAPI-v{VERSION}-{t}' + ('.zip' if t.startswith('windows-') else '.tar.gz')
                   for t in (*TARGETS, 'linux-x64-sql'))
    lines = []
    for name in names:
        path = directory / name
        if not path.is_file():
            raise ValueError('Incomplete release set, missing ' + name)
        lines.append(f'{sha256(path.read_bytes()).hexdigest()}  {name}\n')
    (directory / 'SHA256SUMS').write_bytes(''.join(lines).encode('ascii'))
    print('SHA256SUMS ·', len(names), 'archives')


def pack(out, target, sql=False):
    rust = run('rustc', '-vV')
    host = re.search(r'^host: (.+)$', rust, re.M)[1].strip()
    actual = target_name(host)
    if target and actual != target:
        raise ValueError(f'Expected native {target} runner, got {actual}')
    target = actual
    windows = target.startswith('windows-')
    name = 'niceapi.exe' if windows else 'niceapi'
    binary = Path(os.getenv('CARGO_TARGET_DIR', 'target')) / 'release' / name
    image = binary.read_bytes()
    verify_binary(image, target)
    if VERSION not in run(str(binary.resolve()), '--version'):
        raise ValueError('Binary does not match manifest')
    if ('--sql-import' in run(str(binary.resolve()), '--help')) != sql:
        raise ValueError('Binary feature set differs from requested package')
    revision = run('git', 'rev-parse', 'HEAD')
    epoch = int(run('git', 'show', '-s', '--format=%ct', 'HEAD'))
    meta = {'product': 'NiceAPI', 'version': VERSION, 'target': target, 'commit': revision,
            'features': ['sql-store'] if sql else [],
            'compiler': rust.splitlines()[0], 'host': host,
            'web': Path('web/dist/version').read_text(encoding='utf8').strip(),
            'sha256': sha256(image).hexdigest()}
    files = {name: image,
             'BUILD.json': (json.dumps(meta, indent=2) + '\n').encode('utf8'),
             'START.md': Path('scripts/rust/START.md').read_bytes(),
             'NOTICES.txt': notices(host, sql),
             'openapi.json': Path('gateway/openapi.json').read_bytes()}
    if sql:
        files['CLUSTER.md'] = Path('docs/cluster.md').read_bytes()
        target += '-sql'
    if windows:
        for title, arg in [('NiceAPI', ''), ('NiceAPI-Demo', ' --demo')]:
            files[title + '.cmd'] = (f'@echo off\r\nchcp 65001 >nul\r\nsetlocal\r\ncd /d "%~dp0"\r\n'
                                     f'"%~dp0niceapi.exe"{arg}\r\nif errorlevel 1 pause\r\n').encode('ascii')
    out.mkdir(exist_ok=True, parents=True)
    file = out / (f'NiceAPI-v{VERSION}-{target}' + ('.zip' if windows else '.tar.gz'))
    if windows:
        with ZipFile(file, 'w', compression=ZIP_DEFLATED) as arc:
            for path, data in sorted(files.items()):
                info = ZipInfo('NiceAPI/' + path, time.gmtime(epoch)[:6])
                arc.writestr(info, data, compress_type=ZIP_DEFLATED, compresslevel=9)
    else:
        with file.open('wb') as raw, GzipFile(filename='', fileobj=raw, mode='wb', mtime=epoch) as gz:
            with tarfile.open(fileobj=gz, mode='w') as arc:
                for path, data in sorted(files.items()):
                    info = tarfile.TarInfo('NiceAPI/' + path)
                    info.size, info.mtime = len(data), epoch
                    info.mode = 0o755 if path == name else 0o644
                    arc.addfile(info, BytesIO(data))
    with tempfile.TemporaryDirectory() as tmp:
        if windows:
            with ZipFile(file) as arc:
                arc.extractall(tmp)
        else:
            with tarfile.open(file, 'r:gz') as arc:
                # Only fixed, locally generated entries are present in this archive.
                for path in files:
                    member = arc.getmember('NiceAPI/' + path)
                    item = Path(tmp) / 'NiceAPI' / path
                    item.parent.mkdir(exist_ok=True)
                    item.write_bytes(arc.extractfile(member).read())
                    item.chmod(member.mode)
        root = Path(tmp) / 'NiceAPI'
        if any((root / n).read_bytes() != data for n, data in files.items()):
            raise ValueError('Package verification failed')
        print(run(str(root / name), '--version'))
        env = dict(os.environ, NICEAPI_BIN=str(root / name))
        execute(['node', '--test', '--test-reporter=spec', 'scripts/rust/package.test.mjs'],
                env=env, check=True)
    print(sha256(file.read_bytes()).hexdigest(), file.name)


if __name__ == '__main__':
    cli = ArgumentParser()
    cli.add_argument('--target', choices=sorted(TARGETS))
    cli.add_argument('--out', type=Path, default=Path('artifacts/rust-dist'))
    cli.add_argument('--checksums', action='store_true')
    cli.add_argument('--sql', action='store_true')
    args = cli.parse_args()
    if args.checksums:
        checksums(args.out)
    else:
        pack(args.out, args.target, args.sql)
