import type { HandlerGroup } from '../dispatch/handler-group-manifest'

export const YUNXIAO_HANDLER_GROUP: HandlerGroup = {
  name: 'yunxiao',
  keys: [
    'yunxiao list',
    'yunxiao show',
    'yunxiao todo-pool list',
    'yunxiao todo-pool add',
    'yunxiao todo-pool update',
    'yunxiao todo-pool remove',
    'yunxiao todo-pool run'
  ],
  load: async () => (await import('./yunxiao.js')).YUNXIAO_HANDLERS
}
