import { onScopeDispose, ref, watch, type Ref } from 'vue'

export interface SwipeSample {
  dx: number
  dy: number
  width: number
  durationMs: number
}

export type SwipeDir = 'next' | 'prev' | null

export function resolveSwipe({ dx, dy, width, durationMs }: SwipeSample): SwipeDir {
  const absX = Math.abs(dx)
  const absY = Math.abs(dy)
  if (absX < 28 || absX <= absY * 1.25) return null

  const safeWidth = Math.max(240, width || 375)
  const distThreshold = Math.min(84, Math.max(40, safeWidth * 0.16))
  const isQuickFlick = durationMs > 0 && durationMs <= 260 && absX >= 32
  if (absX < distThreshold && !isQuickFlick) return null

  return dx < 0 ? 'next' : 'prev'
}

export interface UseSwipeNavOptions {
  prevId: () => string | null | undefined
  nextId: () => string | null | undefined
  onNavigate: (id: string) => void
  prevHint?: Ref<HTMLElement | null>
  nextHint?: Ref<HTMLElement | null>
}

export function useSwipeNav(opts: UseSwipeNavOptions) {
  const swipeEl = ref<HTMLElement | null>(null)

  let startX = 0
  let startY = 0
  let startAt = 0
  let tracking = false

  function setHintOpacity(prevOpacity: number, nextOpacity: number) {
    if (opts.prevHint?.value) {
      opts.prevHint.value.style.opacity = prevOpacity > 0 ? prevOpacity.toFixed(2) : '0'
    }
    if (opts.nextHint?.value) {
      opts.nextHint.value.style.opacity = nextOpacity > 0 ? nextOpacity.toFixed(2) : '0'
    }
  }

  function reset() {
    tracking = false
    setHintOpacity(0, 0)
  }

  function onTouchStart(e: TouchEvent) {
    if (e.touches.length !== 1) {
      reset()
      return
    }
    const t = e.touches[0]
    if (!t) return
    startX = t.clientX
    startY = t.clientY
    startAt = Date.now()
    tracking = true
  }

  function onTouchMove(e: TouchEvent) {
    if (!tracking || e.touches.length !== 1) return
    const t = e.touches[0]
    if (!t) return
    const dx = t.clientX - startX
    const dy = Math.abs(t.clientY - startY)
    if (Math.abs(dx) <= dy * 1.15 || Math.abs(dx) < 12) {
      setHintOpacity(0, 0)
      return
    }
    const ratio = Math.min(1, Math.abs(dx) / 72)
    if (dx > 0 && opts.prevId()) {
      setHintOpacity(ratio * 0.9, 0)
    } else if (dx < 0 && opts.nextId()) {
      setHintOpacity(0, ratio * 0.9)
    } else {
      setHintOpacity(0, 0)
    }
  }

  function onTouchEnd(e: TouchEvent) {
    if (!tracking) return
    const t = e.changedTouches[0]
    reset()
    if (!t) return
    const width = swipeEl.value?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 375)
    const dir = resolveSwipe({
      dx: t.clientX - startX,
      dy: Math.abs(t.clientY - startY),
      width,
      durationMs: Date.now() - startAt,
    })
    if (dir === 'prev') {
      const target = opts.prevId()
      if (target) opts.onNavigate(target)
    } else if (dir === 'next') {
      const target = opts.nextId()
      if (target) opts.onNavigate(target)
    }
  }

  function bind(el: HTMLElement | null) {
    if (!el) return
    el.addEventListener('touchstart', onTouchStart, { passive: true })
    el.addEventListener('touchmove', onTouchMove, { passive: true })
    el.addEventListener('touchend', onTouchEnd, { passive: true })
    el.addEventListener('touchcancel', reset, { passive: true })
  }

  function unbind(el: HTMLElement | null) {
    if (!el) return
    el.removeEventListener('touchstart', onTouchStart)
    el.removeEventListener('touchmove', onTouchMove)
    el.removeEventListener('touchend', onTouchEnd)
    el.removeEventListener('touchcancel', reset)
  }

  watch(
    swipeEl,
    (nextEl, prevEl) => {
      unbind(prevEl ?? null)
      reset()
      bind(nextEl ?? null)
    },
    { immediate: true },
  )

  onScopeDispose(() => {
    unbind(swipeEl.value)
    reset()
  })

  return { swipeEl }
}
