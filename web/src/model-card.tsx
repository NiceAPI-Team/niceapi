import { useState } from 'react'
import { api, useSite, useAction } from './brain'
import { brand, brandNames } from './data'
import { Form, Input } from './common'
import { Field, Logo, Overlay, Row, Select, Toggle, Hint, Empty } from './ui'

export function ModelCardForm() {
  const { s, popup, dismiss } = useSite()
  const model = s.models.find((m) => m.id === popup?.id)
  const card = model?.card
  const [vendor, source] = useState(card?.vendor || '')
  const [logo, icon] = useState(card?.logo || '')
  const [description, describe] = useState(card?.description || '')
  const [vision, see] = useState(!!card?.vision)
  const [tools, call] = useState(!!card?.tools)
  const [featured, star] = useState(!!card?.featured)
  const [tags, edit] = useState(card?.tags.join('，') || '')
  const labels = [
    ...new Set(
      tags
        .split(/[,，、]/)
        .map((x) => x.trim())
        .filter(Boolean),
    ),
  ]
  const { run, busy } = useAction()
  if (!model)
    return (
      <Overlay title="展示资料">
        <Empty title="模型不存在" />
      </Overlay>
    )
  const bad = labels.length > 6 || labels.some((l) => [...l].length > 14)
  const submit = () =>
    run(async () => {
      await api('models/card', {
        name: model.id,
        version: card?.version || 0,
        logo,
        vendor,
        description,
        tags: labels,
        vision,
        tools,
        featured,
      })
      dismiss()
    }, '展示资料已更新')
  return (
    <Overlay title="展示资料" subtitle="只改变模型在广场的展示，不影响调用名和路由。" width={545}>
      <Form busy={busy} onSubmit={submit} submit="更新资料" disabled={bad}>
        <div className="model-card-preview">
          <Logo name={logo || brand(model.id)} size={36} />
          <div>
            <strong>{model.id}</strong>
            <p>
              {vendor || brandNames[logo || brand(model.id)] || '自定义模型'} · {model.type}
              {featured ? ' · 推荐' : ''}
            </p>
          </div>
        </div>
        <div className="live-fields">
          <Input label="厂商" v={vendor} change={source} placeholder="按名称自动识别" maxLength={36} />
          <Field label="图标">
            <Select
              label="图标"
              value={logo}
              onChange={icon}
              options={{
                '': '自动匹配',
                mark: '站点图标',
                ...brandNames,
                google: 'Google',
                bytedance: '字节跳动',
                anthropic: 'Anthropic 标志',
              }}
            />
          </Field>
        </div>
        <Input
          label="简介"
          v={description}
          change={describe}
          maxLength={150}
          placeholder="适合的任务、限制或使用建议"
        />
        <Input
          label="标签"
          v={tags}
          change={edit}
          placeholder="中文写作，代码，短文本"
          hint="用逗号分隔，最多 6 个，每个最多 14 字"
        />
        {bad && <Hint tone="orange">请缩短或减少标签</Hint>}
        <Row
          name="优先推荐"
          desc="在默认排序下靠前展示"
          side={<Toggle label="优先推荐" on={featured} change={star} />}
        />
        {['chat', 'responses'].includes(model.kind) && (
          <details className="live-detail">
            <summary>已验证的客户端能力</summary>
            <p>仅勾选用上游实际验证过的功能。接入助手会根据此处的声明和项目可用线路生成配置。</p>
            <Row
              name="图片输入"
              side={
                <Toggle
                  label="图片输入"
                  on={vision}
                  disabled={model.blocked?.includes('vision') && !vision}
                  change={see}
                />
              }
            />
            <Row
              name="工具调用"
              side={
                <Toggle
                  label="工具调用"
                  on={tools}
                  disabled={model.blocked?.includes('tools') && !tools}
                  change={call}
                />
              }
            />
          </details>
        )}
        <Hint>这些信息对该模型可见范围内的用户公开。首页发布范围需要在平台设置中单独配置。</Hint>
      </Form>
    </Overlay>
  )
}
