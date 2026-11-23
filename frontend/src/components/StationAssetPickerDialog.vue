<script setup lang="ts">
/**
 * 「挂入已有设备」—— 从**没有点位的资产**里挑几台，挂到当前点位。
 *
 * ## 为什么这个选择器可以做，而决策 44 里那个「给点位挑设备」不做
 *
 * 决策 44 当年拒掉的是一条**反向的台账**：全部设备一百多台，带筛选、分页、
 * 排序、批量选择 —— 那等于把台账页再写一遍，两套筛选迟早对不上。
 *
 * 这里挑的候选集被收窄成 `workstation_id IS NULL` 一个子集（真库 22 台），
 * 不需要分页、不需要多轴筛选，唯一要解决的是**"我不记得编号"**：
 * 所以搜索覆盖 编号 / 类型 / 品牌型号 / 使用人，行内把这几项都摆出来，
 * 让人靠"那台联想显示器"就能认出来，而不是先回去看一眼台账记编号。
 *
 * ## 两条硬边界
 *
 * 1. **只列没有点位的资产**。已经挂在别处的设备要走「换点位」（改归属，
 *    带预览和令牌）；在这里出现只会诱导用户"顺手改个位置"，而那是个大操作。
 * 2. **不改使用人**。挂上去只写 `assets.workstation_id`。点位使用人和设备使用人
 *    对不上时，关系核对卡会标「待核对」—— 那是信号，不是错误。
 *
 * ## 为什么不在这里做 预览 → 令牌
 *
 * 这一步只改一个字段、随时可以「摘下」，和「从点位摘下来」同一量级。
 * 那边没有预览，这边也就不加 —— 两个对称操作不该一个要令牌一个不要。
 * 代价是提交期间别人抢先挂走的并发情况，由后端的 `only_unbound` 挡成 409
 * （否则会静默把别人的设备从桌上搬走）。
 */
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'

import { apiMessage, assetApi, workstationApi } from '@/api'
import { appState } from '@/stores/app'
import type { Asset, Workstation } from '@/types'
import AppIcon from '@/components/AppIcon.vue'
import { compareAssetCode, iconOf, statusMeta, typeIcon, userLabel } from '@/utils/format'
import { brandModel } from '@/utils/workstationMap'

const props = defineProps<{
  modelValue: boolean
  /** 目标点位（挂到这里）。为空时对话框不打开 */
  station: Workstation | null
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', v: boolean): void
  /** 挂成功了，父组件该重拉点位资产 / 关系核对 / 地图 */
  (e: 'bound', count: number): void
  /** 一台无点位设备都没有时的出路：走「新建一台设备挂到这里」 */
  (e: 'create'): void
}>()

const visible = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit('update:modelValue', v),
})

const items = ref<Asset[]>([])
const total = ref(0)
const loading = ref(false)
const submitting = ref(false)
const keyword = ref('')
const showScrapped = ref(false)
const selected = ref<number[]>([])

/** 打开时重置 —— 上次的勾选和搜索词带到下一次会让人以为自己点过 */
watch(
  () => props.modelValue,
  (open) => {
    if (!open) return
    keyword.value = ''
    showScrapped.value = false
    selected.value = []
    void load()
  },
)

/**
 * 一次取完，不分页。
 *
 * 上限 1000 是接口允许的最大值；真库无点位资产 22 台，远够。
 * 但**不假设它永远够** —— `total > items.length` 时界面必须说出来
 * （地图搜索索引那头就是这么处理的：静默少几条比报错更难查）。
 */
async function load() {
  loading.value = true
  try {
    const page = await assetApi.list({ workstation: 'none', page_size: 1000 })
    items.value = page.items
    total.value = page.total
  } catch (error) {
    items.value = []
    total.value = 0
    ElMessage.error(apiMessage(error))
  } finally {
    loading.value = false
  }
}

