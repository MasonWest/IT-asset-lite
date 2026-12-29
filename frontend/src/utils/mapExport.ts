/**
 * 空间地图 → 高清点位图（SVG → PNG）。
 *
 * 为什么自己拼 SVG 而不是用 html2canvas 截 DOM：
 *   1. 截图会把当前缩放、选中态、浮层、筛选变暗一起拍进去 —— 发给别人核对点位时
 *      那些都是噪音；我们要的是一张「干净的图」。
 *   2. 画布是 DOM + CSS 画的，但几何全是坐标 + 纯色块，SVG 能 1:1 还原，
 *      文字还是矢量的，按 3 倍渲染出来 2880×3960 依然锐利。
 *   3. 不引第三方依赖。
 *
 * 导出内容与页面口径保持一致：底图图元、点位（使用人 + 编码、已分配/空闲两种样式）、
 * 标题与图例。**不带**搜索高亮 / 选中态 / 关系层 / 盘点角标 —— 那些是"当前操作态"，
 * 不是点位图本身。
 */
import { ROOM_COLORS, type FloorShape } from './floorMap'
import { hasOwner, userLabel } from './format'

export interface MapExportStation {
  code: string
  x: number
  y: number
  facing: string
  user_name: string | null
}

export interface BuildMapSvgOptions {
  canvas: { width: number; height: number }
  shapes: FloorShape[]
  stations: MapExportStation[]
  exportedAt?: Date
}

export interface MapSvgResult {
  svg: string
  width: number
  height: number
}

const FONT = `'Microsoft YaHei','PingFang SC','Noto Sans CJK SC','Hiragino Sans GB',sans-serif`

const HEADER_H = 96
const FOOTER_H = 84
/** 导出倍率：画布 960×1320 → 3 倍是 2880×3960，手机放大看编码也不糊 */
export const MAP_EXPORT_SCALE = 3

