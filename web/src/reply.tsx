import { Fragment, type ReactNode } from 'react'
import { CopyAction } from './connect'

// A small, inert subset of Markdown. No HTML, link dereferencing or remote images.
// Bound parser work on a large untrusted completion. Streaming uses plain text.
function inline(s: string): ReactNode {
  if (s.length > 8192) return s
  return s
    .split(/(`[^`\n]{1,650}`|\*\*[^*\n]{1,500}\*\*)/g)
    .map((v, i) =>
      i % 2 ? (
        v.startsWith('`') ? (
          <code key={i}>{v.slice(1, -1)}</code>
        ) : (
          <strong key={i}>{v.slice(2, -2)}</strong>
        )
      ) : (
        <Fragment key={i}>{v}</Fragment>
      ),
    )
}
function cells(row: string) {
  return row
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((x) => x.trim())
}
export function ReplyText({ text }: { text: string }) {
  if (text.length > 95000) return <div className="prose-output">{text}</div>
  const lines = text.split(/\r?\n/)
  if (lines.length > 950) return <div className="prose-output">{text}</div>
  const blocks: ReactNode[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (/^ {0,3}```/.test(line)) {
      const label = line.trim().slice(3).trim().slice(0, 50) || '代码'
      const from = ++i
      while (i < lines.length && !/^ {0,3}```\s*$/.test(lines[i])) i++
      const source = lines.slice(from, i).join('\n')
      blocks.push(
        <div key={from - 1} className="reply-code">
          <header>
            <span>{label}</span>
            <CopyAction text={source} label="复制代码" />
          </header>
          <pre>
            <code>{source}</code>
          </pre>
        </div>,
      )
    } else if (
      line.includes('|') &&
      lines[i + 1]?.includes('|') &&
      cells(lines[i + 1]).every((x) => /^:?-{3,}:?$/.test(x)) &&
      cells(line).length <= 12
    ) {
      const head = cells(line),
        rows: string[][] = []
      i++
      while (i + 1 < lines.length && lines[i + 1].includes('|') && rows.length < 100)
        rows.push(cells(lines[++i]))
      blocks.push(
        <div key={i} className="reply-table">
          <table>
            <thead>
              <tr>
                {head.map((x, j) => (
                  <th key={j}>{inline(x)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, j) => (
                <tr key={j}>
                  {row.map((x, k) => (
                    <td key={k}>{inline(x)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      )
    } else if (/^#{1,5} /.test(line)) blocks.push(<h4 key={i}>{inline(line.replace(/^#+ /, ''))}</h4>)
    else if (/^> /.test(line)) blocks.push(<blockquote key={i}>{inline(line.slice(2))}</blockquote>)
    else if (/^[-*] /.test(line))
      blocks.push(
        <div key={i} className="reply-point">
          {inline(line.slice(2))}
        </div>,
      )
    else if (line.trim().length) blocks.push(<p key={i}>{inline(line)}</p>)
    else if (i && lines[i - 1].trim()) blocks.push(<div key={i} className="reply-break" />)
  }
  return <div className="reply-text">{blocks}</div>
}
