import { sseEmitter } from '@/lib/cron/sse-emitter';

export async function GET() {
  const encoder = new TextEncoder();
  let executionHandler: ((data: unknown) => void) | null = null;
  let tasksHandler: ((data: unknown) => void) | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const enqueueEvent = (event: string, data: unknown) => {
        try {
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
          );
        } catch {
          // Client disconnected
        }
      };

      executionHandler = (data: unknown) => {
        enqueueEvent('cron:execution-updated', data);
      };
      tasksHandler = (data: unknown) => {
        enqueueEvent('cron:tasks-changed', data);
      };

      sseEmitter.on('cron:execution-updated', executionHandler);
      sseEmitter.on('cron:tasks-changed', tasksHandler);
      controller.enqueue(encoder.encode(': connected\n\n'));
    },
    cancel() {
      if (executionHandler) {
        sseEmitter.off('cron:execution-updated', executionHandler);
      }
      if (tasksHandler) {
        sseEmitter.off('cron:tasks-changed', tasksHandler);
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'Content-Type': 'text/event-stream',
    },
  });
}
