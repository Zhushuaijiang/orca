import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import * as z from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import {
  restrictCredentialFileToOwner,
  writeCredentialFileAtomic
} from '../credentials/integration-credential-file'
import type { DingTalkKnownGroup } from '../../shared/dingtalk/dingtalk-connector-types'

const ROUTES_FILENAME = 'dingtalk-reply-routes.json'
const MAX_SLOTS_PER_CONVERSATION = 32
const MAX_TURN_MAPPINGS = 500
const MAX_PERSISTED_ROUTES = 500
const WEBHOOK_SAFETY_MARGIN_MS = 60_000

/** In-memory only: NEVER persisted to disk because sessionWebhook carries a bearer session token. */
export type DingTalkDeliveryReplySlot = {
  deliveryId: string
  senderStaffId: string
  senderNick?: string
  sessionWebhook?: string
  sessionWebhookExpiredTime?: number
  receivedAt: number
}

/** Non-sensitive routing metadata persisted on disk for OpenAPI fallback across restarts. */
const PersistedRouteSchema = lazyZodSchema(() =>
  z.object({
    externalId: z.string().min(1),
    botId: z.string().min(1),
    clientId: z.string().min(1),
    robotCode: z.string().min(1),
    conversationType: z.enum(['1', '2']),
    openConversationId: z.string().min(1),
    conversationTitle: z.string().optional(),
    lastSenderStaffId: z.string().min(1),
    lastSenderNick: z.string().optional(),
    updatedAt: z.number().int().positive()
  })
)

export type DingTalkPersistedRoute = z.infer<typeof PersistedRouteSchema>

const PersistedRoutesFileSchema = lazyZodSchema(() =>
  z.object({
    v: z.literal(1),
    routes: z.array(PersistedRouteSchema)
  })
)

function turnKey(externalId: string, turnId: number): string {
  return `${externalId}\0${turnId}`
}

export class DingTalkReplyContextStore {
  private readonly filePath: string
  /** Pure memory: (externalId -> Map<deliveryId, slot>), never written to disk. */
  private readonly slots = new Map<string, Map<string, DingTalkDeliveryReplySlot>>()
  /** Pure memory: (externalId + '\0' + turnId -> deliveryId). */
  private readonly turnDelivery = new Map<string, string>()
  /** Non-sensitive routing table mirrored to disk with 0o600 / Windows private ACL. */
  private readonly routes = new Map<string, DingTalkPersistedRoute>()
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private loaded = false

  constructor(
    userDataPath: string,
    private readonly now: () => number = Date.now
  ) {
    this.filePath = join(userDataPath, ROUTES_FILENAME)
  }

