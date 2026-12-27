import {version} from './version.js';
import http from 'node:http';
import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { check, Fault, str } from './lib.js';

const blocked = new BlockList();
for (const item of ['0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16','172.16.0.0/12','192.0.0.0/24','192.0.2.0/24','192.88.99.0/24','192.168.0.0/16','198.18.0.0/15','198.51.100.0/24','203.0.113.0/24','224.0.0.0/4','240.0.0.0/4','2001::/23','2001:db8::/32','2002::/16','3fff::/20']) {
  const [ip, bits] = item.split('/');
  blocked.addSubnet(ip, Number(bits), isIP(ip) === 6 ? 'ipv6' : 'ipv4');
}
const public6 = new BlockList();
public6.addSubnet('2000::', 3, 'ipv6');
export function publicAddress(ip) {
  if (isIP(ip) === 4) return !blocked.check(ip, 'ipv4');
  return isIP(ip) === 6 && public6.check(ip, 'ipv6') && !blocked.check(ip, 'ipv6');
}
function hostname(url) { return url.hostname.replace(/^\[|\]$/g, ''); }
export function baseURL(input, allowed = new Set()) {
  let url;
  try { url = new URL(str(input, 'Base URL', 500)); } catch { throw new Fault(400, 'invalid_url', '请输入完整的上游地址'); }
  check(['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash && !/[?#\\]/.test(input),
    '地址不能包含用户名、密码、查询参数或片段');
  const host = hostname(url);
  if (!allowed.has(url.origin)) {
    check(url.protocol === 'https:', '外部地址必须使用 HTTPS，本地服务请配置 NICEAPI_ALLOW_ORIGINS', 'unsafe_url');
    check(isIP(host) ? publicAddress(host) : host.includes('.') && !/(^|\.)localhost\.?$|\.local\.?$/i.test(host), '该地址不在允许范围内', 'unsafe_url');
  }
  return url.href.replace(/\/+$/, '');
}
export async function target(url, allowed, signal) {
  const host = hostname(url);
  if (isIP(host)) return { address: host, family: isIP(host) };
  const addresses = await new Promise((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    signal.throwIfAborted();
    signal.addEventListener('abort', cancel, { once: true });
    lookup(host, { all: true, order: 'ipv4first' }).then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
  });
  check(addresses.length && (allowed.has(url.origin) || addresses.every(a => publicAddress(a.address))), '域名解析至未授权地址', 'unsafe_url', 422);
  return addresses[0];
}
export function client(allowed = new Set(), demo = false) {
  const agents = {
    'http:': new http.Agent({ keepAlive: true, maxSockets: 128, maxFreeSockets: 8, timeout: 30000 }),
    'https:': new https.Agent({ keepAlive: true, maxSockets: 128, maxFreeSockets: 8, timeout: 30000 })
  };
  return {
    close() { for (const a of Object.values(agents)) a.destroy(); },
    async send(channel, apiKey, path, body, signal) {
      const base = baseURL(channel.url, allowed);
      check(path.startsWith('/') && !path.includes('..') && !path.startsWith('//'), '上游路径无效');
      const url = new URL(base + path);
      check(url.origin === new URL(base).origin && (!demo || allowed.has(url.origin)), '演示模式仅连接内置模拟上游', 'blocked_origin', 403);
      // Validate all resolved addresses, then connect to the selected one without
      // a second lookup. Preserve the original hostname for TLS and Host.
      const pinned = await target(url, allowed, signal);
      const headers = { accept: 'application/json, text/event-stream', 'accept-encoding': 'identity', 'user-agent': 'NiceAPI/'+version };
      if (channel.provider === 'anthropic') {
        if (apiKey) headers['x-api-key'] = apiKey;
        headers['anthropic-version'] = '2023-06-01';
      } else if (channel.provider === 'gemini') {
        if (apiKey) headers['x-goog-api-key'] = apiKey;
      } else if (apiKey) headers.authorization = 'Bearer ' + apiKey;
      const form=body instanceof FormData?new Response(body):null;
      const payload=form?Buffer.from(await form.arrayBuffer()):body==null?null:Buffer.from(JSON.stringify(body));
      if (payload) {
        headers['content-type'] = form?form.headers.get('content-type'):'application/json';
        if(form||path==='/audio/speech')headers.accept='*/*';
        headers['content-length'] = payload.length;
      }
      return new Promise((resolve, reject) => {
        const transport = url.protocol === 'https:' ? https : http;
        const req = transport.request(url, {
          method: payload ? 'POST' : 'GET', headers, signal, agent: agents[url.protocol],
          family: pinned.family, autoSelectFamily: false,
          lookup: (_host, _opts, cb) => cb(null, pinned.address, pinned.family)
        }, resolve);
        req.on('error', reject);
        req.end(payload);
      });
    }
  };
}
export async function readBuffer(stream, max = 8 * 1024 * 1024) {
  const parts = [];
  let bytes = 0;
  for await (const part of stream) {
    bytes += part.length;
    if (bytes > max) throw new Fault(413, 'payload_too_large', '数据大小超过限制');
    parts.push(part);
  }
  return Buffer.concat(parts, bytes).toString('utf8');
}
export async function upstreamJSON(res) {
  try { return JSON.parse(await readBuffer(res, 24 * 1024 * 1024)); }
  catch { throw new Fault(502, 'invalid_response', '上游未返回有效的 JSON'); }
}
export async function discover(ctx, channel) {
  const secret = ctx.db.vault.open(channel.secret, channel.id);
  const tic = Date.now();
  try {
    const res = await ctx.client.send(channel, secret, '/models', null, AbortSignal.timeout(Math.min(15000, channel.timeout * 1000)));
    if (res.statusCode !== 200) {
      res.destroy();
      throw new Fault(502, 'discovery_failed', '上游模型列表返回 HTTP ' + res.statusCode + '，也可手动配置模型');
    }
    const data = await upstreamJSON(res);
    const items=data?.data??data?.models;
    check(!data?.error&&Array.isArray(items),'上游未返回有效模型列表','invalid_model_list',502);
    const names=items.map(m=>m?.id||m?.name).filter(n=>typeof n==='string').map(n=>n.replace(/^models\//,'')).filter(n=>n&&n.length<151);
    check(!items.length||names.length,'上游返回的模型标识无效','invalid_model_list',502);
    return { latency: Date.now() - tic, models: [...new Set(names)].sort().slice(0, 2000) };
  } catch (e) {
    if (e instanceof Fault) throw e;
    throw new Fault(502, 'connection_failed', '连接上游失败，请检查服务地址、证书和网络');
  }
}
