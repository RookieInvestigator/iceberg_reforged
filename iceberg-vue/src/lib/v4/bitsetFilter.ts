import { computed, ref } from 'vue'
import { useIntervalFn } from '@vueuse/core'
import PinyinMatch from 'pinyin-match'
import { itemCategories } from '../iceberg/extraCategories'
import type { V4Dataset, V4FilterResult, V4Item } from './keys'
import {
  activeCategories, activeTags, favFilter, favorites, filterMode,
  hiddenCategories, hiddenTags, NEW_MARK_WINDOW_DAYS, readItems, searchQuery,
  specialFilter, tagFilterMode, v4UnreadOnly,
} from './store'

/** 快速 32 位 popcount（SWAR 算法，无查表内存开销） */
export function popcount32(v: number): number {
  let x = v >>> 0
  x = x - ((x >>> 1) & 0x55555555)
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333)
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24
}

export function popcountMask(mask: Uint32Array): number {
  let sum = 0
  for (let i = 0; i < mask.length; i++) sum += popcount32(mask[i])
  return sum
}

export function popcountAnd(a: Uint32Array, b: Uint32Array): number {
  let sum = 0
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) sum += popcount32(a[i] & b[i])
  return sum
}

export interface TagSearchEntry {
  emoji: string
  name: string
  nameLower: string
  /** 首次使用时预计算并缓存，避免每次键入重复执行 PinyinMatch */
  pinyinCache: Map<string, boolean>
}

export interface BitsetIndex {
  size: number
  words: number
  idToIdx: Map<string, number>
  catNames: string[]
  catMasks: Map<string, Uint32Array>
  tagEmojis: string[]
  tagMasks: Map<string, Uint32Array>
  tagEntries: TagSearchEntry[]
  hasLinkMask: Uint32Array
  hasDescMask: Uint32Array
  noLinkNoDescMask: Uint32Array
  modifiedAt: Float64Array
  tailMask: number
  lastFilterMs: number
}

const bitsetCache = new WeakMap<readonly V4Item[], BitsetIndex>()

function setBit(arr: Uint32Array, idx: number) {
  arr[idx >>> 5] |= 1 << (idx & 31)
}

export function hasBit(arr: Uint32Array, idx: number): boolean {
  return ((arr[idx >>> 5] >>> (idx & 31)) & 1) === 1
}

export function buildBitsetIndex(
  items: readonly V4Item[],
  categoryColors: Record<string, string>,
  tagMap: Record<string, string>,
): BitsetIndex {
  const hit = bitsetCache.get(items)
  if (hit) return hit

  const size = items.length
  const words = Math.ceil(size / 32)
  const tailBits = size & 31
  const tailMask = tailBits === 0 ? 0xffffffff : ((1 << tailBits) - 1) >>> 0

  const idToIdx = new Map<string, number>()
  const catNames = Object.keys(categoryColors)
  const catMasks = new Map<string, Uint32Array>()
  for (const name of catNames) catMasks.set(name, new Uint32Array(words))

  const tagEmojis = Object.keys(tagMap)
  const tagMasks = new Map<string, Uint32Array>()
  for (const e of tagEmojis) tagMasks.set(e, new Uint32Array(words))

  const hasLinkMask = new Uint32Array(words)
  const hasDescMask = new Uint32Array(words)
  const noLinkNoDescMask = new Uint32Array(words)
  const modifiedAt = new Float64Array(size)

  for (let i = 0; i < size; i++) {
    const it = items[i]
    idToIdx.set(it.id, i)
    modifiedAt[i] = it.modifiedAt || 0

    const cats = itemCategories(it)
    for (let c = 0; c < cats.length; c++) {
      let m = catMasks.get(cats[c])
      if (!m) {
        m = new Uint32Array(words)
        catMasks.set(cats[c], m)
        catNames.push(cats[c])
      }
      setBit(m, i)
    }

    const ems = it.emojis || []
    for (let e = 0; e < ems.length; e++) {
      let m = tagMasks.get(ems[e])
      if (!m) {
        m = new Uint32Array(words)
        tagMasks.set(ems[e], m)
        tagEmojis.push(ems[e])
      }
      setBit(m, i)
    }

    const hl = Boolean(it.hasLink ?? it.link)
    const hd = Boolean(it.hasDesc ?? it.desc)
    if (hl) setBit(hasLinkMask, i)
    if (hd) setBit(hasDescMask, i)
    if (!hl && !hd) setBit(noLinkNoDescMask, i)
  }

  const tagEntries: TagSearchEntry[] = tagEmojis.map((emoji) => {
    const name = tagMap[emoji] || emoji
    return {
      emoji,
      name,
      nameLower: name.toLowerCase(),
      pinyinCache: new Map<string, boolean>(),
    }
  })

  const built: BitsetIndex = {
    size,
    words,
    idToIdx,
    catNames,
    catMasks,
    tagEmojis,
    tagMasks,
    tagEntries,
    hasLinkMask,
    hasDescMask,
    noLinkNoDescMask,
    modifiedAt,
    tailMask,
    lastFilterMs: 0,
  }
  bitsetCache.set(items, built)
  return built
}

