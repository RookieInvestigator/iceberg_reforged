// 悬浮提示自适应归位（徽章 tip / 标记图标 tip）：hover/聚焦时量取 tip 与滚动容器
// （.modal-body / .sheet-body / .v3-dlg-body / .cosmos-panel-scroll）的矩形：
// 顶部超界则向下翻转（.tip-bubble--below），左右超界则平移收回容器内（留 8px 边距）。
const PAD = 8
const BELOW_CLASS = 'tip-bubble--below'
const HOST_SELECTOR = '.modal-body, .sheet-body, .v3-dlg-body, .cosmos-panel-scroll'

export function fitTipIntoView(link: HTMLElement | null, selector = '.meta-tip'): void {
  if (!link) return
  const tip = link.querySelector<HTMLElement>(selector)
  if (!tip) return
  tip.style.removeProperty('margin-left')
  tip.classList.remove(BELOW_CLASS)

  const host = link.closest(HOST_SELECTOR)
  const hostRect = host?.getBoundingClientRect()
  const top = hostRect ? hostRect.top : PAD
  const bottom = hostRect ? hostRect.bottom : window.innerHeight - PAD

  let r = tip.getBoundingClientRect()
  if (r.height > 0 && r.top < top + PAD) {
    const anchorRect = link.getBoundingClientRect()
    if (bottom - anchorRect.bottom > anchorRect.top - top) {
      tip.classList.add(BELOW_CLASS)
      r = tip.getBoundingClientRect()
    }
  }

  const left = hostRect ? hostRect.left : PAD
  const right = hostRect ? hostRect.right : window.innerWidth - PAD
  let dx = 0
  if (r.left < left + PAD) dx = left + PAD - r.left
  else if (r.right > right - PAD) dx = right - PAD - r.right
  if (dx) tip.style.marginLeft = `${Math.round(dx)}px`
}

export function clearTipFit(link: HTMLElement | null, selector = '.meta-tip'): void {
  const tip = link?.querySelector<HTMLElement>(selector)
  if (!tip) return
  tip.style.removeProperty('margin-left')
  tip.classList.remove(BELOW_CLASS)
}

const FIXED_GAP = 6

/**
 * 视口坐标系固定定位气泡（供 Teleport 至 body 的 TipBubble 使用）：
 * 优先置于锚点上方，空间不足时自动翻向下方，并严格钳制在视口左右/上下 8px 内边距内，
 * 避免被弹窗或侧栏的 overflow 容器裁切。
 */
export function placeFixedTip(anchor: HTMLElement | null, tip: HTMLElement | null): boolean {
  if (!anchor || !tip) return false
  tip.classList.remove(BELOW_CLASS)
  tip.style.left = '0px'
  tip.style.top = '0px'

  const vw = window.innerWidth || document.documentElement.clientWidth || 1024
  const vh = window.innerHeight || document.documentElement.clientHeight || 768
  const anchorRect = anchor.getBoundingClientRect()
  const tipRect = tip.getBoundingClientRect()
  const w = tipRect.width || tip.offsetWidth
  const h = tipRect.height || tip.offsetHeight

  const spaceAbove = anchorRect.top - PAD - FIXED_GAP
  const spaceBelow = vh - anchorRect.bottom - PAD - FIXED_GAP
  const below = h > spaceAbove && spaceBelow > spaceAbove

  if (below) tip.classList.add(BELOW_CLASS)

  const maxLeft = Math.max(PAD, vw - PAD - w)
  const rawLeft = anchorRect.left + anchorRect.width / 2 - w / 2
  const left = Math.max(PAD, Math.min(rawLeft, maxLeft))

  const maxTop = Math.max(PAD, vh - PAD - h)
  const rawTop = below ? anchorRect.bottom + FIXED_GAP : anchorRect.top - FIXED_GAP - h
  const top = Math.max(PAD, Math.min(rawTop, maxTop))

  tip.style.left = `${Math.round(left)}px`
  tip.style.top = `${Math.round(top)}px`
  return below
}

export function clearFixedTip(tip: HTMLElement | null): void {
  if (!tip) return
  tip.style.removeProperty('left')
  tip.style.removeProperty('top')
  tip.classList.remove(BELOW_CLASS)
}
