import { describe, expect, it } from 'vitest'
import { createV3EntryViewFactory } from './entryView'
import type { V3Dataset, V3Item } from './keys'
import type { EntityRecord } from '../iceberg/appendix'

function makeItem(id: string, title: string): V3Item {
  return {
    id,
    title,
    category: '分类' + id,
    tags: [],
    desc: '',
    link: '',
    modifiedAt: 0,
    related: [],
    categoryColor: '#fff',
    emojis: [],
    tier: '层级',
    tierIndex: 0,
  }
}

function makeDataset(items: V3Item[], entities: Record<string, EntityRecord> = {}): V3Dataset {
  const byId = new Map(items.map((it) => [it.id, it]))
  return {
    tierOrder: ['层级'],
    tiers: { 层级: items },
    items,
    byId,
    categoryColors: Object.fromEntries(items.map((it) => [it.category, '#fff'])),
    tagMap: {},
    defaultColor: '#fff',
    introText: '',
    generatedAt: 0,
    idAliases: {},
    facetCats: {},
    facetTags: {},
    related: new Map(),
    references: new Map(),
    reading: new Map(),
    contributors: new Map(),
    extra: new Map(),
    categoryRecords: new Map(),
    entities: new Map(Object.entries(entities)),
  }
}

describe('v3/entryView · 关联词条实体打分', () => {
  it('共享稀有实体（核心名词/地名）的词条被推荐', () => {
    const items = [
      makeItem('a', '王嘉葶失踪案'),
      makeItem('b', '银仙传闻'),
      makeItem('c', '无关词条'),
    ]
    const entities: Record<string, EntityRecord> = {
      a: { nouns: ['王嘉葶', '银仙'], places: [], times: [], platforms: [] },
      b: { nouns: ['银仙', '碟仙'], places: [], times: [], platforms: [] },
      c: { nouns: ['天气'], places: [], times: [], platforms: [] },
    }
    const ds = makeDataset(items, entities)
    const factory = createV3EntryViewFactory(ds, () => items.map((it) => it.id))
    const view = factory('a')!
    // b 与 a 共享「银仙」实体，应被推荐；c 不共享，不该进推荐
    const recommendedIds = (view.recommended ?? []).map((r) => r.id)
    expect(recommendedIds).toContain('b')
    expect(recommendedIds).not.toContain('c')
  })

  it('高频通用实体（df 超阈值）不产生关联', () => {
    const items = [makeItem('a', '甲'), makeItem('b', '乙')]
    // 造 61 个共享「互联网」的词条，df=61 > 60 阈值 → 该实体被过滤
    const many = Array.from({ length: 61 }, (_, i) => makeItem('x' + i, '词' + i))
    const all = [...items, ...many]
    const entities: Record<string, EntityRecord> = {}
    for (const it of all) {
      entities[it.id] = { nouns: ['互联网'], places: [], times: [], platforms: [] }
    }
    // a 与 b 只有高频词共享，不应因此互推
    const ds = makeDataset(all, entities)
    const factory = createV3EntryViewFactory(ds, () => all.map((it) => it.id))
    const view = factory('a')!
    expect((view.recommended ?? []).map((r) => r.id)).not.toContain('b')
  })

  it('没有 entities 数据时向后兼容，不报错', () => {
    const items = [makeItem('a', '甲'), makeItem('b', '乙')]
    const ds = makeDataset(items)
    const factory = createV3EntryViewFactory(ds, () => items.map((it) => it.id))
    expect(() => factory('a')).not.toThrow()
  })
})
