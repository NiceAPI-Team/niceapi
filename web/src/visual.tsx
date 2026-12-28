import { useId, type PointerEvent, type ReactNode } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { art, Logo, cx, vars } from './ui'
import { useSite } from './brain'
import { brandNames } from './data'

const mark = 'M21 88.5 33.9 81V64.2c0-23.7 36-25.3 36-1.3v16.3c0 10.4 9.4 10.6 14.9 2.5l15.6-22.9'
function Shine({ x, y, s = 1, color = 'white' }: { x: number; y: number; s?: number; color?: string }) {
  return (
    <g transform={`translate(${x},${y}) scale(${s})`}>
      <path d="M0 -17Q2 -1 16 0Q1 2 0 17Q-2 1 -16 0Q-1 -1 0 -17" fill={color} />
    </g>
  )
}
export function tilt() {
  function move(e: PointerEvent<HTMLElement>) {
    if (
      document.documentElement.dataset.motion === 'reduce' ||
      matchMedia('(prefers-reduced-motion:reduce)').matches
    )
      return
    const el = e.currentTarget,
      b = el.getBoundingClientRect()
    el.style.setProperty('--dx', ((2 * (e.clientX - b.left)) / b.width - 1).toFixed(3))
    el.style.setProperty('--dy', ((2 * (e.clientY - b.top)) / b.height - 1).toFixed(3))
  }
  function reset(e: PointerEvent<HTMLElement>) {
    e.currentTarget.style.setProperty('--dx', '0')
    e.currentTarget.style.setProperty('--dy', '0')
  }
  return {
    onPointerMove: move,
    onPointerDown: move,
    onPointerLeave: reset,
    onPointerCancel: reset,
    onPointerUp: (e: PointerEvent<HTMLElement>) => {
      if (e.pointerType === 'touch') reset(e)
    },
  }
}
export function Crystal() {
  const id = 'cr' + useId().replaceAll(/[^a-z0-9]/gi, '')
  const url = (s: string) => 'url(#' + id + s + ')'
  const chip = (y: number, fill: string, stroke: string, depth: number, body: string) => (
    <g>
      {Array.from({ length: depth }, (_, i) => (
        <g key={i} transform={`translate(180 ${y + depth - i}) scale(1 .615) rotate(-37)`}>
          <rect x="-97" y="-97" width="194" height="194" rx="35" fill={body} />
        </g>
      ))}
      <g transform={`translate(180 ${y}) scale(1 .615) rotate(-37)`}>
        <rect
          x="-97"
          y="-97"
          width="194"
          height="194"
          rx="35"
          fill={fill}
          stroke={stroke}
          strokeWidth="2.2"
        />
      </g>
    </g>
  )
  return (
    <svg width="360" height="314" viewBox="0 0 360 314" fill="none" aria-hidden="true" className="crystal">
      <defs>
        <linearGradient id={id + 'blue'} x1=".17" y1=".02" x2=".87" y2=".97">
          <stop stopColor="#a8bcff" />
          <stop offset=".19" stopColor="#758cff" />
          <stop offset=".55" stopColor="#4056f6" />
          <stop offset=".88" stopColor="#2b38ec" />
          <stop offset="1" stopColor="#4c4cf0" />
        </linearGradient>
        <linearGradient id={id + 'rim'} x1="0" y1="0" x2="1" y2="1">
          <stop stopColor="#adc6ff" />
          <stop offset=".27" stopColor="#3c56f3" />
          <stop offset=".53" stopColor="#171ec4" />
          <stop offset=".65" stopColor="#6984ff" />
          <stop offset=".77" stopColor="#2837dd" />
          <stop offset="1" stopColor="#536cf2" />
        </linearGradient>
        <linearGradient id={id + 'ice'} x1="0" y1=".5" x2="1" y2=".5">
          <stop stopColor="#f6fdff" />
          <stop offset=".35" stopColor="#d3e2ff" />
          <stop offset=".64" stopColor="#a5b9ff" />
          <stop offset=".93" stopColor="#eef8ff" />
          <stop offset="1" stopColor="#ffffff" />
        </linearGradient>
        <linearGradient id={id + 'side'} x1=".12" y1=".9" x2=".96" y2=".1">
          <stop stopColor="#7d96fb" />
          <stop offset=".12" stopColor="#d7e4ff" />
          <stop offset=".22" stopColor="#fff" />
          <stop offset=".28" stopColor="#c0d4fe" />
          <stop offset=".6" stopColor="#92aafe" />
          <stop offset=".85" stopColor="#fff" />
          <stop offset="1" stopColor="#86adfc" />
        </linearGradient>
        <radialGradient id={id + 'dot'} cx=".26" cy=".18" r=".86">
          <stop stopColor="#ffe0b1" />
          <stop offset=".39" stopColor="#ffaf6b" />
          <stop offset="1" stopColor="#ff7634" />
        </radialGradient>
        <linearGradient id={id + 'letter'} x1="0" y1="0" x2=".15" y2="1">
          <stop stopColor="#edf5ff" />
          <stop offset=".46" stopColor="#ffffff" />
          <stop offset="1" stopColor="#f5fcff" />
        </linearGradient>
        <radialGradient id={id + 'shadow'}>
          <stop stopColor="#4857eb" stopOpacity=".59" />
          <stop offset="1" stopColor="#6883f7" stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse cx="180" cy="242" rx="174" ry="65" fill={url('shadow')} />
      <g className="chip-base" opacity=".82">
        {chip(193, url('ice'), '#ffffff', 10, url('side'))}
      </g>
      <ellipse cx="182" cy="176" rx="140" ry="74" fill={url('shadow')} />
      <g className="chip-mid">{chip(157, url('ice'), 'white', 12, url('side'))}</g>
      <ellipse cx="181" cy="155" rx="136" ry="80" fill={url('shadow')} />
      <g className="chip-main">
        {chip(109, url('blue'), '#e2ecff', 20, url('rim'))}
        <g transform="translate(180 109) scale(1 .615) rotate(-37)">
          <rect
            x="-93"
            y="-93"
            width="186"
            height="186"
            rx="32"
            stroke="white"
            strokeOpacity=".38"
            strokeWidth="1.7"
          />
          <path
            d="M-96 51 V-49 Q-96 -96 -49 -96 H36"
            stroke="#fff"
            strokeLinecap="round"
            strokeWidth="3.5"
            opacity=".77"
          />
        </g>
        {[4, 3, 2, 1, 0].map((i) => (
          <g
            key={i}
            transform={`translate(180 ${108 + i}) scale(1 .71) rotate(-28) scale(1.39) translate(-63 -67)`}
          >
            <path
              stroke={i ? '#b7caff' : url('letter')}
              d={mark}
              strokeWidth="14"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <circle cx="105.4" cy="41.2" r="8.6" fill={i ? '#f16a2c' : url('dot')} />
          </g>
        ))}
        <Shine x={79} y={87} s={0.62} />
        <Shine x={264} y={146} s={0.43} />
      </g>
    </svg>
  )
}
const ribbons = (t: number, warm: boolean) =>
  warm
    ? `M -60 ${198 + 144 * t} C 132 ${465 - 271 * t} 219 ${283 - 230 * t} 439 ${199 - 59 * t} S 642 ${237 + 79 * t} 757 200 S 998 ${110 + 234 * t} 1125 ${162 + 52 * t} S 1403 ${138 - 173 * t} 1524 ${264 - 68 * t}`
    : `M -90 ${93 + 200 * t} C 100 ${106 + 244 * t} 199 ${369 - 261 * t} 399 ${218 - 60 * t} S 530 ${98 + 280 * t} 720 205 C 859 ${331 - 282 * t} 891 ${240 - 144 * t} 1085 ${191 + 48 * t} S 1355 ${380 - 340 * t} 1530 ${129 + 105 * t}`
