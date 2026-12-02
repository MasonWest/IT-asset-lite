/**
 * 平面图（floor map）的纯函数与常量。
 *
 * ## 这一层的唯一职责：**layout 的解析入口**
 *
 * 后端把 `layout` 以「已解析对象」的形式给出来，理论上前端不用再 JSON.parse。
 * 但编辑器保存时要把 shape 数组再拼回文档、渲染时要按 kind 分流 ——
 * 这些规则集中在这里，组件里不许出现零散的结构判断。
 *
 * ⚠️ **单图心智模型**：这里没有任何"当前选中哪张图"的概念。
 * 后端接口恒返回一张，前端也就只认一张。不要在这里加 `currentMapId`。
 */

/** 当前支持的 layout 版本。读取时用它做兼容判断。 */
export const CURRENT_LAYOUT_VERSION = 1

/**
 * 八种图元。
 *
 * ⚠️ `wall`（竖墙）与 `divider`（横分隔条）是**两个 kind**，不是同一个加参数。
 * 原型里把横条也写成了竖墙的 class、靠 inline `width` 覆盖，接进来时
 * 就是因为这个丢了 2 条分隔条。拆开之后，"墙还是隔断"一眼可辨。
 */
export type ShapeKind =
  | 'zone' // 地台（点位区的底板）
  | 'corr' // 中央走道
  | 'corrtext' // 走道上的文字
  | 'room' // 房间（会议/办公/机房/前台）
  | 'wall' // 竖墙（宽度固定 6）
  | 'divider' // 横分隔条（高度固定 6）
  | 'lobby' // 前厅
  | 'entry' // 大楼入口

/** 几何字段。文本图元（corrtext）只有 x/y + text。 */
export interface FloorShape {
  id: string
  kind: ShapeKind
  x: number
  y: number
  w?: number
  h?: number
  /** corrtext 用 */
  text?: string
  /** room 用：配色分组（exec / meet / live / front） */
  room?: string
  /** room 用：房间名 */
  name?: string
  /** room 用：副标题 */
  sub?: string
}

export interface FloorLayout {
  schema_version: number
  shapes: FloorShape[]
}

/** 空图。默认值不许写成 `{}` —— 那样每个读的人都要判空。 */
export function emptyLayout(): FloorLayout {
  return { schema_version: CURRENT_LAYOUT_VERSION, shapes: [] }
}

/**
 * 解析 layout。**宽容读**：读到坏数据退化成空图，绝不抛异常。
 *
 * 一张读不出来的图不该让整个地图页白屏 —— 用户看到"底图没画出来"
 * 比看到整页报错好得多，而且他重新保存一次就能修好。
 */
export function parseLayout(raw: unknown): FloorLayout {
  if (!raw) return emptyLayout()

  let data: unknown = raw
  if (typeof raw === 'string') {
    const text = raw.trim()
    if (!text) return emptyLayout()
    try {
      data = JSON.parse(text)
    } catch {
      return emptyLayout()
    }
  }

  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return emptyLayout()
  }

  const doc = data as Record<string, unknown>
  const rawShapes = Array.isArray(doc.shapes) ? doc.shapes : []

  const shapes: FloorShape[] = []
  for (const item of rawShapes) {
    if (typeof item !== 'object' || item === null) continue
    const s = item as Record<string, unknown>
    if (!s.id || !s.kind) continue // 画不出来的直接丢

    const shape: FloorShape = {
      id: String(s.id),
      kind: String(s.kind) as ShapeKind,
      x: toInt(s.x),
      y: toInt(s.y),
    }
    if (s.w !== undefined) shape.w = toInt(s.w)
    if (s.h !== undefined) shape.h = toInt(s.h)
    if (s.text !== undefined) shape.text = String(s.text)
    if (s.room !== undefined) shape.room = String(s.room)
    if (s.name !== undefined) shape.name = String(s.name)
    if (s.sub !== undefined) shape.sub = String(s.sub)
    shapes.push(shape)
  }

  const version =
    typeof doc.schema_version === 'number' && doc.schema_version >= 1
      ? doc.schema_version
      : CURRENT_LAYOUT_VERSION

  return { schema_version: version, shapes }
}

