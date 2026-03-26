/**
 * Centralized site configuration.
 * All public URLs, repo links, and external references should be sourced from here
 * to avoid drift across layout, marketing content, and documentation.
 */
export const siteConfig = {
  name: 'Yi-One',
  description: 'Desktop workspace for Claude Code — conversations, providers, MCP, and project context in one place.',
  url: 'https://www.yione.sh',

  // Canonical repository
  repo: {
    owner: 'yione',
    name: 'Yi-One',
    url: 'https://github.com/yione/Yi-One',
    releases: 'https://github.com/yione/Yi-One/releases',
    issues: 'https://github.com/yione/Yi-One/issues',
  },

  // External links
  links: {
    discord: '#', // TODO: replace with actual Discord invite
    mcp: 'https://modelcontextprotocol.io',
    nodejs: 'https://nodejs.org',
    anthropicConsole: 'https://console.anthropic.com',
    openaiPlatform: 'https://platform.openai.com',
    googleAIStudio: 'https://aistudio.google.com',
    discordDev: 'https://discord.com/developers/applications',
    telegramBotFather: 'https://t.me/BotFather',
    feishuOpen: 'https://open.feishu.cn',
  },
} as const;

export type SiteConfig = typeof siteConfig;
