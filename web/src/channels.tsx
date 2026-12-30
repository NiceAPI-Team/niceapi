import { lazy, useState } from 'react'
import { Bell, RefreshCw, ShieldCheck, ArrowUpRight, Settings2 } from 'lucide-react'
import { useSite, useAction, api } from './brain'
import { Input, Form } from './common'
import { number, options } from './data'
import {
  PageTitle,
  B,
  Box,
  Hint,
  Overlay,
  Row,
  Select,
  Empty,
  Field,
  Logo,
  Toggle,
  IconBtn,
  LinkBtn,
} from './ui'
import { PauseReview } from './extensions-impact'
import { Table } from './access'
import { MonitorList } from './monitor'
import {
  vertex,
  manualModels,
  CloudAddress,
  ServiceFile,
  serviceCredential,
  application,
  cloudAddress,
  unpackCloud,
} from './extensions-cloud'
import { Status } from './summary'
import {
  findTemplate,
  templates,
  TemplateInfo,
  providers,
  initialUrl,
  credentialsName,
  azureUrl,
} from './extensions-providers'
const ChannelList = lazy(() => import('./extensions-channels').then((m) => ({ default: m.Channels })))
const InventoryPanel = lazy(() => import('./extensions-inventory').then((m) => ({ default: m.Inventory })))
// The application shell already lazy-loads these exports. Keep the exported
// values as ordinary components and split the expensive panels inside them.
export function Channels() {
  return <ChannelList />
}
export function Inventory() {
  return <InventoryPanel />
}
export function ChannelForm() {
  const { s, popup, dismiss, pop } = useSite(),
    old = s.channels.find((v) => v.id === popup?.id)
  const preset = old || s.demo ? undefined : templates.find((t) => t.id === popup?.value)
  const [provider, choose] = useState(old?.provider || preset?.provider || 'openai'),
    [url, setUrl] = useState(old?.url || (s.demo ? s.channels[0]?.url : initialUrl(preset)) || ''),
    [enabled, toggle] = useState(old?.enabled ?? true)
  const [profile, mode] = useState(old?.limits.profile || preset?.profile || '')
  const [quotaProject, setProject] = useState(old?.limits.quotaProject || '')
  const azure = profile === 'azure' || profile === 'azure-entra'
  const location = unpackCloud(old?.url)
  const [project, changeProject] = useState(location.project)
  const [region, changeRegion] = useState(
    location.location || (profile === 'bedrock' ? 'us-east-1' : 'global'),
  )
  const generated = vertex(profile) || profile === 'bedrock'
  const resolved = generated ? cloudAddress(profile, project, region) : azure ? azureUrl(url) : url.trim()
  const manual = manualModels(profile)
  const [noKey, skip] = useState(s.demo || profile === 'ollama'),
    [archiving, ask] = useState(false)
  const { busy, run } = useAction()
  const changed =
    !old ||
    old.url !== resolved ||
    provider !== old.provider ||
    !old.configured ||
    profile !== (old.limits.profile || '') ||
    quotaProject !== (old.limits.quotaProject || '')
  const examples = Object.fromEntries(
    templates.filter((t) => t.id === t.provider).map((t) => [t.provider, t.url]),
  )
  const template = findTemplate(provider, url, profile)
  const base = url
    .trim()
    .replace(/\/(?:chat\/completions|completions|responses|embeddings|messages|models)\/?$/i, '')
  const [pauseReview, ack] = useState<string>()
  const [channelName, rename] = useState(old?.name || preset?.name || '')
  const related = s.models.filter((m) => m.lanes?.some((l) => l.channel === old?.id))
  return (
    <Overlay title={old ? '配置渠道' : '新增渠道'} sheet width={540}>
      <Form
        busy={busy}
        disabled={Boolean(old?.enabled && !enabled && !pauseReview)}
        submit={old ? '保存配置' : manual ? '创建并接入模型' : '创建并查看目录'}
        onSubmit={(d) =>
          run(
            async () => {
              const payload = {
                name: d.get('name'),
                url: resolved,
                provider,
                apiKey: noKey
                  ? ''
                  : profile === 'vertex-sa'
                    ? await serviceCredential(d)
                    : d.get('apiKey') || '',
                noKey: noKey && (!old || changed || (!s.demo && profile !== 'ollama')),
                enabled,
                ...(old?.enabled && !enabled ? { pauseReview, confirmImpact: true } : {}),
                version: old?.version || 0,
                timeout: Number(d.get('timeout')),
                parallel: Number(d.get('parallel')),
                limits: {
                  rpm: Number(d.get('rpm')),
                  tpm: application(profile) ? 0 : Number(d.get('tpm')),
                  profile,
                  quotaProject,
                },
              }
              const result = await api<{ id: string }>(old ? 'channels/' + old.id : 'channels', payload)
              if (old) dismiss()
              else if (manual) pop('editModel', undefined, JSON.stringify({ channel: result.id, profile }))
              else pop('inventory', result.id)
            },
            old ? '渠道配置已保存' : '渠道已创建',
          )
        }
      >
        {!old && !s.demo && (
          <Field label="接入模板" hint="填入基础地址、协议和认证方式。切换模板会清空已输入的密钥。">
            <Select
              label="接入模板"
              options={{ '': '自定义地址', ...Object.fromEntries(templates.map((t) => [t.id, t.name])) }}
              value={template?.id || ''}
              onChange={(id) => {
                const t = templates.find((v) => v.id === id)
                if (!channelName.trim() || channelName === template?.name) rename(t?.name || '')
                choose(t?.provider || 'openai')
                setUrl(initialUrl(t))
                mode(t?.profile || '')
                setProject('')
                changeProject('')
                changeRegion(t?.profile === 'bedrock' ? 'us-east-1' : 'global')
                skip(t?.profile === 'ollama')
              }}
            />
          </Field>
        )}
        <Input
          name="name"
          label="渠道名称"
          required
          v={channelName}
          change={rename}
          maxLength={96}
          placeholder="例如 国内主线路"
        />
        {!profile && (
          <Field label="上游协议">
            <Select
              label="上游协议"
              value={provider}
              onChange={(p) => {
                choose(p)
                if (template) {
                  if (channelName === template.name) rename(templates.find((t) => t.id === p)?.name || '')
                  setUrl(examples[p])
                }
              }}
              options={s.demo ? { openai: providers.openai } : providers}
            />
          </Field>
        )}
        {azure && (
          <Field label="Azure 认证">
            <Select
              label="Azure 认证"
              options={{ azure: 'API 密钥', 'azure-entra': 'Microsoft Entra 访问令牌' }}
              value={profile}
              onChange={mode}
            />
          </Field>
        )}
        {s.demo ? (
          <Field label="模拟上游">
            <Select
              label="模拟上游"
              value={url}
              onChange={setUrl}
              options={Object.fromEntries(s.channels.map((c) => [c.url, c.url]))}
            />
          </Field>
        ) : (
          <>
            {generated ? (
              <CloudAddress
                key={profile === 'bedrock' ? 'aws' : 'google'}
                profile={profile}
                mode={mode}
                project={project}
                changeProject={changeProject}
                region={region}
                changeRegion={changeRegion}
              />
            ) : profile === 'coze' ? (
              <Field label="扣子站点" hint="中国站与国际站需要分别授权，切换后请重新填写令牌。">
                <Select
                  label="扣子站点"
                  options={{
                    'https://api.coze.cn/v3': '中国站 · api.coze.cn',
                    'https://api.coze.com/v3': '国际站 · api.coze.com',
                  }}
                  value={url}
                  onChange={setUrl}
                />
              </Field>
            ) : (
              <Input
                label={azure ? 'Azure 资源名或基础地址' : 'API 基础地址'}
                type={azure ? 'text' : 'url'}
                v={url}
                change={setUrl}
                maxLength={500}
                required
                placeholder={azure ? '例如 niceapi-eastus' : template?.url || examples[provider]}
                readOnly={profile === 'openrouter' || profile === 'fal-kling'}
                tip={
                  base !== url.trim() ? (
                    <button type="button" className="text-action" onClick={() => setUrl(base)}>
                      移除接口后缀
                    </button>
                  ) : !template ? (
                    <button className="text-action" type="button" onClick={() => setUrl(examples[provider])}>
                      填入官方地址
                    </button>
                  ) : null
                }
                hint={
                  azure && resolved !== url.trim()
                    ? resolved
                    : '包含 API 版本路径，无需填写具体接口。更改地址或认证方式后请重新填写凭据。'
                }
              />
            )}
            {template && <TemplateInfo tpl={template} />}
            {template?.help && (
              <Hint>
                {template.help}
                {profile === 'azure-entra' ? ' 使用短期访问令牌，请在过期前手动更新。' : ''}
              </Hint>
            )}
            {profile === 'gemini-oauth' && (
              <Input
                label="Google Cloud 配额项目 ID"
                placeholder="例如 niceapi-gateway"
                v={quotaProject}
                change={setProject}
                minLength={6}
                maxLength={30}
                pattern="[a-z](?:[a-z0-9]|-){4,28}[a-z0-9]"
                required
              />
            )}
            {profile === 'vertex' && (
              <Hint tone="orange">短期令牌到期前请手动更换。长期运行建议使用服务账号。</Hint>
            )}
            {!generated && base !== url.trim() && (
              <Hint tone="orange">检测到具体接口路径。网关会自动补齐该路径，请确认基础地址。</Hint>
            )}
            {!profile && (
              <Row
                name="上游无需认证"
                desc="仅用于明确允许匿名调用的服务。"
                side={<Toggle label="上游无需认证" on={noKey} change={skip} />}
              />
            )}
            {profile === 'vertex-sa' ? (
              <ServiceFile key={resolved} required={changed} />
            ) : (
              !noKey && (
                <Input
                  key={[provider, profile, resolved, quotaProject].join(' ')}
                  name="apiKey"
                  label={credentialsName(profile)}
                  type="password"
                  autoComplete="new-password"
                  required={changed}
                  maxLength={8192}
                  placeholder={changed ? '填写凭据，不含 Bearer 前缀' : '留空保留原凭据'}
                  hint="凭据加密储存，保存后无法回显。"
                />
              )
            )}
          </>
        )}
        <Row
          name="启用渠道"
          desc={old && related.length ? '影响 ' + related.length + ' 个关联模型。' : '启用后才会参与调度。'}
          side={
            <Toggle
              label="启用渠道"
              on={enabled}
              change={(v) => {
                toggle(v)
                ack(undefined)
              }}
            />
          }
        />
        {old?.enabled && !enabled && <PauseReview id={old.id} version={old.version} accept={ack} />}
        <div className="live-fields">
          <Input
            name="parallel"
            type="number"
            label="并发上限"
            min={1}
            max={512}
            required
            defaultValue={old?.parallel || 32}
          />
          <Input
            name="timeout"
            type="number"
            label="请求超时 · 秒"
            min={2}
            max={600}
            required
            defaultValue={old?.timeout || 90}
          />
          <Input
            name="rpm"
            type="number"
            label="每分钟请求数"
            min={0}
            max={1000000}
            defaultValue={old?.limits.rpm || 0}
          />
          <Input
            disabled={application(profile)}
            name="tpm"
            type="number"
            label="每分钟 tokens"
            min={0}
            max={1000000000}
            defaultValue={old?.limits.tpm || 0}
          />
        </div>
        <Hint>
          {application(profile)
            ? '应用的实际用量包含隐藏提示词，无法按单位时间限制 tokens。请选择并发和每分钟请求数上限。'
            : '速率填 0 表示不单独限制。控制首字等待和生成速度，请前往智能路由。'}
        </Hint>
        {old && (
          <details className="live-detail">
            <summary>维护与归档</summary>
            <div className="stack">
              <Row
                icon={RefreshCw}
                name="重置线路健康度"
                desc="清除冷却与近期样本，不改变历史账单。"
                side={
                  <B
                    size="sm"
                    variant="border"
                    onClick={() =>
                      run(async () => {
                        await api('channels/' + old.id + '/reset', {})
                      }, '已重置健康度')
                    }
                  >
                    重置
                  </B>
                }
              />
              {!!related.length ? (
                <p>先在关联模型中移除此渠道才能归档。涉及 {related.map((m) => m.id).join('、')}。</p>
              ) : archiving ? (
                <>
                  <Hint tone="orange">归档后将清除密钥。历史请求会保留。</Hint>
                  <B
                    variant="danger"
                    onClick={() =>
                      run(async () => {
                        await api('channels/' + old.id + '/archive', { version: old.version })
                        dismiss()
                      }, '渠道已归档')
                    }
                  >
                    确认归档
                  </B>
                </>
              ) : (
                <B variant="dangerSoft" onClick={() => ask(true)}>
                  归档渠道
                </B>
              )}
            </div>
          </details>
        )}
      </Form>
    </Overlay>
  )
}
export function Health() {
  const { s, pop, reload, note, workspace } = useSite(),
    [model, pick] = useState('')
  const list = s.channels.filter(
    (c) => !model || s.models.find((m) => m.name === model)?.lanes?.some((l) => l.channel === c.id),
  )
  return (
    <>
      <PageTitle
        title="服务监控"
        sub="近 15 分钟 · 首字耗时取 P90，生成速度取中位数。样本过少时可手动验证上游目录。"
        action={
          <>
            <B variant="border" icon={Bell} onClick={() => pop('alerts')}>
              告警中心{s.openAlerts ? ' · ' + s.openAlerts : ''}
            </B>
            <B
              variant="border"
              icon={RefreshCw}
              onClick={() => void reload().catch(() => note('刷新失败', true))}
            >
              刷新
            </B>
            <B icon={ArrowUpRight} onClick={() => workspace('routing')}>
              预演选路
            </B>
          </>
        }
      />
      <div className="live-filters">
        <Select
          label="筛选模型"
          value={model}
          options={{ '': '全部模型', ...options(s.models) }}
          onChange={pick}
        />
      </div>
      <div className="content-stack">
        <MonitorList />
        {list.map((c) => {
          const h = s.health[c.id]
          const models = s.models.filter(
            (m) => (!model || model === m.id) && m.lanes?.some((l) => l.channel === c.id),
          )
          return (
            <Box
              key={c.id}
              title={
                <div className="row gap-2">
                  {c.name}
                  <Status value={!c.enabled ? 'disabled' : h?.state || 'unknown'} />
                </div>
              }
              sub={
                '并发 ' +
                (h?.inFlight || 0) +
                ' / ' +
                c.parallel +
                ' · 每分钟 ' +
                number(h?.rpm || 0) +
                ' 次，' +
                number(h?.tpm || 0) +
                ' tokens'
              }
              action={
                <>
                  <LinkBtn onClick={() => pop('inventory', c.id)}>检查目录</LinkBtn>
                  <IconBtn icon={Settings2} label={'配置 ' + c.name} onClick={() => pop('channel', c.id)} />
                </>
              }
            >
              {models.length ? (
                <Table columns={['模型', '样本数', '首字耗时', '生成速度', '失败率', '策略']}>
                  {models.map((m) => {
                    const stats = h?.models[m.id]
                    return (
                      <tr key={m.id}>
                        <td>
                          <div className="row gap-2">
                            <Logo name={m.logo} size={20} />
                            <strong>{m.id}</strong>
                          </div>
                        </td>
                        <td>{stats?.samples || 0}</td>
                        <td>{stats?.ttft == null ? '—' : stats.ttft + ' ms'}</td>
                        <td>{stats?.tps == null ? '—' : stats.tps + ' t/s'}</td>
                        <td>{stats?.samples ? stats.errorRate.toFixed(1) + '%' : '—'}</td>
                        <td>
                          <B
                            variant="ghost"
                            size="sm"
                            onClick={() => workspace('routing/' + encodeURIComponent(m.name))}
                          >
                            查看策略
                          </B>
                        </td>
                      </tr>
                    )
                  })}
                </Table>
              ) : (
                <Empty title="尚未关联模型" />
              )}
            </Box>
          )
        })}
        {!list.length && (
          <Box>
            <Empty
              icon={ShieldCheck}
              title="暂无可监控的渠道"
              action={<B onClick={() => pop('channel')}>新增渠道</B>}
            />
          </Box>
        )}
      </div>
    </>
  )
}