function toInt(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) ? Math.round(n) : 0
}

/** 图元 id 列表，按文档顺序。对账与断言用。 */
export function layoutShapeIds(layout: FloorLayout): string[] {
  return layout.shapes.map((s) => s.id)
}

/**
 * 每种图元的中文名，用于编辑器图元列表 / 图例。
 * 顺序与「新增图元」下拉一致。
 */
export const SHAPE_KIND_LABEL: Record<ShapeKind, string> = {
  zone: '地台',
  corr: '走道',
  corrtext: '走道文字',
  room: '房间',
  wall: '竖墙',
  divider: '横隔断',
  lobby: '前厅',
  entry: '大楼入口',
}

/** 房间配色分组 → 主色。与原型一致。 */
export const ROOM_COLORS: Record<string, string> = {
  exec: '#8b5cf6',
  meet: '#0284c7',
  live: '#9333ea',
  front: '#d97706',
}

/** 图元在 DOM 上用的 class（不含 `room` 的配色后缀）。 */
export const SHAPE_KIND_CLASS: Record<ShapeKind, string> = {
  zone: 'zone',
  corr: 'corr',
  corrtext: 'corr-t',
  room: 'room',
  wall: 'wall-v',
  divider: 'divider-h',
  lobby: 'lobby',
  entry: 'entry',
}

/** 图元是不是"只有位置没有尺寸"（文字类）。 */
export function isTextShape(kind: ShapeKind): boolean {
  return kind === 'corrtext'
}

/**
 * 每种图元**实际起作用**的尺寸维度。
 *
 * 为什么要有这个：竖墙的宽度是 CSS 里的 6px、横隔断的高度是 6px，都是写死的。
 * 属性面板却对它们一视同仁地给出「宽」「高」两个输入框 —— 填了没反应。
 * 那不是"少个功能"，是**输入框在说谎**。所以维度的真相集中在这里，
 * 面板与手柄都从它派生，不许各写一份判断。
 */
export type SizeDims = 'both' | 'w' | 'h' | 'none'

export function sizeDimsOf(kind: ShapeKind): SizeDims {
  if (kind === 'corrtext' || kind === 'entry') return 'none'
  if (kind === 'wall') return 'h' // 竖墙：只有长度可改，粗细固定 6px
  if (kind === 'divider') return 'w' // 横隔断：只有长度可改，粗细固定 6px
  return 'both'
}

/**
 * 细线类图元的固定粗细，**必须与 CSS 里 `.wall-v` 的 width、`.divider-h` 的 height 同值**。
 *
 * 这两个 6px 不在 layout 文档里（缺的那一维就是不存），但很多地方要拿它当真值用：
 * 选中框画多大、拖到画布边缘时留多少空间。以前视图层直接写了个字面量 `6`，
 * 于是"存的是 0、画的是 6"两套真相并存 —— 移动图元按 `w ?? 0` 收边，
 * 竖墙能被整个拖出画布右侧，横隔断能被拖出下边缘，连残影都不剩。
 */
export const THIN_THICKNESS = 6

/** 图元的**有效尺寸**：文档里缺的那一维按 CSS 写死的粗细补齐。 */
export function effectiveSize(shape: { kind: ShapeKind; w?: number; h?: number }) {
  return {
    w: shape.w ?? (shape.kind === 'wall' ? THIN_THICKNESS : 0),
    h: shape.h ?? (shape.kind === 'divider' ? THIN_THICKNESS : 0),
  }
}

/**
 * 拖拽缩放时的最小尺寸：一格网格（20）。
 *
 * 面板原来的下限是 6 —— 一个 6px 高的房间会把标题裁掉，
 * 用户得到的是"看不见的图元"，还以为是渲染 bug。
 * 20 = 画布网格本身，比它更小的图元在视觉上没有意义。
 */
export const MIN_SHAPE_SIZE = 20

export interface FloorBox {
  x: number
  y: number
  w: number
  h: number
}

/** 八个缩放手柄。角改两个方向、边改一个方向。 */
export type ResizeAnchor = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'

