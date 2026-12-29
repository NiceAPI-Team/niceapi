import { useState } from 'react'
import {
  ArrowUpRight,
  Eye,
  Megaphone,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
} from 'lucide-react'
import { api, useAction, useSite } from './brain'
import { options, stamp, type SiteSettings } from './data'
import { B, Field, Hint, IconBtn, Overlay, Row, SearchBox, Seg, Select, Toggle, art, cx } from './ui'
import { Input, Form } from './common'
import { Choices } from './access'
import { externalLink, linkNames, type SiteLinks, type LinkName } from './site-feed'

const audiences = {
  all: '首页及全部账号',
  public: '仅公开首页',
  signed: '所有登录账号',
  project: '指定项目的成员',
  admin: '仅管理员',
}
type Scope = keyof typeof audiences
type Draft = {
  id?: string
  title: string
  text: string
  scope: Scope
  project: string
  action: LinkName | ''
  enabled: boolean
  pinned: boolean
  start: number | null
  end: number | null
  changed?: number
}
type Page = SiteSettings & {
  description: string
  links: SiteLinks
  notices: Draft[]
  updated?: number
  previous?: {
    version: number
    name: string
    published: boolean
    updated?: number
    modelCount: number
    noticeCount: number
  }
}
type Tab = 'brand' | 'news' | 'links' | 'models'
const empty: Draft = {
  title: '',
  text: '',
  scope: 'signed',
  project: '',
  action: '',
  enabled: true,
  pinned: false,
  start: null,
  end: null,
}
const linkKeys = Object.keys(linkNames) as LinkName[]
const slogan = '让每一次调用，都更好'
const examples = {
  help: 'docs.example.org/start',
  support: 'support.example.org',
  terms: 'example.org/terms',
  privacy: 'example.org/privacy',
}
const status = (v: Draft, t: number) =>
  !v.enabled ? '已暂停' : v.end && v.end <= t ? '已到期' : v.start && v.start > t ? '已定时' : '生效中'
const local = (n: number | null) =>
  n ? new Date(n - new Date(n).getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : ''
const time = (str: string) => (str ? new Date(str).getTime() : null)
const list = (links: SiteLinks) => linkKeys.filter((k) => externalLink(links[k]))
function matches(v: Draft, view: Scope, project: string) {
  if (v.scope === 'all' || (v.scope === view && view !== 'project')) return true
  if (view === 'public') return false
  return v.scope === 'signed' || (view === 'project' && v.scope === 'project' && project === v.project)
}
function active(page: Page, view: Scope, project: string, t: number) {
  return page.notices
    .filter((n) => status(n, t) === '生效中' && matches(n, view, project))
    .sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) || (b.start || b.changed || t) - (a.start || a.changed || t),
    )
}
function Artwork({ page, t }: { page: Page; t: number }) {
  const first = active(page, 'public', '', t)[0]
  return (
    <div className="se-art">
      <img src={art.weave} alt="" />
      <div>
        <span>
          <img src={art.mark} alt="" />
          {page.name || 'NiceAPI'}
        </span>
        <strong>{page.intro || slogan}</strong>
        <p>{page.description || '一个接口，连接多种 AI 服务。从一次在线体验开始，用量和费用随时可查。'}</p>
        {(first || page.notice) && (
          <small>
            <Sparkles size={13} />
            {first?.title || page.notice}
          </small>
        )}
      </div>
    </div>
  )
}

