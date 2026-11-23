import { onBeforeUnmount, ref, watch, type Ref } from 'vue'

/**
 * 首屏骨架的显隐控制。
 *
 * 两个时间参数都是为了「不闪」：
 * - delay：请求太快时不出现骨架。本地接口常在 50ms 内返回，直接显示骨架反而变成一帧白闪。
 * - minVisible：骨架一旦露脸就至少停留一会儿，避免「刚出现就被真数据替换」的抽搐。
 *
 * 只负责「什么时候显示」，不关心怎么画 —— 骨架长什么样由各页面模板自己决定。
 */
export function useSkeleton(
  isLoading: Ref<boolean>,
  shouldShow: () => boolean,
  options: { delay?: number; minVisible?: number } = {},
) {
  const delay = options.delay ?? 180
  const minVisible = options.minVisible ?? 220

  const visible = ref(false)
  let showTimer: ReturnType<typeof setTimeout> | undefined
  let hideTimer: ReturnType<typeof setTimeout> | undefined
  let shownAt = 0

  function clearTimers() {
    if (showTimer) clearTimeout(showTimer)
    if (hideTimer) clearTimeout(hideTimer)
    showTimer = undefined
    hideTimer = undefined
  }

  watch(isLoading, (on) => {
    if (on) {
      // 已经有内容在屏幕上时不用骨架，交给原有的遮罩/局部反馈
      if (!shouldShow()) return
      if (hideTimer) {
        clearTimeout(hideTimer)
        hideTimer = undefined
      }
      if (showTimer) clearTimeout(showTimer)
      showTimer = setTimeout(() => {
        showTimer = undefined
        visible.value = true
        shownAt = Date.now()
      }, delay)
      return
    }

    if (showTimer) {
      clearTimeout(showTimer)
      showTimer = undefined
    }
    if (!visible.value) return

    const remain = minVisible - (Date.now() - shownAt)
    if (remain > 0) {
      hideTimer = setTimeout(() => {
        hideTimer = undefined
        visible.value = false
      }, remain)
    } else {
      visible.value = false
    }
  })

  onBeforeUnmount(clearTimers)

  return { visible }
}
