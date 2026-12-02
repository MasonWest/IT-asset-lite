<!--
  平面图编辑器。

  ## 为什么是独立页而不是 /map 上开个模式
  `/map` 在手机端是满铺布局，顶部固定区一叠加就只剩很小的绘图区；编辑器要三栏
  （图元列表 / 画布 / 属性面板）+ 工具条，塞不下。独立页也让"编辑"与"看地图"
  这两件事的心智分开 —— 用户不会在只想看看地图时误触到改坐标。

  ## 与 /map 的关系
  共用同一套坐标语义（960×1320，网格 20）与同一个 `floor_maps.layout` 文档。
  但**不复用 `.map-page` 的一整套样式** —— 那是只读地图的视觉，编辑器有自己
  的三栏布局需求。唯一共享的是 `utils/floorMap.ts` 的解析与常量。
-->
<template>
  <div class="editor-page">
    <!-- ── 顶部：返回 + 图名 + 撤销/重做 + 保存 ── -->
    <div class="ed-topbar">
      <button class="ed-btn ghost" @click="goBack">
        <span class="ic">←</span> 返回空间地图
      </button>

      <div class="ed-title">
        <input
          v-model="mapName"
          class="name-input"
          maxlength="128"
          :disabled="needCreate"
          placeholder="平面图名称"
          @change="markDirtyByRename"
        />
        <span v-if="hasUnsaved" class="dirty-dot" title="有未保存的修改">未保存</span>
      </div>

      <div class="ed-spacer" />

      <button class="ed-btn ghost" :disabled="!editor.canUndo.value" title="撤销 (Ctrl+Z)" @click="editor.undo()">
        <span class="ic">↶</span> 撤销
      </button>
      <button class="ed-btn ghost" :disabled="!editor.canRedo.value" title="重做 (Ctrl+Shift+Z)" @click="editor.redo()">
        <span class="ic">↷</span> 重做
      </button>
      <button class="ed-btn primary" :disabled="saving || needCreate || !hasUnsaved" @click="save">
        {{ saving ? '保存中…' : '保存' }}
      </button>
    </div>

    <!--
      空库：一张平面图都没有。**这不是错误页，是起点。**
      v2.3.0 起真·空库不塞默认底图（不把本项目办公室的布局塞给新用户），
      所以新 clone 的人必然先看到这一屏 —— 必须在这里给出「建一张空白底图」，
      否则点位能建、底图永远画不出来（2026-10-27 在真实 clone 上实测到的死路）。
    -->
    <div v-if="needCreate" class="ed-empty">
      <div class="ee-card">
        <div class="ee-icon">▦</div>
        <div class="ee-title">还没有平面图</div>
        <p class="ee-text">
          这套系统不会替你猜办公室长什么样 —— 底图得你自己画。
          建一张空白底图（960 × 1320，网格 20），然后在左侧挑「地台 / 走道 / 房间 / 墙」摆上去。
        </p>
        <p class="ee-note">
          点位坐标就是按这个尺寸存的，所以尺寸不在这里选 —— 选错了点位会对不齐。
        </p>
        <button class="ed-btn primary ee-btn" :disabled="creating" @click="createFloor">
          {{ creating ? '创建中…' : '创建空白底图' }}
        </button>
      </div>
    </div>

    <div v-else class="ed-body">
      <!-- ── 左栏：新增图元 + 批量生成点位 + 图元列表 ── -->
      <aside class="ed-pane left">
        <div class="pane-head">新增图元</div>
        <div class="shape-palette">
          <button
            v-for="kind in paletteKinds"
            :key="kind"
            class="palette-btn"
            :title="`在画布中央放一个「${SHAPE_KIND_LABEL[kind]}」`"
            @click="addShape(kind)"
          >
            {{ SHAPE_KIND_LABEL[kind] }}
          </button>
        </div>

        <!--
          ⚠️ 「批量生成点位」曾经在这里 —— 已挪到地图页的「编辑点位」模式。
          理由（用户提出，说得对）：**底图是底图，点位是点位。**
          （术语注：用户原话是「底图是底图，工位是工位」；v2.1.0 起「工位」在界面与文档里统一叫「点位」，
           见 CURRENT_STATE.md 术语表。）
           - 直觉上，人不会想到"要加一片点位，先去编辑底图"；
           - 更要命的是这一栏与「新增图元」并排、长得一样，但语义**相反** ——
             图元进草稿（不保存就白搭），点位立刻写库。真实事故就是这么来的。
          正确的位置是**点位自己的家**：地图页的「编辑点位」，那里本来就有
          单个新增 / 删除 / 拖动。职责单一，界面上不再混放两种写库语义。
        -->

        <div class="pane-head">
          图元（{{ editor.layout.value.shapes.length }}）
          <span class="hint">点选后可在右侧改属性，Delete 删除</span>
        </div>
        <ul class="shape-list">
          <li
            v-for="shape in editor.layout.value.shapes"
            :key="shape.id"
            class="shape-row"
            :class="{ active: selectedId === shape.id }"
            @click="selectShape(shape.id)"
          >
            <span class="kind-tag">{{ SHAPE_KIND_LABEL[shape.kind] || shape.kind }}</span>
            <span class="shape-name">{{ shapeLabel(shape) }}</span>
            <span class="shape-pos">{{ shape.x }},{{ shape.y }}</span>
          </li>
        </ul>
      </aside>

      <!-- ── 中栏：画布 ── -->
      <div
        ref="viewportRef"
        class="ed-viewport"
        :class="{ 'is-panning': panning }"
        @pointerdown="onCanvasDown"
        @pointermove="onCanvasMove"
        @pointerup="onCanvasUp"
        @pointercancel="onCanvasUp"
        @wheel.prevent="onWheel"
      >
        <div
          class="ed-canvas"
          :style="{ transform: `translate(${tx}px, ${ty}px) scale(${scale})` }"
        >
          <div class="ed-plate" :style="{ width: `${canvas.width}px`, height: `${canvas.height}px` }" />
          <div
            class="ed-grid"
            :style="{
              width: `${canvas.width}px`,
              height: `${canvas.height}px`,
              backgroundSize: `${canvas.grid}px ${canvas.grid}px`,
            }"
          />

          <!-- 图元。与 /map 渲染同一个 layout 文档，class 也照搬（视觉一致） -->
          <template v-for="shape in editor.layout.value.shapes" :key="shape.id">
            <div
              v-if="shape.kind === 'corrtext'"
              class="corr-t"
              :style="{ left: `${shape.x}px`, top: `${shape.y}px` }"
            >
              {{ shape.text }}
            </div>

            <!--
              ⚠️ 竖墙 / 横隔断是**单独的 v-else-if 分支**，所以必须自己挂 pointerdown。
              它们曾经是两句裸 `<div ... />`：样式照常画出来，但点上去什么都没有 ——
              事件冒到 viewport 的 onCanvasDown，变成"开始平移画布"。
              症状就是"这根隔断怎么都选不中，鼠标一拖整张图跟着跑"，而且**不报错**。
              以后再把某个 kind 从通用分支里拆出来时，记得它是从带 handler 的
              `v-else` 里搬走的 —— 搬家不是换个 class 就完事。
            -->
            <div
              v-else-if="shape.kind === 'wall'"
              class="wall-v"
              :class="{ picked: selectedId === shape.id }"
              :style="{ left: `${shape.x}px`, top: `${shape.y}px`, height: `${shape.h ?? 0}px` }"
              @pointerdown.stop="onShapeDown($event, shape)"
            />

            <div
              v-else-if="shape.kind === 'divider'"
              class="divider-h"
              :class="{ picked: selectedId === shape.id }"
              :style="{ left: `${shape.x}px`, top: `${shape.y}px`, width: `${shape.w ?? 0}px` }"
              @pointerdown.stop="onShapeDown($event, shape)"
            />

            <div
              v-else-if="shape.kind === 'entry'"
              class="entry"
              :style="{ left: `${shape.x}px`, top: `${shape.y}px` }"
            >
              <svg viewBox="0 0 64 38" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
                <path d="M3 36V8a4 4 0 0 1 4-4h19v32" />
                <path d="M61 36V8a4 4 0 0 0-4-4H38v32" />
              </svg>
              <span>大楼入口</span>
            </div>

            <div
              v-else-if="shape.kind === 'room'"
              class="room"
              :class="[shape.room || 'meet', { picked: selectedId === shape.id }]"
              :style="shapeBox(shape)"
              @pointerdown.stop="onShapeDown($event, shape)"
            >
              <div class="rname">
                <i :style="{ background: ROOM_COLORS[shape.room || 'meet'] || ROOM_COLORS.meet }" />{{ shape.name }}
              </div>
              <div v-if="shape.sub" class="rsub">{{ shape.sub }}</div>
            </div>

            <div
              v-else
              :class="[SHAPE_KIND_CLASS[shape.kind] || shape.kind, { picked: selectedId === shape.id }]"
              :style="shapeBox(shape)"
              @pointerdown.stop="onShapeDown($event, shape)"
            />
          </template>

          <!--
            选中框 + 八向缩放手柄：**单独一层**，不挂在图元里面。

            为什么不能挂里面：`.room` 有 `overflow: hidden`（防止房间缩小后标题溢出来），
            手柄是 `-4px` 探出边界的，挂里面会被裁成半个 —— 用户看到的就是"角上有几个
            残缺的小白点，拖了还只是移动"。

            ⚠️ 这里曾经是图元内的 4 个纯装饰 span，注释写着"纯视觉，缩放用属性面板的数字"。
            那不是缺功能，是画了个拉手却不给拉 —— 比没有手柄更糟。
            现在八个方向都真能拖：拖动改宽高（西北侧连 x/y 一起动，对角固定）。
          -->
          <div v-if="selectedShape" class="sel-box" :style="overlayBox(selectedShape)">
            <span
              v-for="anchor in handlesFor(selectedShape)"
              :key="anchor"
              class="handle"
              :class="anchor"
              @pointerdown.stop="onResizeDown($event, selectedShape!, anchor)"
            />
          </div>
        </div>

        <!-- 画布角标：缩放 + 提示 -->
        <div class="ed-hud">
          <span>缩放 {{ Math.round(scale * 100) }}%</span>
          <span class="sep">·</span>
          <span>拖动空白平移，拖动图元移动</span>
          <button class="hud-btn" @click="fitCanvas">适应窗口</button>
        </div>
      </div>

      <!-- ── 右栏：属性 ── -->
      <aside class="ed-pane right">
        <div class="pane-head">属性</div>
        <div v-if="!selectedShape" class="empty-hint">在画布或左侧列表里选一个图元</div>
        <div v-else class="prop-form">
          <div class="prop-row">
            <label>类型</label>
            <span class="ro">{{ SHAPE_KIND_LABEL[selectedShape.kind] || selectedShape.kind }}</span>
          </div>
          <div class="prop-row">
            <label>ID</label>
            <span class="ro mono">{{ selectedShape.id }}</span>
          </div>

          <div class="prop-grid">
            <div class="prop-row"><label>X</label><input v-model.number="editX" type="number" step="10" @change="applyGeometry" /></div>
            <div class="prop-row"><label>Y</label><input v-model.number="editY" type="number" step="10" @change="applyGeometry" /></div>
          </div>

          <!--
            只给**实际起作用**的维度。竖墙的粗细、横隔断的厚度是 CSS 写死的 6px，
            以前也在这里摆着输入框，填了没反应 —— 输入框不该说谎。
          -->
          <div v-if="sizeDims !== 'none'" class="prop-grid">
            <div v-if="sizeDims !== 'h'" class="prop-row">
              <label>宽</label><input v-model.number="editW" type="number" step="10" @change="applyGeometry" />
            </div>
            <div v-if="sizeDims !== 'w'" class="prop-row">
              <label>高</label><input v-model.number="editH" type="number" step="10" @change="applyGeometry" />
            </div>
          </div>

          <template v-if="selectedShape.kind === 'room'">
            <div class="prop-row"><label>名称</label><input v-model="editName" @change="applyText" /></div>
            <div class="prop-row"><label>副标题</label><input v-model="editSub" @change="applyText" /></div>
            <div class="prop-row">
              <label>配色</label>
              <select v-model="editRoom" @change="applyText">
                <option v-for="(_, key) in ROOM_COLORS" :key="key" :value="key">{{ key }}</option>
              </select>
            </div>
          </template>

          <div v-if="selectedShape.kind === 'corrtext'" class="prop-row">
            <label>文字</label><input v-model="editText" @change="applyText" />
          </div>

          <button class="ed-btn danger full" @click="deleteSelected">删除该图元</button>
          <p class="del-hint">删除不弹确认 —— 它是可撤销的，按 Ctrl+Z 就能回来。</p>
        </div>
      </aside>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { onBeforeRouteLeave, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'

import { apiMessage, floorMapApi } from '@/api'
import { appState } from '@/stores/app'
import {
  MIN_SHAPE_SIZE,
  ROOM_COLORS,
  SHAPE_KIND_CLASS,
  SHAPE_KIND_LABEL,
  clampBoxToCanvas,
  effectiveSize,
  parseLayout,
  resizeBox,
  sizeDimsOf,
  type FloorShape,
  type ResizeAnchor,
  type ShapeKind,
} from '@/utils/floorMap'
import { useFloorEditor } from '@/composables/useFloorEditor'

const router = useRouter()

const loading = ref(false)
const saving = ref(false)
const floorId = ref<number | null>(null)
/** 乐观锁版本：打开页面时那次 GET 拿到的 updated_at */
const serverVersion = ref<string | null>(null)

/**
 * 库里一张平面图都没有（GET /floor-maps/default 返回 404）。
 *
 * **这不是错误，是空态**。v2.3.0 起真·空库不塞默认底图（不把本项目办公室布局
 * 塞给新用户），于是新 clone 的人第一次进来必然落到这里 —— 页面上必须给一个
 * 「创建空白底图」按钮，否则底图永远画不出来（2026-10-27 实测确认过这条死路）。
 */
const needCreate = ref(false)
const creating = ref(false)

const mapName = ref('')
const canvas = ref({ width: 960, height: 1320, grid: 20 })

/**
 * 编辑器**只管底图**，不碰点位 —— 点位的增删在「地图页 /map」的
 * 「编辑点位」模式里（那里才是点位的家）。
 *
 * 曾经这里也有一份点位列表 + 批量生成面板，已移除：
 * 「底图是底图，点位是点位」，把它们混在一页会让用户以为
 * "加一片点位"要先来编辑底图（真实事故），而且两者写库语义相反。
 */

// ── 画布视图变换（与 /map 同一套语义：translate + scale，原点在左上）─────
const viewportRef = ref<HTMLElement | null>(null)
const scale = ref(0.7)
const tx = ref(0)
const ty = ref(0)
const panning = ref(false)

const editor = useFloorEditor({ canvas })

/** 图名不进 layout 文档，所以单独跟踪是否改过名字。 */
const serverName = ref('')
const nameDirty = computed(() => mapName.value.trim() !== serverName.value)
const hasUnsaved = computed(() => editor.dirty.value || nameDirty.value)

const selectedId = ref<string | null>(null)
const selectedShape = computed(
  () => editor.layout.value.shapes.find((s) => s.id === selectedId.value) ?? null,
)

/** 可新增的图元种类。`corrtext` 与 `entry` 属于"整图唯一"的固定件，不给新增入口。 */
const paletteKinds: ShapeKind[] = ['zone', 'corr', 'room', 'wall', 'divider', 'lobby']

/**
 * 这个图元该给几个手柄、朝哪几个方向。
 *
 * 竖墙/横隔断只有一条边可改（粗细写死 6px），给满 8 个手柄等于允许用户
 * 拖出一个"改了但不生效"的结果 —— 与属性面板不给无效输入框是同一条原则。
 */
const ALL_ANCHORS: ResizeAnchor[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

function handlesFor(shape: FloorShape): ResizeAnchor[] {
  const dims = sizeDimsOf(shape.kind)
  if (dims === 'none') return []
  if (dims === 'h') return ['s']
  if (dims === 'w') return ['e']
  return ALL_ANCHORS
}

/** 选中的图元实际能改哪几维（面板与手柄共用这一个判断）。 */
const sizeDims = computed(() => (selectedShape.value ? sizeDimsOf(selectedShape.value.kind) : 'none'))

// 属性面板的本地副本（改完 change 才写回文档，避免每敲一个字符进一次撤销栈）
const editX = ref(0)
const editY = ref(0)
const editW = ref(0)
const editH = ref(0)
const editName = ref('')
const editSub = ref('')
const editText = ref('')
const editRoom = ref('meet')

watch(selectedShape, (shape) => {
  if (!shape) return
  editX.value = shape.x
  editY.value = shape.y
  editW.value = shape.w ?? 0
  editH.value = shape.h ?? 0
  editName.value = shape.name ?? ''
  editSub.value = shape.sub ?? ''
  editText.value = shape.text ?? ''
  editRoom.value = shape.room ?? 'meet'
})

// ── 载入 ────────────────────────────────────────────────────────────────
/**
 * 取 HTTP 状态码。拦截器已经把错误弹成 toast 了，但 404 在这里要当成空态处理，
 * 所以 `floorMapApi.default(true)` 走静默，由这里自己分流。
 */
function statusOf(error: unknown): number | undefined {
  return (error as { response?: { status?: number } })?.response?.status
}

async function load() {
  loading.value = true
  needCreate.value = false
  try {
    const floor = await floorMapApi.default(true)
    floorId.value = floor.id
    serverVersion.value = floor.updated_at
    mapName.value = floor.name
    serverName.value = floor.name
    canvas.value = { width: floor.canvas.width, height: floor.canvas.height, grid: floor.canvas.grid }
    editor.load(parseLayout(floor.layout))
    selectedId.value = null
    await nextTick()
    fitCanvas()
  } catch (error) {
    if (statusOf(error) === 404) {
      // 空库：换成"建第一张图"的空态，不弹错误 —— 这不是故障。
      needCreate.value = true
      floorId.value = null
      serverVersion.value = null
      serverName.value = ''
      mapName.value = ''
      editor.load(parseLayout(null))
    } else {
      ElMessage.error(apiMessage(error))
    }
  } finally {
    loading.value = false
  }
}

/**
 * 建一张空白底图，然后立刻按正常流程重新加载。
 *
 * 画布尺寸/网格**不给用户在这一步选**：点位坐标是按 960×1320、网格 20 存的，
 * 这里开一个"随便填"的口子，只会让人建出一张和点位对不齐的图。
 * 尺寸真要改，那是另一件事（现在也没有入口）。
 */
async function createFloor() {
  if (creating.value) return
  creating.value = true
  try {
    const floor = await floorMapApi.create({ operator: appState.operator })
    await load()
    ElMessage.success(`已建好空白底图「${floor.name}」，从左侧挑图元开始画`)
  } catch (error) {
    ElMessage.error(apiMessage(error))
  } finally {
    creating.value = false
  }
}

// ── 画布视图 ────────────────────────────────────────────────────────────
function fitCanvas() {
  const el = viewportRef.value
  if (!el) return
  const pad = 48
  const availableW = el.clientWidth - pad
  const availableH = el.clientHeight - pad
  scale.value = Math.min(1, Math.min(availableW / canvas.value.width, availableH / canvas.value.height))
  tx.value = (el.clientWidth - canvas.value.width * scale.value) / 2
  ty.value = (el.clientHeight - canvas.value.height * scale.value) / 2
}

function onWheel(event: WheelEvent) {
  const el = viewportRef.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  const px = event.clientX - rect.left
  const py = event.clientY - rect.top
  // 锚点换算成画布坐标再定基准 —— 拿屏幕坐标算会变成"以画布原点缩放"
  const cx = (px - tx.value) / scale.value
  const cy = (py - ty.value) / scale.value
  const factor = event.deltaY < 0 ? 1.1 : 1 / 1.1
  const next = Math.max(0.2, Math.min(2, scale.value * factor))
  scale.value = next
  tx.value = px - cx * next
  ty.value = py - cy * next
}

function shapeBox(shape: FloorShape): Record<string, string> {
  const style: Record<string, string> = { left: `${shape.x}px`, top: `${shape.y}px` }
  if (shape.w !== undefined) style.width = `${shape.w}px`
  if (shape.h !== undefined) style.height = `${shape.h}px`
  return style
}

/**
 * 选中框的盒子。墙体/隔断的粗细是 CSS 写死的 6px（`w`/`h` 里没有那一维），
 * 由 `effectiveSize()` 补齐 —— 这里不再自己写字面量 `6`，否则又变成两套真相。
 */
function overlayBox(shape: FloorShape): Record<string, string> {
  const size = effectiveSize(shape)
  return { left: `${shape.x}px`, top: `${shape.y}px`, width: `${size.w}px`, height: `${size.h}px` }
}

function shapeLabel(shape: FloorShape): string {
  if (shape.kind === 'room') return shape.name || '未命名房间'
  if (shape.kind === 'corrtext') return shape.text || '走道文字'
  return SHAPE_KIND_LABEL[shape.kind] || shape.kind
}

function selectShape(id: string) {
  selectedId.value = id
}

// ── 拖拽图元 / 缩放图元 / 平移画布 ──────────────────────────────────────
interface DragState {
  kind: 'shape' | 'resize' | 'pan'
  shapeId?: string
  /** resize 专用：抓的是哪个手柄 */
  anchor?: ResizeAnchor
  /** resize 专用：按下那一刻的盒子（避免累加误差） */
  startBox?: { x: number; y: number; w: number; h: number }
  startX: number
  startY: number
  originX: number
  originY: number
  before?: ReturnType<typeof editor.payload>
  moved: boolean
}
let drag: DragState | null = null

function canvasPoint(event: PointerEvent) {
  const el = viewportRef.value
  if (!el) return { x: 0, y: 0 }
  const rect = el.getBoundingClientRect()
  return {
    x: (event.clientX - rect.left - tx.value) / scale.value,
    y: (event.clientY - rect.top - ty.value) / scale.value,
  }
}

/** 图元当前盒子。`w/h` 缺失时按**有效尺寸**补齐（墙 6 宽、隔断 6 高），不是 0。 */
function boxOf(shape: FloorShape) {
  return { x: shape.x, y: shape.y, ...effectiveSize(shape) }
}

function onShapeDown(event: PointerEvent, shape: FloorShape) {
  if (event.button !== 0) return
  selectedId.value = shape.id
  const point = canvasPoint(event)
  drag = {
    kind: 'shape',
    shapeId: shape.id,
    startX: point.x,
    startY: point.y,
    originX: shape.x,
    originY: shape.y,
    // 拖拽开始时的快照：松手时才补进撤销栈（中间帧不进，否则栈被灌满）
    before: editor.payload(),
    moved: false,
  }
  ;(event.target as HTMLElement).setPointerCapture?.(event.pointerId)
}

/**
 * 按下缩放手柄。
 *
 * ⚠️ 指针**捕获在 viewport 上**，不是捕获在手柄上 —— 手柄会随着 w/h 变化重渲染，
 * 捕获目标一旦被换掉，pointermove 就断了（表现为"拖一下就不动了"）。
 * viewport 是稳定节点，且 `onCanvasMove` 本来就挂在它上面。
 */
function onResizeDown(event: PointerEvent, shape: FloorShape, anchor: ResizeAnchor) {
  if (event.button !== 0) return
  selectedId.value = shape.id
  const point = canvasPoint(event)
  drag = {
    kind: 'resize',
    shapeId: shape.id,
    anchor,
    startBox: boxOf(shape),
    startX: point.x,
    startY: point.y,
    originX: shape.x,
    originY: shape.y,
    before: editor.payload(),
    moved: false,
  }
  viewportRef.value?.setPointerCapture?.(event.pointerId)
  event.preventDefault()
}

function onCanvasDown(event: PointerEvent) {
  if (event.button !== 0) return
  const el = viewportRef.value
  if (!el) return
  drag = {
    kind: 'pan',
    startX: event.clientX,
    startY: event.clientY,
    originX: tx.value,
    originY: ty.value,
    moved: false,
  }
  panning.value = true
  el.setPointerCapture(event.pointerId)
}

function onCanvasMove(event: PointerEvent) {
  if (!drag) return
  if (drag.kind === 'pan') {
    tx.value = drag.originX + (event.clientX - drag.startX)
    ty.value = drag.originY + (event.clientY - drag.startY)
    drag.moved = true
    return
  }

  const point = canvasPoint(event)
  const dx = point.x - drag.startX
  const dy = point.y - drag.startY
  if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) drag.moved = true

  const id = drag.shapeId!
  const shape = editor.layout.value.shapes.find((s) => s.id === id)
  if (!shape) return

  if (drag.kind === 'resize') {
    const box = resizeBox(drag.startBox!, drag.anchor!, dx, dy, canvas.value, {
      grid: canvas.value.grid,
      min: MIN_SHAPE_SIZE,
      // Shift = 等比。与 Figma / PPT 一致；设计稿当年写的"默认等比、Shift 失真"
      // 正好反过来，用户按 Shift 是要"别变形"的，不能反着来。
      keepAspect: event.shiftKey,
    })
    const dims = sizeDimsOf(shape.kind)
    editor.mutateWithoutHistory((draft) => {
      const target = draft.shapes.find((s) => s.id === id)
      if (!target) return
      target.x = box.x
      target.y = box.y
      // 只写这个种类真正起作用的维度：给竖墙写 w、给横隔断写 h 都是脏数据
      if (dims === 'both' || dims === 'w') target.w = box.w
      if (dims === 'both' || dims === 'h') target.h = box.h
    })
    // 属性面板跟着动（用户在拖的时候也要能读到当前尺寸）
    editX.value = box.x
    editY.value = box.y
    editW.value = box.w
    editH.value = box.h
    return
  }

  const originX = drag.originX
  const originY = drag.originY
  // 吸附到网格，再用**这个图元自己的尺寸**收进画布。
  // ⚠️ 尺寸必须走 effectiveSize：墙的 w、隔断的 h 文档里没有，
  // 按 `?? 0` 收边会让它们被整个拖出画布（6px 的线贴边就看不见了）。
  const grid = canvas.value.grid
  const snappedX = Math.round((originX + dx) / grid) * grid
  const snappedY = Math.round((originY + dy) / grid) * grid
  const size = effectiveSize(shape)
  const clamped = clampBoxToCanvas(snappedX, snappedY, size.w, size.h, canvas.value)
  editor.mutateWithoutHistory((draft) => {
    const target = draft.shapes.find((s) => s.id === id)
    if (!target) return
    target.x = clamped.x
    target.y = clamped.y
  })
  // 属性面板跟着动
  editX.value = shape.x
  editY.value = shape.y
}

function onCanvasUp() {
  if (!drag) return
  if ((drag.kind === 'shape' || drag.kind === 'resize') && drag.moved && drag.before) {
    // 松手补一步历史 —— 整个拖拽/缩放算一次撤销
    editor.commitSnapshot(drag.before)
  }
  panning.value = false
  drag = null
}

// ── 图元操作 ────────────────────────────────────────────────────────────
function addShape(kind: ShapeKind) {
  const id = editor.nextShapeId(kind)
  // 放在画布中央附近（粗略），用户再拖。
  // 连续加多个时按数量错开一点（每次 2 格）：全部落在同一像素上，画布上只看得到一个，
  // 而左栏列表已经写着"图元（2）"—— 用户会以为"我明明加了两个，怎么只画出来一个"。
  const stagger = (editor.layout.value.shapes.length % 4) * canvas.value.grid * 4
  const cx = Math.round(canvas.value.width / 2 / canvas.value.grid) * canvas.value.grid
  const cy = Math.round(canvas.value.height / 2 / canvas.value.grid) * canvas.value.grid
  const base: FloorShape = { id, kind, x: cx - 100 + stagger, y: cy - 60 + stagger }
  if (kind === 'room') {
    Object.assign(base, { w: 200, h: 120, room: 'meet', name: '新房间' })
  } else if (kind === 'wall') {
    base.h = 120
  } else if (kind === 'divider') {
    base.w = 200
  } else if (kind === 'zone' || kind === 'corr' || kind === 'lobby') {
    Object.assign(base, { w: 240, h: 200 })
  }
  editor.addShape(base)
  selectedId.value = id
}

function deleteSelected() {
  if (!selectedId.value) return
  const id = selectedId.value
  editor.removeShape(id) // 不弹确认：可撤销
  selectedId.value = null
  ElMessage.success({ message: '已删除（Ctrl+Z 可撤销）', duration: 1600 })
}

function applyGeometry() {
  const shape = selectedShape.value
  if (!shape) return
  const dims = sizeDimsOf(shape.kind)
  const round = (v: number) => Math.round(v) || 0
  const x = Math.max(0, Math.min(round(editX.value), canvas.value.width - MIN_SHAPE_SIZE))
  const y = Math.max(0, Math.min(round(editY.value), canvas.value.height - MIN_SHAPE_SIZE))
  const patch: Partial<FloorShape> = { x, y }

  // 面板手输也走同一套底线：不小于一格、不顶出画布。
  // 以前这里是 `Math.max(6, ...)`，既没有上限也没跟网格对齐 ——
  // 输入 2000 会存进一个比画布还宽的图元，只在地图上看到它被裁掉一半。
  if (dims === 'both' || dims === 'w') {
    patch.w = Math.max(MIN_SHAPE_SIZE, Math.min(round(editW.value), canvas.value.width - x))
  }
  if (dims === 'both' || dims === 'h') {
    patch.h = Math.max(MIN_SHAPE_SIZE, Math.min(round(editH.value), canvas.value.height - y))
  }

  editor.updateShape(shape.id, patch)
  // 回写面板：让用户看到"被夹紧之后的真实值"，而不是他刚敲进去的 2000
  editX.value = x
  editY.value = y
  if (patch.w !== undefined) editW.value = patch.w
  if (patch.h !== undefined) editH.value = patch.h
}

function applyText() {
  if (!selectedShape.value) return
  const patch: Partial<FloorShape> = {}
  if (selectedShape.value.kind === 'room') {
    patch.name = editName.value
    patch.sub = editSub.value
    patch.room = editRoom.value
  } else if (selectedShape.value.kind === 'corrtext') {
    patch.text = editText.value
  }
  editor.updateShape(selectedShape.value.id, patch)
}

function markDirtyByRename() {
  // 图名不在 layout 文档里，改名的脏标记由 `nameDirty` 计算属性负责。
  // 这里留个空实现是为了让模板上的 @change 有落点（将来要埋点也在这）。
}

// ── 保存 ────────────────────────────────────────────────────────────────
async function save() {
  if (floorId.value === null) return
  saving.value = true
  try {
    const saved = await floorMapApi.save(floorId.value, {
      name: mapName.value,
      layout: editor.payload(),
      expected_updated_at: serverVersion.value,
      operator: appState.operator,
    })
    serverVersion.value = saved.updated_at
    serverName.value = saved.name
    editor.load(parseLayout(saved.layout))
    ElMessage.success('平面图已保存')
  } catch (error) {
    ElMessage.error(apiMessage(error))
  } finally {
    saving.value = false
  }
}

// ── 离开保护：**有未保存改动才确认**（可撤销的不拦，不可撤销的才拦）─────
onBeforeRouteLeave(async () => {
  if (!hasUnsaved.value) return true
  try {
    await ElMessageBox.confirm('平面图有未保存的修改，离开会丢失。要放弃这些修改吗？', '未保存的修改', {
      confirmButtonText: '放弃修改并离开',
      cancelButtonText: '留下继续编辑',
      type: 'warning',
    })
    return true
  } catch {
    return false
  }
})

// ── 键盘 ────────────────────────────────────────────────────────────────
function onKeydown(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null
  const typing =
    target &&
    (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
  if (typing) return

  const meta = event.ctrlKey || event.metaKey
  if (meta && event.key.toLowerCase() === 'z') {
    event.preventDefault()
    if (event.shiftKey) editor.redo()
    else editor.undo()
    return
  }
  if ((event.key === 'Delete' || event.key === 'Backspace') && selectedId.value) {
    event.preventDefault()
    deleteSelected()
  }
}

function goBack() {
  router.push('/map')
}

/** 视图尺寸变化时如果还没手动缩放，重新适应（简单起见每次都 fit） */
function onResize() {
  fitCanvas()
}

onMounted(() => {
  load()
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('resize', onResize)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('resize', onResize)
})
</script>

<style scoped>
.editor-page {
  display: flex;
  flex-direction: column;
  height: calc(100vh - var(--appbar-h));
  height: calc(100dvh - var(--appbar-h));
  min-height: 520px;
  background: #f1f5f9;
  overflow: hidden;
}

/* ── 顶部 ── */
.ed-topbar {
  height: 56px;
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 16px;
  background: #fff;
  border-bottom: 1px solid #e2e8f0;
  z-index: 20;
}
.ed-title { display: flex; align-items: center; gap: 10px; }
.name-input {
  font-size: 15px;
  font-weight: 700;
  color: #0f172a;
  border: 1px solid transparent;
  border-radius: 6px;
  padding: 5px 8px;
  width: 220px;
  background: transparent;
}
.name-input:hover { border-color: #e2e8f0; }
.name-input:focus { outline: none; border-color: #2563eb; background: #fff; }
.dirty-dot {
  font-size: 11px; color: #b45309; background: #fef3c7;
  border-radius: 10px; padding: 2px 8px; font-weight: 600;
}
.ed-spacer { flex: 1; }

.ed-btn {
  display: inline-flex; align-items: center; gap: 6px;
  height: 34px; padding: 0 14px; border-radius: 8px;
  font-size: 13px; font-weight: 600; cursor: pointer;
  border: 1px solid #e2e8f0; background: #fff; color: #334155;
  transition: all 0.15s;
}
.ed-btn:hover:not(:disabled) { background: #f8fafc; border-color: #cbd5e1; }
.ed-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.ed-btn.primary { background: #2563eb; border-color: #2563eb; color: #fff; }
.ed-btn.primary:hover:not(:disabled) { background: #1d4ed8; }
.ed-btn.danger { background: #fef2f2; border-color: #fecaca; color: #dc2626; }
.ed-btn.danger:hover { background: #fee2e2; }
.ed-btn.full { width: 100%; justify-content: center; margin-top: 16px; }
.ic { font-size: 15px; line-height: 1; }

/* ── 三栏主体 ── */
.ed-body { flex: 1; display: flex; min-height: 0; }

/* ── 空库：还没有平面图（一个起点，不是错误页）─────────────────────────
   刻意做成整块留白 + 单张卡片：这一屏只该有一个动作（建图），
   旁边若还摆着"新增图元"面板，会让人以为可以先摆图元再建图。 */
.ed-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 32px 24px;
  min-height: 0;
  overflow-y: auto;
}
.ee-card {
  width: 100%;
  max-width: 460px;
  background: #fff;
  border: 1px solid #e2e8f0;
  border-radius: 14px;
  padding: 30px 32px 28px;
  text-align: center;
  box-shadow: 0 10px 28px rgba(15, 23, 42, 0.06);
}
.ee-icon { font-size: 26px; line-height: 1; color: #2f9e8f; margin-bottom: 12px; }
.ee-title { font-size: 17px; font-weight: 700; color: #0f172a; margin-bottom: 10px; }
.ee-text { font-size: 13px; line-height: 1.75; color: #475569; margin: 0 0 10px; }
.ee-note { font-size: 12px; line-height: 1.7; color: #94a3b8; margin: 0 0 18px; }
.ee-btn { width: 100%; justify-content: center; height: 40px; font-size: 14px; }

.ed-pane {
  width: 248px; flex: none; background: #fff;
  display: flex; flex-direction: column;
  overflow-y: auto;
}
.ed-pane.left { border-right: 1px solid #e2e8f0; width: 272px; }
.ed-pane.right { border-left: 1px solid #e2e8f0; width: 268px; }

.pane-head {
  font-size: 12px; font-weight: 700; color: #64748b;
  letter-spacing: 0.4px; padding: 14px 14px 8px;
  position: sticky; top: 0; background: #fff; z-index: 2;
}
.pane-head .hint { display: block; font-weight: 500; font-size: 10.5px; color: #94a3b8; margin-top: 3px; }

.shape-palette { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; padding: 0 12px 10px; }
.palette-btn {
  height: 32px; border-radius: 7px; border: 1px dashed #cbd5e1;
  background: #f8fafc; color: #475569; font-size: 12px; font-weight: 600;
  cursor: pointer; transition: all 0.15s;
}
.palette-btn:hover { border-color: #2563eb; color: #2563eb; background: #eff6ff; border-style: solid; }

.shape-list { list-style: none; margin: 0; padding: 0 8px 16px; }
.shape-row {
  display: flex; align-items: center; gap: 8px;
  padding: 7px 9px; border-radius: 7px; cursor: pointer;
  font-size: 12.5px; color: #334155;
}
.shape-row:hover { background: #f8fafc; }
.shape-row.active { background: #eff6ff; color: #1d4ed8; font-weight: 600; }
.kind-tag {
  flex: none; font-size: 10px; padding: 1px 6px; border-radius: 4px;
  background: #f1f5f9; color: #64748b;
}
.shape-row.active .kind-tag { background: #dbeafe; color: #1d4ed8; }
.shape-name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.shape-pos { flex: none; font-size: 10.5px; color: #94a3b8; font-variant-numeric: tabular-nums; }

/* ── 画布 ── */
.ed-viewport {
  flex: 1; position: relative; overflow: hidden; min-width: 0;
  background-color: #eaeff6;
  background-image: radial-gradient(circle, #cbd5e1 1.2px, transparent 1.2px);
  background-size: 24px 24px; background-position: -12px -12px;
  cursor: grab;
  /* ⚠️ 不给容器加 user-select: none —— 那会连触摸合成的 click 一起吞掉 */
  touch-action: none;
}
.ed-viewport.is-panning { cursor: grabbing; }
.ed-canvas { position: absolute; left: 0; top: 0; transform-origin: 0 0; }
.ed-plate {
  position: absolute; left: 0; top: 0;
  background: #f8fafc; border-radius: 16px;
  box-shadow: 0 24px 60px -16px rgba(15, 23, 42, 0.18), inset 0 0 0 1.5px #cbd5e1;
}
.ed-grid {
  position: absolute; left: 0; top: 0; border-radius: 16px; pointer-events: none;
  background-image: linear-gradient(to right, rgba(37, 99, 235, 0.09) 1px, transparent 1px),
    linear-gradient(to bottom, rgba(37, 99, 235, 0.09) 1px, transparent 1px);
}

.ed-hud {
  position: absolute; left: 14px; bottom: 14px;
  display: flex; align-items: center; gap: 8px;
  background: rgba(255, 255, 255, 0.94); border: 1px solid #e2e8f0;
  border-radius: 9px; padding: 7px 12px;
  font-size: 11.5px; color: #475569; box-shadow: 0 4px 12px -2px rgba(15, 23, 42, 0.08);
}
.ed-hud .sep { color: #cbd5e1; }
.hud-btn {
  margin-left: 4px; border: none; background: #eff6ff; color: #1d4ed8;
  border-radius: 6px; padding: 4px 9px; font-size: 11.5px; font-weight: 600; cursor: pointer;
}
.hud-btn:hover { background: #dbeafe; }

/* ── 图元视觉（与 /map 保持一致，编辑器里加选中态）── */
.zone, .corr, .lobby, .room { position: absolute; }
.zone { border-radius: 14px; background: #fff; box-shadow: inset 0 0 0 1px #e2e8f0; }
.corr { border-radius: 12px; background: #f1f5f9; box-shadow: inset 0 0 0 1px #cbd5e1; }
.lobby { border-radius: 12px; background: #fffbeb; box-shadow: inset 0 0 0 1px #fef3c7; }
.corr-t {
  position: absolute; font-size: 10px; letter-spacing: 8px; font-weight: 700; color: #94a3b8;
  writing-mode: vertical-rl; text-orientation: upright; pointer-events: none; z-index: 2;
}
.wall-v {
  position: absolute; width: 6px; border-radius: 3px; background: #94a3b8;
  box-shadow: 0 0 0 1px #cbd5e1; z-index: 6; cursor: move;
}
.divider-h {
  position: absolute; height: 6px; border-radius: 3px; background: #cbd5e1;
  box-shadow: inset 0 0 0 1px #94a3b8; z-index: 4; cursor: move;
}
/**
 * 命中区外扩：6px 的线用鼠标（更别说手指）根本瞄不准，**视觉仍是 6px，可点范围做到 18px**。
 *
 * 为什么不用 padding / height：那会把线真的画粗。伪元素只扩热区、不动像素。
 * 伪元素不是独立的命中目标，pointerdown 依旧落在父元素上，所以模板里的 handler 不用改。
 *
 * 代价说明白：外扩 6px 会吃掉紧邻房间的边缘 6px。房间几百像素宽，损失可以接受；
 * 反过来让一条 6px 的线必须像素级瞄准，才是真的没法用。
 */
.wall-v::before { content: ''; position: absolute; inset: 0 -6px; }
.divider-h::before { content: ''; position: absolute; inset: -6px 0; }
.entry {
  position: absolute; display: flex; flex-direction: column; align-items: center;
  gap: 5px; pointer-events: none;
}
.entry svg { width: 64px; height: 36px; color: #d97706; }
.entry span { font-size: 10px; color: #b45309; letter-spacing: 3px; font-weight: 700; }

.room {
  border-radius: 12px; padding: 10px 14px; overflow: hidden; cursor: move;
  background: #fff; border: 1px solid #cbd5e1; box-shadow: 0 2px 6px rgba(15, 23, 42, 0.04);
}
.room.meet { background: #f0f9ff; border-color: #bae6fd; }
.room.live { background: #faf5ff; border-color: #e9d5ff; }
.room.exec { background: #f5f3ff; border-color: #ddd6fe; }
.room.front { background: #fffbf0; border-color: #fef08a; }
.room .rname {
  font-size: 12.5px; font-weight: 700; color: #1e293b; letter-spacing: 0.2px;
  display: flex; align-items: center; gap: 8px;
}
.room .rname i { width: 7px; height: 7px; border-radius: 50%; flex: none; }
.room .rsub { font-size: 9.5px; color: #64748b; letter-spacing: 0.3px; padding-left: 15px; margin-top: 3px; font-weight: 500; }

/* 选中态 + 八向手柄 */
.picked { outline: 2px solid #2563eb; outline-offset: 1px; }

/* 手柄独立一层：容器不吃事件，手柄自己吃 */
.sel-box { position: absolute; pointer-events: none; z-index: 20; }
.handle {
  position: absolute; width: 8px; height: 8px; background: #fff;
  border: 1.5px solid #2563eb; border-radius: 2px; z-index: 8;
  pointer-events: auto; touch-action: none;
}
/* 视觉还是 8px，命中区扩到 18px —— 手指和鼠标都不需要瞄准像素 */
.handle::before { content: ''; position: absolute; inset: -5px; }
.handle.nw { left: -4px; top: -4px; cursor: nwse-resize; }
.handle.ne { right: -4px; top: -4px; cursor: nesw-resize; }
.handle.sw { left: -4px; bottom: -4px; cursor: nesw-resize; }
.handle.se { right: -4px; bottom: -4px; cursor: nwse-resize; }
.handle.n { left: 50%; top: -4px; transform: translateX(-50%); cursor: ns-resize; }
.handle.s { left: 50%; bottom: -4px; transform: translateX(-50%); cursor: ns-resize; }
.handle.w { left: -4px; top: 50%; transform: translateY(-50%); cursor: ew-resize; }
.handle.e { right: -4px; top: 50%; transform: translateY(-50%); cursor: ew-resize; }

/* ── 属性面板 ── */
.empty-hint { padding: 20px 16px; font-size: 12.5px; color: #94a3b8; line-height: 1.7; }
.prop-form { padding: 4px 14px 24px; }
.prop-row { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.prop-row label { width: 52px; flex: none; font-size: 12px; color: #64748b; }
.prop-row input, .prop-row select {
  flex: 1; min-width: 0; height: 30px; border: 1px solid #e2e8f0; border-radius: 6px;
  padding: 0 8px; font-size: 12.5px; color: #1e293b; background: #fff;
}
.prop-row input:focus, .prop-row select:focus { outline: none; border-color: #2563eb; }
/**
 * ⚠️ 必须是 `minmax(0, 1fr)`，不能写 `1fr`。
 *
 * `1fr` = `minmax(auto, 1fr)`，而 `auto` 的下限取的是**.prop-row 的 min-content**：
 * 数字输入框的固有宽度是 170px，于是两列各被顶成 206px，总宽 420 > 面板的 239 ——
 * 结果 **Y / 高 两个输入框一直被挤到面板外面**（横向滚动才看得见）。
 * 这是 2026-10 就存在的布局 bug，之前没人发现是因为大家都用鼠标拖，不看这两个框。
 * `minmax(0, …)` 把下限压到 0，列宽才会真正平分。
 */
.prop-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 8px; }
.prop-grid .prop-row { margin-bottom: 8px; }
.prop-grid .prop-row label { width: 28px; }
.ro { font-size: 12.5px; color: #334155; }
.ro.mono { font-family: ui-monospace, monospace; color: #64748b; }
.del-hint { font-size: 11px; color: #94a3b8; margin: 8px 0 0; line-height: 1.6; }

@media (max-width: 900px) {
  .ed-pane { width: 200px; }
  .ed-pane.right { width: 220px; }
}
</style>
