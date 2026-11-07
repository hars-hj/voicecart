import { describe, it, expect, afterAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/server';

describe('Milestone 0 acceptance tests', () => {
  const app = createApp();

  it('GET /health returns 200 OK with { ok: true }', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it('GET /api/config returns 200 OK with non-secret defaults', async () => {
    const res = await request(app).get('/api/config');
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('vad');
    expect(res.body).toHaveProperty('languages');
    expect(res.body.languages).toContain('te');
  });

  it('GET / serves static index.html', async () => {
    const res = await request(app).get('/');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/html/);
    expect(res.text).toContain('Voice Shopping Assistant');
    expect(res.text).toContain('Start Assistant');
  });

  it('GET /api/test-sse sets SSE headers and streams events', async () => {
    const res = await request(app)
      .get('/api/test-sse')
      .buffer(false) // stream response
      .timeout(2000);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/event-stream/);
    expect(res.headers['cache-control']).toMatch(/no-cache/);
    expect(res.headers['x-accel-buffering']).toBe('no');
  });
});

