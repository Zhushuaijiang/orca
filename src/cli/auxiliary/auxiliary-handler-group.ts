import type { HandlerGroup } from '../dispatch/handler-group-manifest'

export const AUXILIARY_HANDLER_GROUP: HandlerGroup = {
  name: 'auxiliary',
  keys: [
    'auxiliary run',
    'auxiliary route',
    'auxiliary auto',
    'auxiliary history',
    'auxiliary discuss'
  ],
  load: async () => (await import('./auxiliary.js')).AUXILIARY_HANDLERS
}
