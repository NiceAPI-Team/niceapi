import { randomBytes, createHash, timingSafeEqual, createCipheriv, createDecipheriv, scrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export class Fault extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    Object.assign(this, { status, code, ...extra });
  }
}
export function check(value, message, code = 'invalid_request', status = 400) {
  if (!value) throw new Fault(status, code, message);
}
export function record(o) {
  check(o && typeof o === 'object' && !Array.isArray(o), '需要一个 JSON 对象');
  return o;
}
export function str(value, name, max = 80, min = 1) {
  check(typeof value === 'string' && !/[\x00-\x1f\x7f]/.test(value), name + ' 格式无效');
  const s = value.trim();
  check(s.length >= min && s.length <= max, name + ' 长度需在 ' + min + ' 到 ' + max + ' 之间');
  return s;
}
export function integer(value, name, low = 0, high = 1000000) {
  check(Number.isSafeInteger(value) && low <= value && value <= high, name + ' 需为 ' + low + ' 到 ' + high + ' 之间的整数');
  return value;
}
export function choice(value, allowed, name) {
  check(allowed.includes(value), name + ' 可选 ' + allowed.join(' / '));
  return value;
}
export function flag(value, fallback = true) {
  if (value === undefined) return fallback;
  check(typeof value === 'boolean', '开关值必须为布尔值');
  return value;
}
export function list(value, max, field) {
  check(Array.isArray(value) && value.length <= max, field + ' 必须为列表，最多 ' + max + ' 项');
  return value;
}
export function uniq(arr, name) {
  check(new Set(arr).size === arr.length, name + ' 不得重复');
  return arr;
}
export function modelName(value) {
  const s = str(value, '模型标识', 150);
  check(/^[a-zA-Z0-9][a-zA-Z0-9@+_.:/-]*$/.test(s) && !s.includes('..') && !s.includes('//'), '模型标识只接受字母、数字和 @+_.:/-');
  return s;
}
export const rand = (n = 24) => randomBytes(n).toString('base64url');
export const id = prefix => prefix + '_' + rand(12);
export const sha = s => createHash('sha256').update(s).digest('hex');
export const same = (a, b) => typeof a === 'string' && typeof b === 'string' && timingSafeEqual(Buffer.from(sha(a)), Buffer.from(sha(b)));
export const json = JSON.stringify;
export const parse = JSON.parse;
export const now = () => Date.now();
export const day = 86400000;

export function secretKey(dir, supplied) {
  if (supplied !== undefined) {
    check(/^[A-Za-z0-9_-]{43}$/.test(supplied) && Buffer.from(supplied, 'base64url').length === 32, 'NICEAPI_MASTER_KEY 必须是 32 字节的 base64url 密钥');
    return Buffer.from(supplied, 'base64url');
  }
  const file = join(dir, 'master.key');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!existsSync(file)) {
    if (existsSync(join(dir, 'niceapi.sqlite'))) throw new Error('已有数据库缺少主密钥。请恢复原 master.key 或设置原 NICEAPI_MASTER_KEY。');
    writeFileSync(file, randomBytes(32), { flag: 'wx', mode: 0o600 });
  }
  const bytes = readFileSync(file);
  check(bytes.length === 32, '主密钥文件无效');
  return bytes;
}

export function vault(key) {
  return {
    seal(value, label) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(label));
      const ct = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), ct]).toString('base64url');
    },
    open(encoded, label) {
      const buf = Buffer.from(encoded, 'base64url');
      const cipher = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
      cipher.setAAD(Buffer.from(label));
      cipher.setAuthTag(buf.subarray(12, 28));
      return Buffer.concat([cipher.update(buf.subarray(28)), cipher.final()]).toString('utf8');
    }
  };
}

const derive = promisify(scrypt);
let running = 0;
export async function passwordHash(password, salt = rand(16)) {
  check(typeof password === 'string' && password.length >= 12 && password.length <= 256, '密码需为 12–256 个字符');
  check(running < 2, '登录请求过多，请稍后重试', 'busy', 429);
  running++;
  try {
    const raw = await derive(password, salt, 64, { N: 1 << 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });
    return salt + ':' + raw.toString('base64url');
  } finally { running--; }
}
export async function matchesPassword(password, stored) {
  const candidate = await passwordHash(password, stored?.split(':')[0] || rand(16));
  return same(candidate, stored);
}

// Date filters and budgets share the same, explicitly selected calendar.
const calendar = new Map();
const boundaries = new Map();
export function dateKey(time, zone) {
  let fmt = calendar.get(zone);
  if (!fmt) {
    try {
      fmt = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
    } catch { throw new Fault(400, 'invalid_timezone', '请输入 IANA 时区，例如 Asia/Shanghai'); }
    if (calendar.size < 64) calendar.set(zone, fmt);
  }
  const fields = Object.fromEntries(fmt.formatToParts(time).map(p => [p.type, p.value]));
  return [fields.year, fields.month, fields.day].join('-');
}
export function periodStart(time, zone, mode = 'month') {
  if (mode === 'lifetime') return 0;
  const date = dateKey(time, zone);
  if(mode==='week'){
    const monday=new Date(date+'T00:00:00Z');
    monday.setUTCDate(monday.getUTCDate()-(monday.getUTCDay()+6)%7);
    return dateStart(monday.toISOString().slice(0,10),zone);
  }
  const threshold = mode === 'month' ? date.slice(0, 8) + '01' : date;
  return dateStart(threshold, zone);
}
export function dateStart(date, zone) {
  const utc = Date.parse(date + 'T00:00:00Z');
  check(Number.isFinite(utc) && new Date(utc).toISOString().slice(0, 10) === date, '日期无效');
  const key = zone+'|'+date;
  if (boundaries.has(key)) return boundaries.get(key);
  // Binary search also handles daylight-saving transitions at local midnight.
  let lo = utc - day * 2, hi = utc + day * 2;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (dateKey(mid, zone) < date) lo = mid + 1;
    else hi = mid;
  }
  if (boundaries.size>=512) boundaries.delete(boundaries.keys().next().value);
  boundaries.set(key,lo);
  return lo;
}
