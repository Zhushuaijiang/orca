import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  _resetSecretStoreForTests,
  setSecretStore,
  type SecretStore
} from '../../shared/secure-storage/secret-store'
import {
  DingTalkCredentialStore,
  DingTalkEncryptionUnavailableError
} from './dingtalk-credential-store'

function fakeSecretStore(available: boolean): SecretStore {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plainText: string) =>
      Buffer.from(`enc:${Buffer.from(plainText, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (encrypted: Buffer) => {
      const text = encrypted.toString('utf8')
      if (!text.startsWith('enc:')) {
        throw new Error('corrupt')
      }
      return Buffer.from(text.slice(4), 'base64').toString('utf8')
    },
    describeProtectionGap: () => null
  }
}

describe('DingTalkCredentialStore', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-dt-cred-'))
  })

  afterEach(async () => {
    _resetSecretStoreForTests()
    await rm(root, { recursive: true, force: true })
  })

  it('encrypts, reads, and removes credentials using OS keyring when available', async () => {
    setSecretStore(fakeSecretStore(true))
    const store = new DingTalkCredentialStore(root, { requireEncryption: true })

    const protection = await store.save('bot_alpha-1', {
      clientId: '  ding-app-id  ',
      clientSecret: '  super-secret-value  '
    })
    expect(protection).toBe('os_keyring')
    expect(store.storageProtection(true)).toBe('os_keyring')
    expect(store.storageProtection(false)).toBe('none')

    const rawFile = await readFile(join(root, 'dingtalk-credentials', 'bot_alpha-1.bin'), 'utf8')
    expect(rawFile).not.toContain('super-secret-value')
    expect(rawFile.includes('\n')).toBe(false)

    const loaded = await store.read('bot_alpha-1')
    expect(loaded).toEqual({
      clientId: 'ding-app-id',
      clientSecret: 'super-secret-value'
    })

    await store.remove('bot_alpha-1')
    expect(await store.read('bot_alpha-1')).toBeNull()
  })

  it('refuses to save on desktop when OS encryption is unavailable', async () => {
    setSecretStore(fakeSecretStore(false))
    const store = new DingTalkCredentialStore(root, { requireEncryption: true })

    await expect(
      store.save('bot-1', { clientId: 'cid', clientSecret: 'csec' })
    ).rejects.toBeInstanceOf(DingTalkEncryptionUnavailableError)
    expect(await store.read('bot-1')).toBeNull()
  })

  it('allows owner-only ACL fallback in headless orcad mode when encryption is unavailable', async () => {
    setSecretStore(fakeSecretStore(false))
    const store = new DingTalkCredentialStore(root, { requireEncryption: false })

    const protection = await store.save('bot-headless', {
      clientId: 'cid-headless',
      clientSecret: 'csec-headless'
    })
    expect(protection).toBe('file_acl_only')
    expect(store.storageProtection(true)).toBe('file_acl_only')

    const filePath = join(root, 'dingtalk-credentials', 'bot-headless.bin')
    const rawText = await readFile(filePath, 'utf8')
    expect(rawText.includes('\n')).toBe(false)
    if (process.platform !== 'win32') {
      const info = await stat(filePath)
      expect(info.mode & 0o777).toBe(0o600)
    }

    expect(await store.read('bot-headless')).toEqual({
      clientId: 'cid-headless',
      clientSecret: 'csec-headless'
    })
  })

  it.each(['../escape', 'nested/id', 'bad\\id', '', 'has space', 'dot.id'])(
    'rejects unsafe botId %j to prevent path traversal',
    async (badBotId) => {
      setSecretStore(fakeSecretStore(true))
      const store = new DingTalkCredentialStore(root, { requireEncryption: true })

      await expect(store.save(badBotId, { clientId: 'cid', clientSecret: 'csec' })).rejects.toThrow(
        'invalid_bot_id'
      )
      await expect(store.read(badBotId)).rejects.toThrow('invalid_bot_id')
    }
  )

  it('P2-4: returns null instead of throwing when stored credential payload is corrupt non-JSON', async () => {
    const storeImpl = fakeSecretStore(true)
    setSecretStore(storeImpl)
    const store = new DingTalkCredentialStore(root, { requireEncryption: true })
    await store.save('bot-corrupt', { clientId: 'cid', clientSecret: 'csec' })

    // Overwrite with an encrypted non-JSON payload (valid decryption, invalid JSON)
    const { writeEncryptedCredential } = await import('../credentials/integration-credential-file')
    await writeEncryptedCredential(
      'DingTalk',
      join(root, 'dingtalk-credentials', 'bot-corrupt.bin'),
      '{not-valid-json'
    )

    expect(await store.read('bot-corrupt')).toBeNull()
  })
})
