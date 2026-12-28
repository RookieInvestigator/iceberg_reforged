import { atom, computed } from '../reactiveAtom'
import {
  fontSize, floatMode, detailMode, filterMode, immersiveMode, showRandomBtn,
  sortMode, bgMode, favorites, readItems, showReadMark, showTrail, showNewMark,
  scatterMode, v2DetailSurface, quoteStyle, searchEngine, reducedMotion,
  applySimpleMode as baseApplySimpleMode, applyStandardMode as baseApplyStandardMode,
  flushPersistedWrites, cancelPersistedWrites, storedAtom,
} from '../settingsStore'
import {
  activeCategories, activeTags, searchQuery, tagFilterMode, searchMode,
  searchFuzzyMode, hiddenCategories, hiddenTags, specialFilter, favFilter,
  toggleCategory, toggleTag, hideCategory, hideTag, hasActiveFilter,
  NEW_MARK_WINDOW_DAYS,
} from '../filterStore'
import { lang } from '../i18nStore'
import { translate as t } from '../useI18n'
import type { V4Dataset } from './keys'

export {
  fontSize, floatMode, detailMode, filterMode, immersiveMode, showRandomBtn,
  sortMode, bgMode, favorites, readItems, showReadMark, showTrail, showNewMark,
  scatterMode, v2DetailSurface, quoteStyle, searchEngine, reducedMotion,
  flushPersistedWrites, cancelPersistedWrites,
  activeCategories, activeTags, searchQuery, tagFilterMode, searchMode,
  searchFuzzyMode, hiddenCategories, hiddenTags, specialFilter, favFilter,
  toggleCategory, toggleTag, hideCategory, hideTag, hasActiveFilter,
  NEW_MARK_WINDOW_DAYS, lang,
}

export const READ_CAP = 2000

export type V4RenderPreset = 'standard' | 'ultra'

/** V4 专属筛选增强：仅看未读 / 面板点选模式 / 仅显示有命中项 */
export const v4UnreadOnly = atom<boolean>(false)
export const v4FilterPickMode = atom<'include' | 'exclude'>('include')
export const v4FilterOnlyMatched = storedAtom<boolean>('iceberg-v4-filter-only-matched', false)

export interface V4FilterPreset {
  id: string
  name: string
  labelKey?: string
  builtin?: boolean
  query: string
  cats: string[]
  tags: string[]
  hCats: string[]
  hTags: string[]
  tagMode: 'OR' | 'AND'
  special: string
  favOnly: boolean
  unreadOnly: boolean
}

export const MAX_CUSTOM_PRESETS = 12

export const BUILTIN_FILTER_PRESETS: readonly V4FilterPreset[] = [
  {
    id: '__fav__',
    name: '我的收藏',
    labelKey: 'v4PresetFav',
    builtin: true,
    query: '',
    cats: [],
    tags: [],
    hCats: [],
    hTags: [],
    tagMode: 'OR',
    special: 'all',
    favOnly: true,
    unreadOnly: false,
  },
  {
    id: '__unread__',
    name: '未读词条',
    labelKey: 'v4PresetUnread',
    builtin: true,
    query: '',
    cats: [],
    tags: [],
    hCats: [],
    hTags: [],
    tagMode: 'OR',
    special: 'all',
    favOnly: false,
    unreadOnly: true,
  },
  {
    id: '__need__',
    name: '待完善',
    labelKey: 'v4PresetNeed',
    builtin: true,
    query: '',
    cats: [],
    tags: [],
    hCats: [],
    hTags: [],
    tagMode: 'OR',
    special: 'noLinkNoDesc',
    favOnly: false,
    unreadOnly: false,
  },
]

export const v4FilterPresets = storedAtom<V4FilterPreset[]>('iceberg-v4-filter-presets', [])

