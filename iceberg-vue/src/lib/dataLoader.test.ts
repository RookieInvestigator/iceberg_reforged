import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getShardLoadTick,
  isTierShardLoaded,
  isTierShardLoading,
  loadTierShard,
  resetDataLoaderCacheForTests,
} from './dataLoader'

describe('dataLoader 分片状态与失败重试', () => {
  beforeEach(() => {
    resetDataLoaderCacheForTests()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    resetDataLoaderCacheForTests()
  })

  it('实时追踪分片加载状态并在失败后释放缓存以支持重试', async () => {
    let resolveFirst!: (val: Response) => void
    const firstPending = new Promise<Response>((res) => {
      resolveFirst = res
    })

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(firstPending)
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ tierIndex: 0, items: {} }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
    vi.stubGlobal('fetch', fetchMock)

    const tickBefore = getShardLoadTick()
    const failedReq = loadTierShard(0)
    expect(isTierShardLoading(0)).toBe(true)
    expect(isTierShardLoaded(0)).toBe(false)
    expect(getShardLoadTick()).toBeGreaterThan(tickBefore)

    resolveFirst(new Response('Server Error', { status: 500, statusText: 'Internal Server Error' }))
    await expect(failedReq).rejects.toThrow()
    expect(isTierShardLoading(0)).toBe(false)
    expect(isTierShardLoaded(0)).toBe(false)

    const retryReq = await loadTierShard(0)
    expect(retryReq.tierIndex).toBe(0)
    expect(isTierShardLoading(0)).toBe(false)
    expect(isTierShardLoaded(0)).toBe(true)
  })
})
