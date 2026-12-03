import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { DINGTALK_ACCESS_MODES } from '../dingtalk/dingtalk-connector-types'
import { OptionalBoolean, OptionalString, requiredString } from './rpc-param-primitives'

const clientIdSchema = () => z.string().trim().min(1, 'Missing Client ID').max(128)
const clientSecretSchema = () => z.string().trim().min(1, 'Missing Client Secret').max(256)
const appNameSchema = () => z.string().trim().min(1, 'Missing app name').max(100)
const staffIdSchema = () => z.string().trim().min(1, 'Missing staff ID').max(128)
const groupIdSchema = () => z.string().trim().min(1).max(256)

export const BotDingTalkBot = lazyZodSchema(() =>
  z.object({
    botId: requiredString('Missing bot id')
  })
)

export const BotDingTalkTest = lazyZodSchema(() =>
  z.object({
    botId: OptionalString,
    clientId: clientIdSchema(),
    clientSecret: clientSecretSchema().optional(),
    useSavedSecret: OptionalBoolean
  })
)

export const BotDingTalkSave = lazyZodSchema(() =>
  z.object({
    botId: requiredString('Missing bot id'),
    appName: appNameSchema(),
    clientId: clientIdSchema(),
    clientSecret: clientSecretSchema().optional(),
    ownerStaffId: staffIdSchema().nullable().optional(),
    accessMode: z.enum(DINGTALK_ACCESS_MODES).optional(),
    allowedGroupIds: z.array(groupIdSchema()).max(100).optional(),
    disconnected: OptionalBoolean
  })
)

export const BotDingTalkApproveSender = lazyZodSchema(() =>
  z.object({
    botId: requiredString('Missing bot id'),
    staffId: staffIdSchema(),
    name: z.string().trim().max(200).optional(),
    role: z.enum(['owner', 'member'])
  })
)

export const DingTalkBotCaller = lazyZodSchema(() =>
  z.object({
    callerSessionId: requiredString("Run this from a bot's chat.")
  })
)

export const DingTalkPostParams = lazyZodSchema(() =>
  z.object({
    callerSessionId: requiredString("Run this from a bot's chat."),
    to: requiredString('Missing target group or staff ref'),
    text: z.string().min(1, 'Missing message text').max(40_000),
    postId: z.string().min(1).max(128).optional()
  })
)

export type BotDingTalkTestParams = z.infer<typeof BotDingTalkTest>
export type BotDingTalkSaveParams = z.infer<typeof BotDingTalkSave>
export type BotDingTalkApproveSenderParams = z.infer<typeof BotDingTalkApproveSender>
export type DingTalkPostParamsInput = z.infer<typeof DingTalkPostParams>