function Preview({ page, close }: { page: Page; close: () => void }) {
  const { s } = useSite()
  const [target, choose] = useState<Scope>('public')
  const [project, pick] = useState(s.projects[0]?.id || '')
  const [when, schedule] = useState('')
  const t = time(when) || Date.now()
  const rows = active(page, target, project, t)
  return (
    <Overlay title="发布前预览" subtitle="预览只在当前浏览器显示，不会发送通知。" width={680} close={close}>
      <div className="stack se-preview">
        <div className="se-fields">
          <Field label="模拟查看身份">
            <Select
              label="模拟查看身份"
              options={{ public: '首页访客', signed: '普通账号', project: '指定项目成员', admin: '管理员' }}
              value={target}
              onChange={(v) => choose(v as Scope)}
            />
          </Field>
          <Input label="预览时间（本机）" type="datetime-local" v={when} change={schedule} />
        </div>
        {target === 'project' && (
          <Select label="预览项目" value={project} options={options(s.projects)} onChange={pick} />
        )}
        {!page.published && <Hint tone="orange">当前关闭了自定义站点。下方模拟开启后的效果。</Hint>}
        {target === 'public' && <Artwork page={page} t={t} />}
        <div className="se-preview-list">
          <b>此时可见的公告</b>
          {rows.map((row, i) => (
            <article key={row.id || i}>
              <b>
                {row.pinned && <Pin size={14} />}
                {row.title}
              </b>
              <p>{row.text}</p>
              {row.action && (
                <small>
                  {linkNames[row.action]} · {externalLink(page.links[row.action])?.host || '未设置'}
                </small>
              )}
            </article>
          ))}
          {page.notice && (
            <article>
              <b>{target !== 'public' && <Pin size={14} aria-label="置顶" />}站点公告</b>
              <p>{page.notice}</p>
            </article>
          )}
          {!rows.length && !page.notice && <p>这个时间没有面向该身份的公告。</p>}
        </div>
        {target === 'public' && (
          <>
            <small>公开模型 · {page.models.length}</small>
            {!!page.models.length && (
              <div className="se-tags">
                {page.models.map((v) => (
                  <span key={v}>{v}</span>
                ))}
              </div>
            )}
            <div className="se-tags">
              {list(page.links).map((k) => (
                <span key={k}>
                  {linkNames[k]} · {externalLink(page.links[k])?.host}
                </span>
              ))}
            </div>
          </>
        )}
      </div>
    </Overlay>
  )
}

function NoticeForm({
  initial,
  links,
  save,
  close,
}: {
  initial?: Draft
  links: SiteLinks
  save: (v: Draft) => void
  close: () => void
}) {
  const { s } = useSite()
  const [item, set] = useState<Draft>(initial || empty)
  const update = (changes: Partial<Draft>) => set((v) => ({ ...v, ...changes }))
  const choices = Object.fromEntries([['', '不附带链接'], ...list(links).map((k) => [k, linkNames[k]])])
  const invalid = item.start && item.end && item.start >= item.end
  const missing = !!(item.action && !choices[item.action])
  const mismatch = item.text.split('\n').length > 20
  return (
    <Overlay
      title={initial ? '编辑公告' : '新建公告'}
      subtitle="先加入待发布列表，最后在站点设置中统一保存。"
      width={636}
      close={close}
    >
      <Form
        onSubmit={() =>
          save({ ...item, text: item.text.trim(), title: item.title.trim(), changed: Date.now() })
        }
        submit={initial ? '保留修改' : '加入待发布列表'}
        disabled={
          !item.title.trim() ||
          !item.text.trim() ||
          !!invalid ||
          missing ||
          mismatch ||
          (item.scope === 'project' && !item.project)
        }
      >
        <Input
          label="公告标题"
          v={item.title}
          change={(title) => update({ title })}
          maxLength={56}
          placeholder="例如，周六上午服务维护"
          required
        />
        <Field
          label="公告正文"
          hint={mismatch ? '请缩短至 20 行以内。' : '纯文本，支持换行 · ' + item.text.length + '/720'}
        >
          <textarea
            className="entry se-message"
            aria-label="公告正文"
            rows={4}
            required
            maxLength={720}
            value={item.text}
            onChange={(e) => update({ text: e.target.value })}
            placeholder="说明影响范围、预计时间和用户可以采取的操作。"
          />
        </Field>
        <div className="se-fields">
          <Field label="谁可以看到">
            <Select
              label="谁可以看到"
              options={audiences}
              value={item.scope}
              onChange={(v) =>
                update({
                  scope: v as Scope,
                  project: v === 'project' ? item.project || s.projects[0]?.id || '' : '',
                })
              }
            />
          </Field>
          <Field
            label="附带入口"
            hint={list(links).length ? '仅可使用已配置的站点链接。' : '可先在「帮助链接」添加入口。'}
          >
            <Select
              label="附带入口"
              options={choices}
              value={item.action}
              onChange={(v) => update({ action: v as Draft['action'] })}
            />
          </Field>
        </div>
        {item.scope === 'project' && (
          <Field label="目标项目">
            <Select
              label="目标项目"
              value={item.project}
              options={options(s.projects)}
              onChange={(project) => update({ project })}
            />
          </Field>
        )}
        {missing && <Hint tone="orange">此链接已移除，请重新选择附带入口。</Hint>}
        <div className="se-fields">
          <Input
            label="生效时间（本机）"
            hint="留空则发布后立即生效。"
            type="datetime-local"
            v={local(item.start)}
            change={(v) => update({ start: time(v) })}
          />
          <Input
            label="到期时间（本机）"
            hint="留空则保留至手动下线。"
            type="datetime-local"
            v={local(item.end)}
            change={(v) => update({ end: time(v) })}
          />
        </div>
        {!!invalid && <Hint tone="red">到期时间须晚于生效时间。</Hint>}
        {item.end !== null && item.end <= Date.now() && (
          <Hint tone="orange">这条公告已到期，保存后不会展示。</Hint>
        )}
        <Row
          name="置顶公告"
          desc="优先排列。普通用户进入工作台时，会看到一条可关闭的未读提醒。"
          side={<Toggle label="置顶公告" on={item.pinned} change={(pinned) => update({ pinned })} />}
        />
      </Form>
    </Overlay>
  )
}

