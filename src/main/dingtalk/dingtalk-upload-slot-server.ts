import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { DINGTALK_MAX_FILE_BYTES } from '../../shared/dingtalk/dingtalk-connector-types'
import type { DingTalkCredentials } from './dingtalk-credential-store'
import { dingtalkMediaTypeForFile, type DingTalkOpenApiClient } from './dingtalk-openapi-client'

const SLOT_TTL_MS = 60_000
const STAGED_TTL_MS = 5 * 60 * 1000
const MAX_PENDING_SLOTS = 64
const MAX_STAGED_FILES = 128

type PendingSlot = {
  sessionId: string
  botId: string
  postId: string
  name: string
  expectedSize: number
  credentials: DingTalkCredentials
  expiresAt: number
}

export type StagedDingTalkFile = {
  postId: string
  sessionId: string
  botId: string
  name: string
  mediaType: 'image' | 'file'
  mediaId: string
  createdAt: number
}

/**
 * Localhost-only one-time random-token HTTP upload slot server for `orca bot reply --file`.
 * The CLI opens and streams the file itself so the main process never reads arbitrary RPC paths.
 */
export class DingTalkUploadSlotServer {
  private server: Server | null = null
  private listening: Promise<number> | null = null
  private port: number | null = null
  private readonly pending = new Map<string, PendingSlot>()
  private readonly staged = new Map<string, StagedDingTalkFile>()

  constructor(
    private readonly api: DingTalkOpenApiClient,
    private readonly now: () => number = Date.now
  ) {}

  async createSlot(input: {
    sessionId: string
    botId: string
    postId: string
    name: string
    expectedSize: number
    credentials: DingTalkCredentials
  }): Promise<{ url: string }> {
    if (
      !Number.isInteger(input.expectedSize) ||
      input.expectedSize <= 0 ||
      input.expectedSize > DINGTALK_MAX_FILE_BYTES
    ) {
      throw new Error(
        `DingTalk files must be between 1 byte and ${Math.floor(DINGTALK_MAX_FILE_BYTES / (1024 * 1024))} MB.`
      )
    }
    this.pruneExpired()
    if (this.pending.size >= MAX_PENDING_SLOTS) {
      throw new Error('Too many pending DingTalk file uploads. Try again in a moment.')
    }
    const port = await this.ensureStarted()
    const token = randomBytes(32).toString('hex')
    this.pending.set(token, {
      sessionId: input.sessionId,
      botId: input.botId,
      postId: input.postId,
      name: input.name,
      expectedSize: input.expectedSize,
      credentials: input.credentials,
      expiresAt: this.now() + SLOT_TTL_MS
    })
    return { url: `http://127.0.0.1:${port}/upload/${token}` }
  }

  /** Consumes staged files after strictly verifying `{ sessionId, botId }` ownership on every postId. */
  consumeStagedFiles(input: {
    sessionId: string
    botId: string
    postIds: readonly string[]
  }): StagedDingTalkFile[] {
    this.pruneExpired()
    const resolved: StagedDingTalkFile[] = []
    for (const postId of input.postIds) {
      const entry = this.staged.get(postId)
      if (!entry || entry.sessionId !== input.sessionId || entry.botId !== input.botId) {
        throw new Error('Staged DingTalk file was not found or belongs to another session.')
      }
      resolved.push(entry)
    }
    for (const entry of resolved) {
      this.staged.delete(entry.postId)
    }
    return resolved
  }

  stop(): void {
    this.pending.clear()
    this.staged.clear()
    const srv = this.server
    this.server = null
    this.listening = null
    this.port = null
    if (srv) {
      try {
        srv.close()
      } catch {
        // Ignore already-closed server.
      }
    }
  }

  private async ensureStarted(): Promise<number> {
    if (this.port !== null) {
      return this.port
    }
    if (this.listening) {
      return this.listening
    }
    this.listening = new Promise<number>((resolve, reject) => {
      const srv = createServer((req, res) => {
        void this.handleRequest(req, res)
      })
      srv.once('error', (error) => {
        this.listening = null
        reject(error)
      })
      srv.listen(0, '127.0.0.1', () => {
        const address = srv.address()
        if (!address || typeof address === 'string') {
          srv.close()
          this.listening = null
          reject(new Error('Could not bind local DingTalk upload server'))
          return
        }
        this.server = srv
        this.port = address.port
        srv.unref?.()
        resolve(address.port)
      })
    })
    return this.listening
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'POST' || !req.url?.startsWith('/upload/')) {
      res.writeHead(404).end()
      return
    }
    const token = req.url.slice('/upload/'.length)
    if (!/^[a-f0-9]{64}$/.test(token)) {
      res.writeHead(404).end()
      return
    }
    const slot = this.pending.get(token)
    // One-time token: delete immediately on first use so replays are rejected.
    this.pending.delete(token)
    if (!slot || this.now() > slot.expiresAt) {
      res.writeHead(404).end()
      return
    }

    const chunks: Buffer[] = []
    let total = 0
    try {
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        total += buf.length
        if (total > slot.expectedSize || total > DINGTALK_MAX_FILE_BYTES) {
          res.writeHead(413).end()
          req.destroy()
          return
        }
        chunks.push(buf)
      }
    } catch {
      if (!res.headersSent) {
        res.writeHead(400).end()
      }
      return
    }

    if (total !== slot.expectedSize) {
      res.writeHead(400).end()
      return
    }

    const bytes = Buffer.concat(chunks)
    const mediaType = dingtalkMediaTypeForFile(slot.name)
    try {
      const mediaId = await this.api.uploadMedia(slot.credentials, {
        name: slot.name,
        bytes,
        type: mediaType
      })
      this.pruneExpired()
      while (this.staged.size >= MAX_STAGED_FILES) {
        const oldest = this.staged.keys().next().value
        if (oldest === undefined) {
          break
        }
        this.staged.delete(oldest)
      }
      this.staged.set(slot.postId, {
        postId: slot.postId,
        sessionId: slot.sessionId,
        botId: slot.botId,
        name: slot.name,
        mediaType,
        mediaId,
        createdAt: this.now()
      })
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true }))
    } catch {
      res.writeHead(502).end()
    }
  }

  private pruneExpired(): void {
    const now = this.now()
    for (const [token, slot] of this.pending) {
      if (now > slot.expiresAt) {
        this.pending.delete(token)
      }
    }
    for (const [postId, staged] of this.staged) {
      if (now - staged.createdAt > STAGED_TTL_MS) {
        this.staged.delete(postId)
      }
    }
  }
}
