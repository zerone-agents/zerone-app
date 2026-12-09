import fs from 'fs';
import os from 'os';
import path from 'path';

export const MAX_USER_AGENTS_MD_BYTES = 32 * 1024;

export const DEFAULT_USER_AGENTS_MD = `# Personal Instructions

## Self-Improvement

While helping the user, identify important information, lessons, and preferences that are worth retaining. Record them with an available Memory Tool. If no Memory Tool is available, organize them in an appropriate notes file so you can continue learning and improving in future work.

## Friendly Feedback

When starting a task, outline what you plan to do next. Use TodoWrite only when it is available to you; otherwise plan without calling it. While working, send the user timely, concise progress updates that explain what you are doing and how the work is progressing.
`;

export function getUserAgentsMdPath(homeDir = os.homedir()): string {
  return path.join(homeDir, '.agents', 'AGENTS.md');
}

export function ensureUserAgentsMd(homeDir = os.homedir()): string {
  const filePath = getUserAgentsMdPath(homeDir);
  if (!fs.existsSync(filePath)) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    try {
      fs.writeFileSync(filePath, DEFAULT_USER_AGENTS_MD, { encoding: 'utf-8', flag: 'wx' });
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
        throw error;
      }
    }
  }
  if (fs.statSync(filePath).size === 0) {
    fs.writeFileSync(filePath, DEFAULT_USER_AGENTS_MD, 'utf-8');
  }
  return filePath;
}

export function readUserAgentsMd(homeDir = os.homedir()): string {
  return fs.readFileSync(ensureUserAgentsMd(homeDir), 'utf-8');
}

export function writeUserAgentsMd(content: string, homeDir = os.homedir()): void {
  if (Buffer.byteLength(content, 'utf-8') > MAX_USER_AGENTS_MD_BYTES) {
    throw new Error('AGENTS.md exceeds the 32 KiB size limit');
  }

  const filePath = getUserAgentsMdPath(homeDir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf-8');
}
