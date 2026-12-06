/**
 * 自研轻量状态原子（替代 nanostores）：shallowRef + 同步监听器集合。
 *
 * listen / subscribe 的契约差异（两者都返回「取消函数」，调用后不再触发）：
 * - listen(fn)：**只登记，不立即回调**；之后每次 set() 真正改变值时同步收到 (next, prev)。
 * - subscribe(fn)：**先立即回调一次当前值**（此时 prev 为 undefined），随后等同 listen。
 * - set() 用 Object.is 判等：写入相同值直接返回，既不更新也不通知任何监听器。
 */
import {
  computed as vueComputed,
  shallowRef,
  watch,
  type ComputedRef,
  type Ref,
  type ShallowRef,
  type WatchSource,
} from 'vue'

export interface ReadableAtom<T> extends Readonly<Ref<T>> {
  get(): T
  listen(fn: (val: T, prev: T) => void): () => void
  subscribe(fn: (val: T, prev?: T) => void): () => void
}

export interface WritableAtom<T> extends ShallowRef<T> {
  get(): T
  set(next: T): void
  listen(fn: (val: T, prev: T) => void): () => void
  subscribe(fn: (val: T, prev?: T) => void): () => void
}

type UnpackedDeps<D> = {
  [K in keyof D]: D[K] extends WatchSource<infer V> ? V : never
}

export function atom<T>(initial: T): WritableAtom<T> {
  const state = shallowRef<T>(initial) as ShallowRef<T>
  const listeners = new Set<(val: T, prev: T) => void>()

  const get = () => state.value
  const set = (next: T) => {
    const prev = state.value
    if (Object.is(prev, next)) return
    state.value = next
    for (const fn of listeners) {
      fn(next, prev)
    }
  }
  const listen = (fn: (val: T, prev: T) => void) => {
    listeners.add(fn)
    return () => {
      listeners.delete(fn)
    }
  }
  const subscribe = (fn: (val: T, prev?: T) => void) => {
    fn(state.value)
    return listen((val, prev) => fn(val, prev))
  }

  return Object.defineProperties(state as unknown as WritableAtom<T>, {
    get: { value: get, enumerable: false },
    set: { value: set, enumerable: false },
    listen: { value: listen, enumerable: false },
    subscribe: { value: subscribe, enumerable: false },
  })
}

export function computed<S, R>(
  source: WatchSource<S>,
  fn: (val: S) => R,
): ComputedRef<R> & ReadableAtom<R>
export function computed<const D extends readonly WatchSource<any>[], R>(
  sources: D,
  fn: (...args: UnpackedDeps<D>) => R,
): ComputedRef<R> & ReadableAtom<R>
export function computed(
  sources: WatchSource<any> | readonly WatchSource<any>[],
  fn: (...args: any[]) => any,
) {
  const readOne = (src: WatchSource<any>) => (typeof src === 'function' ? src() : src.value)
  const refVal = vueComputed(() => {
    if (Array.isArray(sources)) {
      return fn(...sources.map(readOne))
    }
    return fn(readOne(sources as WatchSource<any>))
  })

  const get = () => refVal.value
  const listen = (cb: (val: any, prev: any) => void) =>
    watch(refVal, (val, prev) => cb(val, prev), { flush: 'sync' })
  const subscribe = (cb: (val: any, prev?: any) => void) => {
    cb(refVal.value)
    return listen(cb)
  }

  return Object.defineProperties(refVal as ComputedRef<any> & ReadableAtom<any>, {
    get: { value: get, enumerable: false },
    listen: { value: listen, enumerable: false },
    subscribe: { value: subscribe, enumerable: false },
  })
}
