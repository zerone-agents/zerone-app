import fs from "fs";
import path from "path";
import os from "os";

const AGENT_ID_RE = /^[a-zA-Z0-9_-]+$/;

const DEFAULT_MEMORY_MD = `# Agent Notes\n\n<!-- Notes and observations for this agent -->\n`;
const DEFAULT_USER_MD = `# User Profile\n\n<!-- User preferences and profile for this agent -->\n`;

export function getMemoriesDir(): string {
  return path.join(os.homedir(), ".yione", "memories");
}

export function getAgentMemoryDir(agentId: string): string {
  return path.join(getMemoriesDir(), agentId);
}

function validateAgentId(agentId: string): void {
  if (!AGENT_ID_RE.test(agentId)) {
    throw new Error(`Invalid agentId: ${agentId}`);
  }
}

export function ensureAgentMemoryFiles(agentId: string): void {
  validateAgentId(agentId);
  const dir = getAgentMemoryDir(agentId);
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

export function readAgentMemory(
  agentId: string,
  target: "memory" | "user"
): string {
  validateAgentId(agentId);
  const dir = getAgentMemoryDir(agentId);
  const fileName = target === "memory" ? "MEMORY.md" : "USER.md";
  const filePath = path.join(dir, fileName);
  if (!fs.existsSync(filePath)) {
    return "";
  }
  return fs.readFileSync(filePath, "utf-8");
}

export function writeAgentMemory(
  agentId: string,
  target: "memory" | "user",
  content: string
): void {
  validateAgentId(agentId);
  const dir = getAgentMemoryDir(agentId);
  fs.mkdirSync(dir, { recursive: true });
  const fileName = target === "memory" ? "MEMORY.md" : "USER.md";
  const filePath = path.join(dir, fileName);
  fs.writeFileSync(filePath, content, "utf-8");
}

// ── Workspace memory helpers ──

export function getWorkspaceMemoryDir(): string {
  return path.join(getMemoriesDir(), ".workspaces");
}

export function ensureWorkspaceMemoryDir(): void {
  fs.mkdirSync(getWorkspaceMemoryDir(), { recursive: true });
}
