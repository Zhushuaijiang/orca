import type { Bot, BotWakeConnectionField } from '#shared/bot-types'

// Each value the owner's record or host holds that no teammate may read says SECRET.
const TEAMS_COMPANY = '11111111-1111-4111-8111-111111111111'

export const TEAMMATE_CONNECTOR_LINKS: { [Field in BotWakeConnectionField]-?: Bot[Field] } = {
  slack: { appId: 'A1', teamId: 'T1', ownerUserId: 'SECRET' },
  slackApps: [{ appId: 'A1', teamId: 'T1', ownerUserId: 'SECRET' }],
  linear: { workspaceId: 'L1', workspaceName: 'Acme', ownerUserId: 'SECRET' },
  linearWorkspaces: [{ workspaceId: 'L1', workspaceName: 'Acme', ownerUserId: 'SECRET' }],
  github: {},
  dingtalk: {
    clientId: 'dt-1',
    appName: 'DingBot',
    accessMode: 'allowlist',
    ownerStaffId: 'SECRET',
    connectedAt: 1
  },
  discordServers: [{ guildId: '123456789012345678', guildName: 'Acme', ownerUserId: 'SECRET' }],
  teamsCompanies: [
    { companyId: TEAMS_COMPANY, state: 'installed', since: 1, ownerUserId: 'SECRET' }
  ],
  telegramBots: [{ telegramBotId: '7001', botUsername: 'scout_bot', ownerUserId: 'SECRET' }],
  larkApps: [{ appId: 'cli_shared', region: 'lark', ownerUserId: 'SECRET' }],
  pluginAccounts: [{ id: 'acme.my-app/my-app//7', pluginKey: 'acme.my-app', appName: 'My App' }]
}
