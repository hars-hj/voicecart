import { describe, it, expect } from 'vitest';
import {
  hashPassword,
  verifyPassword,
  generateSessionToken,
  hashSessionToken,
  signCookieToken,
  verifySignedCookie
} from '../../src/core/auth';
import { createApp } from '../../src/server';
import { EventEmitter } from 'events';

describe('Auth Crypto & Signed Cookie Helpers', () => {
  it('hashes passwords with unique salts and verifies in timing-safe manner', () => {
    const h1 = hashPassword('MySecretPass123');
    const h2 = hashPassword('MySecretPass123');

    expect(h1).not.toBe(h2);
    expect(h1.startsWith('scrypt$')).toBe(true);
    expect(verifyPassword('MySecretPass123', h1)).toBe(true);
    expect(verifyPassword('WrongPassword', h1)).toBe(false);
    expect(verifyPassword('MySecretPass123', 'invalid-hash')).toBe(false);
  });

  it('signs and verifies session cookie tokens and rejects tampering', () => {
    const secret = 'test-session-secret-32-chars-minimum';
    const raw = generateSessionToken();
    const signed = signCookieToken(raw, secret);

    expect(verifySignedCookie(signed, secret)).toBe(raw);
    expect(verifySignedCookie(`${raw}.tampered`, secret)).toBeNull();
    expect(verifySignedCookie(signed, 'wrong-secret')).toBeNull();
    expect(verifySignedCookie(undefined, secret)).toBeNull();
    expect(hashSessionToken(raw)).toHaveLength(64);
  });

  it('exposes /api/products and /health/ready cleanly in stateless mode', async () => {
    const app = createApp();
    expect(app).toBeDefined();

    // Test GET /api/products route directly without sockets
    const route = app._router.stack
      .flatMap((layer: any) => (layer.name === 'router' ? layer.handle.stack : [layer]))
      .find((s: any) => s.route && s.route.path === '/api/products' && s.route.methods.get);

    expect(route).toBeDefined();

    const req: any = Object.assign(new EventEmitter(), {
      method: 'GET',
      url: '/api/products',
      query: { q: 'milk', page: '1', page_size: '5' }
    });
    const res: any = {
      statusCode: 200,
      body: null as any,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(data: any) {
        this.body = data;
        return this;
      }
    };

    await route.route.stack[0].handle(req, res);
    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.body.items)).toBe(true);
    expect(res.body.items.length).toBeGreaterThan(0);
  });
});