/** 手柄是否落在西/东/北/南（用于决定哪条边跟着走）。 */
function anchorSides(anchor: ResizeAnchor) {
  return {
    west: anchor.includes('w'),
    east: anchor.includes('e'),
    north: anchor.includes('n'),
    south: anchor.includes('s'),
  }
}

/**
 * 按手柄拖动量算出新盒子。**纯函数**，编辑器只负责把 pointermove 换算成 dx/dy。
 *
 * 三条规则：
 * 1. **移动的是边，不是宽高** —— 先把那条边吸附到网格，再反推 w/h。
 *    反过来（先算 w 再取整）会让边在拖动中一点点漂走，看着"黏不住"。
 * 2. **对角固定** —— 拖 `tl` 时右下角必须钉死。所以永远从"不动的那个角"倒算坐标，
 *    而不是 `x += dx` 那种写法（后者一遇到最小尺寸就会整体平移）。
 * 3. **先夹最小尺寸与画布，再落坐标** —— 顺序错了会出现"拖到边界时图元跳出画布再被拽回来"的抖动。
 */
export function resizeBox(
  start: FloorBox,
  anchor: ResizeAnchor,
  dx: number,
  dy: number,
  canvas: { width: number; height: number },
  opts: { grid?: number; min?: number; keepAspect?: boolean } = {},
): FloorBox {
  const grid = opts.grid && opts.grid > 0 ? opts.grid : 20
  const min = Math.max(1, opts.min ?? MIN_SHAPE_SIZE)
  const sides = anchorSides(anchor)
  const side = sides.west || sides.east
  const vert = sides.north || sides.south

  // 不动的那个角（西侧被拖时右边界不动，东侧被拖时左边界不动）
  const fixedRight = start.x + start.w
  const fixedBottom = start.y + start.h
  const fixedX = sides.west ? fixedRight : start.x
  const fixedY = sides.north ? fixedBottom : start.y

  const snap = (v: number) => Math.round(v / grid) * grid

  let w = start.w
  let h = start.h

  if (side) {
    const edge = snap(sides.west ? start.x + dx : fixedRight + dx)
    w = sides.west ? fixedX - edge : edge - fixedX
  }
  if (vert) {
    const edge = snap(sides.north ? start.y + dy : fixedBottom + dy)
    h = sides.north ? fixedY - edge : edge - fixedY
  }

  // 等比：角手柄 + 按住 Shift。用**变化更明显的那一维**定另一维，
  // 否则斜拖时两条边会互相较劲、肉眼看到抖。
  if (opts.keepAspect && side && vert && start.w > 0 && start.h > 0) {
    const ratio = start.w / start.h
    const dw = Math.abs(w - start.w) / start.w
    const dh = Math.abs(h - start.h) / start.h
    if (dw >= dh) h = Math.round(w / ratio)
    else w = Math.round(h * ratio)
  }

  // 这一维能长多大：不能顶出画布（西/北侧被拖时上界是固定的那条边）
  const maxW = side ? (sides.west ? fixedX : canvas.width - fixedX) : start.w
  const maxH = vert ? (sides.north ? fixedY : canvas.height - fixedY) : start.h

  if (side) w = Math.max(Math.min(w, maxW), Math.min(min, maxW))
  if (vert) h = Math.max(Math.min(h, maxH), Math.min(min, maxH))

  return {
    x: side ? (sides.west ? fixedX - w : fixedX) : start.x,
    y: vert ? (sides.north ? fixedY - h : fixedY) : start.y,
    w,
    h,
  }
}

/**
 * 把盒子收进画布：**用图元自己的尺寸当上界**，不是点位格子的 80×56。
 *
 * ⚠️ 这里曾经复用 `workstationMap.ts::clampToCanvas`，而那个函数写的是
 * `canvas.width - DESK_W`（80）。一个 380 宽的房间因此能被拖出画布 300px ——
 * 而它本来只是给点位格子用的。两者尺寸语义不同，不能共用。
 */
export function clampBoxToCanvas(
  x: number,
  y: number,
  w: number,
  h: number,
  canvas: { width: number; height: number },
): { x: number; y: number } {
  return {
    x: Math.max(0, Math.min(x, canvas.width - w)),
    y: Math.max(0, Math.min(y, canvas.height - h)),
  }
}
