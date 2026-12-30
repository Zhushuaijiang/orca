import type { DingTalkHostService } from '../dingtalk/dingtalk-host-service'
import type { StatsCollector } from '../stats/collector'
import { attachAgentStatusStore } from './agent-session/status/attach-agent-status-store'
import { installCommandSurfaces } from './construction/install-command-surfaces'
import type { RuntimeConstructionDependencies } from './construction/runtime-construction-dependencies'
import type { RuntimeInstalledCommandSurfaces } from './construction/runtime-installed-command-surfaces'
import type { RuntimeKey } from './construction/runtime-key'
import type { RuntimeStore } from './construction/runtime-store-contract'
import { installRuntimeLinearCommandSurface } from './integrations/linear/runtime-linear-command-surface'
import {
  installRuntimeYunxiaoCommandSurface,
  type RuntimeYunxiaoCommandSurface
} from './runtime-yunxiao-command-surface'
import type { AgentStatusStoreView } from './sidebar-inputs/workspace-facts/workspace-activity-facts-producer'
import { runtimeInputs } from './parts/runtime-inputs'
import type { RuntimeParts } from './parts/runtime-part-list'
import { createRuntimeParts } from './parts/runtime-parts'
import { startRuntimeSubscriptions } from './parts/runtime-subscriptions'

/**
 * The front door of the runtime: RPC handlers, IPC and the CLI call it. Each of its `parts` owns one job
 * and its state. The file, git, review, skill, repository and browser commands are offered here
 * by `installCommandSurfaces`, and the Linear/Yunxiao ones by their surface installers.
 */
// oxlint-disable-next-line typescript/no-unsafe-declaration-merging -- SAFETY: the constructor installs every name of the merged interface.
export class OrcaRuntimeService {
  readonly parts: RuntimeParts

  constructor(
    store?: RuntimeStore | null,
    stats?: StatsCollector,
    dependencies?: RuntimeConstructionDependencies
  ) {
    this.parts = createRuntimeParts(this, runtimeInputs(store, stats, dependencies))
    installCommandSurfaces(this, this.parts)
    startRuntimeSubscriptions(this.parts)
  }

  attachAgentStatusStore(store: AgentStatusStoreView): () => void {
    return attachAgentStatusStore(this.parts, store)
  }

  /** Local DingTalk Stream connector service (independent of Orca Cloud). */
  getDingTalk(): DingTalkHostService | null {
    return this.parts.bots.getDingTalk()
  }

  setDingTalk(service: DingTalkHostService | null): void {
    this.parts.bots.setDingTalk(service)
  }
}

// oxlint-disable-next-line typescript/consistent-type-definitions, typescript/no-unsafe-declaration-merging -- SAFETY: see the class.
export interface OrcaRuntimeService
  extends RuntimeInstalledCommandSurfaces, RuntimeKey, RuntimeYunxiaoCommandSurface {}

installRuntimeLinearCommandSurface(OrcaRuntimeService.prototype)
installRuntimeYunxiaoCommandSurface(OrcaRuntimeService.prototype)
