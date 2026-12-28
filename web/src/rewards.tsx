import { useState, useEffect } from 'react'
import { localQr } from './local-qr'
import { Gift, Link2, CheckCircle2, ArrowUpRight, Ticket, UsersRound, Coins } from 'lucide-react'
import { useAction, useLoad, useSite, api } from './brain'
import { Form, Input, LoadState } from './common'
import { money, stamp, options, decimal, roles } from './data'
import {
  PageTitle,
  Overlay,
  B,
  Box,
  Field,
  Label,
  Select,
  Empty,
  Toggle,
  Pair,
  CopyButton,
  Row,
  Hint,
} from './ui'
import { Table, Choices } from './access'
import { Ribbon } from './visual'
type Issued = {
  id: string
  project?: string
  expires: number
  revoked?: number
  created: number
  amount?: number
  claimed?: number
  used?: number
  role?: string
  prefix?: string
}
type RewardPolicy = {
  version: number
  daily: number
  referrals: boolean
  bonus: number
  gift: number
  cap: number
  monthly: number
  limit: number
  capacity: number
  models: string[]
}
type Referral = {
  id: string
  created: number
  inviter: string
  entrant: string
  project: string
  gift: number
  bonus: number
  models: string[]
}
const states: Record<string, string> = { approved: '已通过', declined: '已拒绝', pending: '待审核' }
const entries: Record<string, string> = {
  daily: '每日签到',
  transfer: '转入项目',
  invite: '邀请奖励',
  welcome: '新人奖励',
}
function InviteQr({ url }: { url: string }) {
  const [image, set] = useState(''),
    [failed, fail] = useState(false)
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open && !image)
          void localQr(url)
            .then(set)
            .catch(() => fail(true))
      }}
    >
      <summary className="text-action">邀请二维码</summary>
      {failed ? (
        <Hint>无法生成二维码，请复制邀请链接。</Hint>
      ) : (
        image && (
          <div className="stack live-pad">
            <img src={image} className="auth-qr" width={220} height={220} alt="好友邀请二维码" />
            {['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname) && (
              <Hint tone="orange">这是本机地址，其他设备扫码无法访问。</Hint>
            )}
          </div>
        )
      )}
    </details>
  )
}
function link(kind: string, token: string) {
  return location.origin + '/#/' + kind + '/' + encodeURIComponent(token)
}
export function IssueCode() {
  const { s, pop, popup, epoch } = useSite(),
    invite = popup?.kind === 'invite'
  const resource = invite ? 'invitations' : 'vouchers'
  const { data, error, reload } = useLoad<Issued[]>(resource, epoch),
    { busy, run } = useAction()
  const [project, select] = useState(s.project),
    [role, set] = useState('member')
  return (
    <Overlay title={invite ? '邀请项目成员' : '发行兑换码'} sheet width={546}>
      <Form
        submit={invite ? '生成一次性邀请' : '生成兑换码'}
        busy={busy}
        onSubmit={(d) =>
          run(async () => {
            if (invite) {
              const v = await api<{ token: string }>('invitations', {
                project,
                role,
                hours: Number(d.get('hours')),
              })
              pop('secret', link('join', v.token), '项目邀请链接')
            } else {
              const v = await api<{ codes: { token: string }[] }>('vouchers', {
                project: project || null,
                count: Number(d.get('count')),
                amount: d.get('amount'),
                days: Number(d.get('days')),
              })
              pop('secret', v.codes.map((x) => x.token).join('\n'), '已生成 ' + v.codes.length + ' 个兑换码')
            }
          })
        }
      >
        <Field label="指定项目">
          <Select
            label="指定项目"
            options={
              invite
                ? options(s.projects)
                : { '': '任意预付费项目', ...options(s.projects.filter((p) => p.rules.prepaid)) }
            }
            value={project}
            onChange={select}
          />
        </Field>
        {invite ? (
          <>
            <Field label="分配角色">
              <Select
                label="分配角色"
                value={role}
                options={{ member: '项目成员', viewer: '只读成员' }}
                onChange={set}
              />
            </Field>
            <Input
              name="hours"
              label="有效期 · 小时"
              type="number"
              defaultValue={48}
              min={1}
              max={168}
              required
            />
            <Hint>受邀人注册后会直接进入该项目，并共享项目的预算和权限。每个链接只能使用一次。</Hint>
          </>
        ) : (
          <>
            <Input label="每个兑换金额 · USD" name="amount" required inputMode="decimal" />
            <div className="live-fields">
              <Input label="数量" name="count" type="number" defaultValue={1} min={1} max={100} required />
              <Input
                label="有效期 · 天"
                name="days"
                type="number"
                defaultValue={30}
                min={1}
                max={365}
                required
              />
            </div>
          </>
        )}
      </Form>
      <div className="live-detail">
        <h3>最近生成</h3>
        {data ? (
          data.length ? (
            data.map((x) => {
              const state = x.revoked
                ? '已撤销'
                : x.used || x.claimed
                  ? '已使用'
                  : x.expires <= s.clock
                    ? '已过期'
                    : ''
              return (
                <div key={x.id} className="live-row">
                  <div>
                    <b>{invite ? roles[x.role || ''] : x.prefix + '… · ' + money(x.amount)}</b>
                    <small>
                      {s.projects.find((p) => p.id === x.project)?.name || '不限项目'} ·{' '}
                      {stamp(x.expires, true)} 到期
                    </small>
                  </div>
                  {state ? (
                    <Label>{state}</Label>
                  ) : (
                    <B
                      variant="dangerSoft"
                      size="sm"
                      busy={busy}
                      onClick={() =>
                        run(async () => {
                          await api(resource + '/' + x.id + '/revoke', {})
                        }, '已撤销')
                      }
                    >
                      撤销
                    </B>
                  )}
                </div>
              )
            })
          ) : (
            <Empty title="暂无记录" icon={Ticket} />
          )
        ) : (
          <LoadState error={error} retry={reload} />
        )}
      </div>
    </Overlay>
  )
}
export function JoinPage() {
  const { base, view, user, session, login, logout, go } = useSite(),
    { busy, run, error } = useAction()
  const invite = base === 'join'
  const token = view === 'home' ? '' : view
  useEffect(() => {
    if (token) history.replaceState(null, '', '#/' + base)
  }, [base, token])
  return (
    <div className="live-center">
      <Box>
        <div className="stack">
          <span className="icon-tile">
            <UsersRound size={20} />
          </span>
          <h2>{invite ? '加入项目' : '接受好友邀请'}</h2>
          {!token ? (
            <Hint tone="orange">请重新打开完整邀请链接。</Hint>
          ) : user ? (
            <>
              <Hint>你已登录为 {user.name}。请使用独立浏览器窗口打开邀请链接，或退出登录后重新打开。</Hint>
              <B variant="border" onClick={() => go('')}>
                返回首页
              </B>
              <B onClick={() => void logout()}>退出登录</B>
            </>
          ) : (
            <>
              <p>
                {invite
                  ? '注册后加入邀请人指定的项目，共享项目的使用额度。'
                  : '注册后会创建独立项目。管理员审核通过后即可开始使用并领取奖励。'}
              </p>
              {session.demo && <Hint tone="orange">本机演示，请使用虚构的用户名和密码。</Hint>}
              <Form
                busy={busy}
                submit={invite ? '注册并加入' : '注册并提交审核'}
                onSubmit={(d) => run(() => login(base, { ...Object.fromEntries(d), token }), '', false)}
              >
                <Input
                  label="用户名"
                  required
                  name="name"
                  minLength={2}
                  maxLength={48}
                  autoComplete="username"
                />
                <Input
                  label="密码"
                  name="password"
                  required
                  type="password"
                  minLength={12}
                  maxLength={256}
                  autoComplete="new-password"
                  hint="至少 12 个字符"
                />
                {error && <Hint tone="orange">{error}</Hint>}
              </Form>
            </>
          )}
        </div>
      </Box>
    </div>
  )
}
export function Rewards() {
  const { s, inAdmin, readOnly, current, pop } = useSite(),
    r = s.rewards,
    { busy, run } = useAction()
  const [invite, set] = useState('')
  if (inAdmin) return <Program />
  if (!r || readOnly || !r.eligible)
    return <Empty title="此账号暂未开放奖励" detail="项目启用后，符合条件的账号可以参加。" />
  const manage = (action: string) =>
    run(
      async () => {
        const response = await api<{ token?: string }>('referrals/link', { action })
        set(response.token ? link('enroll', response.token) : '')
      },
      action === 'disable' ? '邀请链接已失效' : '',
      false,
    )
  return (
    <>
      <PageTitle title="奖励与邀请" sub="先记入个人奖励余额，确认后可转到项目用于模型调用。" />
      <div className="content-stack">
        <div className="home-top">
          <Ribbon onStar={() => pop('transfer')}>
            <div className="wallet-caption">可用奖励</div>
            <button className="cash-total" onClick={() => pop('transfer')}>
              {money(r.account.balance)}
              <small>USD</small>
            </button>
            <p>累计获得 {money(r.account.earned)}</p>
            <div className="wallet-actions">
              <button
                disabled={!r.account.balance || !current?.rules.prepaid}
                onClick={() => pop('transfer')}
              >
                <ArrowUpRight size={16} />
                转入项目
              </button>
            </div>
          </Ribbon>
          <Box title="每日签到" action={<Label>{r.today}</Label>}>
            <div className="live-pad stack">
              <p>
                {r.daily
                  ? '每天可领取 ' + money(r.daily) + '，以站点时区 ' + s.zone + ' 为准。'
                  : '签到活动暂未开放。'}
              </p>
              <B
                icon={r.signed ? CheckCircle2 : Gift}
                busy={busy}
                disabled={r.signed || !r.daily}
                onClick={() =>
                  run(async () => {
                    await api('rewards/daily', { day: r.today, expected: r.daily })
                  }, '签到成功，奖励已到账')
                }
              >
                {r.signed ? '今日已签到' : '签到领取 ' + money(r.daily)}
              </B>
            </div>
          </Box>
        </div>
        {r.referrals && (
          <Box
            title="邀请好友"
            action={
              <Label>
                {r.invited.filter((i) => i.status !== 'declined').length} / {r.limit} 人
              </Label>
            }
          >
            <div className="live-pad stack">
              <p>
                好友注册并通过审核后，你将获得 {money(r.bonus)}，好友将获得 {money(r.gift)}。
              </p>
              {invite ? (
                <>
                  <div className="code-line">{invite}</div>
                  <InviteQr key={invite} url={invite} />
                  <div className="live-inline">
                    <CopyButton text={invite} desc="复制链接" />
                    <B variant="border" size="sm" onClick={() => manage('rotate')}>
                      换新链接
                    </B>
                    <B variant="dangerSoft" size="sm" onClick={() => manage('disable')}>
                      停用链接
                    </B>
                  </div>
                </>
              ) : (
                <B icon={Link2} variant="soft" busy={busy} onClick={() => manage('show')}>
                  获取邀请链接
                </B>
              )}
              {r.invited.map((x, i) => (
                <Pair key={i} k={x.name + ' · ' + stamp(x.created)} v={states[x.status]} />
              ))}
            </div>
          </Box>
        )}
        <Box title="奖励记录">
          {r.history.length ? (
            <Table columns={['来源', '时间', '金额', '余额']}>
              {r.history.map((x) => (
                <tr key={x.id}>
                  <td>{entries[x.kind] || x.kind}</td>
                  <td>{stamp(x.at, true)}</td>
                  <td>{money(x.amount)}</td>
                  <td>{money(x.balance)}</td>
                </tr>
              ))}
            </Table>
          ) : (
            <Empty title="还没有奖励记录" icon={Gift} />
          )}
        </Box>
      </div>
    </>
  )
}
export function Transfer() {
  const { current, s, dismiss } = useSite(),
    { busy, run } = useAction(),
    r = s.rewards
  if (!r) return null
  return (
    <Overlay title="转入项目钱包">
      <Form
        busy={busy}
        disabled={!r.account.balance || !current?.rules.prepaid}
        submit="确认转入"
        onSubmit={(d) =>
          run(async () => {
            await api('rewards/transfer', {
              project: s.project,
              version: r.account.version,
              amount: d.get('amount'),
            })
            dismiss()
          }, '奖励已转入项目')
        }
      >
        <Pair k="目标项目" v={current?.name} />
        <Pair k="可转金额" v={money(r.account.balance)} />
        <Input
          label="转入金额 · USD"
          name="amount"
          inputMode="decimal"
          required
          defaultValue={decimal(r.account.balance)}
        />
        <Hint tone="orange">转入后全项目共享，无法退回个人账户。</Hint>
      </Form>
    </Overlay>
  )
}
function Program() {
  const { epoch } = useSite(),
    { data, error, reload } = useLoad<RewardPolicy>('reward-program', epoch)
  const queue = useLoad<Referral[]>('referrals', epoch),
    { busy, run } = useAction()
  return (
    <>
      <PageTitle
        title="奖励与邀请"
        sub="独立项目的邀请需经人工审核。加入现有团队的链接可在用户管理中生成。"
      />
      <div className="content-stack">
        <Box
          title="待审核的邀请"
          action={<Label tone={queue.data?.length ? 'orange' : 'green'}>{queue.data?.length || 0} 笔</Label>}
        >
          {queue.data?.length ? (
            queue.data.map((r) => (
              <div className="live-row live-pad" key={r.id}>
                <div>
                  <b>
                    {r.inviter} → {r.entrant}
                  </b>
                  <small>
                    项目 {r.project} · 双方共 {money(r.gift + r.bonus)} · {r.models.length} 个模型
                  </small>
                </div>
                {['declined', 'approved'].map((status) => (
                  <B
                    key={status}
                    busy={busy}
                    variant={status === 'approved' ? 'primary' : 'border'}
                    onClick={() =>
                      run(async () => {
                        await api('referrals/decide', { id: r.id, status })
                      }, '审核结果已保存')
                    }
                  >
                    {status === 'approved' ? '通过并发放' : '拒绝'}
                  </B>
                ))}
              </div>
            ))
          ) : queue.data ? (
            <Empty title="暂无待审核的邀请" icon={UsersRound} />
          ) : (
            <LoadState error={queue.error} retry={queue.reload} />
          )}
        </Box>
        {data ? <ProgramForm key={data.version} p={data} /> : <LoadState error={error} retry={reload} />}
      </div>
    </>
  )
}
function ProgramForm({ p }: { p: RewardPolicy }) {
  const { s } = useSite(),
    { busy, run } = useAction(),
    [on, active] = useState(p.referrals),
    [models, set] = useState(p.models)
  const [confirm, ask] = useState(false)
  const form = (d: FormData) =>
    run(
      async () => {
        if (on && !confirm) {
          ask(true)
          return
        }
        await api('reward-program', {
          ...Object.fromEntries(d),
          version: p.version,
          referrals: on,
          confirmed: confirm,
          limit: Number(d.get('limit')) || p.limit,
          capacity: Number(d.get('capacity')) || p.capacity,
          models: on ? models : [],
        })
      },
      on && !confirm ? '' : '活动设置已保存',
      !on || confirm,
    )
  return (
    <Box title="活动规则">
      <div className="live-pad">
        <Form
          busy={busy}
          onSubmit={form}
          submit={on ? (confirm ? '确认开放邀请注册' : '核对并保存') : '保存设置'}
        >
          <div className="live-fields">
            <Input
              name="daily"
              label="每日签到奖励 · USD"
              defaultValue={decimal(p.daily)}
              inputMode="decimal"
              hint="填 0 关闭签到"
            />
            <Input
              name="cap"
              label="每月奖励总上限 · USD"
              defaultValue={decimal(p.cap)}
              inputMode="decimal"
              hint="签到和邀请共用奖励池"
            />
          </div>
          <Row
            icon={Coins}
            name="邀请注册"
            desc="只允许通过审核的项目调用。"
            side={
              <Toggle
                label="邀请注册"
                on={on}
                change={(v) => {
                  ask(false)
                  active(v)
                }}
              />
            }
          />
          {on && (
            <>
              <div className="live-fields">
                <Input
                  name="bonus"
                  label="邀请人奖励 · USD"
                  defaultValue={decimal(p.bonus)}
                  required
                  inputMode="decimal"
                />
                <Input
                  name="gift"
                  label="新人奖励 · USD"
                  defaultValue={decimal(p.gift)}
                  required
                  inputMode="decimal"
                />
                <Input
                  name="limit"
                  label="每人可邀请人数"
                  type="number"
                  min={1}
                  max={500}
                  required
                  defaultValue={p.limit}
                />
                <Input
                  name="capacity"
                  label="全站可邀请人数"
                  type="number"
                  min={1}
                  max={10000}
                  required
                  defaultValue={p.capacity}
                />
                <Input
                  name="monthly"
                  label="新项目月预算 · USD"
                  inputMode="decimal"
                  required
                  defaultValue={decimal(p.monthly)}
                />
              </div>
              <Field label="新项目可用模型" hint="至少选一个模型。">
                <Choices
                  label="可用模型"
                  all="清空"
                  options={options(s.models.filter((v) => v.enabled))}
                  selected={models}
                  change={set}
                />
              </Field>
              {confirm && (
                <Hint tone="orange">
                  将允许符合条件的成员分享注册链接。审核通过会启用新项目并从每月奖励池发放额度。
                </Hint>
              )}
            </>
          )}
        </Form>
      </div>
    </Box>
  )
}
