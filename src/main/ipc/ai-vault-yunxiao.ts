import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import { searchYunxiaoSessions } from '../ai-vault/yunxiao-requirement-index'

export function registerAiVaultYunxiaoHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle('aiVault:searchYunxiaoSessions', (_event, args?: { yunxiaoId?: string }) =>
    searchYunxiaoSessions(typeof args?.yunxiaoId === 'string' ? args.yunxiaoId.slice(0, 200) : '')
  )
}