export function snapshotCurrentFilter(name: string): V4FilterPreset {
  return {
    id: `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: name.trim(),
    query: searchQuery.get(),
    cats: [...activeCategories.get()],
    tags: [...activeTags.get()],
    hCats: [...hiddenCategories.get()],
    hTags: [...hiddenTags.get()],
    tagMode: tagFilterMode.get().toUpperCase() === 'AND' ? 'AND' : 'OR',
    special: specialFilter.get(),
    favOnly: favFilter.get(),
    unreadOnly: v4UnreadOnly.get(),
  }
}

export function saveFilterPreset(rawName: string): { ok: true; preset: V4FilterPreset } | { ok: false; error: string } {
  const name = rawName.trim()
  if (!name) return { ok: false, error: t('v4PresetErrEmpty') }
  const cur = v4FilterPresets.get()
  if (cur.some((p) => p.name === name) || BUILTIN_FILTER_PRESETS.some((p) => (p.labelKey ? t(p.labelKey) : p.name) === name)) {
    return { ok: false, error: t('v4PresetErrExists') }
  }
  const preset = snapshotCurrentFilter(name)
  v4FilterPresets.set([preset, ...cur].slice(0, MAX_CUSTOM_PRESETS))
  return { ok: true, preset }
}

export function deleteFilterPreset(id: string) {
  v4FilterPresets.set(v4FilterPresets.get().filter((p) => p.id !== id))
}

export function applyFilterPreset(p: V4FilterPreset) {
  searchQuery.set(p.query || '')
  activeCategories.set([...p.cats])
  activeTags.set([...p.tags])
  hiddenCategories.set([...p.hCats])
  hiddenTags.set([...p.hTags])
  tagFilterMode.set(p.tagMode === 'AND' ? 'AND' : 'OR')
  specialFilter.set(p.special || 'all')
  favFilter.set(Boolean(p.favOnly))
  v4UnreadOnly.set(Boolean(p.unreadOnly))
}

export function formatFilterMarkdown(ds: V4Dataset, visibleIds: readonly string[]): string {
  const byTier = new Map<string, string[]>()
  for (const id of visibleIds) {
    const it = ds.byId.get(id)
    if (!it) continue
    const list = byTier.get(it.tier)
    if (list) list.push(it.title)
    else byTier.set(it.tier, [it.title])
  }
  const lines: string[] = [t('v4ExportMdHeader').replace('{count}', String(visibleIds.length)), '']
  for (const tier of ds.tierOrder) {
    const titles = byTier.get(tier)
    if (!titles?.length) continue
    lines.push(`## ${tier}（${titles.length}）`)
    for (const title of titles) lines.push(`- ${title}`)
    lines.push('')
  }
  return lines.join('\n').trim()
}

/** V4 专属渲染预设：'standard'（1:1 全效）| 'ultra'（极致性能省电） */
export const v4RenderPreset = storedAtom<V4RenderPreset>('iceberg-v4-render-preset', 'standard')

/** V4 左下角悬浮性能指示器显隐偏好（仅 DEV 生效） */
export const showPerfHud = storedAtom<boolean>('iceberg-v4-perf-hud', true)

/** V4 右侧深海声呐导航小地图开关（快捷键 M，桌面端显示） */
export const showMinimap = storedAtom<boolean>('iceberg-v4-minimap', true)

/** V4 设置面板视图深度：'basic'（简易常用项）| 'full'（完整全部项） */
export type V4SettingsScope = 'basic' | 'full'
export const v4SettingsScope = storedAtom<V4SettingsScope>('iceberg-v4-settings-scope', 'basic')

/** V4 悬停预览卡片（Tooltip）独立大开关：点击词条始终打开弹窗，此项仅控制桌面端悬停预览 */
export const v4ShowTooltip = storedAtom<boolean>('iceberg-v4-tooltip', true)

/** V4 随机模式：'quick'（立即弹窗，不滚动背景）| 'show'（定位演化并声呐锁定后弹窗） */
export type V4RandomMode = 'quick' | 'show'
export const v4RandomMode = storedAtom<V4RandomMode>('iceberg-v4-random-mode', 'show')

/** V4 电影暗角（边）开关（组件下层 · 词条墙上层，随滚动深度渐深） */
export const showWallVignette = storedAtom<boolean>('iceberg-v4-wall-vignette', true)

/** V4 词条墙渐进模糊特效开关（组件下层 · 词条墙上层，随滚动深度渐浓） */
export const showWallBlur = storedAtom<boolean>('iceberg-v4-wall-blur', true)

/** V4 进阶设置：每次打开此页都播放开场动效（仍跳过深链与筛选参数链接） */
export const v4AlwaysPlayIntro = storedAtom<boolean>('iceberg-v4-always-intro', false)

/** V4 专属 3D / ASCII 背景开关（独立存储，不污染 V3 共享的 iceberg-bg-mode 键） */
export type V4BgMode = 'black' | 'static' | 'liquid' | '3d' | 'ascii'
export const v4Bg3d = storedAtom<boolean>('iceberg-v4-bg-3d', false)
export const v4BgAscii = storedAtom<boolean>('iceberg-v4-bg-ascii', import.meta.env.DEV)

