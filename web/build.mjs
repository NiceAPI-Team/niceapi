import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import * as es from 'esbuild'
import { compile } from '@tailwindcss/node'
import { fileURLToPath } from 'node:url'
process.chdir(fileURLToPath(new URL('.', import.meta.url)))
const read = (n) => fs.readFileSync(n, 'utf8')
const deps = './node_modules'
const toURI = (s) =>
  'data:image/svg+xml,' +
  encodeURIComponent(s.trim())
    .replaceAll('%20', ' ')
    .replaceAll('%3D', '=')
    .replaceAll('%2F', '/')
    .replaceAll('%3A', ':')
    .replaceAll('%2C', ',')
const files = fs.readdirSync('src')
const vi = 'brand/'
const brand = {}
for (const name of [
  '01-Logo/lockup',
  '01-Logo/reverse',
  '01-Logo/mark',
  '03-Transparent/ribbon',
  '02-Art/current',
  '03-Transparent/weave',
  '03-Transparent/white-trace',
]) {
  const id = name.split('/')[1]
  brand[id] = toURI(read(vi + name + '.svg'))
}
const family = [
  'openai',
  'claude',
  'gemini',
  'deepseek',
  'kimi',
  'qwen',
  'grok',
  'mistral',
  'zhipu',
  'elevenlabs',
  'flux',
  'cohere',
  'google',
  'meta',
  'perplexity',
  'bytedance',
  'anthropic',
]
for (const id of family) {
  const base = deps + '/@lobehub/icons-static-svg/icons/' + id
  const doc = read(base + (fs.existsSync(base + '-color.svg') ? '-color.svg' : '.svg'))
  if (/<script|xlink:href="https?:/i.test(doc)) throw Error(id)
  brand[id] = toURI(doc.replaceAll('currentColor', '#111322'))
}
const raw = read('libraries.css')
const sheet = await compile(raw, { base: process.cwd(), onDependency() {} })
const candidates = new Set(
  files
    .filter((f) => f.endsWith('tsx'))
    .flatMap((f) => read('src/' + f).split(/[^\w:-]+/g))
    .filter(
      (v) =>
        v.length &&
        /^(?:[a-z0-9]+:)?(flex|block|grid|inline|hidden|w-|max-|min-|h-|text-|mt-|mb-|gap-|p-|ml-|mr-|font-|justify-|items-|rounded|wrap|grow|shrink|truncate|overflow-|self-|cursor-|sr-|whitespace-|relative|fixed|transition|text-|space-|opacity-)/.test(
          v,
        ),
    ),
)
const util = sheet.build([...candidates])
const css =
  util +
  '\n' +
  read(vi + '06-Tokens/niceapi.css') +
  '\n' +
  files
    .filter((f) => f.endsWith('.css'))
    .sort()
    .map((f) => read('src/' + f))
    .join('\n')
const styles = es.transformSync(css, {
  loader: 'css',
  minify: true,
  legalComments: 'inline',
  charset: 'utf8',
  target: 'chrome120',
}).code
const js = await es.build({
  absWorkingDir: process.cwd(),
  entryPoints: { app: 'src/main.tsx' },
  outdir: 'dist',
  chunkNames: 'module-[hash]',
  splitting: true,
  bundle: true,
  write: false,
  platform: 'browser',
  target: 'es2022',
  format: 'esm',
  jsx: 'automatic',
  charset: 'utf8',
  legalComments: 'inline',
  minify: true,
  treeShaking: true,
  metafile: true,
  define: { 'process.env.NODE_ENV': '"production"', __ASSETS__: JSON.stringify(brand) },
})
const parts = Object.keys(js.metafile.inputs)
  .filter((n) => n.startsWith('node_modules/'))
  .map((n) =>
    n
      .split('/')
      .slice(0, n.startsWith('node_modules/@') ? 3 : 2)
      .join('/'),
  )
const licenses =
  [
    ...new Set([
      ...parts,
      'node_modules/basecoat-css',
      'node_modules/@heroui/styles',
      'node_modules/tailwindcss',
      'node_modules/tw-animate-css',
      'node_modules/@lobehub/icons-static-svg',
    ]),
  ]
    .map((dir) => {
      const license = fs.readdirSync(dir).find((f) => /^licen[cs]e(\.md|\.txt)?$/i.test(f))
      const pkg = JSON.parse(read(dir + '/package.json'))
      return (
        pkg.name +
        ' ' +
        pkg.version +
        ' ' +
        pkg.license +
        '\n' +
        (license
          ? read(dir + '/' + license)
          : pkg.name.includes('lobehub')
            ? 'Copyright (c) LobeHub. MIT License. https://github.com/lobehub/lobe-icons'
            : '')
      )
    })
    .join('\n\n') +
  '\n\n' +
  read('../THIRD_PARTY_NOTICES.md')

const code = Object.fromEntries(
  js.outputFiles.map((file) => [file.path.split(/[\\/]/).at(-1), file.contents]),
)
const modules = Object.keys(code)
  .filter((k) => k !== 'app.js')
  .sort()
if (!code['app.js'] || !modules.every((k) => /^module-[A-Z0-9]{8}\.js$/.test(k)))
  throw new Error('Unexpected output name')
const initial = new Set()
function follow(path) {
  const name = path.split('/').at(-1)
  if (initial.has(name)) return
  initial.add(name)
  for (const imp of js.metafile.outputs[path].imports) {
    if (!imp.external && imp.kind !== 'dynamic-import') follow(imp.path)
  }
}
follow('dist/app.js')
if (process.env.NICEAPI_WEB_REPORT === '1') {
  for (const name of initial) {
    const file = js.metafile.outputs['dist/' + name]
    const groups = {}
    for (const [path, meta] of Object.entries(file.inputs)) {
      const key = path.startsWith('src/')
        ? path
        : path
            .split('/')
            .slice(1, path.startsWith('node_modules/@') ? 3 : 2)
            .join('/')
      groups[key] = (groups[key] || 0) + meta.bytesInOutput
    }
    const top = Object.entries(groups)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([n, b]) => n + ':' + Math.round(b / 1024))
    console.log(name, Math.round(gzipSync(code[name], { level: 9 }).length / 1024) + 'kB gz', top.join(' '))
  }
}
const preload = [...initial]
  .filter((k) => k !== 'app.js')
  .map((k) => `<link rel="modulepreload" href="/${k}">`)
  .join('')