/**
 * 已报废的单独计数。
 *
 * 默认**不显示**：把一台报废设备挂到工位上，多半是手滑而不是本意。
 * 但也不藏死 —— 勾一下就能看到，因为它们确实"没有点位"，不让人选等于骗人。
 */
const scrappedCount = computed(() => items.value.filter((a) => a.status === 'scrapped').length)

/** 搜索命中哪些字段：编号不能是唯一入口，用户记不住编号正是这个弹窗存在的理由 */
function matches(a: Asset, q: string): boolean {
  if (!q) return true
  return [a.asset_code, a.finance_code, a.device_type_name, a.brand, a.model, a.user_name]
    .filter(Boolean)
    .some((v) => String(v).toLowerCase().includes(q))
}

const candidateItems = computed(() => {
  const q = keyword.value.trim().toLowerCase()
  return items.value
    .filter((a) => showScrapped.value || a.status !== 'scrapped')
    .filter((a) => matches(a, q))
    .sort((a, b) => compareAssetCode(a.asset_code, b.asset_code))
})

const hiddenScrapped = computed(() =>
  keyword.value.trim()
    ? candidateItems.value.length === 0 && scrappedCount.value > 0 && !showScrapped.value
    : false,
)

const truncated = computed(() => total.value > items.value.length)

