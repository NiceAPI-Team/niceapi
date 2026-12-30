import { useState } from 'react'
import { FileKey2, ShieldCheck } from 'lucide-react'
import { Input } from './common'
import { Field, Select } from './ui'

export const vertex = (profile?: string) => profile === 'vertex' || profile === 'vertex-sa'
export const application = (profile?: string) => profile === 'dify' || profile === 'coze'
export const chatWire = (profile?: string) => application(profile) || profile === 'bedrock'
export const manualModels = (profile?: string) =>
  vertex(profile) || chatWire(profile) || profile === 'mj' || profile === 'fal-kling'
export const fixedModel = (profile?: string) =>
  profile === 'mj'
    ? 'midjourney'
    : profile === 'fal-kling'
      ? 'kling-2.6-pro'
      : profile === 'dify'
        ? 'app'
        : ''
export const profileAllows = (kind: string, profile?: string) =>
  kind === 'mj'
    ? profile === 'mj'
    : profile === 'mj'
      ? false
      : profile === 'fal-kling'
        ? kind === 'video'
        : kind === 'chat' || !manualModels(profile)
export const profileHint = (profile?: string) => {
  if (vertex(profile)) return '仅填已在该项目和区域开放的 Google 模型名，例如 gemini-2.5-flash。'
  switch (profile) {
    case 'mj':
      return '通过已授权的 MJ 网关绘图，放大、变体和重绘会自动沿用原任务线路。按成功任务结算。'
    case 'fal-kling':
      return '可灵 2.6 Pro 文生视频。规格价请设置 native:audio 和 native:silent，支持 5 秒或 10 秒。'
    case 'coze':
      return '填写已发布为 API 服务的智能体 ID，通常是地址中 bot 后的一串数字。'
    case 'dify':
      return '应用由此渠道的密钥指定。只发送单条用户消息，请使用无需额外变量的对话型应用。'
    case 'bedrock':
      return '填写基础模型或跨区域推理配置文件 ID，例如 amazon.nova-lite-v1:0，不能填 ARN。'
    default:
      return ''
  }
}
export const upstreamLabel = (profile?: string) =>
  profile === 'coze'
    ? '智能体 ID'
    : profile === 'dify'
      ? '应用绑定'
      : profile === 'bedrock'
        ? 'Bedrock 模型或配置文件 ID'
        : vertex(profile)
          ? 'Google 模型 ID'
          : '上游模型 ID'
