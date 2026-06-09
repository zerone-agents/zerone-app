import { NextRequest, NextResponse } from "next/server";
import path from "path";
import fs from "fs";
import {
  ensureGlobalMemoryFiles,
  readGlobalMemory,
  writeGlobalMemory,
  getWorkspaceMemoryDir,
} from "@/lib/memory-scanner";

function escapeWorkspacePath(workDir: string): string {
  const normalized = path.normalize(workDir);
  return normalized.replace(/^([A-Za-z]):/, '$1').replace(/\\/g, '_') + '.md';
}

function readWorkspaceMemory(workDir: string): string {
  const dir = getWorkspaceMemoryDir();
  const fp = path.join(dir, escapeWorkspacePath(workDir));
  if (!fs.existsSync(fp)) return "";
  return fs.readFileSync(fp, "utf-8");
}

function writeWorkspaceMemory(workDir: string, content: string): void {
  const dir = getWorkspaceMemoryDir();
  fs.mkdirSync(dir, { recursive: true });
  const fp = path.join(dir, escapeWorkspacePath(workDir));
  fs.writeFileSync(fp, content, "utf-8");
}

export async function GET(request: NextRequest) {
  try {
    ensureGlobalMemoryFiles();

    const memory = readGlobalMemory("memory");
    const user = readGlobalMemory("user");

    const workingDirectory = request.nextUrl.searchParams.get("workingDirectory");
    const workspace = workingDirectory ? readWorkspaceMemory(workingDirectory) : "";

    return NextResponse.json({ memory, user, workspace });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  try {
    const body = await request.json();
    const { target, content, workingDirectory } = body;

    if (!target || typeof content !== "string") {
      return NextResponse.json(
        { error: "target and content are required" },
        { status: 400 }
      );
    }

    if (target === "workspace") {
      if (!workingDirectory || typeof workingDirectory !== "string") {
        return NextResponse.json(
          { error: "workingDirectory is required for workspace target" },
          { status: 400 }
        );
      }
      writeWorkspaceMemory(workingDirectory, content);
      return NextResponse.json({ success: true });
    }

    if (target !== "memory" && target !== "user") {
      return NextResponse.json(
        { error: "target must be 'memory' or 'user'" },
        { status: 400 }
      );
    }

    writeGlobalMemory(target, content);

    return NextResponse.json({ success: true });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
