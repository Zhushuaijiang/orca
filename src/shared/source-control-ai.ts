// Compatibility facade: upstream split this module; keep fork imports working.
export type { ResolvedSourceControlAiGenerationParams } from './source-control/ai/source-control-ai-operation-resolution'
export { resolveSourceControlAiForOperation } from './source-control/ai/source-control-ai-operation-resolution'
export type {
  ResolveSourceControlAiInput,
  ResolveSourceControlAiResult
} from './source-control/ai/source-control-ai-operation-resolution'
