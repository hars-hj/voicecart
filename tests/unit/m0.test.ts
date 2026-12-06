import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'events';
import { miscRouter } from '../../src/api/misc';
import { createApp } from '../../src/server';
import fs from 'fs';
import path from 'path';

// In-memory mock response to test express routes without network socket EACCES in sandbox
function createMockRes() {
  const emitter = new EventEmitter();
  const res: any = Object.assign(emitter, {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: null as any,
    chunks: [] as string[],
    headersSent: false,
    headersFlushed: false,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(data: any) {
      this.body = data;
      emitter.emit('finish');
      return this;
    },
    send(data: any) {
      this.body = data;
      emitter.emit('finish');
      return this;
    },
    writeHead(code: number, headers: Record<string, string>) {
      this.statusCode = code;
      this.headers = { ...this.headers, ...headers };
      return this;
    },
    flushHeaders() {
      this.headersFlushed = true;
    },
    write(chunk: string) {
      this.chunks.push(chunk);
      emitter.emit('data', chunk);
      return true;
    },
    end(chunk?: string) {
      if (chunk) this.chunks.push(chunk);
      emitter.emit('finish');
      emitter.emit('close');
      return this;
    }
  });
  return res;
}

function createMockReq(overrides: any = {}) {
  const emitter = new EventEmitter();
  return Object.assign(emitter, {
    method: 'GET',
    url: '/',
    headers: {},
    params: {},
    query: {},
    ...overrides
  });
}

describe('Milestone 0 acceptance tests', () => {
  it('GET /health returns 200 OK with { ok: true }', () => {
    const req = createMockReq({ url: '/health' });
    const res = createMockRes();

    // Call route handler directly
    const route = miscRouter.stack.find(
      (s: any) => s.route && s.route.path === '/health' && s.route.methods.get
    );
    expect(route).toBeDefined();
    if (!route?.route) throw new Error('Route not found');

    route.route.stack[0].handle(req, res, () => {});

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it('GET /api/config returns 200 OK with non-secret defaults', () => {
    const req = createMockReq({ url: '/api/config' });
    const res = createMockRes();

    const route = miscRouter.stack.find(
      (s: any) => s.route && s.route.path === '/api/config' && s.route.methods.get
    );
    expect(route).toBeDefined();
    if (!route?.route) throw new Error('Route not found');

    route.route.stack[0].handle(req, res, () => {});

    expect(res.statusCode).toBe(200);
    expect(res.body).toHaveProperty('vad');
    expect(res.body).toHaveProperty('voiceDefaults');
    expect(res.body).not.toHaveProperty('languages');
  });

  it('Static frontend files exist and have valid structure', () => {
    const staticDir = path.resolve(process.cwd(), 'static');
    const indexHtml = fs.readFileSync(path.join(staticDir, 'index.html'), 'utf-8');
    const stylesCss = fs.readFileSync(path.join(staticDir, 'styles.css'), 'utf-8');
    const mainJs = fs.readFileSync(path.join(staticDir, 'js', 'main.js'), 'utf-8');

    expect(indexHtml).toContain('Voice Shopping Assistant');
    expect(indexHtml).toContain('Start Assistant');
    expect(indexHtml).toContain('id="btn-start"');
    expect(stylesCss).toContain('--primary');
    expect(mainJs).toContain('pollHealth');
    expect(mainJs).toContain('getUserMedia');
    expect(mainJs).toContain('/api/test-sse');
  });

  it('GET /api/test-sse sets SSE headers and streams events with heartbeat', async () => {
    vi.useFakeTimers();

    const req = createMockReq({ url: '/api/test-sse' });
    const res = createMockRes();

    const route = miscRouter.stack.find(
      (s: any) => s.route && s.route.path === '/api/test-sse' && s.route.methods.get
    );
    expect(route).toBeDefined();
    if (!route?.route) throw new Error('Route not found');

    route.route.stack[0].handle(req, res, () => {});

    expect(res.statusCode).toBe(200);
    expect(res.headers['Content-Type']).toBe('text/event-stream');
    expect(res.headers['Cache-Control']).toBe('no-cache, no-transform');
    expect(res.headers['X-Accel-Buffering']).toBe('no');
    expect(res.headersFlushed).toBe(true);

    // Initial ping and start event
    expect(res.chunks).toContain(': ping\n\n');
    expect(res.chunks.some((c: string) => c.startsWith('event: start'))).toBe(true);

    // Fast-forward interval
    vi.advanceTimersByTime(3000);

    // Should have ping events and done event
    expect(res.chunks.some((c: string) => c.startsWith('event: ping'))).toBe(true);
    expect(res.chunks.some((c: string) => c.startsWith('event: done'))).toBe(true);

    vi.useRealTimers();
  });
});
