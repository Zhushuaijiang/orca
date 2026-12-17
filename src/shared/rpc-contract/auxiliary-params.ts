import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { AUXILIARY_TASK_IDS } from '../auxiliary-model-types'
import { ResolvedSourceControlAiGenerationParams } from './source-control/git-params'
import { isTuiAgent } from '../agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../agent-launch/catalog/tui-agent'

export const AuxiliaryGenerate = lazyZodSchema(() =>
  z.object({
    worktree: z.string().min(1),
    task: z.enum(AUXILIARY_TASK_IDS),
    prompt: z.string().min(1).max(1_000_000),
    images: z.array(z.string().min(1).max(4096)).max(8).optional(),
    primaryAgent: z.custom<TuiAgent>(isTuiAgent).optional(),
    resolvedParams: ResolvedSourceControlAiGenerationParams.optional()
  })
)

export const AuxiliaryCancel = lazyZodSchema(() =>
  AuxiliaryGenerate.pick({ worktree: true, task: true })
)

export const AuxiliaryResolveLaunch = lazyZodSchema(() =>
  AuxiliaryGenerate.pick({
    worktree: true,
    task: true,
    primaryAgent: true
  }).extend({ agentOverride: z.custom<TuiAgent>(isTuiAgent).optional() })
)

export const AuxiliaryRoute = lazyZodSchema(() =>
  AuxiliaryGenerate.pick({
    worktree: true,
    prompt: true,
    primaryAgent: true,
    images: true
  }).extend({ depth: z.number().int().min(0).max(16).optional() })
)

export const AuxiliaryHistory = lazyZodSchema(() => AuxiliaryGenerate.pick({ worktree: true }))
export const AuxiliaryAuto = AuxiliaryRoute