export const v4BgMode = computed([bgMode, v4Bg3d, v4BgAscii], (m, is3d, isAscii): V4BgMode => {
  if (isAscii && import.meta.env.DEV) return 'ascii'
  if (is3d) return '3d'
  if (m === 'dynamic') return 'liquid'
  if (m === 'black' || m === 'static' || m === 'liquid') return m
  return 'liquid'
})

export function setV4BgMode(mode: V4BgMode) {
  if (mode === 'ascii') {
    if (!import.meta.env.DEV) return
    v4Bg3d.set(false)
    v4BgAscii.set(true)
    return
  }
  v4BgAscii.set(false)
  if (mode === '3d') {
    v4Bg3d.set(true)
    return
  }
  v4Bg3d.set(false)
  bgMode.set(mode)
}

/** 与 V3 共享的布局密度、对齐方式与可见性偏好键，切换 V3↔V4 无缝同步 */
export const v4Density = storedAtom<'airy' | 'compact'>('iceberg-v3-density', 'airy')
export const v4Align = storedAtom<'center' | 'left'>('iceberg-v3-align', 'center')
export const colorblindMode = storedAtom<boolean>('iceberg-colorblind-mode', false)
export const showFavMark = storedAtom<boolean>('iceberg-v3-fav-mark', true)
export const showEntryTags = storedAtom<boolean>('iceberg-v3-entry-tags', true)
export const showScrollProgress = storedAtom<boolean>('iceberg-v3-scroll-progress', true)

export function applySimpleMode() {
  baseApplySimpleMode()
  v4Bg3d.set(false)
  v4BgAscii.set(false)
  showScrollProgress.set(false)
}

export function applyStandardMode() {
  baseApplyStandardMode()
  v4Bg3d.set(false)
  v4BgAscii.set(false)
  v4ShowTooltip.set(true)
  v4RenderPreset.set('standard')
  v4Density.set('airy')
  v4Align.set('center')
  showFavMark.set(true)
  showEntryTags.set(true)
  showScrollProgress.set(true)
}

export function applyUltraMode() {
  v4RenderPreset.set('ultra')
  floatMode.set('none')
  v4BgAscii.set(false)
  showScrollProgress.set(true)
}

export function resetV4Settings() {
  applyStandardMode()
  v4Bg3d.set(false)
  v4BgAscii.set(false)
  v4ShowTooltip.set(true)
  fontSize.set('md')
  sortMode.set('default')
  scatterMode.set(false)
  v2DetailSurface.set('dark')
  quoteStyle.set('corner')
  searchEngine.set('baidu')
  searchMode.set('full')
  searchFuzzyMode.set('fuzzy')
  colorblindMode.set(false)
  reducedMotion.set(false)
  v4AlwaysPlayIntro.set(false)
}

export const FONT_SCALE_MAP: Record<string, string> = {
  xs: '0.75rem',
  sm: '0.875rem',
  md: '1rem',
  lg: '1.125rem',
  xl: '1.25rem',
}

export const FONT_SCALE_PX: Record<string, number> = {
  xs: 12,
  sm: 14,
  md: 16,
  lg: 18,
  xl: 20,
}

export const readSet = computed(readItems, (list) => new Set(list))
export const favSet = computed(favorites, (list) => new Set(list))
export const favCount = computed(favorites, (list) => list.length)
export const readCount = computed(readItems, (list) => list.length)
export const hasActiveFilterAtom = computed(
  [searchQuery, activeCategories, activeTags, hiddenCategories, hiddenTags, specialFilter, favFilter, v4UnreadOnly],
  (query, cats, tags, hCats, hTags, spl, favF, unreadOnly) =>
    unreadOnly || hasActiveFilter({ query, cats, tags, hCats, hTags, spl, favF }),
)

export function markRead(id: string) {
  if (!id) return
  const cur = readItems.get()
  if (cur.includes(id)) return
  readItems.set([...cur, id].slice(-READ_CAP))
}

export function resetFilters() {
  searchQuery.set('')
  activeCategories.set([])
  activeTags.set([])
  hiddenCategories.set([])
  hiddenTags.set([])
  specialFilter.set('all')
  favFilter.set(false)
  v4UnreadOnly.set(false)
}

export function externalSearchUrl(engine: string, title: string): string {
  const q = encodeURIComponent(title)
  if (engine === 'google') return `https://www.google.com/search?q=${q}`
  if (engine === 'bing') return `https://www.bing.com/search?q=${q}`
  return `https://www.baidu.com/s?wd=${q}`
}
