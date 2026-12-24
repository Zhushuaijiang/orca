import { mkdir, readFile, unlink } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import * as z from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import {
  readStoredCredentialToken,
  restrictCredentialFileToOwner,
  writeCredentialFileAtomic,
  writeEncryptedCredential
} from '../credentials/integration-credential-file'
import { getSecretStore } from '../../shared/secure-storage/secret-store'
import type { DingTalkStorageProtection } from '../../shared/dingtalk/dingtalk-connector-types'

const SAFE_BOT_ID = /^[A-Za-z0-9_-]{1,128}$/

const StoredDingTalkCredentialSchema = lazyZodSchema(() =>
  z.object({
    clientId: z.string().min(1).max(128),
    clientSecret: z.string().min(1).max(256)
  })
)

export type DingTalkCredentials = z.infer<typeof StoredDingTalkCredentialSchema>

export class DingTalkEncryptionUnavailableError extends Error {
  readonly code = 'encryption_unavailable'

  constructor() {
    super(
      'OS Keychain encryption is unavailable on this computer. Unlock your keychain before saving DingTalk credentials.'
    )
    this.name = 'DingTalkEncryptionUnavailableError'
  }
}

export class DingTalkCredentialStore {
  private readonly dir: string

  constructor(
    userDataPath: string,
    private readonly options: {
      /** Desktop requires OS Keychain encryption; headless orcad permits owner-only ACL fallback. */
      requireEncryption: boolean
    }
  ) {
    this.dir = resolve(join(userDataPath, 'dingtalk-credentials'))
  }

  private credentialPath(botId: string): string {
    if (!SAFE_BOT_ID.test(botId)) {
      throw new Error('invalid_bot_id')
    }
    const candidate = resolve(this.dir, `${botId}.bin`)
    if (!candidate.startsWith(`${this.dir}${sep}`)) {
      throw new Error('invalid_bot_id')
    }
    return candidate
  }

  storageProtection(configured: boolean): DingTalkStorageProtection {
    if (!configured) {
      return 'none'
    }
    return getSecretStore().isEncryptionAvailable() ? 'os_keyring' : 'file_acl_only'
  }

  async save(botId: string, credentials: DingTalkCredentials): Promise<DingTalkStorageProtection> {
    const parsed = StoredDingTalkCredentialSchema.parse({
      clientId: credentials.clientId.trim(),
      clientSecret: credentials.clientSecret.trim()
    })
    // Single-line compact JSON: no control chars (e.g. `\n`), compatible with readPlaintextLegacyCredential.
    const serialized = JSON.stringify(parsed)
    const filePath = this.credentialPath(botId)
    await mkdir(this.dir, { recursive: true, mode: 0o700 })

    if (getSecretStore().isEncryptionAvailable()) {
      await writeEncryptedCredential('DingTalk', filePath, serialized)
      await restrictCredentialFileToOwner(filePath)
      return 'os_keyring'
    }

    if (this.options.requireEncryption) {
      throw new DingTalkEncryptionUnavailableError()
    }

    await writeCredentialFileAtomic(
      filePath,
      Buffer.from(serialized, 'utf-8'),
      undefined,
      /* requirePrivateWindowsFile */ true
    )
    await restrictCredentialFileToOwner(filePath)
    return 'file_acl_only'
  }

  async read(botId: string): Promise<DingTalkCredentials | null> {
    let raw: Buffer
    try {
      raw = await readFile(this.credentialPath(botId))
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return null
      }
      throw error
    }
    const token = await readStoredCredentialToken('DingTalk', raw)
    if (!token) {
      return null
    }
    let decoded: unknown
    try {
      decoded = JSON.parse(token)
    } catch {
      return null
    }
    const parsed = StoredDingTalkCredentialSchema.safeParse(decoded)
    return parsed.success ? parsed.data : null
  }

  async remove(botId: string): Promise<void> {
    let filePath: string
    try {
      filePath = this.credentialPath(botId)
    } catch {
      return
    }
    try {
      await unlink(filePath)
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        throw error
      }
    }
  }
}
