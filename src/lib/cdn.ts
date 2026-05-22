const CDN_BASE = process.env.CDN_BASE || 'https://cos.yioneai.cn';

export const CDN = {
  BASE: CDN_BASE,
  APPS: `${CDN_BASE}/apps`,
  EXPERT_SKILLS: `${CDN_BASE}/expert-skills`,
  UPDATES: `${CDN_BASE}/updates`,
} as const;
