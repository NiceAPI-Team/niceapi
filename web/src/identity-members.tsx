import { useState, useRef } from 'react'
import { FileJson2, ChevronRight, CheckCircle2, ArrowLeft, FileInput } from 'lucide-react'
import { useSite, api, useAction } from './brain'
import { B, CopyButton, Field, Hint, Label, Overlay, Select } from './ui'
import { Form, Input } from './common'
import type { Overview } from './identity-hub'

type Item = { id: string; name: string; quota: string; usedQuota?: string; requests?: string }
type Pack = { format: 'niceapi.members/v1'; source: string; quotaPerUsd: number; members: Item[] }
const states = {
  new: '待迁入',
  exists: '已迁入',
  taken: '账号重名',
  changed: '原记录已变',
  invalid: '名称不合规',
}
type Result = {
  credit: string
  pending: boolean
  new: number
  existing: number
  blocked: number
  review: string
  applied: boolean
  rows: { id: string; name: string; amount: string; rounded: boolean; state: keyof typeof states }[]
}
const command =
  'niceapi --migrate-members old.db --source=studio --quota-per-usd=N --out=members.niceapi.json'
function parse(raw: string): Pack {
  let v
  try {
    v = JSON.parse(raw)
  } catch {
    throw new Error('请使用 NiceAPI 离线工具生成的成员清单。')
  }
  const fields = (obj: unknown, keys: string[]) =>
    obj && typeof obj === 'object' && Object.keys(obj).every((k) => keys.includes(k))
  if (
    !fields(v, ['format', 'source', 'quotaPerUsd', 'members']) ||
    v.format !== 'niceapi.members/v1' ||
    typeof v.source !== 'string' ||
    !Number.isSafeInteger(v.quotaPerUsd) ||
    !Array.isArray(v.members) ||
    v.members.length < 1 ||
    v.members.length > 64 ||
    !v.members.every(
      (r: Item) =>
        fields(r, ['id', 'name', 'quota', 'usedQuota', 'requests']) &&
        typeof r.name === 'string' &&
        [r.id, r.quota, r.requests ?? '0', r.usedQuota ?? '0'].every(
          (k) => typeof k === 'string' && /^\d{1,19}$/.test(k),
        ),
    )
  )
    throw new Error('文件格式或成员字段不符合要求，请先在旧站离线转换。原始文件不会上传。')
  return v
}
export default function MemberImport({ data, close }: { data: Overview; close: () => void }) {
  const { s, workspace } = useSite()
  const { run, busy, error, fail } = useAction()
  const [template, pick] = useState(data.policies[0]?.id || '')
  const rule = data.policies.find((x) => x.id === template)
  const [pack, set] = useState<Pack>()
  const [result, show] = useState<Result>()
  const file = useRef<HTMLInputElement>(null)
  const admin = data.accounts.find((x) => x.id === s.viewerId)
  const open = async (f: File) => {
    set(undefined)
    show(undefined)
    fail('')
    if (f.size > 32768 || !f.name.toLowerCase().endsWith('.niceapi.json'))
      throw new Error('请选择不超过 32 KiB 的 .niceapi.json 清单。')
    set(parse(await f.text()))
  }
  const analyze = () =>
    run(
      async () => show(await api<Result>('identity/members/preview', { manifest: pack, template })),
      '',
      false,
    )
  const apply = (form: FormData) =>
    run(async () => {
      const out = await api<Result>('identity/members/import', {
        manifest: pack,
        template,
        current: form.get('current'),
        code: form.get('code') || '',
        review: result?.review,
        confirmed: true,
      })
      show(out)
    })
  const back = () => {
    show(undefined)
    fail('')
  }
  const done = result?.applied
  return (
    <Overlay
      title="迁入成员"
      subtitle="从 New API 离线清单创建普通成员，每人使用独立的预付费项目。"
      width={820}
      close={busy ? () => {} : close}
    >
      <div className="mem-import">
        <div className="mem-steps">
          {['选择清单', '核对余额', '完成'].map((t, i) => (
            <span aria-current={(done ? 2 : result ? 1 : 0) === i ? 'step' : undefined} key={t}>
              {i > 0 && <ChevronRight size={15} />}
              <i>{i + 1}</i>
              {t}
            </span>
          ))}
        </div>
        {error && <Hint tone="orange">{error}</Hint>}
        {!rule ? (
          <>
            <Hint>先创建一份策略模板，为新项目指定模型、预算和速率限制。</Hint>
            <B
              onClick={() => {
                close()
                workspace('accounts/groups')
              }}
            >
              创建策略模板
            </B>
          </>
        ) : !result ? (
          <div className="mem-select">
            <div className="mem-summary">
              <b>先在旧站离线转换</b>
              <p>
                用备份副本运行下方命令。将 studio 换成固定来源标识，N
                换成原站每美元额度。同一站点分批迁移请保持标识一致。
              </p>
              <div>
                <code>{command}</code>
                <CopyButton text={command} desc="复制迁移命令" />
              </div>
              <p>只迁入在用普通成员。管理员、密钥、密码和旧请求内容均不导入。每批最多 64 人。</p>
            </div>
            <div className="stack">
              <input
                ref={file}
                type="file"
                hidden
                accept=".json"
                aria-label="成员清单"
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  e.target.value = ''
                  if (f) void run(() => open(f), '', false)
                }}
              />
              <button
                type="button"
                className="mem-file"
                disabled={busy}
                onClick={() => file.current?.click()}
              >
                <FileJson2 size={24} />
                <span>
                  {pack ? pack.source + ' · ' + pack.members.length + ' 人' : '选择成员清单'}
                  <small>
                    {pack ? '每美元 ' + pack.quotaPerUsd + ' 额度 · 重新选择' : '.niceapi.json · 最大 32 KiB'}
                  </small>
                </span>
              </button>
              <Field
                label="新项目策略"
                hint={rule.models.length + ' 款模型 · 每月 $' + rule.budget + ' · 每分钟 ' + rule.rpm + ' 次'}
              >
                <Select
                  label="迁入成员策略"
                  options={Object.fromEntries(data.policies.map((x) => [x.id, x.name]))}
                  value={template}
                  onChange={pick}
                />
              </Field>
              <B wide busy={busy} disabled={!pack} icon={FileInput} onClick={analyze}>
                预览迁入
              </B>
            </div>
          </div>
        ) : done ? (
          <div className="mem-success">
            <CheckCircle2 size={32} />
            <h3>已创建 {result.new} 名成员</h3>
            <p>
              ${result.credit} {result.pending ? '待其他管理员在财务中心复核' : '已入账'}，跳过{' '}
              {result.existing} 名已迁入成员。
            </p>
            <Hint>
              账号暂时无法用密码登录。请核验成员身份，在成员列表中打开「协助用户」，为本人签发一次性找回码。有效期
              15 分钟。
            </Hint>
            <B wide onClick={close}>
              返回成员列表
            </B>
          </div>
        ) : (
          <>
            <div className="mem-totals">
              <div>
                <small>来源 · {pack?.source}</small>
                <b>{rule.name}</b>
              </div>
              <div>
                <small>待迁入 / 已迁入</small>
                <b>
                  {result.new} / {result.existing} 人
                </b>
              </div>
              <div>
                <small>需处理</small>
                <b>{result.blocked} 人</b>
              </div>
              <div>
                <small>{result.pending ? '待双人复核' : '预计入账'}</small>
                <b>${result.credit}</b>
              </div>
            </div>
            <div className="mem-table">
              <table>
                <thead>
                  <tr>
                    <th>来源 ID</th>
                    <th>账号</th>
                    <th>旧站额度</th>
                    <th>折算 USD</th>
                    <th>结果</th>
                  </tr>
                </thead>
                <tbody>
                  {result.rows.map((r, i) => (
                    <tr key={r.id}>
                      <td>#{r.id}</td>
                      <td>{r.name}</td>
                      <td>{pack?.members[i]?.quota}</td>
                      <td>
                        {r.rounded ? '≈ ' : ''}
                        {r.amount}
                      </td>
                      <td>
                        <Label tone={r.state === 'new' ? 'blue' : r.state === 'exists' ? 'muted' : 'orange'}>
                          {states[r.state]}
                        </Label>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <small>
              每美元 {pack?.quotaPerUsd} 额度 · 折算到小数点后 9
              位。旧站消费和次数仅作参考。每月预算与迁入余额分开计算。
            </small>
            {result.blocked > 0 ? (
              <Hint tone="orange">
                尚未写入任何账号。请修正清单中的重名或异常名称，移除金额或来源记录不一致的已迁入成员后再复核。
              </Hint>
            ) : !result.new ? (
              <Hint>全部成员都已迁入，没有新增余额。</Hint>
            ) : (
              <Hint>
                {result.pending ? '本批总额达到复核门槛，非零余额逐笔送审。' : '确认后会立即入账。'}
                旧密码不会生效，需要逐人核验身份后签发找回码。
              </Hint>
            )}
            {!result.new || !!result.blocked ? (
              <B variant="border" onClick={back}>
                更换清单
              </B>
            ) : (
              <Form
                busy={busy}
                onSubmit={apply}
                submit={result.pending ? '创建并送审' : '确认迁入'}
                secondary={
                  <B disabled={busy} variant="border" icon={ArrowLeft} onClick={back}>
                    上一步
                  </B>
                }
              >
                <div className="mem-verify">
                  <Input
                    label="你的管理员密码"
                    type="password"
                    name="current"
                    autoComplete="current-password"
                    required
                  />
                  {admin?.twoFactor && (
                    <Input label="你的动态码或恢复码" name="code" autoComplete="one-time-code" required />
                  )}
                </div>
              </Form>
            )}
          </>
        )}
      </div>
    </Overlay>
  )
}
