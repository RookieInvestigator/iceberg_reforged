import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { computed, ref, shallowRef } from 'vue'
import { createEmptyV3Dataset } from '../../lib/iceberg/compileDataset'
import { V3_CTX_KEY, type V3Context } from '../../lib/v3/keys'
import V3Wall from './V3Wall.vue'

function makeContext(overrides: Partial<V3Context> = {}): V3Context {
  const ds = shallowRef(createEmptyV3Dataset())
  return {
    dataset: ds,
    loading: ref(false),
    loadError: ref(false),
    retryLoad: vi.fn(async () => true),
    buildDate: computed(() => '2026-01-01'),
    filter: computed(() => ({
      visible: null,
      matched: null,
      tierCounts: null,
      total: ds.value.items.length,
      visibleOrder: [],
    })),
    isFiltered: computed(() => false),
    search: {
      hits: computed(() => null),
      resultSet: computed(() => null),
      fuzzy: computed(() => false),
      exactCount: computed(() => 0),
      hitsQuery: computed(() => ''),
    },
    trail: shallowRef([]),
    activeView: ref(null),
    openEntry: () => {},
    openEntryDialog: () => {},
    closeEntry: () => {},
    pickAndShowRandom: () => {},
    jumpTier: () => {},
    toggleFilterPanel: () => {},
    openSettings: () => {},
    openShortcuts: () => {},
    openOnThisDay: () => {},
    toast: () => {},
    ...overrides,
  }
}

describe('V3Wall 加载与错误状态', () => {
  it('加载中时不挂载空层级标题，显示加载状态', () => {
    const ctx = makeContext({ loading: ref(true), loadError: ref(false) })
    const w = mount(V3Wall, {
      global: {
        provide: { [V3_CTX_KEY as symbol]: ctx },
        stubs: { MirrorText: { template: '<span>{{ text }}</span>', props: ['text'] } },
      },
    })

    expect(w.find('.v3-wall-state').exists()).toBe(true)
    expect(w.findAll('.v3-tier')).toHaveLength(0)
  })

  it('加载失败时提供重试按钮', async () => {
    const retryLoad = vi.fn(async () => true)
    const ctx = makeContext({ loading: ref(false), loadError: ref(true), retryLoad })
    const w = mount(V3Wall, {
      global: {
        provide: { [V3_CTX_KEY as symbol]: ctx },
        stubs: { MirrorText: { template: '<span>{{ text }}</span>', props: ['text'] } },
      },
    })

    const err = w.find('.v3-wall-state--error')
    expect(err.exists()).toBe(true)
    await err.find('button').trigger('click')
    expect(retryLoad).toHaveBeenCalledTimes(1)
  })
})
