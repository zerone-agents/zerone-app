import { NextRequest, NextResponse } from "next/server";
import path from "path";
import fs from "fs";
import {
  ensureGlobalMemoryFiles,
  readGlobalMemory,
  writeGlobalMemory,
  getWorkspaceMemoryPath,
} from "@/lib/memory-scanner";
import { createMemoryFootprint } from "@/lib/db/memory-footprints";

function readWorkspaceMemory(workDir: string): string {
  const fp = getWorkspaceMemoryPath(workDir);
  if (!fs.existsSync(fp)) return "";
  return fs.readFileSync(fp, "utf-8");
}

function writeWorkspaceMemory(workDir: string, content: string): void {
  const fp = getWorkspaceMemoryPath(workDir);
  const dir = path.dirname(fp);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(fp, content, "utf-8");
}

export async function GET(request: NextRequest) {
  try {
    ensureGlobalMemoryFiles();

    const memory = readGlobalMemory("memory");
    const user = readGlobalMemory("user");

    const workingDirectory = request.nextUrl.searchParams.get("workingDirectory");
    const workspace = workingDirectory ? readWorkspaceMemory(workingDirectory) : "";
    const workspacePath = workingDirectory ? getWorkspaceMemoryPath(workingDirectory) : "";

    return NextResponse.json({ memory, user, workspace, workspacePath });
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
      createMemoryFootprint({ target: 'workspace', action: 'add', summary: `manual save: ${content.slice(0, 80)}${content.length > 80 ? '…' : ''}`, workspacePath: workingDirectory });
      return NextResponse.json({ success: true });
    }

    if (target !== "memory" && target !== "user") {
      return NextResponse.json(
        { error: "target must be 'memory' or 'user'" },
        { status: 400 }
      );
    }

    writeGlobalMemory(target, content);
    createMemoryFootprint({ target, action: 'replace', summary: `manual save: ${content.slice(0, 80)}${content.length > 80 ? '…' : ''}` });

    return NextResponse.json({ success: true });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
