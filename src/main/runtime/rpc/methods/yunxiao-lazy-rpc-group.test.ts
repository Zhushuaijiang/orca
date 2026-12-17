import { describe, expect, it } from 'vitest'
import { eraseRpcMethods } from '../core'
import { DEFAULT_LAZY_RPC_METHOD_GROUPS } from './eager-rpc-method-registry'
import { YUNXIAO_METHODS } from './yunxiao'

describe('yunxiao lazy RPC method registration', () => {
  it('routes and loads every yunxiao.* RPC method through DEFAULT_LAZY_RPC_METHOD_GROUPS', async () => {
    const expectedNames = eraseRpcMethods(YUNXIAO_METHODS).map((method) => method.name)
    const group = DEFAULT_LAZY_RPC_METHOD_GROUPS.find((entry) =>
      entry.matches('yunxiao.listTodoPool')
    )
    expect(group).toBeDefined()
    for (const name of expectedNames) {
      expect(group?.matches(name), name).toBe(true)
    }
    const loadedNames = eraseRpcMethods(await group!.load()).map((method) => method.name)
    expect(loadedNames).toEqual(expectedNames)
  })
})