export function idsToBitmask(
  ids: readonly string[] | null,
  index: BitsetIndex,
  resolveId: (id: string) => string = (id) => id,
): Uint32Array | null {
  if (!ids) return null
  const out = new Uint32Array(index.words)
  for (let i = 0; i < ids.length; i++) {
    const raw = ids[i]
    const idx = index.idToIdx.get(raw) ?? index.idToIdx.get(resolveId(raw))
    if (idx !== undefined) setBit(out, idx)
  }
  return out
}

export function matchTagQuery(index: BitsetIndex, rawQuery: string): Set<string> {
  const q = rawQuery.trim()
  const out = new Set<string>()
  if (!q) return out
  const qLower = q.toLowerCase()
  for (let i = 0; i < index.tagEntries.length; i++) {
    const entry = index.tagEntries[i]
    if (entry.emoji.includes(q) || entry.nameLower.includes(qLower)) {
      out.add(entry.emoji)
      continue
    }
    let hit = entry.pinyinCache.get(qLower)
    if (hit === undefined) {
      hit = Boolean(PinyinMatch.match(entry.name, q))
      if (entry.pinyinCache.size < 64) entry.pinyinCache.set(qLower, hit)
    }
    if (hit) out.add(entry.emoji)
  }
  return out
}

export function useV4BitsetFilter(
  getDataset: () => V4Dataset,
  getSearchHits: () => string[] | null,
  resolveId: (id: string) => string = (id) => id,
) {
  const query = searchQuery
  const cats = activeCategories
  const tags = activeTags
  const tagMode = tagFilterMode
  const hCats = hiddenCategories
  const hTags = hiddenTags
  const spl = specialFilter
  const favF = favFilter
  const favList = favorites
  const readList = readItems
  const unreadOnly = v4UnreadOnly
  const mode = filterMode

  const newCutoff = ref(Date.now() / 1000 - NEW_MARK_WINDOW_DAYS * 86400)
  useIntervalFn(() => {
    newCutoff.value = Date.now() / 1000 - NEW_MARK_WINDOW_DAYS * 86400
  }, 60_000)

  const bitsetIndex = computed(() => {
    const ds = getDataset()
    return buildBitsetIndex(ds.items, ds.categoryColors, ds.tagMap)
  })

  const searchMask = computed<Uint32Array | null>(() => {
    const hits = getSearchHits()
    if (!hits) return null
    return idsToBitmask(hits, bitsetIndex.value, resolveId)
  })

  const isFiltered = computed(() => (
    hCats.value.length > 0
    || hTags.value.length > 0
    || cats.value.length > 0
    || tags.value.length > 0
    || spl.value !== 'all'
    || favF.value
    || unreadOnly.value
    || searchMask.value !== null
  ))

  const result = computed<V4FilterResult>(() => {
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0
    const ds = getDataset()
    const items = ds.items
    const idx = bitsetIndex.value
    const words = idx.words
    const active = isFiltered.value

    if (!active) {
      const fullTierCounts = new Map<string, number>()
      for (const tier of ds.tierOrder) {
        fullTierCounts.set(tier, ds.tiers[tier]?.length ?? 0)
      }
      idx.lastFilterMs = typeof performance !== 'undefined' ? performance.now() - t0 : 0
      return {
        visible: null,
        matched: null,
        matchedMask: null,
        tierCounts: null,
        tierMatchCounts: fullTierCounts,
        catCounts: ds.facetCats,
        tagCounts: ds.facetTags,
        total: items.length,
        visibleOrder: items.map((it) => it.id),
        visibleIndices: null,
      }
    }

    // 1) 初始化全 1 位图（末尾无效位清零）
    const mask = new Uint32Array(words)
    mask.fill(0xffffffff)
    if (words > 0) mask[words - 1] = idx.tailMask

    // 2) 排除分类（AND NOT）
    const hCatList = hCats.value
    for (let i = 0; i < hCatList.length; i++) {
      const m = idx.catMasks.get(hCatList[i])
      if (!m) continue
      for (let w = 0; w < words; w++) mask[w] &= ~m[w]
    }

    // 3) 排除标签（AND NOT）
    const hTagList = hTags.value
    for (let i = 0; i < hTagList.length; i++) {
      const m = idx.tagMasks.get(hTagList[i])
      if (!m) continue
      for (let w = 0; w < words; w++) mask[w] &= ~m[w]
    }

    // 4) 包含分类（OR 组合后 AND 入总掩码）
    const catList = cats.value
    if (catList.length > 0) {
      const tmp = new Uint32Array(words)
      for (let i = 0; i < catList.length; i++) {
        const m = idx.catMasks.get(catList[i])
        if (!m) continue
        for (let w = 0; w < words; w++) tmp[w] |= m[w]
      }
      for (let w = 0; w < words; w++) mask[w] &= tmp[w]
    }

    // 5) 包含标签（AND 或 OR）
    const tagList = tags.value
    if (tagList.length > 0) {
      const isAnd = tagMode.value.toUpperCase() === 'AND'
      if (isAnd) {
        for (let i = 0; i < tagList.length; i++) {
          const m = idx.tagMasks.get(tagList[i])
          if (!m) {
            mask.fill(0)
            break
          }
          for (let w = 0; w < words; w++) mask[w] &= m[w]
        }
      } else {
        const tmp = new Uint32Array(words)
        for (let i = 0; i < tagList.length; i++) {
          const m = idx.tagMasks.get(tagList[i])
          if (!m) continue
          for (let w = 0; w < words; w++) tmp[w] |= m[w]
        }
        for (let w = 0; w < words; w++) mask[w] &= tmp[w]
      }
    }

    // 6) 特殊筛选
    const sp = spl.value
    if (sp !== 'all') {
      if (sp === 'hasLink') {
        for (let w = 0; w < words; w++) mask[w] &= idx.hasLinkMask[w]
      } else if (sp === 'hasDesc') {
        for (let w = 0; w < words; w++) mask[w] &= idx.hasDescMask[w]
      } else if (sp === 'noLinkNoDesc') {
        for (let w = 0; w < words; w++) mask[w] &= idx.noLinkNoDescMask[w]
      } else if (sp === 'isNew') {
        const cut = newCutoff.value
        for (let i = 0; i < idx.size; i++) {
          if (idx.modifiedAt[i] < cut) {
            mask[i >>> 5] &= ~(1 << (i & 31))
          }
        }
      }
    }

    // 7) 仅看收藏
    if (favF.value) {
      const fm = idsToBitmask(favList.value, idx, resolveId)
      if (fm) {
        for (let w = 0; w < words; w++) mask[w] &= fm[w]
      } else {
        mask.fill(0)
      }
    }

    // 7b) 仅看未读（AND NOT 已读位图）
    if (unreadOnly.value) {
      const rm = idsToBitmask(readList.value, idx, resolveId)
      if (rm) {
        for (let w = 0; w < words; w++) mask[w] &= ~rm[w]
      }
    }

    // 8) Worker 搜索结果交集
    const sm = searchMask.value
    if (sm) {
      for (let w = 0; w < words; w++) mask[w] &= sm[w]
    }

    // 9) 统计实时分面计数（popcount 位运算，微秒级）
    const catCounts: Record<string, number> = {}
    for (let i = 0; i < idx.catNames.length; i++) {
      const name = idx.catNames[i]
      const cm = idx.catMasks.get(name)
      catCounts[name] = cm ? popcountAnd(mask, cm) : 0
    }
    const tagCounts: Record<string, number> = {}
    for (let i = 0; i < idx.tagEmojis.length; i++) {
      const emoji = idx.tagEmojis[i]
      const tm = idx.tagMasks.get(emoji)
      tagCounts[emoji] = tm ? popcountAnd(mask, tm) : 0
    }

    // 10) 生成紧凑匹配列表（供导航/导出/统计）
    const total = popcountMask(mask)
    const matched = new Set<string>()
    const tierCounts = new Map<string, number>()
    const visibleOrder: string[] = new Array(total)
    const visibleIndices = new Int32Array(total)
    let ptr = 0
    for (let w = 0; w < words; w++) {
      let word = mask[w]
      while (word !== 0) {
        const lsb = word & -word
        const bit = 31 - Math.clz32(lsb)
        const itemIdx = (w << 5) + bit
        const it = items[itemIdx]
        matched.add(it.id)
        visibleOrder[ptr] = it.id
        visibleIndices[ptr] = itemIdx
        ptr++
        tierCounts.set(it.tier, (tierCounts.get(it.tier) || 0) + 1)
        word ^= lsb
      }
    }

    const isHide = mode.value !== 'dim'
    idx.lastFilterMs = typeof performance !== 'undefined' ? performance.now() - t0 : 0

    return {
      visible: isHide ? matched : null,
      matched,
      matchedMask: mask,
      tierCounts: isHide ? tierCounts : null,
      tierMatchCounts: tierCounts,
      catCounts,
      tagCounts,
      total,
      visibleOrder,
      visibleIndices,
    }
  })

  return {
    bitsetIndex,
    result,
    isFiltered,
    newCutoff,
    query,
  }
}
