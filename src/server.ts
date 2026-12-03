import * as crypto from 'node:crypto';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { z } from 'zod';
import { TOOL_BY_NAME } from './toolDefs';

export type Dispatch = (name: string, args: Record<string, unknown>) => Promise<unknown>;

const MAX_BODY = 5 * 1024 * 1024;

export interface RunningServer {
  port: number;
  token: string;
  close(): Promise<void>;
}

function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function send(res: http.ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), 'cache-control': 'no-store' });
  res.end(data);
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/**
 * Loopback-only JSON API:
 *   GET  /health            -> { ok: true }               (needs token)
 *   GET  /tools             -> [{ name, readOnly }]       (needs token)
 *   POST /call/<tool>       -> { ok, result | error }     (needs token), body = JSON args
 */
export async function startServer(dispatch: Dispatch, preferredPort: number, onError: (e: unknown, tool: string) => void): Promise<RunningServer> {
  const token = crypto.randomBytes(32).toString('base64url');

  const server = http.createServer(async (req, res) => {
    try {
      // DNS-rebinding guard: only accept loopback Host headers.
      const host = (req.headers.host ?? '').replace(/:\d+$/, '');
      if (host !== '127.0.0.1' && host !== 'localhost') return send(res, 403, { ok: false, error: 'forbidden' });
      if (req.headers.origin) return send(res, 403, { ok: false, error: 'forbidden' }); // browsers are never legitimate clients

      const auth = req.headers.authorization ?? '';
      if (!auth.startsWith('Bearer ') || !safeEqual(auth.slice(7), token)) return send(res, 401, { ok: false, error: 'unauthorized' });

      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true });
      if (req.method === 'GET' && url.pathname === '/tools') {
        return send(res, 200, [...TOOL_BY_NAME.values()].map((t) => ({ name: t.name, readOnly: t.readOnly })));
      }

      const m = req.method === 'POST' ? /^\/call\/([a-z_]+)$/.exec(url.pathname) : null;
      if (!m) return send(res, 404, { ok: false, error: 'not found' });
      const def = TOOL_BY_NAME.get(m[1]);
      if (!def) return send(res, 404, { ok: false, error: `unknown tool ${m[1]}` });

      let raw: unknown = {};
      const text = await readBody(req);
      if (text.trim()) {
        try {
          raw = JSON.parse(text);
        } catch {
          return send(res, 400, { ok: false, error: 'invalid JSON body' });
        }
      }
      const parsed = z.object(def.shape).safeParse(raw);
      if (!parsed.success) {
        return send(res, 400, { ok: false, error: parsed.error.issues.map((i) => `${i.path.join('.') || '(args)'}: ${i.message}`).join('; ') });
      }

      try {
        const result = await dispatch(def.name, parsed.data as Record<string, unknown>);
        return send(res, 200, { ok: true, result: result ?? null });
      } catch (e) {
        onError(e, def.name);
        return send(res, 200, { ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    } catch (e) {
      onError(e, 'http');
      if (!res.headersSent) send(res, 500, { ok: false, error: 'internal error' });
    }
  });

  server.requestTimeout = 11 * 60 * 1000; // longest tool timeout is 10 minutes
  server.headersTimeout = 10_000;

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(preferredPort, '127.0.0.1', () => resolve());
  });

  return {
    port: (server.address() as AddressInfo).port,
    token,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