  async load(): Promise<void> {
    if (this.loaded) {
      return
    }
    this.loaded = true
    try {
      const raw = await readFile(this.filePath, 'utf-8')
      const parsed = PersistedRoutesFileSchema.safeParse(JSON.parse(raw))
      if (!parsed.success) {
        return
      }
      for (const route of parsed.data.routes) {
        this.routes.set(route.externalId, route)
      }
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        console.warn('[dingtalk] could not read persisted route metadata', error)
      }
    }
  }

  /** Records an inbound delivery's in-memory reply slot and updates non-sensitive disk route metadata. */
  recordInbound(route: DingTalkPersistedRoute, slot: DingTalkDeliveryReplySlot): void {
    this.routes.set(route.externalId, route)
    while (this.routes.size > MAX_PERSISTED_ROUTES) {
      const oldest = this.routes.keys().next().value
      if (oldest === undefined) {
        break
      }
      this.routes.delete(oldest)
    }
    const perConv = this.slots.get(route.externalId) ?? new Map<string, DingTalkDeliveryReplySlot>()
    perConv.delete(slot.deliveryId)
    perConv.set(slot.deliveryId, slot)
    while (perConv.size > MAX_SLOTS_PER_CONVERSATION) {
      const oldest = perConv.keys().next().value
      if (oldest === undefined) {
        break
      }
      perConv.delete(oldest)
    }
    this.slots.set(route.externalId, perConv)
    this.scheduleSave()
  }

  /** Rebinds an in-flight slot to a retry deliveryId (e.g. after chat_gone release) without losing webhook context. */
  rebindSlotDeliveryId(externalId: string, oldDeliveryId: string, newDeliveryId: string): void {
    const perConv = this.slots.get(externalId)
    const slot = perConv?.get(oldDeliveryId)
    if (!perConv || !slot) {
      return
    }
    perConv.delete(oldDeliveryId)
    perConv.set(newDeliveryId, { ...slot, deliveryId: newDeliveryId })
  }

  private unpairedSlots(externalId: string): DingTalkDeliveryReplySlot[] {
    const perConv = this.slots.get(externalId)
    if (!perConv || perConv.size === 0) {
      return []
    }
    const paired = new Set<string>()
    for (const [key, id] of this.turnDelivery) {
      if (key.startsWith(`${externalId}\0`)) {
        paired.add(id)
      }
    }
    return [...perConv.values()].filter((slot) => !paired.has(slot.deliveryId))
  }

  /** Binds a started turn to its inbound deliveryId (FIFO fallback when unpaired) so concurrent asks never cross-wire. */
  bindTurn(externalId: string, turnId: number, deliveryId?: string): void {
    const resolved = deliveryId ?? this.unpairedSlots(externalId)[0]?.deliveryId
    if (!resolved) {
      return
    }
    const key = turnKey(externalId, turnId)
    this.turnDelivery.delete(key)
    this.turnDelivery.set(key, resolved)
    while (this.turnDelivery.size > MAX_TURN_MAPPINGS) {
      const oldest = this.turnDelivery.keys().next().value
      if (oldest === undefined) {
        break
      }
      this.turnDelivery.delete(oldest)
    }
  }

  /** Resolves the reply slot for `(externalId, turnId)`; returns null if concurrent unpaired slots are ambiguous. */
  resolveSlot(externalId: string, turnId: number | null): DingTalkDeliveryReplySlot | null {
    const perConv = this.slots.get(externalId)
    if (!perConv || perConv.size === 0) {
      return null
    }
    if (turnId !== null) {
      const mappedId = this.turnDelivery.get(turnKey(externalId, turnId))
      if (mappedId) {
        const hit = perConv.get(mappedId)
        if (hit) {
          return hit
        }
      }
    }
    // Only fall back when exactly one unpaired slot exists; ambiguous concurrent slots fall back to OpenAPI.
    const unpaired = this.unpairedSlots(externalId)
    return unpaired.length === 1 ? unpaired[0]! : null
  }

  /** Returns an active in-memory sessionWebhook only if safely within its expiry margin. */
  usableWebhook(slot: DingTalkDeliveryReplySlot | null): string | null {
    if (!slot?.sessionWebhook || !slot.sessionWebhookExpiredTime) {
      return null
    }
    return this.now() < slot.sessionWebhookExpiredTime - WEBHOOK_SAFETY_MARGIN_MS
      ? slot.sessionWebhook
      : null
  }

  forgetTurn(externalId: string, turnId: number | null): void {
    if (turnId !== null) {
      this.turnDelivery.delete(turnKey(externalId, turnId))
    }
  }

  routeOf(externalId: string): DingTalkPersistedRoute | null {
    return this.routes.get(externalId) ?? null
  }

  knownGroupsForBot(botId: string): DingTalkKnownGroup[] {
    const groups = new Map<string, DingTalkKnownGroup>()
    for (const route of this.routes.values()) {
      if (route.botId !== botId || route.conversationType !== '2') {
        continue
      }
      const prev = groups.get(route.openConversationId)
      if (!prev || route.updatedAt > prev.updatedAt) {
        groups.set(route.openConversationId, {
          openConversationId: route.openConversationId,
          ...(route.conversationTitle ? { title: route.conversationTitle } : {}),
          updatedAt: route.updatedAt
        })
      }
    }
    return [...groups.values()].sort((a, b) => b.updatedAt - a.updatedAt)
  }

  placeLabel(botId: string, openConversationId: string): string | null {
    for (const route of this.routes.values()) {
      if (route.botId !== botId || route.openConversationId !== openConversationId) {
        continue
      }
      if (route.conversationType === '2') {
        return route.conversationTitle ?? '钉钉群聊'
      }
      return route.lastSenderNick ? `${route.lastSenderNick}（私信）` : '钉钉私信'
    }
    return null
  }

  forgetBot(botId: string): void {
    let changed = false
    for (const [externalId, route] of this.routes) {
      if (route.botId === botId) {
        this.routes.delete(externalId)
        this.slots.delete(externalId)
        for (const key of this.turnDelivery.keys()) {
          if (key.startsWith(`${externalId}\0`)) {
            this.turnDelivery.delete(key)
          }
        }
        changed = true
      }
    }
    if (changed) {
      void this.flush()
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer !== null) {
      return
    }
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      void this.flush()
    }, 500)
    this.saveTimer.unref?.()
  }

  async flush(): Promise<void> {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }
    const payload: z.infer<typeof PersistedRoutesFileSchema> = {
      v: 1,
      routes: [...this.routes.values()]
    }
    try {
      await mkdir(dirname(this.filePath), { recursive: true, mode: 0o700 })
      await writeCredentialFileAtomic(
        this.filePath,
        Buffer.from(JSON.stringify(payload), 'utf-8'),
        undefined,
        /* requirePrivateWindowsFile */ true
      )
      await restrictCredentialFileToOwner(this.filePath)
    } catch (error) {
      console.warn('[dingtalk] could not save route metadata', error)
    }
  }
}