export function unpackCloud(url?: string) {
  const vertexFields = url?.match(/\/projects\/([^/]+)\/locations\/([^/]+)\//)
  return {
    project: vertexFields?.[1] || '',
    location: vertexFields?.[2] || url?.match(/^https:\/\/bedrock-runtime\.([a-z0-9-]+)\./)?.[1] || '',
  }
}
export function cloudAddress(profile: string, project: string, location: string) {
  if (profile === 'bedrock') return `https://bedrock-runtime.${location}.amazonaws.com`
  const host = location === 'global' ? 'aiplatform.googleapis.com' : location + '-aiplatform.googleapis.com'
  return `https://${host}/v1/projects/${project}/locations/${location}/publishers/google`
}
const aws = {
  'us-east-1': '弗吉尼亚北部',
  'us-west-2': '俄勒冈',
  'us-east-2': '俄亥俄',
  'eu-west-1': '爱尔兰',
  'eu-central-1': '法兰克福',
  'ap-southeast-1': '新加坡',
  'ap-northeast-1': '东京',
  'ap-southeast-2': '悉尼',
}
const google = {
  global: '全球',
  'us-central1': '艾奥瓦',
  'us-east4': '弗吉尼亚北部',
  'us-west1': '俄勒冈',
  'asia-east1': '台湾',
  'asia-northeast1': '东京',
  'asia-southeast1': '新加坡',
  'europe-west4': '荷兰',
  'europe-west1': '比利时',
}
type Props = {
  profile: string
  mode: (p: string) => void
  project: string
  changeProject: (p: string) => void
  region: string
  changeRegion: (r: string) => void
}
export function CloudAddress({ profile, mode, project, changeProject, region, changeRegion }: Props) {
  const isGoogle = vertex(profile)
  const regions = isGoogle ? google : aws
  const [manual, setManual] = useState(!(region in regions))
  const resolved = cloudAddress(profile, project, region)
  return (
    <>
      {isGoogle && (
        <Field label="Vertex 认证">
          <Select
            label="Vertex 认证"
            value={profile}
            onChange={mode}
            options={{ 'vertex-sa': '服务账号 · 自动续期', vertex: 'OAuth 访问令牌 · 手动更新' }}
          />
        </Field>
      )}
      <div className={isGoogle ? 'live-fields' : ''}>
        {isGoogle && (
          <Input
            label="Google Cloud 项目 ID"
            v={project}
            change={changeProject}
            required
            pattern="[a-z](?:[a-z0-9]|-){4,28}[a-z0-9]"
            minLength={6}
            maxLength={30}
            placeholder="例如 niceapi-cloud"
          />
        )}
        <Field label="服务区域">
          <Select
            label="服务区域"
            value={manual ? 'custom' : region}
            options={{
              ...Object.fromEntries(Object.entries(regions).map(([key, v]) => [key, key + ' · ' + v])),
              custom: '其他区域…',
            }}
            onChange={(v) => {
              setManual(v === 'custom')
              changeRegion(v === 'custom' ? '' : v)
            }}
          />
        </Field>
      </div>
      {manual && (
        <Input
          label="区域代码"
          v={region}
          change={changeRegion}
          required
          minLength={4}
          maxLength={40}
          pattern={isGoogle ? '[a-z]+(?:-[a-z0-9]+)+' : '[a-z]{2}(?:-[a-z]+){1,2}-[0-9]'}
          placeholder={isGoogle ? '例如 europe-west9' : '例如 eu-west-2'}
        />
      )}
      <div className="ec-cloud-preview">
        <ShieldCheck size={16} />
        <div>
          <strong>官方服务地址</strong>
          <code>{!region || (isGoogle && !project) ? '填写项目与区域后生成' : resolved}</code>
        </div>
      </div>
    </>
  )
}
export function ServiceFile({ required }: { required: boolean }) {
  const [label, setLabel] = useState('')
  return (
    <Field
      label="服务账号 JSON"
      hint="仅保存换取令牌所需的凭据。网关按需向 Google 申请短期令牌，私钥不会随模型请求发送。"
    >
      <label className="ec-cloud-file">
        <FileKey2 size={19} />
        <span>{label || (required ? '选择服务账号文件' : '无需更换时留空')}</span>
        <strong>选择 JSON</strong>
        <input
          type="file"
          name="accountFile"
          aria-label="服务账号 JSON"
          accept="application/json,.json"
          required={required}
          onChange={(e) => setLabel(e.currentTarget.files?.[0]?.name || '')}
        />
      </label>
    </Field>
  )
}
export async function serviceCredential(form: FormData): Promise<string> {
  const file = form.get('accountFile')
  if (!(file instanceof File) || !file.name) return ''
  if (!file.size || file.size > 8192) throw new Error('请使用 8 KiB 以内的有效服务账号 JSON 文件。')
  try {
    const { type, client_email, private_key, private_key_id, token_uri, universe_domain } = JSON.parse(
      await file.text(),
    )
    if (
      type !== 'service_account' ||
      typeof client_email !== 'string' ||
      typeof private_key !== 'string' ||
      (token_uri && token_uri !== 'https://oauth2.googleapis.com/token') ||
      (universe_domain && universe_domain !== 'googleapis.com')
    )
      throw new Error()
    return JSON.stringify({ type, client_email, private_key, private_key_id, token_uri, universe_domain })
  } catch {
    throw new Error('无法读取 Google Cloud 服务账号 JSON，请检查文件类型和令牌地址。')
  }
}
