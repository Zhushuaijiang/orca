import { sanitizeAgentSessionAttachmentName } from '../../shared/agent-session/agent-session-attachments'
import { DINGTALK_MAX_FILE_BYTES } from '../../shared/dingtalk/dingtalk-connector-types'
import { formatNativeChatFileReference } from '../../shared/native-chat/input/composer/agent-image-paste'
import type {
  ConnectorInboundFile,
  DingTalkFileDownload,
  DingTalkFileDownloadFailureReason
} from '../external-conversations/external-conversation-types'
import { getAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import type { DingTalkCredentialStore } from './dingtalk-credential-store'
import { redactDingTalkSecrets } from './dingtalk-markdown-format'
import type { DingTalkOpenApiClient } from './dingtalk-openapi-client'
import { DingTalkFileDownloadError, validateDingTalkDownloadUrl } from './dingtalk-openapi-download'
import { DingTalkApiError } from './dingtalk-openapi-http'

export const MAX_DINGTALK_INBOUND_FILES = 4
export const MAX_DINGTALK_INBOUND_FILE_BYTES = DINGTALK_MAX_FILE_BYTES
export const MAX_DINGTALK_INBOUND_TOTAL_BYTES = 40 * 1024 * 1024
export const DINGTALK_INBOUND_FILES_NOTE =
  'The attached file(s) have been downloaded to the local path(s) referenced with @ above; inspect them directly with your file tools.'

const MAX_DISPLAY_FILENAME_CHARS = 64

export type DingTalkAttachmentStoreWith = (
  name: string,
  write: (partPath: string) => Promise<void>
) => Promise<string>

export type DingTalkInboundFilesDeps = {
  api: Pick<
    DingTalkOpenApiClient,
    'apiBaseUrl' | 'resolveMessageFileDownloadUrl' | 'downloadResolvedFileToPath'
  >
  credentials: Pick<DingTalkCredentialStore, 'read'>
  storeAttachmentWith?: DingTalkAttachmentStoreWith
  maxFiles?: number
  maxFileBytes?: number
  maxTotalBytes?: number
  downloadTimeoutMs?: number
}

/** Cleans an untrusted DingTalk filename for display inside fenced asker.text. */
export function cleanDingTalkFileDisplayName(rawName: string | undefined): string {
  if (typeof rawName !== 'string') {
    return '未命名文件'
  }
  const cleaned = rawName
    .normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_DISPLAY_FILENAME_CHARS)
    .trim()
  return cleaned || '未命名文件'
}

/**
 * Sanitizes an untrusted DingTalk filename for safe storage inside an isolated UUID folder:
 * NFKC -> strip control/BiDi chars (incl. NUL & RLO) -> strip path separators -> canonical Orca sanitizer.
 */
export function sanitizeDingTalkInboundFileName(rawName: string | undefined): string {
  if (typeof rawName !== 'string') {
    return 'attachment'
  }
  const stripped = rawName.normalize('NFKC').replace(/[\p{Cc}\p{Cf}]/gu, '')
  const leaf = stripped.split(/[\\/]/).findLast((segment) => segment.length > 0) ?? ''
  return sanitizeAgentSessionAttachmentName(leaf)
}

const FAILURE_REASON_LABELS: Record<DingTalkFileDownloadFailureReason, string> = {
  missing_metadata: '缺少钉钉下载凭证，请重新发送文件',
  missing_credentials: '机器人凭据未就绪',
  storage_unavailable: '本地附件存储暂不可用',
  auth_failed: '钉钉接口鉴权失败，请检查机器人配置',
  api_error: '钉钉文件下载接口返回异常',
  download_http_error: '钉钉文件下载接口返回异常',
  too_large: '超过 20 MB 大小限制',
  total_too_large: '单条消息附件总大小超过 40 MB 限制',
  too_many_files: '单条消息最多接收 4 个文件',
  timeout: '下载超时，请稍后重试',
  io_error: '本地保存失败，请检查磁盘空间与权限',
  network_error: '网络异常，请稍后重试'
}

export function formatDingTalkInboundFileFailure(
  fileName: string,
  reason: DingTalkFileDownloadFailureReason
): string {
  const safeDisplay = cleanDingTalkFileDisplayName(fileName)
  return `[文件下载失败：${safeDisplay}（${FAILURE_REASON_LABELS[reason]}）]`
}

export function formatDingTalkInboundFileLines(files: readonly ConnectorInboundFile[]): string[] {
  return files.map((file) =>
    file.status === 'stored'
      ? formatNativeChatFileReference(file.path)
      : formatDingTalkInboundFileFailure(file.fileName, file.reason)
  )
}

