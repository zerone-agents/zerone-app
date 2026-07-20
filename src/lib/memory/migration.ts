import fs from 'fs';
import path from 'path';
import os from 'os';

const TAG = '[memory-migration]';

const MIGRATION_MARKER = '.migration-v2.done';

const GLOBAL_MEMORY_FILE = 'MEMORY.md';
const GLOBAL_USER_FILE = 'USER.md';

export function getMigrationMarkerPath(): string {
  return path.join(os.homedir(), '.zerone', 'memories', MIGRATION_MARKER);
}

export function getBackupRoot(timestamp: string): string {
  return path.join(os.homedir(), '.zerone', 'memories', `.backup-${timestamp}`);
}

function isMigrationDone(): boolean {
  try {
    return fs.existsSync(getMigrationMarkerPath());
  } catch {
    return false;
  }
}

function writeMigrationMarker(): void {
  const marker = getMigrationMarkerPath();
  const dir = path.dirname(marker);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(marker, new Date().toISOString(), 'utf-8');
}

function ensureFile(filePath: string, defaultContent: string): void {
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, defaultContent, 'utf-8');
  }
}

function isDefaultTemplateLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('# ')) return true;
  if (trimmed.startsWith('<!--')) return true;
  if (/^(#\s*)?Agent Notes\s*$/i.test(trimmed)) return true;
  if (/^(#\s*)?User Profile\s*$/i.test(trimmed)) return true;
  if (/^<!--\s*Notes and observations/i.test(trimmed)) return true;
  if (/^<!--\s*User preferences/i.test(trimmed)) return true;
  return false;
}

function parseMarkdownEntries(raw: string): string[] {
  return raw
    .split('\n')
    .map((line) => line.replace(/^[-*]\s*/, '').trim())
    .filter((line) => line.length > 0 && !isDefaultTemplateLine(line));
}

function serializeMarkdownEntries(entries: string[]): string {
  if (entries.length === 0) return '';
  return entries.map((e) => `- ${e}`).join('\n');
}

function dedupAppend(existing: string, incoming: string[]): string {
  const existingEntries = existing ? parseMarkdownEntries(existing) : [];
  const seen = new Set(existingEntries);
  const merged = [...existingEntries];
  for (const item of incoming) {
    if (!item) continue;
    if (seen.has(item)) continue;
    seen.add(item);
    merged.push(item);
  }
  return serializeMarkdownEntries(merged);
}

function copyDirRecursive(src: string, dest: string): void {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function removeEmptyDir(dir: string): void {
  try {
    if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) {
      fs.rmdirSync(dir);
    }
  } catch {
    // ignore
  }
}

function migrateAgentDir(
  baseDir: string,
  agentDirName: string,
  backupDir: string,
  globalMemoryPath: string,
  globalUserPath: string,
): { movedMemory: number; movedUser: number; droppedOld: boolean } {
  const agentDir = path.join(baseDir, agentDirName);
  if (!fs.existsSync(agentDir) || !fs.statSync(agentDir).isDirectory()) {
    return { movedMemory: 0, movedUser: 0, droppedOld: false };
  }

  const agentMemoryPath = path.join(agentDir, 'MEMORY.md');
  const agentUserPath = path.join(agentDir, 'USER.md');
  const agentWorkingPath = path.join(agentDir, 'WORKING.md');
  const agentDreamingDir = path.join(agentDir, 'dreaming');

  const backupAgentDir = path.join(backupDir, agentDirName);
  fs.mkdirSync(backupAgentDir, { recursive: true });

  let movedMemory = 0;
  let movedUser = 0;

  const memoryLines: string[] = [];
  if (fs.existsSync(agentMemoryPath)) {
    const content = fs.readFileSync(agentMemoryPath, 'utf-8');
    const entries = parseMarkdownEntries(content);
    memoryLines.push(...entries);
    movedMemory = entries.length;
  }
  if (fs.existsSync(agentWorkingPath)) {
    const content = fs.readFileSync(agentWorkingPath, 'utf-8');
    const entries = parseMarkdownEntries(content).map((line) =>
      line.replace(/^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\]\s*/, ''),
    );
    memoryLines.push(...entries.filter(Boolean));
  }

  if (memoryLines.length > 0) {
    const existing = fs.existsSync(globalMemoryPath)
      ? fs.readFileSync(globalMemoryPath, 'utf-8')
      : '';
    const merged = dedupAppend(existing, memoryLines);
    if (merged) {
      const withTitle = '# Global Memory\n\n' + merged;
      ensureFile(globalMemoryPath, '');
      fs.writeFileSync(globalMemoryPath, withTitle, 'utf-8');
    }
  }

  if (fs.existsSync(agentUserPath)) {
    const content = fs.readFileSync(agentUserPath, 'utf-8');
    const entries = parseMarkdownEntries(content);
    if (entries.length > 0) {
      const existing = fs.existsSync(globalUserPath)
        ? fs.readFileSync(globalUserPath, 'utf-8')
        : '';
      const merged = dedupAppend(existing, entries);
      if (merged) {
        const withTitle = '# User Profile\n\n' + merged;
        ensureFile(globalUserPath, '');
        fs.writeFileSync(globalUserPath, withTitle, 'utf-8');
        movedUser = entries.length;
      }
    }
  }

  for (const filePath of [agentMemoryPath, agentUserPath, agentWorkingPath]) {
    if (fs.existsSync(filePath)) {
      fs.copyFileSync(filePath, path.join(backupAgentDir, path.basename(filePath)));
      fs.unlinkSync(filePath);
    }
  }

  if (fs.existsSync(agentDreamingDir)) {
    const backupDreaming = path.join(backupAgentDir, 'dreaming');
    copyDirRecursive(agentDreamingDir, backupDreaming);
    fs.rmSync(agentDreamingDir, { recursive: true, force: true });
  }

  for (const entry of fs.readdirSync(agentDir)) {
    if (entry === 'MEMORY.md' || entry === 'USER.md' || entry === 'WORKING.md' || entry === 'dreaming') continue;
    const srcPath = path.join(agentDir, entry);
    const destPath = path.join(backupAgentDir, entry);
    if (fs.statSync(srcPath).isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
    try {
      fs.rmSync(srcPath, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }

  removeEmptyDir(agentDir);

  return { movedMemory, movedUser, droppedOld: true };
}

function migrateWorkspaceJsonl(
  workspacesRoot: string,
  backupWorkspacesDir: string,
): { converted: number; totalEntries: number } {
  if (!fs.existsSync(workspacesRoot)) return { converted: 0, totalEntries: 0 };

  fs.mkdirSync(backupWorkspacesDir, { recursive: true });

  let converted = 0;
  let totalEntries = 0;

  for (const file of fs.readdirSync(workspacesRoot)) {
    if (!file.endsWith('.jsonl')) continue;
    const jsonlPath = path.join(workspacesRoot, file);
    const mdPath = jsonlPath.replace(/\.jsonl$/, '.md');

    const backupFile = path.join(backupWorkspacesDir, file);
    fs.copyFileSync(jsonlPath, backupFile);

    const lines = fs.readFileSync(jsonlPath, 'utf-8')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);

    const entries: string[] = [];
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line) as { content?: unknown };
        if (typeof parsed.content === 'string' && parsed.content.trim()) {
          entries.push(parsed.content.trim());
        }
      } catch {
        // skip invalid lines
      }
    }

    if (entries.length === 0) {
      fs.unlinkSync(jsonlPath);
      converted++;
      continue;
    }

    const seen = new Set<string>();
    const deduped: string[] = [];
    for (const e of entries) {
      if (seen.has(e)) continue;
      seen.add(e);
      deduped.push(e);
    }

    const serialized = '# Workspace Memory\n\n' + deduped.map((e) => `- ${e}`).join('\n') + '\n';
    fs.writeFileSync(mdPath, serialized, 'utf-8');
    fs.unlinkSync(jsonlPath);

    converted++;
    totalEntries += deduped.length;
  }

  return { converted, totalEntries };
}

export interface MigrationResult {
  skipped: boolean;
  agentsMerged: number;
  memoryEntriesMerged: number;
  userEntriesMerged: number;
  workspacesConverted: number;
  workspaceEntriesConverted: number;
  backupDir?: string;
  errors: string[];
}

export function runMemoryMigration(): MigrationResult {
  if (isMigrationDone()) {
    return {
      skipped: true,
      agentsMerged: 0,
      memoryEntriesMerged: 0,
      userEntriesMerged: 0,
      workspacesConverted: 0,
      workspaceEntriesConverted: 0,
      errors: [],
    };
  }

  const baseDir = path.join(os.homedir(), '.zerone', 'memories');
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = getBackupRoot(timestamp);
  const errors: string[] = [];

  if (!fs.existsSync(baseDir)) {
    writeMigrationMarker();
    return {
      skipped: false,
      agentsMerged: 0,
      memoryEntriesMerged: 0,
      userEntriesMerged: 0,
      workspacesConverted: 0,
      workspaceEntriesConverted: 0,
      errors: [],
    };
  }

  fs.mkdirSync(backupDir, { recursive: true });

  const globalMemoryPath = path.join(baseDir, GLOBAL_MEMORY_FILE);
  const globalUserPath = path.join(baseDir, GLOBAL_USER_FILE);

  let agentsMerged = 0;
  let memoryEntriesMerged = 0;
  let userEntriesMerged = 0;

  for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('.')) continue;
    if (entry.name === '.workspaces') continue;

    try {
      const result = migrateAgentDir(
        baseDir,
        entry.name,
        backupDir,
        globalMemoryPath,
        globalUserPath,
      );
      if (result.droppedOld) {
        agentsMerged++;
        memoryEntriesMerged += result.movedMemory;
        userEntriesMerged += result.movedUser;
      }
    } catch (err) {
      errors.push(`${entry.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const workspacesRoot = path.join(baseDir, '.workspaces');
  const backupWorkspacesDir = path.join(backupDir, '.workspaces');
  let workspacesConverted = 0;
  let workspaceEntriesConverted = 0;

  try {
    const wsResult = migrateWorkspaceJsonl(workspacesRoot, backupWorkspacesDir);
    workspacesConverted = wsResult.converted;
    workspaceEntriesConverted = wsResult.totalEntries;
  } catch (err) {
    errors.push(`.workspaces: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (errors.length === 0) {
    writeMigrationMarker();
  } else {
    console.warn(TAG, 'Migration completed with errors, marker NOT written:', errors);
  }

  console.log(TAG, 'Migration finished', {
    agentsMerged,
    memoryEntriesMerged,
    userEntriesMerged,
    workspacesConverted,
    workspaceEntriesConverted,
    backupDir,
    errorCount: errors.length,
  });

  return {
    skipped: false,
    agentsMerged,
    memoryEntriesMerged,
    userEntriesMerged,
    workspacesConverted,
    workspaceEntriesConverted,
    backupDir,
    errors,
  };
}
