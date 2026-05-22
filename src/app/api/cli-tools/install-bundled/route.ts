import { NextResponse } from 'next/server';
import { CLI_TOOLS_CATALOG } from '@/lib/cli-tools-catalog';
import { isBundledTool, ensureBundledTool } from '@/lib/cli-tools-installer';

export async function POST() {
  try {
    const bundledTools = CLI_TOOLS_CATALOG.filter(isBundledTool);
    if (bundledTools.length === 0) {
      return NextResponse.json({ success: true, results: [] });
    }

    const results = [];

    for (const tool of bundledTools) {
      const result = await ensureBundledTool(tool);
      results.push({
        id: tool.id,
        installed: result.installed,
        version: result.version,
        skipped: result.skipped,
      });
    }

    return NextResponse.json({ success: true, results });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Install failed' },
      { status: 500 }
    );
  }
}