function esc(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function truncate(text: string, maxChars: number): string {
  const chars = Array.from(text)
  return chars.length > maxChars ? chars.slice(0, maxChars - 1).join('') + '…' : text
}

const ROOM_STYLE: Record<string, { fill: string; border: string }> = {
  meet: { fill: '#f0f9ff', border: '#bae6fd' },
  live: { fill: '#faf5ff', border: '#e9d5ff' },
  exec: { fill: '#f5f3ff', border: '#ddd6fe' },
  front: { fill: '#fffbf0', border: '#fef08a' },
}

/** 房间：圆角矩形 + 名称（带配色圆点）+ 副标题，溢出用 clipPath 裁掉（对齐 CSS overflow:hidden） */
function renderRoom(shape: FloorShape): string {
  const { x, y } = shape
  const w = shape.w ?? 0
  const h = shape.h ?? 0
  const group = shape.room || 'meet'
  const style = ROOM_STYLE[group] || { fill: '#fff', border: '#cbd5e1' }
  const dot = ROOM_COLORS[group] || ROOM_COLORS.meet
  const clipId = `clip-${esc(shape.id)}`
  const parts: string[] = [
    `<clipPath id="${clipId}"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12"/></clipPath>`,
    `<g clip-path="url(#${clipId})">`,
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" fill="${style.fill}" stroke="${style.border}" stroke-width="1"/>`,
    `<circle cx="${x + 17.5}" cy="${y + 18}" r="3.5" fill="${dot}"/>`,
    `<text x="${x + 29}" y="${y + 22}" font-family="${FONT}" font-size="12.5" font-weight="700" fill="#1e293b">${esc(shape.name || '')}</text>`,
  ]
  if (shape.sub) {
    parts.push(
      `<text x="${x + 29}" y="${y + 37}" font-family="${FONT}" font-size="9.5" font-weight="500" fill="#64748b">${esc(shape.sub)}</text>`,
    )
  }
  parts.push('</g>')
  return parts.join('')
}

/** 竖排文字（走道标注）：逐字堆叠，比依赖 writing-mode 的 SVG 支持更稳 */
function renderCorrText(shape: FloorShape): string {
  const chars = Array.from(shape.text || '')
  return chars
    .map(
      (ch, i) =>
        `<text x="${shape.x + 5}" y="${shape.y + 12 + i * 18}" text-anchor="middle" font-family="${FONT}" ` +
        `font-size="10" font-weight="700" fill="#94a3b8">${esc(ch)}</text>`,
    )
    .join('')
}

function renderShape(shape: FloorShape): string {
  const { x, y } = shape
  switch (shape.kind) {
    case 'corrtext':
      return renderCorrText(shape)
    case 'wall':
      return `<rect x="${x}" y="${y}" width="6" height="${shape.h ?? 0}" rx="3" fill="#94a3b8" stroke="#cbd5e1" stroke-width="1"/>`
    case 'divider':
      return `<rect x="${x}" y="${y}" width="${shape.w ?? 0}" height="6" rx="3" fill="#cbd5e1" stroke="#94a3b8" stroke-width="1"/>`
    case 'room':
      return renderRoom(shape)
    case 'entry':
      // 图标按页面上的 64×38 viewBox 等比放进 64×36 区域
      return (
        `<g transform="translate(${x},${y})">` +
        `<g transform="scale(1,0.947)" fill="none" stroke="#d97706" stroke-width="1.8" stroke-linecap="round">` +
        `<path d="M3 36V8a4 4 0 0 1 4-4h19v32"/>` +
        `<path d="M61 36V8a4 4 0 0 0-4-4H38v32"/>` +
        `</g>` +
        `<text x="32" y="50" text-anchor="middle" font-family="${FONT}" font-size="10" font-weight="700" ` +
        `letter-spacing="3" fill="#b45309">大楼入口</text>` +
        `</g>`
      )
    case 'zone':
      return `<rect x="${x}" y="${y}" width="${shape.w ?? 0}" height="${shape.h ?? 0}" rx="14" fill="#fff" stroke="#e2e8f0" stroke-width="1"/>`
    case 'corr':
      return `<rect x="${x}" y="${y}" width="${shape.w ?? 0}" height="${shape.h ?? 0}" rx="12" fill="#f1f5f9" stroke="#cbd5e1" stroke-width="1"/>`
    case 'lobby':
      return `<rect x="${x}" y="${y}" width="${shape.w ?? 0}" height="${shape.h ?? 0}" rx="12" fill="#fffbeb" stroke="#fef3c7" stroke-width="1"/>`
    default:
      return `<rect x="${x}" y="${y}" width="${shape.w ?? 0}" height="${shape.h ?? 0}" rx="10" fill="#e2e8f0" stroke="#cbd5e1" stroke-width="1"/>`
  }
}

/** 一个点位：椅子 + 桌子 + 使用人 + 编码，尺寸/配色与页面 `.ws` 样式表对齐 */
function renderStation(s: MapExportStation): string {
  const occupied = hasOwner(s.user_name)
  const up = s.facing === 'up'
  // 页面里朝上的点位桌面提到 -1、椅子落在下方 37~52（见 SpaceMapView `.ws.facing-up` 注释）
  const deskTop = up ? -1 : 15
  const chairTop = up ? 37 : 0
  const deskFill = occupied ? 'url(#desk-occupied)' : '#fafafa'
  const deskStroke = occupied ? '#93c5fd' : '#cbd5e1'
  const deskDash = occupied ? '' : ' stroke-dasharray="5 4"'
  const chairFill = occupied ? '#dbeafe' : '#e2e8f0'
  const chairStroke = occupied ? '#93c5fd' : '#cbd5e1'
  const chairBar = occupied ? '#3b82f6' : '#94a3b8'
  const nameColor = occupied ? '#1d4ed8' : '#64748b'
  const codeColor = occupied ? '#60a5fa' : '#94a3b8'
  const name = occupied ? truncate(userLabel(s.user_name), 6) : '空闲'
  const code = truncate(s.code, 10)
  const codeSize = code.length > 7 ? 7.5 : 8.5

  return (
    `<g transform="translate(${s.x},${s.y})">` +
    // 椅子
    `<rect x="24" y="${chairTop}" width="32" height="15" rx="6" fill="${chairFill}" stroke="${chairStroke}" stroke-width="1"/>` +
    `<rect x="33" y="${chairTop + 6}" width="14" height="3" rx="1.5" fill="${chairBar}" opacity="${occupied ? 0.8 : 0.6}"/>` +
    // 桌子
    `<rect x="0" y="${deskTop}" width="80" height="38" rx="9" fill="${deskFill}" stroke="${deskStroke}" stroke-width="1"${deskDash}/>` +
    // 使用人 / 编码
    `<text x="40" y="${deskTop + 17.5}" text-anchor="middle" font-family="${FONT}" font-size="11.5" ` +
    `font-weight="700" fill="${nameColor}">${esc(name)}</text>` +
    `<text x="40" y="${deskTop + 30}" text-anchor="middle" font-family="${FONT}" font-size="${codeSize}" ` +
    `font-weight="600" fill="${codeColor}">${esc(code)}</text>` +
    `</g>`
  )
}

function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/**
 * 拼出完整点位图 SVG（带标题栏、画布、图例）。
 * 纯函数、不碰 DOM —— 测试可以直接对字符串断言。
 */
export function buildMapSvg(options: BuildMapSvgOptions): MapSvgResult {
  const { canvas, shapes, stations } = options
  const at = options.exportedAt ?? new Date()
  const width = canvas.width
  const height = HEADER_H + canvas.height + FOOTER_H
  const total = stations.length
  const assigned = stations.filter((s) => hasOwner(s.user_name)).length
  const free = total - assigned

  const body: string[] = []

  // 底板 + 内圈白边（对齐 `.plate` 与 `.plate::after`）
  body.push(
    `<rect x="24" y="24" width="${canvas.width - 48}" height="${canvas.height - 48}" rx="16" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1.5"/>`,
    `<rect x="32" y="32" width="${canvas.width - 64}" height="${canvas.height - 64}" rx="8" fill="none" stroke="#ffffff" stroke-width="8"/>`,
  )
  for (const shape of shapes) body.push(renderShape(shape))
  for (const station of stations) body.push(renderStation(station))

  const footerY = HEADER_H + canvas.height + 34
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<defs>` +
    `<linearGradient id="desk-occupied" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#eff6ff"/>` +
    `</linearGradient>` +
    `</defs>` +
    `<rect x="0" y="0" width="${width}" height="${height}" fill="#ffffff"/>` +
    // 标题栏
    `<text x="28" y="46" font-family="${FONT}" font-size="26" font-weight="700" fill="#0f172a">IT 资产点位图</text>` +
    `<text x="28" y="72" font-family="${FONT}" font-size="12.5" fill="#64748b">` +
    `共 ${total} 个点位（已分配 ${assigned} · 空闲 ${free}） · 用于核对点位编码与使用人</text>` +
    `<text x="${width - 28}" y="46" text-anchor="end" font-family="${FONT}" font-size="12" fill="#64748b">` +
    `导出于 ${stamp(at)}</text>` +
    `<text x="${width - 28}" y="68" text-anchor="end" font-family="${FONT}" font-size="11" fill="#94a3b8">` +
    `点位与使用人以系统当前数据为准</text>` +
    `<line x1="24" y1="${HEADER_H - 10}" x2="${width - 24}" y2="${HEADER_H - 10}" stroke="#e2e8f0" stroke-width="1"/>` +
    // 画布
    `<g transform="translate(0,${HEADER_H})">${body.join('')}</g>` +
    // 图例
    `<g transform="translate(28,${footerY})">` +
    `<rect x="0" y="0" width="26" height="16" rx="4" fill="url(#desk-occupied)" stroke="#93c5fd" stroke-width="1"/>` +
    `<text x="34" y="12.5" font-family="${FONT}" font-size="12" fill="#475569">已分配（有使用人）${assigned} 个</text>` +
    `<rect x="220" y="0" width="26" height="16" rx="4" fill="#fafafa" stroke="#cbd5e1" stroke-width="1" stroke-dasharray="4 3"/>` +
    `<text x="254" y="12.5" font-family="${FONT}" font-size="12" fill="#475569">空闲（无使用人）${free} 个</text>` +
    `<text x="${width - 56}" y="12.5" text-anchor="end" font-family="${FONT}" font-size="11" fill="#94a3b8">` +
    `每个格子 = 一个点位，格子内上方为使用人、下方为点位编码</text>` +
    `</g>` +
    `</svg>`

  return { svg, width, height }
}

/**
 * 把 SVG 栅格化成 PNG。按 `scale` 倍输出，文字与线条都是矢量放大，不会糊。
 * 只用 blob URL（无外部资源），canvas 不会被污染。
 */
export async function renderMapSvgToPng(
  result: MapSvgResult,
  scale: number = MAP_EXPORT_SCALE,
): Promise<Blob> {
  const blob = new Blob([result.svg], { type: 'image/svg+xml;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('点位图渲染失败'))
      el.src = url
    })
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(result.width * scale)
    canvas.height = Math.round(result.height * scale)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('浏览器不支持 Canvas 导出')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (out) => (out ? resolve(out) : reject(new Error('图片生成失败'))),
        'image/png',
      )
    })
  } finally {
    URL.revokeObjectURL(url)
  }
}
