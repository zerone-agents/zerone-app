import { sseEmitter } from '@/lib/cron/sse-emitter';

export async function POST() {
  sseEmitter.broadcast('cron:tasks-changed', {});
  return Response.json({ ok: true });
}