async function submit() {
  const station = props.station
  if (!station || !selected.value.length) return
  submitting.value = true
  try {
    const result = await workstationApi.bindAssets(
      station.id,
      selected.value,
      appState.operator || null,
    )
    const codes = result.asset_codes
    ElMessage.success(
      `已把 ${result.moved} 台设备挂到 ${station.code}` +
        (codes.length ? `：${codes.slice(0, 3).join('、')}${codes.length > 3 ? ' 等' : ''}` : ''),
    )
    visible.value = false
    emit('bound', result.moved)
  } catch (error) {
    // 409 = 提交期间其中某台被别人挂走了（或本来就有位置），后端给了人话
    ElMessage.error(apiMessage(error))
    // 无论哪种失败，列表都可能已经过期 —— 重拉一遍，别让用户对着假数据重试
    void load()
    selected.value = []
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <el-dialog
    v-model="visible"
    :title="station ? `挂入已有设备 · ${station.code}` : '挂入已有设备'"
    :width="'min(680px, 92vw)'"
    top="7vh"
    append-to-body
    class="picker-dialog"
    @closed="selected = []"
  >
    <div class="note">
      只列<b>没有点位</b>的设备。已经摆在别处的设备想换过来，请用那台设备行上的「换点位」——
      那一步会先给你看影响范围。这里不会改任何一台设备的使用人。
    </div>

    <div class="bar">
      <el-input
        v-model="keyword"
        placeholder="搜编号 / 类型 / 品牌型号 / 使用人"
        clearable
        class="kw"
      />
      <span class="cnt">
        共 {{ total }} 台无点位
        <template v-if="scrappedCount">（{{ scrappedCount }} 台已报废）</template>
      </span>
    </div>

    <el-checkbox v-if="scrappedCount" v-model="showScrapped" class="scrap-toggle">
      显示已报废的设备
    </el-checkbox>

    <div v-if="loading" class="hint-line">正在取台账…</div>

    <div v-else-if="candidateItems.length" class="picker">
      <el-checkbox-group v-model="selected">
        <label v-for="a in candidateItems" :key="a.id" class="pick-row">
          <el-checkbox :value="a.id">
            <span class="ic"><AppIcon :name="typeIcon(iconOf(a))" :size="15" /></span>
            <span class="pcode">{{ a.asset_code }}</span>
            <span class="pspec">{{ a.device_type_name || '—' }} · {{ brandModel(a.brand, a.model) }}</span>
            <span class="puser">{{ userLabel(a.user_name) }}</span>
            <span
              class="pstat"
              :style="{ color: statusMeta(a.status).color, background: statusMeta(a.status).bg }"
            >
              {{ statusMeta(a.status).label }}
            </span>
          </el-checkbox>
        </label>
      </el-checkbox-group>
    </div>

    <!-- 三种"空"要说清是哪一种，否则用户不知道是搜错了还是真没有 -->
    <div v-else class="empty">
      <template v-if="keyword.trim() && hiddenScrapped">
        没有匹配的设备。把「显示已报废的设备」勾上再看一眼？
      </template>
      <template v-else-if="keyword.trim()">没有匹配的设备。</template>
      <template v-else-if="total === 0">
        <p>台账里现在没有「没有点位」的设备 —— 每一台都已经有位置了。</p>
        <el-button type="primary" plain @click="emit('create')">
          新建一台设备挂到 {{ station?.code }}
        </el-button>
      </template>
      <template v-else>没有可选项。</template>
    </div>

    <div v-if="truncated" class="hint-line warn">
      无点位设备超过 {{ items.length }} 台，这里只取了前 {{ items.length }} 台。用搜索缩小范围。
    </div>

    <template #footer>
      <span class="footer-hint">
        已选 <b>{{ selected.length }}</b> 台
        <template v-if="selected.length && station"> → 挂到 {{ station.code }}</template>
      </span>
      <el-button @click="visible = false">取消</el-button>
      <el-button
        type="primary"
        :disabled="!selected.length || !station"
        :loading="submitting"
        @click="submit"
      >
        {{ selected.length ? `挂入 ${selected.length} 台` : '挂入' }}
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.note {
  background: #f8fafc; border: 1px solid #e2e8f0; border-left: 3px solid #94a3b8;
  border-radius: 8px; padding: 9px 12px; font-size: 12px; color: #475569;
  line-height: 1.7; margin-bottom: 14px;
}
.note b { color: #0f172a; }

.bar { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; }
.bar .kw { flex: 1; }
.cnt { font-size: 11.5px; color: #64748b; white-space: nowrap; }
.scrap-toggle { margin-bottom: 6px; }
.scrap-toggle :deep(.el-checkbox__label) { font-size: 12px; color: #64748b; }

.picker {
  max-height: 46vh; overflow-y: auto; border: 1px solid #e2e8f0;
  border-radius: 10px; padding: 6px 8px; background: #fcfdff;
}
.picker :deep(.el-checkbox-group) { display: block; }
.pick-row { display: block; }
.pick-row :deep(.el-checkbox) {
  display: flex; align-items: center; width: 100%; height: auto;
  padding: 6px 4px; margin-right: 0; border-radius: 7px;
}
.pick-row :deep(.el-checkbox:hover) { background: #f1f5f9; }
.pick-row :deep(.el-checkbox__label) {
  display: flex; align-items: center; gap: 9px; width: 100%; min-width: 0;
  font-size: 12px; line-height: 1.5; padding-left: 8px;
}
.ic { display: flex; align-items: center; color: #64748b; flex: none; }
.pcode {
  font-weight: 700; color: #0f172a; font-variant-numeric: tabular-nums;
  flex: none; min-width: 116px;
}
.pspec {
  color: #475569; flex: 1; min-width: 0; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap;
}
.puser { color: #64748b; flex: none; max-width: 96px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pstat {
  flex: none; font-size: 10.5px; font-weight: 700; padding: 1px 7px;
  border-radius: 999px; font-style: normal;
}

.empty {
  border: 1px dashed #e2e8f0; border-radius: 10px; padding: 22px 16px;
  text-align: center; font-size: 12px; color: #94a3b8; line-height: 1.9;
}
.empty p { margin: 0 0 10px; }

.hint-line { font-size: 12px; color: #64748b; padding: 10px 2px; }
.hint-line.warn { color: #b45309; }

.footer-hint { float: left; font-size: 12px; color: #64748b; line-height: 32px; }
.footer-hint b { color: #0f172a; font-variant-numeric: tabular-nums; }
</style>
