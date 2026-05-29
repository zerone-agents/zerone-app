import fs from 'fs';
import path from 'path';
import os from 'os';
import type { DreamingResult } from './dream-types';

const AUDIT_RETENTION_DAYS = 30;

export class DreamAuditLogger {
  private logDir: string;

  constructor(agentId: string) {
    this.logDir = path.join(os.homedir(), '.yione', 'memories', agentId, 'dreaming');
    this.ensureDir();
  }

  private ensureDir(): void {
    if (!fs.existsSync(this.logDir)) {
      fs.mkdirSync(this.logDir, { recursive: true });
    }
  }

  async save(result: DreamingResult): Promise<void> {
    const dateStr = result.timestamp.split('T')[0];
    const logPath = path.join(this.logDir, `${dateStr}.json`);

    // 如果同一天已有日志，追加编号
    let finalPath = logPath;
    let counter = 1;
    while (fs.existsSync(finalPath)) {
      finalPath = path.join(this.logDir, `${dateStr}_${counter}.json`);
      counter++;
    }

    fs.writeFileSync(finalPath, JSON.stringify(result, null, 2), 'utf-8');
    console.log(`[DreamAudit] 日志已保存: ${finalPath}`);

    await this.cleanup();
  }

  async cleanup(): Promise<void> {
    if (!fs.existsSync(this.logDir)) return;

    const files = fs.readdirSync(this.logDir);
    const cutoff = Date.now() - AUDIT_RETENTION_DAYS * 24 * 60 * 60 * 1000;

    for (const file of files) {
      if (!file.endsWith('.json')) continue;

      const filePath = path.join(this.logDir, file);
      try {
        const stats = fs.statSync(filePath);
        if (stats.mtime.getTime() < cutoff) {
          fs.unlinkSync(filePath);
          console.log(`[DreamAudit] 清理过期日志: ${file}`);
        }
      } catch {
        // 忽略单个文件错误
      }
    }
  }

  getRecentLogs(limit: number = 10): Array<{ date: string; path: string }> {
    if (!fs.existsSync(this.logDir)) return [];

    const files = fs
      .readdirSync(this.logDir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => {
        const fullPath = path.join(this.logDir, f);
        const stats = fs.statSync(fullPath);
        return { name: f, path: fullPath, mtime: stats.mtime };
      })
      .sort((a, b) => b.mtime.getTime() - a.mtime.getTime())
      .slice(0, limit);

    return files.map((f) => ({
      date: f.name.replace('.json', ''),
      path: f.path,
    }));
  }
}
