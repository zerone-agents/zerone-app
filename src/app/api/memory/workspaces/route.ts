import { NextResponse } from 'next/server';
import { MemoryStore } from '@/lib/memory/store';

const store = new MemoryStore();

/** Lists known workspace identities for the structured memory editor. */
export async function GET() {
  return NextResponse.json({ workspaces: store.listWorkspaces() });
}