function Announcements({ page, patch }: { page: Page; patch: (c: Partial<Page>) => void }) {
  const { s } = useSite()
  const [idx, edit] = useState<number>()
  const [remove, ask] = useState<number>()
  const replace = (at: number, change: Partial<Draft>) =>
    patch({ notices: page.notices.map((v, i) => (i === at ? { ...v, ...change } : v)) })
  const close = () => edit(undefined)
  return (
    <div className="stack">
      <div className="se-heading">
        <div>
          <b>公告列表 · {page.notices.length}/16</b>
          <p>按生效时间自动发布，用户可以标记已读或收起。</p>
        </div>
        <B variant="soft" icon={Plus} onClick={() => edit(-1)} disabled={page.notices.length >= 16}>
          新建公告
        </B>
      </div>
      {s.site.notice && (
        <Input
          label="原首页公告"
          v={page.notice}
          change={(notice) => patch({ notice })}
          maxLength={260}
          hint="显示在公开首页和所有账号的消息面板，登录后置顶。清空并保存即可移除。"
        />
      )}
      {!page.notices.length && !page.notice && (
        <div className="se-empty">
          <Megaphone size={22} />
          <b>还没有公告</b>
          <p>发布服务调整、功能更新或面向一个项目的使用提醒。</p>
        </div>
      )}
      <div className="se-stories">
        {page.notices.map((v, i) => {
          const state = status(v, Date.now())
          return (
            <article key={v.id || i}>
              <button type="button" onClick={() => edit(i)}>
                <span>
                  <b>{v.title}</b>
                  <small className={cx(state === '生效中' && 'se-live')}>
                    {!page.published && state === '生效中' ? '待发布' : state}
                  </small>
                </span>
                <small>
                  {v.scope === 'project'
                    ? s.projects.find((p) => p.id === v.project)?.name
                    : audiences[v.scope]}{' '}
                  · {v.start ? stamp(v.start) : '立即'} 生效{v.end ? ' · ' + stamp(v.end) + ' 到期' : ''}
                </small>
              </button>
              <div>
                <Toggle
                  label={v.title + ' · 启用'}
                  on={v.enabled}
                  change={(enabled) => replace(i, { enabled })}
                />
                <IconBtn
                  icon={v.pinned ? PinOff : Pin}
                  label={v.pinned ? '取消置顶' : '置顶'}
                  className={v.pinned ? 'se-pinned' : ''}
                  onClick={() => replace(i, { pinned: !v.pinned })}
                />
                <IconBtn icon={Pencil} label={'编辑 · ' + v.title} onClick={() => edit(i)} />
                <IconBtn icon={Trash2} label={'删除 · ' + v.title} onClick={() => ask(i)} />
              </div>
            </article>
          )
        })}
      </div>
      {idx !== undefined && (
        <NoticeForm
          initial={page.notices[idx]}
          links={page.links}
          close={close}
          save={(v) => {
            if (idx < 0) patch({ notices: [v, ...page.notices] })
            else replace(idx, v)
            close()
          }}
        />
      )}
      {remove !== undefined && (
        <Overlay title="移除公告" close={() => ask(undefined)} width={430}>
          <div className="stack">
            <p>「{page.notices[remove].title}」会在保存站点设置后下线。</p>
            <B
              variant="danger"
              onClick={() => {
                patch({ notices: page.notices.filter((_, i) => i !== remove) })
                ask(undefined)
              }}
            >
              确认移除
            </B>
          </div>
        </Overlay>
      )}
    </div>
  )
}

