import { timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import path from 'node:path';

export interface MainControlServerOptions {
  token: string;
  port?: number;
  allowedRoots: readonly string[];
  trashItem: (targetPath: string) => Promise<void>;
}

export interface MainControlServer {
  port: number;
  close(): Promise<void>;
}

function tokensEqual(actual: string, expected: string): boolean {
  const left = Buffer.from(actual);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Only a direct child directory of a known user skill root may be trashed. */
export function isAllowedTrashTarget(target: unknown, allowedRoots: readonly string[]): target is string {
  if (typeof target !== 'string' || !target || !path.isAbsolute(target)) return false;
  const resolved = path.resolve(target);
  if (resolved === path.parse(resolved).root) return false;
  const parent = path.dirname(resolved);
  return allowedRoots.some(root => path.resolve(root) === parent);
}

function sendJson(res: http.ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) });
  res.end(payload);
}

export function startMainControlServer(options: MainControlServerOptions): Promise<MainControlServer> {
  const server = http.createServer((req, res) => {
    void (async () => {
      if (req.method !== 'POST' || req.url !== '/trash-item') {
        sendJson(res, 404, { ok: false, error: 'not_found' });
        return;
      }
      const auth = req.headers.authorization;
      if (typeof auth !== 'string' || !auth.startsWith('Bearer ')
        || !tokensEqual(auth.slice('Bearer '.length), options.token)) {
        sendJson(res, 401, { ok: false, error: 'unauthorized' });
        return;
      }
      let raw = '';
      for await (const chunk of req) {
        raw += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
        if (raw.length > 64 * 1024) {
          sendJson(res, 413, { ok: false, error: 'payload_too_large' });
          return;
        }
      }
      let target: unknown;
      try {
        target = (JSON.parse(raw) as { path?: unknown }).path;
      } catch {
        sendJson(res, 400, { ok: false, error: 'invalid_json' });
        return;
      }
      if (!isAllowedTrashTarget(target, options.allowedRoots)) {
        sendJson(res, 403, { ok: false, error: 'target_not_allowed' });
        return;
      }
      try {
        await options.trashItem(target);
        sendJson(res, 200, { ok: true });
      } catch (error) {
        sendJson(res, 500, {
          ok: false,
          error: error instanceof Error ? error.message : 'trash_failed',
        });
      }
    })().catch(() => {
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'internal_error' });
      else res.end();
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', () => {
      server.off('error', reject);
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({
        port,
        close: () => new Promise<void>(done => {
          server.close(() => done());
          server.closeAllConnections?.();
        }),
      });
    });
  });
}
