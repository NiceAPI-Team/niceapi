import { useState } from 'react'
import {
  ArrowRight,
  Cable,
  CheckCircle2,
  ChevronDown,
  ArrowLeftRight,
  KeyRound,
  Terminal,
  TriangleAlert,
  X,
} from 'lucide-react'
import { errorText, useSite } from './brain'
import { baseURL, callURL, CopyAction } from './connect'
import { type Key, type Model, number } from './data'
import { blockedBy, checkRoute, type Result, suitable } from './preflight'
import { B, IconBtn, Logo, Select } from './ui'

function CheckConnection({ m, keys, close }: { m: Model; keys: Key[]; close: () => void }) {
  const { s, workspace, pop } = useSite()
  const [selected, select] = useState(''),
    [busy, pending] = useState(false)
  const [result, show] = useState<Result>(),
    [problem, fail] = useState('')
  const k = keys.find((item) => item.id === selected) || keys[0]
  const issue = problem || blockedBy(result)
  async function run() {
    if (busy || !k) return
    pending(true)
    fail('')
    show(undefined)
    try {
      show(await checkRoute(m, s.project, k.id))
    } catch (e) {
      fail(errorText(e))
    } finally {
      pending(false)
    }
  }
  return (
    <div className="home-check">
      <div className="home-check-fields">
        {k ? (
          <>
            <Select
              label="接入检查密钥"
              options={Object.fromEntries(keys.map((it) => [it.id, it.name + ' · ' + it.prefix]))}
              value={k.id}
              onChange={(id) => {
                select(id)
                fail('')
                show(undefined)
              }}
              disabled={busy}
            />
            <B icon={Cable} onClick={run} variant="soft" busy={busy}>
              {result || issue ? '重新检查' : '检查接入'}
            </B>
          </>
        ) : (
          <B icon={KeyRound} variant="soft" onClick={() => pop('key')}>
            新建密钥
          </B>
        )}
        <div className="home-check-feedback" role="status" data-state={issue ? 'warn' : result ? 'pass' : ''}>
          {issue ? (
            <>
              <b>
                <TriangleAlert size={15} />
                {issue}
              </b>
              <small>仅核对示例配置，未产生费用</small>
            </>
          ) : result ? (
            <>
              <b>
                <CheckCircle2 size={15} />
                配置可用
              </b>
              <small>
                样例约 {number(result.input_estimate)} tokens · 最多预留 {result.reserve} 美元 · 未扣费
              </small>
            </>
          ) : k ? (
            <>
              <b>免费检查示例请求</b>
              <small>核对模型权限、可用额度和线路，不调用上游</small>
            </>
          ) : (
            <>
              <b>当前模型还没有可用密钥</b>
              <small>创建后请保存密钥原文，它只会显示一次</small>
            </>
          )}
        </div>
        <button
          type="button"
          className="home-check-next"
          onClick={() => workspace('lab/' + encodeURIComponent(m.id))}
        >
          接口调试 <ArrowRight size={14} />
        </button>
        <IconBtn icon={X} label="收起接入检查" onClick={close} />
      </div>
    </div>
  )
}

export default function HomeConnect() {
  const { s, workspace, profile, readOnly } = useSite()
  const [selected, select] = useState(''),
    [full, toggle] = useState(false),
    [open, expand] = useState(false)
  const all = s.models.filter((m) => m.enabled && m.available !== false)
  const m =
    all.find((x) => x.id === selected) ||
    all.find((x) => profile.favorites.includes(x.id)) ||
    all.find((x) => x.id === s.desk?.recent[0]?.model) ||
    all.find((x) => x.kind === 'chat') ||
    all[0]
  if (readOnly || !m) return null
  const realtime = m.kind === 'realtime'
  const address = full || realtime ? callURL(m) : baseURL(),
    keys = suitable(s, m)
  const hasKey = !!keys.length
  return (
    <section className="connect-home box" aria-label="应用接入">
      <div className="home-link">
        <span className="home-terminal">
          <Terminal size={20} />
        </span>
        <div className="home-link-field">
          {realtime ? (
            <small>
              会话地址 <span>WebSocket</span>
            </small>
          ) : (
            <button
              className="home-toggle-path"
              type="button"
              aria-label={full ? '切换到根地址' : '切换到完整调用地址'}
              title={full ? '切换到根地址' : '切换到完整调用地址'}
              onClick={() => toggle((v) => !v)}
            >
              {full ? '调用地址' : '根地址'} <span>{full ? 'Endpoint' : 'Base URL'}</span>
              <ArrowLeftRight size={12} />
            </button>
          )}
          <code title={address}>{address}</code>
        </div>
        <CopyAction
          text={address}
          label={realtime ? '复制 WebSocket 地址' : full ? '复制调用地址' : '复制根地址'}
          variant="home-mini"
        />
        <i />
        <div className="home-link-field home-connect-model">
          <small>
            模型名 <span>Model</span>
          </small>
          <Select
            value={m.id}
            options={Object.fromEntries(all.map((x) => [x.id, x.id]))}
            label="工作台接入模型"
            onChange={select}
            displayValue={
              <>
                <Logo name={m.logo} size={18} />
                <span title={m.id}>{m.id}</span>
              </>
            }
          />
        </div>
        <CopyAction text={m.id} label="复制模型名" variant="home-mini" />
        <button
          type="button"
          className="home-guide-action"
          onClick={() => workspace('start/' + encodeURIComponent(m.id))}
        >
          配置示例 <ArrowRight size={14} />
        </button>
        {realtime ? (
          <button
            className="home-link-toggle"
            type="button"
            onClick={() => workspace('lab/' + encodeURIComponent(m.id))}
          >
            <Terminal size={16} /> 本机接入
          </button>
        ) : (
          <button
            className="home-link-toggle"
            type="button"
            aria-expanded={open}
            onClick={() => expand(!open)}
          >
            {hasKey ? <Cable size={16} /> : <KeyRound size={16} />}
            {hasKey ? '接入检查' : '配置密钥'} <ChevronDown size={14} />
          </button>
        )}
      </div>
      {!realtime && open && (
        <CheckConnection
          key={[s.project, m.id, m.priceId, ...keys.map((k) => k.id + k.version)].join('/')}
          m={m}
          keys={keys}
          close={() => expand(false)}
        />
      )}
    </section>
  )
}
