import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, resolve, join, relative, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { version } from '../src/version.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = name => readFileSync(resolve(root, name), 'utf8');
const stripCode = s => s.replace(/^```[\s\S]*?^```[ \t]*$/gm, '');
const slug = text => text.toLowerCase().trim().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');

test('local handbook links, screenshots and section references resolve with exact case', () => {
  const docs = ['', 'brand', 'docs'].flatMap(dir => readdirSync(join(root, dir))
    .filter(name => name.endsWith('.md')).map(name => join(dir, name)));
  for (const file of docs) {
    const body = stripCode(read(file));
    for (const link of body.matchAll(/\]\(([^)\s]+)\)|(?:href|src|srcset)="([^"]+)"/g)) {
      const dest = link[1] || link[2];
      if (/^https?:\/\//.test(dest)) continue;
      const [path, anchor] = decodeURIComponent(dest).split('#');
      const filename = path ? resolve(root, dirname(file), path) : resolve(root, file);
      const local = relative(root, filename);
      assert.ok(!local.startsWith('..') && !isAbsolute(local), file + ' → ' + dest);
      assert.ok(existsSync(filename), file + ' → ' + dest);
      let cwd = root;
      for (const segment of local.split(sep)) {
        assert.ok(readdirSync(cwd).includes(segment), file + ' → ' + dest);
        cwd = join(cwd, segment);
      }
      if (!anchor) continue;
      assert.ok(statSync(filename).isFile());
      const sections = Array.from(stripCode(read(local)).matchAll(/^#{1,6} (.+)$/gm), m => slug(m[1]));
      assert.ok(sections.includes(anchor), file + ' → ' + dest);
    }
  }
});

test('Alpha documentation links both languages to the actual release tag and platform guide', () => {
  for (const name of ['README.md', 'README.en.md', 'docs/releases.md', 'CHANGELOG.md']) {
    const body = read(name);
    assert.ok(body.includes('v' + version), name);
    if (name.startsWith('README')) {
      assert.ok(body.includes('https://github.com/NiceAPI-Team/niceapi/releases/tag/v' + version));
      assert.ok(body.includes('SHA256SUMS'));
      assert.ok(body.includes('NiceAPI-Demo.cmd'));
      assert.ok(body.includes('./niceapi demo'));
    }
  }
});