export function Flow({ compact = false }: { compact?: boolean }) {
  const id = 'flow' + useId().replaceAll(/[^a-z0-9]/gi, '')
  return (
    <svg
      className={cx('flow-lines', compact && 'mini-flow')}
      viewBox="0 0 1440 390"
      preserveAspectRatio="none"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={id + 'cool'}>
          <stop stopColor="#8faafa" stopOpacity=".35" />
          <stop offset=".28" stopColor="#647dfd" stopOpacity=".78" />
          <stop offset=".5" stopColor="#5167fb" />
          <stop offset=".76" stopColor="#6477ff" stopOpacity=".86" />
          <stop offset="1" stopColor="#809bf5" stopOpacity=".48" />
        </linearGradient>
        <linearGradient id={id + 'warm'}>
          <stop stopColor="#ffb27f" stopOpacity=".28" />
          <stop offset=".32" stopColor="#ff8a48" />
          <stop offset=".6" stopColor="#ffc49a" />
          <stop offset=".83" stopColor="#ff8b4e" />
          <stop offset="1" stopColor="#ffe3b5" />
        </linearGradient>
      </defs>
      {[false, true].map((warm) => (
        <g
          key={String(warm)}
          stroke={'url(#' + id + (warm ? 'warm' : 'cool') + ')'}
          strokeWidth={warm ? 1 : 0.95}
          className={warm ? 'warm-lines' : 'cool-lines'}
        >
          {Array.from({ length: warm ? 12 : 36 }, (_, i) => (
            <path
              key={i}
              d={ribbons(i / (warm ? 11 : 35), warm)}
              opacity={warm ? 0.56 : 0.6 + (i % 4) * 0.1}
            />
          ))}
        </g>
      ))}
      <path d={ribbons(0.56, false)} stroke="#4662ff" strokeWidth="1.7" opacity=".7" />
      <path
        className="pulse"
        d={ribbons(0.56, false)}
        stroke="white"
        strokeLinecap="round"
        pathLength="100"
        strokeWidth="4"
        strokeDasharray=".9 102"
      />
      <path
        className="pulse alt"
        d={ribbons(0.22, true)}
        stroke="#ff8d42"
        strokeLinecap="round"
        pathLength="100"
        strokeWidth="5"
        strokeDasharray=".3 102"
      />
      <Shine x={532} y={112} s={0.73} color="#858cff" />
      <Shine x={936} y={237} s={1} />
      <Shine x={853} y={60} s={0.56} color="#ff9466" />
      <Shine x={318} y={255} s={0.76} />
      {[
        [154, 168, 4],
        [288, 121, 3],
        [425, 259, 6],
        [594, 229, 3],
        [970, 155, 5],
        [1173, 121, 3],
        [1316, 268, 4],
        [1010, 319, 3],
        [706, 52, 3],
      ].map(([x, y, r], i) => (
        <circle key={i} cx={x} cy={y} r={r} fill={i % 2 ? '#7a94fc' : '#ff9955'} />
      ))}
    </svg>
  )
}
const nodes: [string, number, number, number, number][] = [
  ['openai', 11.8, 44, 79, -11],
  ['claude', 23.6, 68, 62, 9],
  ['deepseek', 31.7, 32, 72, -8],
  ['gemini', 67.6, 35, 76, 10],
  ['qwen', 76.7, 68, 63, -9],
  ['kimi', 87.5, 40, 76, 12],
]
export function Panorama() {
  const { pop, s, role } = useSite()
  return (
    <div className="panorama" {...tilt()}>
      <div className="spectrum" />
      <div className="panorama-inner">
        <Flow />
        <button
          type="button"
          className="core-press"
          onClick={() => pop('tour')}
          aria-label="体验 NiceAPI 的智能路由"
        >
          <Crystal />
          <span>
            体验智能路由 <ArrowUpRight size={14} />
          </span>
        </button>
        {nodes.map(([key, x, y, size, deg]) => {
          const m = s.models.find((m) => m.logo === key && m.enabled)
          if (!m) return null
          return (
            <button
              type="button"
              className="provider-tile"
              key={key}
              style={vars({ left: x + '%', top: y + '%', '--unit': size, '--deg': deg + 'deg' })}
              onClick={() => (s.settings.publicModels || role ? pop('model', m.id) : pop('login', 'models'))}
              aria-label={'查看 ' + m.name}
            >
              <span>
                <Logo name={key} size={size * 0.56} />
              </span>
              <small>{brandNames[key]}</small>
            </button>
          )
        })}
      </div>
    </div>
  )
}
export function Ribbon({
  children,
  kind = 'wallet-art',
  onStar,
}: {
  children?: ReactNode
  kind?: string
  onStar?: () => void
}) {
  return (
    <div className={'ribbon-art ' + kind} {...tilt()}>
      <img aria-hidden="true" draggable={false} className="ribbon-graphic" src={art.ribbon} />
      {onStar && <button type="button" aria-label="查看余额构成" className="starbtn" onClick={onStar} />}
      <div className="ribbon-content">{children}</div>
    </div>
  )
}
