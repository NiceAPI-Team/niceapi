// Local, opt-in storage only. Do not store access tokens, attachments,
// reasoning traces, error bodies or device identifiers with the transcript.
export type Reply = {
  model: string
  text: string
  reasoning: string
  rid?: string
  error?: string
  tokens?: number
  ms?: number
  duration?: number
  speed?: number
  done?: boolean
}
export type Turn = { id: string; prompt: string; answers: Reply[]; image?: boolean }
export type Thread = {
  id: string
  title: string
  at: number
  models: string[]
  turns: Turn[]
  pinned: boolean
}
export type Recipe = { id: string; name: string; instruction: string; prompt: string }
export type Library = { threads: Thread[]; recipes: Recipe[] }
export const startingRecipes: Recipe[] = [
  {
    id: 's1',
    name: '润色文案',
    instruction:
      '你是一名中文编辑。保持事实与原意，把内容改得自然简洁。先返回修改稿，再用三条短句列出关键修改。',
    prompt: '请润色这段文字：\n',
  },
  {
    id: 's2',
    name: '审阅代码',
    instruction:
      '根据给出的代码和需求核对正确性，指出遗漏的边界条件，给出最小修改建议与测试用例。不要自行假定未展示的调用关系。',
    prompt: '请检查这段代码：\n',
  },
  {
    id: 's3',
    name: '会议纪要',
    instruction: '将原文整理为决定、待办、负责人、日期和待确认事项。原文缺少的信息标注待确认。',
    prompt: '请整理以下会议记录：\n',
  },
  {
    id: 's4',
    name: '双语翻译',
    instruction: '中文翻译为自然英文，英文翻译为自然中文。保留原文段落、术语、数字与代码，只输出译文。',
    prompt: '',
  },
  {
    id: 's5',
    name: '对照方案',
    instruction: '从成本、维护、易用性、风险和适用边界比较可选方案，先列简表，再给出建议和前提。',
    prompt: '需要比较的方案：\n',
  },
]
const valid = (v: unknown, n: number): v is string => typeof v === 'string' && v.length <= n
const title = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 60)
const nice = (v: unknown): v is Reply => {
  const a = v as Reply
  return !!a && valid(a.model, 160) && valid(a.text, 1_000_000) && (!a.rid || valid(a.rid, 140))
}
function clean(t: Turn): Turn {
  if (
    !t ||
    !valid(t.id, 100) ||
    !valid(t.prompt, 1_000_000) ||
    !Array.isArray(t.answers) ||
    t.answers.length > 2 ||
    !t.answers.every(nice)
  )
    throw Error('对话格式无效')
  return {
    id: t.id,
    prompt: t.prompt,
    image: !!t.image,
    answers: t.answers.map((a) => ({
      model: a.model,
      text: a.text,
      reasoning: '',
      rid: a.rid,
      done: true,
      error: a.error || !a.done ? '未完成，已从上下文排除' : undefined,
      ...Object.fromEntries(
        ['tokens', 'duration', 'ms', 'speed'].flatMap((k) =>
          Number.isFinite(a[k as keyof Reply]) ? [[k, a[k as keyof Reply]]] : [],
        ),
      ),
    })),
  }
}
export function transcript(turns: Turn[]) {
  return turns
    .map((t, i) =>
      [
        '## 提问 ' + (i + 1) + (t.image ? '（附件已省略）' : ''),
        t.prompt,
        ...t.answers.flatMap((a) => ['### ' + a.model, a.text + (a.error ? '\n\n（本次未完成）' : '')]),
      ].join('\n\n'),
    )
    .join('\n\n---\n\n')
}
export const libraryKey = (uid: string, project: string) =>
  'niceapi.local:v1:' + encodeURIComponent(uid) + ':' + encodeURIComponent(project)
export function readLibrary(key: string): Library {
  const empty = { threads: [], recipes: [] }
  const raw = localStorage.getItem(key)
  if (!raw) return empty
  try {
    const d = JSON.parse(raw) as Library
    if (
      !Array.isArray(d.threads) ||
      !Array.isArray(d.recipes) ||
      d.threads.length > 32 ||
      d.recipes.length > 24
    )
      throw Error()
    const threads = d.threads.map((t) => {
      if (
        !t ||
        !Array.isArray(t.turns) ||
        t.turns.length > 40 ||
        !valid(t.title, 60) ||
        !valid(t.id, 100) ||
        !Number.isFinite(t.at) ||
        !Array.isArray(t.models) ||
        t.models.length > 2 ||
        !t.models.every((m) => valid(m, 160))
      )
        throw Error()
      return {
        id: t.id,
        title: t.title,
        at: t.at,
        models: t.models,
        turns: t.turns.map(clean),
        pinned: !!t.pinned,
      }
    })
    const recipes = d.recipes.map((v) => {
      if (
        !v ||
        !valid(v.id, 100) ||
        !valid(v.name, 36) ||
        !valid(v.instruction, 8192) ||
        !valid(v.prompt, 8192)
      )
        throw Error()
      return { id: v.id, name: v.name, prompt: v.prompt, instruction: v.instruction }
    })
    return { threads, recipes }
  } catch {
    throw Error('本机收藏格式异常，请先导出或清理本地数据。')
  }
}
export function writeLibrary(key: string, old: Library, next: Library) {
  if (next.threads.length > 32) throw Error('已保存 32 份对话，请先清理旧收藏。')
  if (next.recipes.length > 24) throw Error('已保存 24 个模板，请先移除旧模板。')
  if (JSON.stringify(readLibrary(key)) !== JSON.stringify(old))
    throw Error('其他页面刚刚更新了收藏，请重新打开对话页。')
  const encoded = JSON.stringify(next)
  if (encoded.length > 1_500_000) throw Error('本机收藏过大，建议先导出对话后清理。')
  try {
    if (!next.threads.length && !next.recipes.length) localStorage.removeItem(key)
    else localStorage.setItem(key, encoded)
  } catch {
    throw Error('无法写入浏览器，请检查本地存储权限和剩余空间。')
  }
  return readLibrary(key)
}
export function snapshot(turns: Turn[], models: string[], name: string): Thread {
  if (!turns.length) throw Error('还没有对话可保存')
  return {
    id: crypto.randomUUID(),
    title: title(name) || title(turns[0].prompt) || '新对话',
    at: Date.now(),
    models,
    turns: turns.map(clean),
    pinned: false,
  }
}
export function downloadText(file: string, body: string) {
  const url = URL.createObjectURL(new Blob([body], { type: 'text/plain;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = file
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 30000)
}
