import { NextRequest } from 'next/server';
import { dependencyManager } from '@/lib/dependency-manager';

export async function POST(request: NextRequest) {
  const encoder = new TextEncoder();

  let locale = 'zh';
  try {
    const body = await request.clone().json();
    if (body?.locale) {
      locale = body.locale;
    }
  } catch {
    // ignore
  }

  const stream = new ReadableStream({
    async start(controller) {
      try {
        await dependencyManager.installMissing((name, message) => {
          const data = JSON.stringify({ name, message }) + '\n';
          controller.enqueue(encoder.encode(data));
        }, locale);

        const statuses = await dependencyManager.checkAll();
        const hasMissing = dependencyManager.hasMissing(statuses);

        controller.enqueue(encoder.encode(JSON.stringify({ done: true, hasMissing }) + '\n'));
      } catch (error) {
        controller.enqueue(encoder.encode(JSON.stringify({ error: String(error) }) + '\n'));
      }
      controller.close();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Transfer-Encoding': 'chunked',
    },
  });
}