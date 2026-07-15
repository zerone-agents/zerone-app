import fs from "fs";
import path from "path";
import os from "os";

const DEFAULT_MEMORY_MD = `# Global Memory\n\n<!-- Notes and observations shared by all agents -->\n`;
const DEFAULT_USER_MD = `# User Profile\n\n<!-- User preferences shared by all agents -->\n`;

export function getMemoriesDir(): string {
  return process.env.ZERONE_MEMORIES_DIR || path.join(os.homedir(), ".zerone", "memories");
}

export function getGlobalMemoryDir(): string {
  return getMemoriesDir();
}

export function ensureGlobalMemoryFiles(): void {
  const dir = getGlobalMemoryDir();
  fs.mkdirSync(dir, { recursive: true });

  const memoryPath = path.join(dir, "MEMORY.md");
  const userPath = path.join(dir, "USER.md");

  if (!fs.existsSync(memoryPath)) {
    fs.writeFileSync(memoryPath, DEFAULT_MEMORY_MD, "utf-8");
  }
  if (!fs.existsSync(userPath)) {
    fs.writeFileSync(userPath, DEFAULT_USER_MD, "utf-8");
  }
}

export function readGlobalMemory(target: "memory" | "user"): string {
  const dir = getGlobalMemoryDir();
  const fileName = target === "memory" ? "MEMORY.md" : "USER.md";
  const filePath = path.join(dir, fileName);
  if (!fs.existsSync(filePath)) {
    return "";
  }
  return fs.readFileSync(filePath, "utf-8");
}

export function writeGlobalMemory(target: "memory" | "user", content: string): void {
  const dir = getGlobalMemoryDir();
  fs.mkdirSync(dir, { recursive: true });
  const fileName = target === "memory" ? "MEMORY.md" : "USER.md";
  const filePath = path.join(dir, fileName);
  fs.writeFileSync(filePath, content, "utf-8");
}

export function getWorkspaceMemoryDir(): string {
  return path.join(getMemoriesDir(), ".workspaces");
}

export function ensureWorkspaceMemoryDir(): void {
  fs.mkdirSync(getWorkspaceMemoryDir(), { recursive: true });
}

export function escapeWorkspacePath(workDir: string): string {
  const normalized = path.normalize(workDir);
  const driveStripped = normalized.replace(/^([A-Za-z]):/, '$1');
  const escaped = driveStripped
    .replace(/[\\/]+/g, '_')
    .replace(/[<>:"|?*]+/g, '_')
    .replace(/\.+$/, '_')
    .replace(/^_+|_+$/g, '');
  return (escaped || '_') + '.md';
}

export function getWorkspaceMemoryPath(workDir: string): string {
  return path.join(getWorkspaceMemoryDir(), escapeWorkspacePath(workDir));
}
