import { CLI_TOOLS_CATALOG } from '@/lib/cli-tools-catalog';
import { isBundledTool, ensureBundledTool } from '@/lib/cli-tools-installer';

export async function POST() {
  const bundledTools = CLI_TOOLS_CATALOG.filter(isBundledTool);
  if (bundledTools.length === 0) {
    return new Response(JSON.stringify({ success: true, results: [] }), {
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      for (const tool of bundledTools) {
        try {
          const result = await ensureBundledTool(tool, (progress) => {
            controller.enqueue(encoder.encode(
              `data: ${JSON.stringify({ toolId: tool.id, ...progress })}\n\n`
            ));
          });

          controller.enqueue(encoder.encode(
            `data: ${JSON.stringify({
              toolId: tool.id,
              status: 'result',
              installed: result.installed,
              version: result.version,
              skipped: result.skipped,
            })}\n\n`
          ));
        } catch (err) {
          controller.enqueue(encoder.encode(
            `data: ${JSON.stringify({
              toolId: tool.id,
              status: 'error',
              error: err instanceof Error ? err.message : String(err),
            })}\n\n`
          ));
        }
      }
      controller.close();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    },
  });
}