function classifyApiError(error: unknown): DingTalkFileDownloadFailureReason {
  if (error instanceof DingTalkApiError) {
    if (error.code === 'auth_failed') {
      return 'auth_failed'
    }
    if (error.code === 'timeout') {
      return 'timeout'
    }
    if (error.code === 'network_error') {
      return 'network_error'
    }
    return 'api_error'
  }
  return 'network_error'
}

function redactedDetail(error: unknown, secrets: readonly string[]): string {
  const raw = error instanceof Error ? error.message : String(error)
  return redactDingTalkSecrets(raw, secrets)
}

/** Downloads inbound DingTalk ordinary files asynchronously inside `deliverToChat` after Stream ACK. */
export async function downloadDingTalkInboundFiles(
  deps: DingTalkInboundFilesDeps,
  request: {
    botId: string
    files: readonly DingTalkFileDownload[]
    signal: AbortSignal
  }
): Promise<ConnectorInboundFile[]> {
  if (request.files.length === 0) {
    return []
  }
  const maxFiles = deps.maxFiles ?? MAX_DINGTALK_INBOUND_FILES
  const maxFileBytes = deps.maxFileBytes ?? MAX_DINGTALK_INBOUND_FILE_BYTES
  const maxTotalBytes = deps.maxTotalBytes ?? MAX_DINGTALK_INBOUND_TOTAL_BYTES
  const credentials = await deps.credentials.read(request.botId).catch(() => null)
  const storeWith: DingTalkAttachmentStoreWith | null =
    deps.storeAttachmentWith ??
    (() => {
      const store = getAgentSessionAttachmentStore()
      return store
        ? (name: string, write: (partPath: string) => Promise<void>) => store.storeWith(name, write)
        : null
    })()

  let remainingTotalBytes = maxTotalBytes
  const results: ConnectorInboundFile[] = []

  const recordFailure = (
    displayName: string,
    reason: DingTalkFileDownloadFailureReason,
    detail?: string
  ): void => {
    console.warn('[dingtalk] inbound file download failed', {
      botId: request.botId,
      fileName: displayName,
      reason,
      ...(detail ? { detail } : {})
    })
    results.push({ status: 'failed', fileName: displayName, reason })
  }

  for (const [index, file] of request.files.entries()) {
    const displayName = cleanDingTalkFileDisplayName(file.fileName)
    const safeName = sanitizeDingTalkInboundFileName(file.fileName)

    if (index >= maxFiles) {
      recordFailure(displayName, 'too_many_files')
      continue
    }
    if (!file.downloadCode || !file.robotCode) {
      recordFailure(displayName, 'missing_metadata')
      continue
    }
    if (!credentials) {
      recordFailure(displayName, 'missing_credentials')
      continue
    }
    if (!storeWith) {
      recordFailure(displayName, 'storage_unavailable')
      continue
    }
    if (remainingTotalBytes <= 0) {
      recordFailure(displayName, 'total_too_large')
      continue
    }
    if (request.signal.aborted) {
      recordFailure(displayName, 'timeout', 'signal aborted')
      continue
    }

    // Resolve and validate downloadUrl BEFORE storeWith so auth/API errors never touch disk.
    let resolved: { downloadUrl: string; secrets: readonly string[] } | null
    try {
      resolved = await deps.api.resolveMessageFileDownloadUrl(credentials, {
        downloadCode: file.downloadCode,
        robotCode: file.robotCode,
        signal: request.signal
      })
    } catch (error) {
      recordFailure(
        displayName,
        classifyApiError(error),
        redactedDetail(error, [credentials.clientSecret])
      )
      continue
    }
    if (!resolved) {
      recordFailure(displayName, 'api_error', 'missing downloadUrl')
      continue
    }
    try {
      validateDingTalkDownloadUrl(resolved.downloadUrl, { apiBase: deps.api.apiBaseUrl })
    } catch (error) {
      recordFailure(displayName, 'download_http_error', redactedDetail(error, resolved.secrets))
      continue
    }

    const limit = Math.min(maxFileBytes, remainingTotalBytes)
    let byteLength = 0
    try {
      const storedPath = await storeWith(safeName, async (partPath) => {
        const result = await deps.api.downloadResolvedFileToPath(resolved.downloadUrl, partPath, {
          maxBytes: limit,
          singleFileMaxBytes: maxFileBytes,
          secrets: resolved.secrets,
          timeoutMs: deps.downloadTimeoutMs,
          signal: request.signal
        })
        byteLength = result.byteLength
      })
      remainingTotalBytes = Math.max(0, remainingTotalBytes - byteLength)
      results.push({ status: 'stored', fileName: safeName, path: storedPath, byteLength })
    } catch (error) {
      if (error instanceof DingTalkFileDownloadError) {
        recordFailure(displayName, error.reason, redactedDetail(error, resolved.secrets))
      } else {
        recordFailure(displayName, 'io_error', redactedDetail(error, resolved.secrets))
      }
    }
  }

  return results
}
