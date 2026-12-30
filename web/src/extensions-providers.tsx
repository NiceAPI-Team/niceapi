import { useState } from 'react'
import { ArrowRight, ArrowUpRight, Network } from 'lucide-react'
import { useSite } from './brain'
import { B, CopyButton, Empty, Hint, Label, Logo, Overlay, SearchBox } from './ui'
export const providers: Record<string, string> = {
  openai: 'OpenAI 兼容',
  anthropic: 'Anthropic',
  gemini: 'Google Gemini',
}
type Template = {
  id: string
  name: string
  url: string
  provider: string
  logo?: string
  docs: string
  profile?: string
  help?: string
}
const dashscope = 'https://help.aliyun.com/zh/model-studio/base-url'
export const templates: Template[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    provider: 'openai',
    logo: 'openai',
    url: 'https://api.openai.com/v1',
    docs: 'https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create',
  },
  {
    id: 'anthropic',
    name: 'Anthropic Claude',
    provider: 'anthropic',
    logo: 'claude',
    url: 'https://api.anthropic.com/v1',
    docs: 'https://platform.claude.com/docs/en/build-with-claude/working-with-messages',
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    provider: 'gemini',
    logo: 'gemini',
    url: 'https://generativelanguage.googleapis.com/v1beta',
    docs: 'https://ai.google.dev/api/generate-content',
  },
  {
    id: 'azure',
    name: 'Azure OpenAI v1',
    provider: 'openai',
    profile: 'azure',
    url: 'https://{资源名}.openai.azure.com/openai/v1',
    docs: 'https://learn.microsoft.com/en-us/azure/foundry/openai/api-version-lifecycle',
    help: '支持资源名或完整 Azure v1 地址。模型需填写该资源的部署名。',
  },
  {
    id: 'ollama',
    name: '本地 Ollama',
    provider: 'openai',
    profile: 'ollama',
    url: 'http://127.0.0.1:11434/v1',
    docs: 'https://docs.ollama.com/api/openai-compatibility',
    help: '地址相对于网关主机。需在服务端 NICEAPI_ALLOW_ORIGINS 中精确批准协议、主机和端口。仅限无需认证的实例。',
  },
  {
    id: 'gemini-oauth',
    name: 'Gemini · OAuth',
    provider: 'gemini',
    profile: 'gemini-oauth',
    logo: 'gemini',
    url: 'https://generativelanguage.googleapis.com/v1beta',
    docs: 'https://ai.google.dev/gemini-api/docs/oauth',
    help: '使用 Google Cloud 配额项目和短期 OAuth 访问令牌。令牌到期前需要手动更新。',
  },
  {
    id: 'vertex',
    name: 'Google Vertex AI',
    provider: 'gemini',
    profile: 'vertex-sa',
    logo: 'gemini',
    url: 'https://aiplatform.googleapis.com/v1/projects/{项目}/locations/global/publishers/google',
    docs: 'https://docs.cloud.google.com/gemini/platform/resources/locations',
    help: '原生 Gemini 对话与计数。请选择已开放模型的区域，服务账号需要该项目的 Vertex AI 调用权限。',
  },
  {
    id: 'bedrock',
    name: 'AWS Bedrock',
    provider: 'openai',
    profile: 'bedrock',
    url: 'https://bedrock-runtime.{区域}.amazonaws.com',
    docs: 'https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys.html',
    help: '使用 Bedrock API Key 调用 Converse。支持文字、内嵌图片和函数工具。请勿填写 IAM 访问密钥对。',
  },
  {
    id: 'mj',
    name: 'MJ 绘图网关',
    provider: 'openai',
    profile: 'mj',
    url: 'https://{任务服务}/mj',
    docs: 'https://github.com/novicezk/midjourney-proxy',
    help: '接入已授权的 MJ 兼容网关。支持绘图、放大、变体和重绘。请勿填写 Discord 用户凭据。',
  },
  {
    id: 'fal-kling',
    name: '可灵 2.6 · fal.ai',
    provider: 'openai',
    profile: 'fal-kling',
    url: 'https://queue.fal.run',
    docs: 'https://fal.ai/models/fal-ai/kling-video/v2.6/pro/text-to-video/api',
    help: '通过 fal.ai 队列生成 5 秒或 10 秒视频，支持原生音轨。需使用 fal.ai 的访问密钥。',
  },
  {
    id: 'dify',
    name: 'Dify 应用',
    provider: 'openai',
    profile: 'dify',
    url: 'https://api.dify.ai/v1',
    docs: 'https://docs.dify.ai/en/api-reference/guides/get-started',
    help: '应用密钥绑定一个对话应用。只发送一条用户消息，输出由应用控制。自托管服务需在网关明确批准来源。',
  },
  {
    id: 'coze',
    name: '扣子 · Coze',
    provider: 'openai',
    profile: 'coze',
    url: 'https://api.coze.cn/v3',
    docs: 'https://docs.coze.com/developer_guides/chat_v3',
    help: '只发送用户与助手文字消息，关闭自动保存历史。请先将智能体发布为 API 服务。',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    provider: 'openai',
    logo: 'deepseek',
    url: 'https://api.deepseek.com',
    docs: 'https://api-docs.deepseek.com/',
  },
  {
    id: 'qwen',
    name: '阿里云百炼 · 北京',
    provider: 'openai',
    logo: 'qwen',
    url: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    docs: dashscope,
  },
  {
    id: 'zhipu',
    name: '智谱开放平台',
    provider: 'openai',
    logo: 'zhipu',
    url: 'https://open.bigmodel.cn/api/paas/v4',
    docs: 'https://docs.bigmodel.cn/cn/guide/develop/openai/introduction',
  },
  {
    id: 'kimi',
    name: 'Kimi · 中国',
    provider: 'openai',
    logo: 'kimi',
    url: 'https://api.moonshot.cn/v1',
    docs: 'https://platform.kimi.com/docs/api/balance',
    help: '使用中国站凭据，余额以人民币显示。',
  },
  {
    id: 'kimi-intl',
    name: 'Kimi · 国际',
    provider: 'openai',
    logo: 'kimi',
    url: 'https://api.moonshot.ai/v1',
    docs: 'https://platform.kimi.ai/docs/api/balance',
    help: '仅使用国际站凭据，余额以美元显示。',
  },
  {
    id: 'novita',
    name: 'Novita AI',
    provider: 'openai',
    url: 'https://api.novita.ai/openai/v1',
    docs: 'https://docs.novita.ai/api-reference/api-reference-overview',
    help: '使用 OpenAI 兼容接口，支持手动查看余额和信用额度。',
  },
  {
    id: 'siliconflow',
    name: '硅基流动 · 中国',
    provider: 'openai',
    url: 'https://api.siliconflow.cn/v1',
    docs: 'https://docs.siliconflow.cn/docs/userguide/quickstart',
    help: '厂商已停止提供原余额接口，请在硅基流动控制台查看。',
  },
  {
    id: 'mistral',
    name: 'Mistral AI',
    provider: 'openai',
    logo: 'mistral',
    url: 'https://api.mistral.ai/v1',
    docs: 'https://docs.mistral.ai/api/endpoint/chat',
  },
  {
    id: 'openrouter',
    profile: 'openrouter',
    help: '请使用目录中的完整模型标识。仅允许管理员配置的模型，不接受客户端指定的备用模型列表。',
    name: 'OpenRouter',
    provider: 'openai',
    url: 'https://openrouter.ai/api/v1',
    docs: 'https://openrouter.ai/docs/quickstart',
  },
  {
    id: 'qwen-intl',
    name: '阿里云百炼 · 新加坡',
    provider: 'openai',
    logo: 'qwen',
    url: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    docs: dashscope,
  },
  {
    id: 'qwen-us',
    name: '阿里云百炼 · 美国',
    provider: 'openai',
    logo: 'qwen',
    url: 'https://dashscope-us.aliyuncs.com/compatible-mode/v1',
    docs: dashscope,
  },
]
export function findTemplate(provider: string, url: string, profile = '') {
  if (profile)
    return templates.find(
      (t) =>
        t.profile === (profile === 'azure-entra' ? 'azure' : profile === 'vertex' ? 'vertex-sa' : profile),
    )
  return templates.find(
    (p) => !p.profile && p.provider === provider && p.url === url.trim().replace(/\/+$/, ''),
  )
}
export function initialUrl(t?: Template) {
  return t?.url.includes('{') ? '' : t?.url || ''
}
export function credentialsName(profile: string) {
  if (profile === 'vertex') return 'Google Cloud 访问令牌'
  if (profile === 'bedrock') return 'Bedrock API 密钥'
  if (profile === 'mj') return 'MJ 网关密钥'
  if (profile === 'fal-kling') return 'fal.ai API 密钥'
  if (profile === 'coze') return '扣子访问令牌'
  if (profile === 'dify') return 'Dify 应用密钥'
  return profile === 'azure'
    ? 'Azure API 密钥'
    : profile === 'azure-entra'
      ? 'Microsoft Entra 访问令牌'
      : profile === 'gemini-oauth'
        ? 'Google OAuth 访问令牌'
        : '上游 API 密钥'
}
export function azureUrl(input: string) {
  const value = input.trim()
  if (/^[A-Za-z0-9-]+$/.test(value)) return 'https://' + value + '.openai.azure.com/openai/v1'
  if (/^https:\/\/[A-Za-z0-9-]+\.(openai|services\.ai)\.azure\.com\/?$/i.test(value))
    return value.replace(/\/$/, '') + '/openai/v1'
  return value
}
export function TemplateInfo({ tpl }: { tpl: Template }) {
  return (
    <div className="ec-template-info">
      {tpl.logo ? <Logo name={tpl.logo} size={19} /> : <Network size={18} />} <span>{tpl.name}</span>
      <a href={tpl.docs} target="_blank" rel="noreferrer">
        官方文档
        <ArrowUpRight size={14} />
      </a>
    </div>
  )
}
export function TemplateList({ close }: { close: () => void }) {
  const { s, pop } = useSite()
  const [q, search] = useState('')
  const list = templates.filter((p) =>
    (p.name + ' ' + p.url + ' ' + p.id + ' ' + providers[p.provider])
      .toLowerCase()
      .includes(q.toLowerCase().trim()),
  )
  return (
    <Overlay
      title="接入模板"
      width={900}
      subtitle="填入官方基础地址和协议。密钥与模型范围由你确认，跨地区密钥通常不通用。"
      close={close}
    >
      <div className="stack">
        <SearchBox value={q} onChange={search} placeholder="搜索厂商、地区或地址" />
        {s.demo && <Hint>演示环境只开放内置上游。你可以查阅文档和复制地址。</Hint>}
        {!list.length ? (
          <Empty title="没有匹配的模板" detail="可从“新增渠道”手动填入兼容地址。" />
        ) : (
          <div className="ec-templates">
            {list.map((tpl) => (
              <article key={tpl.id}>
                <TemplateInfo tpl={tpl} />
                <div className="ec-url">
                  <code>{tpl.url}</code>
                  {!tpl.url.includes('{') && (
                    <CopyButton text={tpl.url} desc={'复制 ' + tpl.name + ' 地址'} />
                  )}
                </div>
                <div className="row justify-between">
                  <Label>
                    {tpl.profile === 'azure'
                      ? 'API Key / Entra'
                      : tpl.profile === 'ollama'
                        ? '本地服务'
                        : tpl.profile === 'gemini-oauth'
                          ? 'OAuth 令牌'
                          : tpl.profile === 'vertex-sa'
                            ? '服务账号 / OAuth'
                            : tpl.profile === 'bedrock'
                              ? 'Converse'
                              : tpl.profile === 'dify'
                                ? '应用密钥'
                                : tpl.profile === 'mj' || tpl.profile === 'fal-kling'
                                  ? '异步任务'
                                  : tpl.profile === 'coze'
                                    ? 'Chat v3'
                                    : providers[tpl.provider]}
                  </Label>
                  {!s.demo && (
                    <B
                      size="sm"
                      variant="ghost"
                      end={ArrowRight}
                      onClick={() => {
                        close()
                        pop('channel', undefined, tpl.id)
                      }}
                    >
                      使用模板
                    </B>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    </Overlay>
  )
}

const reasons: Record<string, string> = {
  upstream_auth: '凭据或目录访问权限异常，请检查密钥和区域。',
  upstream_limited: '上游当前限流，请稍后重试或延长检查间隔。',
  upstream_model: '此地址未提供模型目录，请核对基础地址和版本路径。',
  upstream_unavailable: '上游暂时不可用，请稍后重试。',
  timeout: '上游目录响应超时，请检查网络或稍后重试。',
  connect: '连接上游失败，请检查地址和网络。',
  transport: '连接中断，请稍后重试。',
  catalog_limit: '目录超出分页或数量限制，本次未保存不完整的列表。',
  bad_upstream: '目录格式不匹配，请核对所选协议。',
}
export const failureText = (code: string) =>
  Object.hasOwn(reasons, code) ? reasons[code] : '未能读取有效的上游目录，请核对基础地址与协议。'
