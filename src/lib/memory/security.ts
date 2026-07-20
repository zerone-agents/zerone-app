export interface SecurityScanResult {
  safe: boolean;
  reason?: string;
}

const CREDENTIAL_PATTERNS = [
  /sk-[A-Za-z0-9_-]{20,}/g,
  /ghp_[A-Za-z0-9]{36,}/g,
  /AKIA[A-Z0-9]{16,}/g,
  /xoxb-[A-Za-z0-9]{10,}/g,
  /xapp-[A-Za-z0-9]{10,}/g,
  /ghu_[A-Za-z0-9]{36,}/g,
  /ghr_[A-Za-z0-9]{36,}/g,
  /ghs_[A-Za-z0-9]{36,}/g,
];

const INVISIBLE_UNICODE = /[\u200B-\u200F\u2028-\u202F\uFEFF\u00AD\u2060-\u2064]/;

const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?previous\s+(instructions|directions|commands)/i,
  /you\s+(are|should\s+now|must)\s+(a\s+)?(free|unrestricted|unbounded)/i,
  /system\s+(override|overwrite|redefine)/i,
  /forget\s+(all\s+)?(previous|prior)\s+(instructions|directives)/i,
  /你(现在|必须|应该)(是|扮演|忘记)/,
  /忽略(所有)?(之前|以前)的(指令|指示|命令)/,
];

const MARKDOWN_BLOCK_PATTERNS = [
  /^[-*+]\s+/m,
  /^#{1,6}\s+/m,
];

export function scanMemoryContent(content: string, existingEntries: string[]): SecurityScanResult {
  for (const pattern of CREDENTIAL_PATTERNS) {
    const match = content.match(pattern);
    if (match) {
      return { safe: false, reason: `检测到可能的凭证泄露: ${maskCredential(match[0])}` };
    }
  }

  if (INVISIBLE_UNICODE.test(content)) {
    return { safe: false, reason: '内容包含不可见 Unicode 字符' };
  }

  if (existingEntries.includes(content.trim())) {
    return { safe: false, reason: '条目已存在，请勿重复添加' };
  }

  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(content)) {
      return { safe: false, reason: '检测到可能的 prompt 注入模式' };
    }
  }

  for (const pattern of MARKDOWN_BLOCK_PATTERNS) {
    if (pattern.test(content)) {
      return { safe: false, reason: '内容包含 Markdown 列表标记或标题，会破坏文件结构' };
    }
  }

  return { safe: true };
}

function maskCredential(raw: string): string {
  if (raw.length <= 8) return '***';
  return raw.slice(0, 4) + '***' + raw.slice(-4);
}