const hash = createHash('sha256').update(styles)
for (const k of Object.keys(code).sort()) hash.update(k).update(code[k])
const version = hash.digest('hex').slice(0, 14)
const html = `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="color-scheme" content="light dark"><meta name="theme-color" content="#ffffff"><meta name="description" content="NiceAPI · 让每一次调用，都更好。一个接口连接多种 AI 模型。"><title>NiceAPI</title><link rel="icon" href="/mark.svg"><link rel="stylesheet" href="/app.css?v=${version}">${preload}<script type="module" src="/app.js?v=${version}"></script></head><body><div id="root"></div><noscript>请启用 JavaScript 使用 NiceAPI 控制台。</noscript></body></html>`
fs.mkdirSync('dist', { recursive: true })
let total = 0,
  firstLoad = 0
for (const [file, data] of Object.entries({
  'index.html': html,
  ...code,
  'app.css': styles,
  'mark.svg': read(vi + '01-Logo/mark.svg'),
  'licenses.txt': licenses,
  'qrcode.js': read('../public/qrcode.js'),
})) {
  const packed = gzipSync(data, { level: 9 })
  if (file !== 'licenses.txt' && file !== 'qrcode.js') total += packed.length
  if (initial.has(file)) firstLoad += packed.length
  fs.writeFileSync('dist/' + file + '.gz.tmp', packed)
  fs.renameSync('dist/' + file + '.gz.tmp', 'dist/' + file + '.gz')
}
fs.writeFileSync('dist/modules.txt', modules.join('\n') + '\n')
fs.writeFileSync('dist/version', version)
console.log(
  'Initial JS',
  firstLoad,
  'bytes gzip in',
  initial.size,
  'files,',
  modules.length + 1 - initial.size,
  'deferred',
)
console.log('NiceAPI web', version, Math.round(total / 1024) + ' KiB gzip')
