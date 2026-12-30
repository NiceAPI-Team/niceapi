import { useEffect, useState } from 'react'
import {
  ArrowUpRight,
  CheckCircle2,
  Download,
  FileInput,
  RefreshCw,
  ShieldCheck,
  TriangleAlert,
} from 'lucide-react'
import { api, errorText, useSite } from './brain'
import { B, Box, Hint, Label, Pair, Row, Overlay, CopyButton } from './ui'
import { stamp, number } from './data'
type Snapshot = {
  at: number
  release: string
  format: string
  instance: {
    demo: boolean
    https: boolean
    metrics: boolean
    webhook: boolean
    proxy: boolean
    alerts: boolean
    maxBody: number
  }
  database: { schema: number; journal: string; foreignKeys: boolean; logicalBytes: number }
  totals: {
    channels: number
    readyChannels: number
    enabledModels: number
    readyModels: number
    drafts: number
    openIncidents: number
  }
  lastFiveMinutes: { total: number; ok: number; failed: number; pending: number }
  partial: { permissions: boolean; inventory: boolean }
  issues: Record<string, number>
}
type Report = { snapshot: Snapshot; targets: Record<string, { id: string; reason: string }[]> }
type Item = [string, string, string, string, ('model' | 'channel' | 'inventory' | 'key' | 'project')?]
const items: Record<string, Item> = {
  storage: ['red', '存储模式异常', '请核对外键约束和 SQLite 日志模式。维护前先做在线备份。', ''],
  worker: ['red', '告警扫描延迟', '在服务监控检查后台状态与最近事件。', 'health'],
  noChannels: ['red', '没有已就绪的渠道', '先添加上游，确认地址和认证方式，再启用。', 'channels'],
  origin: [
    'red',
    '渠道地址或认证模式不匹配',
    '核对协议和部署允许的来源，尤其是刚迁入的地址。',
    'channels',
    'channel',
  ],
  noModels: ['red', '尚无启用的模型', '请先发布模型，或核对迁入草稿里的售价与线路。', 'models'],
  noPrice: ['red', '启用模型缺少售价版本', '请在模型管理中核对发布记录和当前价格。', 'models'],
  noRoute: [
    'red',
    '模型没有可调度的线路',
    '检查权重、启用状态和渠道凭据。仅按当前配置判断。',
    'models',
    'model',
  ],
  projectScope: [
    'orange',
    '项目无法匹配可用线路',
    '模型和渠道允许列表没有共同可用的线路，请核对授权范围。',
    'projects',
    'project',
  ],
  keyScope: [
    'orange',
    '密钥允许列表没有可用模型',
    '请核对启用且未过期的密钥与所属项目的权限交集。',
    'keys',
    'key',
  ],
  credentials: [
    'orange',
    '渠道尚未配置凭据',
    '请先核实上游来源。迁入渠道默认停用，不继承旧凭据。',
    'channels',
    'channel',
  ],
  catalogGap: [
    'orange',
    '线路名称未出现在最近目录',
    '检查上游别名与账号授权。目录可能不完整，不能据此判定停服。',
    'channels',
    'inventory',
  ],
  statusPage: ['orange', '访客状态页引用了不可用的模型', '核对状态页展示项与可用模型。', 'settings/status'],
  ruleScope: ['orange', '请求规则匹配不到模型', '检查插件中心里指定的模型范围。', 'plugins'],
  noCost: [
    'muted',
    '部分模型的采购价未填全',
    '填入启用线路的采购价后，可选成本优先策略。',
    'models',
    'model',
  ],
  drafts: ['muted', '迁入模型待核对', '草稿未发布。核对单价和渠道映射后再对外开放。', 'imports'],
}
const reasons: Record<string, string> = {
  disabled: '已暂停',
  enabled: '已启用',
  missing: '渠道丢失',
  origin: '地址',
  credentials: '缺凭据',
  weight: '权重',
  channels: '渠道范围',
  models: '模型范围',
}
const yes = (v: boolean) => (v ? '已开启' : '未开启')
function Findings({ report }: { report: Report }) {
  const { s, workspace, pop } = useSite()
  const { snapshot: d, targets } = report
  const open = (where: string) => (where === 'imports' ? pop('imports') : workspace(where))
  const results = Object.entries(items).filter(([code]) => d.issues[code])
  return (
    <div className="dg-findings">
      {results.length === 0 && (
        <Hint tone="green">已检查的配置未发现异常。实时负载和上游连通性请前往服务监控查看。</Hint>
      )}
      {results.map(([code, [tone, title, desc, area, kind]]) => (
        <div key={code} className="dg-finding">
          <Label tone={tone}>{tone === 'red' ? '需处理' : tone === 'orange' ? '核对' : '建议'}</Label>
          <div>
            <strong>{title}</strong>
            {(d.issues[code] > 1 || code === 'drafts') && (
              <small> · {code === 'drafts' ? d.totals.drafts : d.issues[code]} 项</small>
            )}
            <p>{desc}</p>
            {kind && (
              <div className="dg-picks">
                {targets[code]?.map(({ id, reason }) => {
                  const rows =
                    kind === 'model'
                      ? s.models
                      : kind === 'project'
                        ? s.projects
                        : kind === 'key'
                          ? s.keys
                          : s.channels
                  const record = rows.find((r) => r.id === id)
                  return (
                    record && (
                      <button
                        key={id}
                        type="button"
                        onClick={() => pop(kind === 'model' ? 'editModel' : kind, id)}
                      >
                        {record.name}
                        {reasons[reason] ? ' · ' + reasons[reason] : ''} <ArrowUpRight size={12} />
                      </button>
                    )
                  )
                })}
                {d.issues[code] > 6 && <span>仅列出前 6 项</span>}
              </div>
            )}
          </div>
          {area && (
            <B size="sm" variant="ghost" onClick={() => open(area)} end={ArrowUpRight}>
              {code === 'drafts' ? '看草稿' : '查看'}
            </B>
          )}
        </div>
      ))}
    </div>
  )
}
function Export({ snapshot, close }: { snapshot: Snapshot; close: () => void }) {
  const text = JSON.stringify(snapshot, null, 2) + '\n'
  const download = () => {
    const a = document.createElement('a')
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
    a.download = 'niceapi-support-' + snapshot.at + '.json'
    a.href = url
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 2000)
  }
  return (
    <Overlay
      title="脱敏排障包"
      width={645}
      close={close}
      subtitle="以下是文件的全部内容。请先核对版本、配置开关和汇总数据，再决定是否分享。"
      foot={
        <>
          <B variant="ghost" onClick={close}>
            关闭
          </B>
          <B icon={Download} onClick={download}>
            下载 JSON
          </B>
        </>
      }
    >
      <div className="stack">
        <Hint>
          不包含地址、名称、账号、项目或密钥标识，也不含价格、账单明细和请求正文。文件仅下载到本机。
        </Hint>
        <div className="code-wrap dg-export">
          <pre>{text}</pre>
          <CopyButton text={text} />
        </div>
      </div>
    </Overlay>
  )
}
export function Runtime() {
  const { s, pop, epoch, workspace } = useSite()
  const [data, show] = useState<Report>(),
    [error, fail] = useState(''),
    [pending, wait] = useState(true)
  const [tick, run] = useState(0),
    [exported, review] = useState<Snapshot>()
  useEffect(() => {
    const ctl = new AbortController()
    wait(true)
    fail('')
    api<Report>('diagnostics', undefined, ctl.signal)
      .then((d) => {
        if (!ctl.signal.aborted) show(d)
      })
      .catch((e) => {
        if (!ctl.signal.aborted) fail(errorText(e))
      })
      .finally(() => {
        if (!ctl.signal.aborted) wait(false)
      })
    return () => ctl.abort()
  }, [epoch, tick])
  const d = data?.snapshot,
    ins = d?.instance,
    db = d?.database,
    shared = db?.journal === 'shared' ? s.database : undefined,
    t = d?.totals,
    r = d?.lastFiveMinutes
  const count = d
    ? Object.entries(items).filter(([code, [tone]]) => tone !== 'muted' && d.issues[code]).length
    : 0
  return (
    <div className="stack dg-runtime">
      <Box
        title="运行诊断"
        sub="仅检查本机配置和汇总数据，不调用上游，不消耗额度。"
        action={
          <div className="dg-actions">
            <B size="sm" icon={RefreshCw} busy={pending} variant="border" onClick={() => run((v) => v + 1)}>
              重新检查
            </B>
            <B size="sm" disabled={!d || pending || !!error} icon={Download} onClick={() => review(d)}>
              脱敏排障包
            </B>
          </div>
        }
      >
        {error && (
          <div className="live-pad">
            <Hint tone="red">{error}</Hint>
          </div>
        )}
        {d && data && t && r && (
          <>
            <div className="dg-metrics">
              <div>
                <small>就绪渠道</small>
                <b>
                  {number(t.readyChannels)} <span>/ {number(t.channels)}</span>
                </b>
              </div>
              <div>
                <small>有线路的启用模型</small>
                <b>
                  {number(t.readyModels)} <span>/ {number(t.enabledModels)}</span>
                </b>
              </div>
              <div>
                <small>近 5 分钟请求</small>
                <b>{number(r.total)}</b>
              </div>
              <button type="button" onClick={() => workspace('health')}>
                <small>
                  待处理事件 <ArrowUpRight size={12} />
                </small>
                <b>{number(t.openIncidents)}</b>
              </button>
            </div>
            <div className="dg-lead" aria-live="polite">
              {count ? <TriangleAlert size={16} /> : <CheckCircle2 size={16} />}
              <strong>{pending ? '正在检查…' : count ? count + ' 类配置需要核对' : '配置检查完成'}</strong>
              <span>{stamp(d.at, true)}</span>
            </div>
            {(d.partial.inventory || d.partial.permissions) && (
              <div className="live-pad">
                <Hint tone="orange">
                  已达本次快速检查上限。{d.partial.inventory ? '部分模型目录未检查。' : ''}
                  {d.partial.permissions ? '部分项目或密钥未检查。' : ''}
                </Hint>
              </div>
            )}
            <Findings report={data} />
          </>
        )}
        <div className="dg-footer">
          <B size="sm" icon={FileInput} variant="soft" onClick={() => pop('imports')}>
            迁入模型
          </B>
          <B size="sm" variant="ghost" onClick={() => workspace('health')}>
            服务监控
          </B>
          {r && (
            <span>
              近 5 分钟成功 {r.ok} · 失败或中断 {r.failed} · 处理中 {r.pending}
            </span>
          )}
        </div>
      </Box>
      {ins && db && d && (
        <Box title="服务实例" action={<Label>Rust {d.release}</Label>}>
          <div className="settings-list">
            <Pair
              k="API 地址"
              v={
                <span className="dg-actions">
                  <code>{location.origin}/v1</code>
                  <CopyButton text={location.origin + '/v1'} />
                </span>
              }
            />
            <Pair
              k="当前模式"
              v={
                ins.demo
                  ? '本机演示 · 重启后重置'
                  : shared
                    ? shared.engine + ' · 共享存储'
                    : 'SQLite · 磁盘存储'
              }
            />
            {shared && (
              <Pair
                k="在线节点"
                v={`控制节点 ${shared.control ? 1 : 0} · 转发节点 ${shared.relays} · 租约 ${shared.leaseSeconds} 秒`}
              />
            )}
            <Pair k="统计时区 / 请求上限" v={s.zone + ' · ' + (ins.maxBody / 1048576).toFixed(1) + ' MiB'} />
            <Pair
              k={shared ? '节点工作副本' : '主库逻辑大小'}
              v={`${(db.logicalBytes / 1048576).toFixed(1)} MiB · ${shared ? '版本 ' + shared.revision : db.journal.toUpperCase()} · 结构 v${db.schema}`}
            />
            <Pair
              k="外键检查 / 告警扫描"
              v={yes(db.foreignKeys) + ' · ' + (ins.alerts ? '正常' : '需核对')}
            />
            <Pair k="HTTPS 来源 / 可信代理" v={yes(ins.https) + ' · ' + yes(ins.proxy)} />
            <Pair k="指标接口 / 告警推送" v={yes(ins.metrics) + ' · ' + yes(ins.webhook)} />
            <Hint>
              部署参数由服务端管理，修改后需重启。自检不校验磁盘是否持久化、DNS、密钥有效性或备份完整性。
            </Hint>
          </div>
        </Box>
      )}
      <Box title="管理安全">
        <div className="settings-list">
          <Row
            icon={ShieldCheck}
            name="登录安全"
            desc="两步验证、密码与设备管理"
            side={
              <B size="sm" variant="border" onClick={() => workspace('profile')}>
                个人设置
              </B>
            }
          />
          <Row
            name="配置变更"
            desc="查看操作者、时间与变更详情"
            side={
              <B size="sm" variant="border" onClick={() => workspace('audit')}>
                审计日志
              </B>
            }
          />
        </div>
      </Box>
      {exported && <Export snapshot={exported} close={() => review(undefined)} />}
    </div>
  )
}
