import { EventEmitter } from 'node:events';
import type { ServerResponse } from 'node:http';

export class SseEmitter extends EventEmitter {
  private readonly clients = new Set<ServerResponse>();

  addClient(res: ServerResponse): void {
    this.clients.add(res);
  }

  removeClient(res: ServerResponse): void {
    this.clients.delete(res);
  }

  broadcast(event: string, data: unknown): void {
    this.emit(event, data);

    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of this.clients) {
      try {
        client.write(payload);
      } catch (error) {
        console.error('[cron:sse] Failed to write to client', error);
        this.clients.delete(client);
      }
    }
  }
}

export const sseEmitter = new SseEmitter();
