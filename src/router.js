import { createHash } from 'node:crypto';
import { invoice } from './money.js';
import { now } from './lib.js';

// Lower scores go first. Exponential races sample weighted candidates
// without replacement, so retry never chooses an already-tried channel.
export class Router {
  constructor(random = Math.random, clock = now) {
    this.random = random;
    this.clock = clock;
    this.stats = new Map();
  }
  state(id) {
    if (!this.stats.has(id)) this.stats.set(id, { inFlight: 0, failures: 0, until: 0, latency: null, last: 0, half: false });
    return this.stats.get(id);
  }
  health(id) {
    const s = this.state(id);
    const state = s.until > this.clock() ? 'cooling' : s.until ? 'probe' : s.failures ? 'degraded' : s.last ? 'healthy' : 'unknown';
    return { ...s, state };
  }
  clear(id) {
    const s = this.state(id);
    this.stats.set(id, { inFlight: s.inFlight, failures: 0, until: 0, latency: null, last: 0, half: false });
  }
  plan(model, lanes, { seed = '', sample = { input: 1000, output: 300 }, filter = () => true, preview = false } = {}) {
    const rows = lanes.map(lane => {
      const { target, weight, channel, priority, upstream, cost } = lane;
      const h = this.health(channel);
      const reason = !target?.enabled ? 'disabled' : !weight ? 'zero_weight' : !filter(target) ? 'protocol' :
        h.state === 'cooling' || h.half ? 'cooling' : h.inFlight >= target.parallel ? 'busy' : '';
      const rand = model.policy === 'sticky' && seed ? (createHash('sha256').update(seed + ':' + channel).digest().readUInt32BE() + 1) / 4294967297 : preview ? 0.5 : this.random();
      const latency = h.latency ?? 850;
      const estimate = cost ? invoice(cost, sample).amount : null;
      let effective = weight;
      if (model.policy === 'balanced') effective /= (h.inFlight + 1) * (1 + h.failures) * Math.sqrt(Math.max(50, latency));
      const score = effective ? -Math.log(Math.max(1e-12, rand)) / effective : Infinity;
      const rank = model.policy === 'cost' ? estimate : model.policy === 'latency' ? latency * (1 + h.inFlight / 3) : 0;
      return { channel, upstream, priority, weight, reason, latency: h.latency, inFlight: h.inFlight, estimate, score, rank, effective };
    });
    rows.sort((a,b) => Number(!!a.reason) - Number(!!b.reason) || b.priority - a.priority || a.rank - b.rank || a.score - b.score);
    const top = rows.find(x => !x.reason);
    const pool = rows.filter(x => !x.reason && x.priority === top.priority && x.rank === top.rank);
    const total = pool.reduce((sum, x) => sum + x.effective, 0);
    return rows.map(({ effective, score, rank, ...row }) => ({
      ...row, share: row.reason || !top || row.priority !== top.priority || rank !== top.rank ? 0 :
        (model.policy === 'sticky' && seed ? +(row.channel === top.channel) : effective / total)
    }));
  }
  acquire(channel) {
    const s = this.state(channel.id);
    if (s.until > this.clock() || s.half || s.inFlight >= channel.parallel) return false;
    s.inFlight++;
    if (s.until) s.half = true;
    return true;
  }
  finish(id, kind, ms, retryAfter = 0) {
    const s = this.state(id);
    s.inFlight = Math.max(0, s.inFlight - 1);
    s.half = false;
    if (kind === 'cancel' || kind === 'ignore') return;
    s.last = this.clock();
    if (kind === 'ok') {
      s.failures = 0;
      s.until = 0;
      s.latency = Math.round(s.latency == null ? ms : s.latency * 0.75 + ms * 0.25);
    } else {
      s.failures++;
      if (s.failures >= 3 || retryAfter > 0 || s.until) {
        const delay = retryAfter || 5000 * 2 ** Math.min(6, Math.max(0, s.failures - 3));
        s.until = this.clock() + Math.min(300000, Math.max(1000, delay));
      }
    }
  }
}
