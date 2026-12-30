import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import type { YunxiaoTodoPoolUpdateArgs, YunxiaoWorkItem } from '../../../../shared/yunxiao-types'
import { archiveYunxiaoRequirement, createYunxiaoRequirement } from '../../../yunxiao/client'
import {
  getYunxiaoWorkItemDetail,
  updateYunxiaoWorkItemDescription
} from '../../../yunxiao/work-item-detail'
import { listYunxiaoRequirementFieldOptions } from '../../../yunxiao/requirement-field-options'
import { listYunxiaoWorkItems } from '../../../yunxiao/work-item-list'
import { normalizeYunxiaoRequirementContract } from '../../../persistence/scheduling-automations/yunxiao-requirement-contract-normalization'
import { defineMethod } from '../core'
import {
  OptionalBoolean,
  OptionalFiniteNumber,
  OptionalString,
  requiredString
} from '../../../../shared/rpc-contract/rpc-param-primitives'

const YunxiaoWorkItemCategory = lazyZodSchema(() =>
  z.enum(['Req', 'Task', 'Bug', 'all']).optional()
)
const YunxiaoRelationId = lazyZodSchema(() => z.union([z.string(), z.null()]).optional())
const PositiveInteger = lazyZodSchema(() => z.number().int().positive().optional())

const YunxiaoListWorkItems = lazyZodSchema(() =>
  z
    .object({
      filters: z
        .object({
          category: YunxiaoWorkItemCategory,
          statusIds: z.array(z.string()).optional(),
          sprintId: YunxiaoRelationId,
          assigneeId: YunxiaoRelationId,
          participantId: YunxiaoRelationId,
          query: YunxiaoRelationId,
          page: PositiveInteger,
          perPage: PositiveInteger
        })
        .optional()
    })
    .optional()
    .default({})
)

const YunxiaoPriority = lazyZodSchema(() => z.enum(['low', 'medium', 'high', 'urgent']).optional())
const YunxiaoCreateRequirement = lazyZodSchema(() =>
  z.object({
    title: requiredString('Title is required.'),
    description: OptionalString,
    priority: YunxiaoPriority,
    businessPriority: OptionalString,
    system: OptionalString,
    customer: OptionalString,
    labels: z.array(z.string()).optional(),
    assignee: YunxiaoRelationId,
    archiveAfterCreate: OptionalBoolean
  })
)

const YunxiaoArchiveRequirement = lazyZodSchema(() =>
  z.object({
    workItemIdOrUrl: requiredString('Yunxiao work item id or URL is required.'),
    dispatch: OptionalBoolean,
    reviewMode: z.enum(['deep', 'quick']).optional()
  })
)

const YunxiaoWorkItemDetail = lazyZodSchema(() =>
  z.object({
    workItemIdOrUrl: requiredString('Yunxiao work item id or URL is required.')
  })
)

const YunxiaoUpdateWorkItemDescription = lazyZodSchema(() =>
  z.object({
    workItemIdOrUrl: requiredString('Yunxiao work item id or URL is required.'),
    description: requiredString('Description is required.')
  })
)

const YunxiaoTodoPoolStatus = lazyZodSchema(() =>
  z.enum([
    'queued',
    'needs-clarification',
    'ready-to-build',
    'archived',
    'running',
    'dispatched',
    'workspace-created',
    'failed',
    'done',
    'dismissed'
  ])
)

const YunxiaoTodoPoolAdd = lazyZodSchema(() =>
  z.object({
    items: z.array(z.custom<YunxiaoWorkItem>((value) => Boolean(value))).default([])
  })
)

const YunxiaoTodoPoolUpdate = lazyZodSchema(() =>
  z.object({
    id: requiredString('Missing Yunxiao todo pool item id'),
    updates: z
      .object({
        poolStatus: YunxiaoTodoPoolStatus.optional(),
        poolOrder: OptionalFiniteNumber,
        notes: OptionalString,
        lastError: z.union([z.string(), z.null()]).optional(),
        requirementContract: z.unknown().optional()
      })
      .default({})
  })
)

export const YUNXIAO_METHODS = [
  defineMethod({
    name: 'yunxiao.listWorkItems',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: YunxiaoListWorkItems,
    handler: (params) => listYunxiaoWorkItems(params)
  }),
  defineMethod({
    name: 'yunxiao.createRequirement',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: YunxiaoCreateRequirement,
    handler: (params) => createYunxiaoRequirement(params)
  }),
  defineMethod({
    name: 'yunxiao.listRequirementFieldOptions',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: () => listYunxiaoRequirementFieldOptions()
  }),
  defineMethod({
    name: 'yunxiao.archiveRequirement',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: YunxiaoArchiveRequirement,
    handler: (params) => archiveYunxiaoRequirement(params)
  }),
  defineMethod({
    name: 'yunxiao.getWorkItemDetail',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: YunxiaoWorkItemDetail,
    handler: (params) => getYunxiaoWorkItemDetail(params)
  }),
  defineMethod({
    name: 'yunxiao.updateWorkItemDescription',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: YunxiaoUpdateWorkItemDescription,
    handler: (params) => updateYunxiaoWorkItemDescription(params)
  }),
  defineMethod({
    name: 'yunxiao.listTodoPool',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: (_params, { runtime }) => runtime.listYunxiaoTodoPool()
  }),
  defineMethod({
    name: 'yunxiao.addTodoPoolItems',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: YunxiaoTodoPoolAdd,
    handler: (params, { runtime }) => runtime.addYunxiaoTodoPoolItems(params.items)
  }),
  defineMethod({
    name: 'yunxiao.updateTodoPoolItem',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: YunxiaoTodoPoolUpdate,
    handler: (params, { runtime }) => {
      const { requirementContract, ...rest } = params.updates
      const updates: YunxiaoTodoPoolUpdateArgs['updates'] = {
        ...rest,
        ...(requirementContract !== undefined
          ? { requirementContract: normalizeYunxiaoRequirementContract(requirementContract) }
          : {})
      }
      return runtime.updateYunxiaoTodoPoolItem(params.id, updates)
    }
  }),
  defineMethod({
    name: 'yunxiao.removeTodoPoolItem',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: requiredString('Missing Yunxiao todo pool item id'),
    handler: (params, { runtime }) => runtime.removeYunxiaoTodoPoolItem(params)
  })
]