export default function SiteEditor() {
  const { s, go, reload } = useSite()
  const { busy, run, error } = useAction()
  const base: Page = { description: '', notices: [], links: {}, ...s.site }
  const [page, set] = useState(base)
  const [tab, choose] = useState<Tab>('brand')
  const [preview, show] = useState(false)
  const [restore, revert] = useState(false)
  const [query, search] = useState('')
  const patch = (changes: Partial<Page>) => set((p) => ({ ...p, ...changes }))
  const enabled = s.models.filter((m) => m.enabled)
  const visible = enabled.filter((m) => m.id.toLowerCase().includes(query.trim().toLowerCase()))
  const valid = page.models.filter((key) => enabled.some((m) => m.id === key))
  const dirty = JSON.stringify(page) !== JSON.stringify(base)
  const badLink = linkKeys.find(
    (k) => page.links[k] && (!externalLink(page.links[k]) || /[?@\\\s]/.test(page.links[k]!)),
  )
  const missing = page.notices.find((row) => row.action && !page.links[row.action])
  const wrongModels = page.published && valid.length !== page.models.length
  const warning = badLink
    ? linkNames[badLink] + '需填写公开的 HTTPS 网页地址。'
    : missing
      ? '「' + missing.title + '」的附带链接已移除，请在公告中重新选择。'
      : wrongModels
        ? '请先移除已停用的公开模型。'
        : page.models.length > 36
          ? '最多展示 36 个模型。'
          : ''
  const save = () =>
    void run(
      async () => {
        const { version, name, intro, description, notice, notices, published, links, models } = page
        await api('homepage', {
          version,
          name,
          intro,
          description,
          notice,
          notices,
          published,
          links,
          models,
        })
      },
      page.published ? '已发布站点设置' : '站点设置已保存，当前使用默认首页',
    )
  const old = page.previous
  return (
    <section className="box se-box">
      <header className="se-heading">
        <div>
          <b>站点与公告</b>
          <small>
            {base.published ? '已发布' : '默认首页'} · v{base.version}
            {base.updated ? ' · ' + stamp(base.updated) : ''}
          </small>
        </div>
        <div className="se-actions">
          <B icon={Eye} variant="border" size="sm" onClick={() => show(true)}>
            预览
          </B>
          <IconBtn label="查看网站" icon={ArrowUpRight} onClick={() => go('')} />
        </div>
      </header>
      <Row
        name="展示自定义站点"
        desc="关闭后保留设置，暂停公告、外部链接和公开模型展示。"
        side={
          <Toggle label="展示自定义站点" on={page.published} change={(published) => patch({ published })} />
        }
      />
      <Seg<Tab>
        name="站点设置"
        style="line"
        value={tab}
        onChange={choose}
        options={{ brand: '品牌首页', news: '公告', links: '帮助链接', models: '公开模型' }}
      />
      <div className="se-body">
        {tab === 'brand' && (
          <div className="stack">
            <Artwork page={page} t={Date.now()} />
            <div className="se-fields">
              <Input
                label="站点名称"
                v={page.name}
                change={(name) => patch({ name })}
                maxLength={36}
                placeholder="NiceAPI"
              />
              <Input
                label="首页主标题"
                v={page.intro}
                change={(intro) => patch({ intro })}
                maxLength={140}
                placeholder={slogan}
              />
            </div>
            <Input
              label="一句话介绍"
              v={page.description}
              change={(description) => patch({ description })}
              maxLength={140}
              placeholder="留空时沿用默认介绍，自动显示可用模型数"
            />
          </div>
        )}
        {tab === 'news' && <Announcements page={page} patch={patch} />}
        {tab === 'links' && (
          <div className="stack">
            <Hint>
              这些入口会公开显示在网站底部。帮助和支持也会出现在工作台的消息通知中。只填写可信的 HTTPS
              网页，留空即可隐藏。
            </Hint>
            <div className="se-fields">
              {linkKeys.map((k) => (
                <Input
                  key={k}
                  label={linkNames[k]}
                  type="url"
                  v={page.links[k] || ''}
                  change={(v) => patch({ links: { ...page.links, [k]: v.trim() } })}
                  maxLength={480}
                  placeholder={'https://' + examples[k]}
                  hint={badLink === k ? '请检查协议、域名和链接格式。' : externalLink(page.links[k])?.host}
                />
              ))}
            </div>
            <small>仅支持公开域名，不含登录信息、非标准端口或查询参数。站点不会抓取外部页面内容。</small>
          </div>
        )}
        {tab === 'models' && (
          <div className="stack">
            <div className="se-heading">
              <div>
                <b>对外展示 · {page.models.length}/36</b>
                <p>访客可查看调用名、能力和销售价。上游来源与采购成本不公开。</p>
              </div>
            </div>
            <SearchBox value={query} onChange={search} placeholder="搜索模型名称" />
            {visible.length > 0 ? (
              <Choices
                label="公开模型"
                selected={page.models}
                change={(models) => patch({ models })}
                all="不公开"
                options={options(visible)}
              />
            ) : (
              <p className="se-empty">{query ? '没有匹配的模型。' : '暂时没有可公开的已启用模型。'}</p>
            )}
            {valid.length < page.models.length && (
              <B size="sm" variant="soft" onClick={() => patch({ models: valid })}>
                移除全部失效项
              </B>
            )}
          </div>
        )}
      </div>
      {(error || warning) && (
        <Hint tone="orange">
          {warning || error}
          {!warning && error && (
            <button type="button" className="route-link" onClick={() => void reload()}>
              重新加载设置
            </button>
          )}
        </Hint>
      )}
      <footer className="se-end">
        {old && (
          <B icon={RotateCcw} size="sm" variant="ghost" onClick={() => revert(true)} disabled={busy}>
            撤销上次变更
          </B>
        )}
        <div className="se-actions">
          {dirty && (
            <B variant="border" size="sm" disabled={busy} onClick={() => set(base)}>
              放弃修改
            </B>
          )}
          <B busy={busy} disabled={!dirty || !!warning} onClick={save}>
            {page.published ? '保存并发布' : '保存设置'}
          </B>
        </div>
      </footer>
      {preview && <Preview page={page} close={() => show(false)} />}
      {restore && old && (
        <Overlay title="撤销上次站点变更" width={480} close={() => revert(false)}>
          <div className="stack">
            <Hint tone="orange">将恢复 v{old.version} 并生成新版本。当前未保存的修改会丢失。</Hint>
            <div className="se-preview-list">
              <b>
                {old.name || 'NiceAPI'} · {old.published ? '自定义站点' : '默认首页'}
              </b>
              <p>
                {old.noticeCount} 条公告 · {old.modelCount} 个公开模型
              </p>
            </div>
            <B
              icon={RotateCcw}
              busy={busy}
              onClick={() =>
                void run(async () => {
                  await api('homepage', {
                    operation: 'restore',
                    version: base.version,
                    restoreVersion: old.version,
                  })
                  revert(false)
                }, '已恢复上一版站点设置')
              }
            >
              确认恢复 v{old.version}
            </B>
          </div>
        </Overlay>
      )}
    </section>
  )
}
