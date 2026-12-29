import { useState } from 'react'
import { AudioLines, Code2, Terminal } from 'lucide-react'
import { useSite } from './brain'
import { CopyAction } from './connect'
import { Hint, Seg } from './ui'
import { realtimeAddress, realtimeRestriction } from './realtime'
import { realtimeExample } from './realtime-example'

export default function RealtimeClient({ id }: { id: string }) {
  const { s, privatePage } = useSite()
  const [mode, pick] = useState<'text' | 'audio'>('text')
  const code = realtimeExample(realtimeAddress(id, location.origin), mode === 'audio')
  const restriction = privatePage ? realtimeRestriction(s.projects.find((p) => p.id === s.project)) : ''
  return (
    <div className="rt-client">
      <div className="rt-policy">
        <AudioLines size={20} />
        <div>
          <b>每次建立会话计一次</b>
          <small>收到 session.created 后按会话计费。重连会新建会话，免费模型不扣费。</small>
        </div>
        <span>最长 120 秒</span>
        <span>最多 8 次回复</span>
      </div>
      {restriction && <Hint tone="orange">{restriction}，无法建立实时会话。请向管理员确认可用项目。</Hint>}
      <div className="rt-options">
        <strong>Node.js · ws</strong>
        <Seg
          name="实时回复类型"
          value={mode}
          onChange={pick}
          options={{ text: '文字回复', audio: '语音回复' }}
        />
      </div>
      <p>
        将有该模型权限的 <code>nk_</code> 密钥设为本机环境变量 <code>NICEAPI_KEY</code>。只用{' '}
        <code>Authorization: Bearer</code> 请求头，不把密钥放进网址或浏览器代码。
      </p>
      <div className="rt-command">
        <Terminal size={15} />
        <code>npm install ws</code>
        <CopyAction variant="compact" text="npm install ws" label="复制安装命令" />
      </div>
      <div className="rt-command">
        <code>node niceapi-realtime.mjs</code>
        <CopyAction icon={Code2} text={code} label="复制 Node.js 示例" />
      </div>
      <small>
        将示例保存为 niceapi-realtime.mjs 后运行。首次成功连接会实际调用模型。
        {mode === 'audio' && '语音示例请求 24 kHz PCM，运行后可在当前目录直接播放生成的 .wav 文件。'}
      </small>
      <details className="live-detail">
        <summary>查看完整示例</summary>
        <div className="code-wrap">
          <pre>{code}</pre>
        </div>
      </details>
      <details className="live-detail">
        <summary>语音输入与会话限制</summary>
        <div className="rt-notes">
          <p>
            示例从文字提问开始。语音输入使用 <code>input_audio_buffer.append</code> 分段传入与会话格式相符的
            Base64 音频，语音输出从 <code>response.output_audio.delta</code> 读取。无需在浏览器中开启麦克风。
          </p>
          <p>
            单帧不超过 512 KiB，每个方向累计不超过 8 MiB。连续 30
            秒无业务消息会断开。此接口不支持工具调用、转写或 HTTP 批处理。
          </p>
        </div>
      </details>
      <small>
        实时会话不适用于无状态或启用了文本保护的项目。项目和密钥均不能设置每分钟 token
        上限（TPM）。页面不代发请求。
      </small>
    </div>
  )
}
