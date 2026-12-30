import type {
  YunxiaoTodoPoolItem,
  YunxiaoTodoPoolUpdateArgs,
  YunxiaoWorkItem
} from '../../shared/yunxiao-types'
import type { RuntimeStore } from './construction/runtime-store-contract'

export type RuntimeYunxiaoCommandSurface = {
  listYunxiaoTodoPool(): YunxiaoTodoPoolItem[]
  addYunxiaoTodoPoolItems(items: readonly YunxiaoWorkItem[]): YunxiaoTodoPoolItem[]
  updateYunxiaoTodoPoolItem(
    id: string,
    updates: YunxiaoTodoPoolUpdateArgs['updates']
  ): YunxiaoTodoPoolItem | null
  removeYunxiaoTodoPoolItem(id: string): boolean
}

type YunxiaoTodoPoolStore = Pick<
  RuntimeStore,
  | 'getYunxiaoTodoPool'
  | 'addYunxiaoTodoPoolItems'
  | 'updateYunxiaoTodoPoolItem'
  | 'removeYunxiaoTodoPoolItem'
>

type YunxiaoTodoPoolStoreHost = {
  store?: YunxiaoTodoPoolStore | null
  parts?: { host: { store: YunxiaoTodoPoolStore | null } }
}

function getYunxiaoTodoPoolStore(host: YunxiaoTodoPoolStoreHost): YunxiaoTodoPoolStore | null {
  return host.parts?.host.store ?? host.store ?? null
}

function defineStoreDelegator<K extends keyof RuntimeYunxiaoCommandSurface>(
  target: RuntimeYunxiaoCommandSurface,
  name: K,
  delegator: (
    this: YunxiaoTodoPoolStoreHost,
    ...args: Parameters<RuntimeYunxiaoCommandSurface[K]>
  ) => ReturnType<RuntimeYunxiaoCommandSurface[K]>
): void {
  Object.defineProperty(target, name, {
    configurable: true,
    enumerable: false,
    writable: true,
    value: delegator
  })
}

export function installRuntimeYunxiaoCommandSurface(target: RuntimeYunxiaoCommandSurface): void {
  defineStoreDelegator(target, 'listYunxiaoTodoPool', function listYunxiaoTodoPool() {
    const store = getYunxiaoTodoPoolStore(this)
    if (!store?.getYunxiaoTodoPool) {
      throw new Error('runtime_unavailable')
    }
    return store.getYunxiaoTodoPool()
  })
  defineStoreDelegator(
    target,
    'addYunxiaoTodoPoolItems',
    function addYunxiaoTodoPoolItems(items: readonly YunxiaoWorkItem[]) {
      const store = getYunxiaoTodoPoolStore(this)
      if (!store?.addYunxiaoTodoPoolItems) {
        throw new Error('runtime_unavailable')
      }
      return store.addYunxiaoTodoPoolItems(items)
    }
  )
  defineStoreDelegator(
    target,
    'updateYunxiaoTodoPoolItem',
    function updateYunxiaoTodoPoolItem(id: string, updates: YunxiaoTodoPoolUpdateArgs['updates']) {
      const store = getYunxiaoTodoPoolStore(this)
      if (!store?.updateYunxiaoTodoPoolItem) {
        throw new Error('runtime_unavailable')
      }
      return store.updateYunxiaoTodoPoolItem(id, updates)
    }
  )
  defineStoreDelegator(
    target,
    'removeYunxiaoTodoPoolItem',
    function removeYunxiaoTodoPoolItem(id: string) {
      const store = getYunxiaoTodoPoolStore(this)
      if (!store?.removeYunxiaoTodoPoolItem) {
        throw new Error('runtime_unavailable')
      }
      return store.removeYunxiaoTodoPoolItem(id)
    }
  )
}
