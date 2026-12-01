import './setupEnv.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, statSync } from 'node:fs';

// Heru used to try Bandelbanget and silently fall back to Groq. The account
// now has one provider, so a failure must surface instead of switching models —
// and the model must be told the current WIB time, not the container's clock.

const SRC = new URL('../src/modules/ai/heru/heru.service.ts', import.meta.url).pathname;
const DIST = new URL('../dist/modules/ai/heru/heru.service.js', import.meta.url).pathname;

function fakeDb() {
  return {
    from: () => ({
      select: () => ({ eq: () => ({ gt: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
    }),
    rpc: async () => ({
      data: [{ id: 'x', history: [], expires_at: '2030-01-01T00:00:00Z' }],
      error: null,
    }),
  } as any;
}

describe('heru: single provider + WIB time', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('sends the current WIB time on the user turn, leaving one system message', async () => {
    vi.resetModules();
    process.env.HERMES_API_KEYS = 'hermes-key';
    const bodies: any[] = [];
    vi.stubGlobal('fetch', async (_url: any, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ choices: [{ message: { content: 'wkwk' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const { chatWithHeru } = await import('../src/modules/ai/heru/heru.service.js');
    await chatWithHeru(fakeDb(), 'sekarang jam berapa sekarang?', undefined);

    const messages = bodies[0]?.messages ?? [];
    const systemMessages = messages.filter((m: any) => m.role === 'system');
    expect(systemMessages).toHaveLength(1);
    const last = messages[messages.length - 1];
    expect(last.role).toBe('user');
    expect(last.content).toMatch(/^\[waktu: \w+, \d{2} \w+ \d{4} pukul \d{2}\.\d{2} WIB\]/);
    expect(last.content.endsWith('sekarang jam berapa sekarang?')).toBe(true);
  });

  it('passes a custom system prompt through untouched', async () => {
    vi.resetModules();
    process.env.HERMES_API_KEYS = 'hermes-key';
    const bodies: any[] = [];
    vi.stubGlobal('fetch', async (_url: any, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const custom = 'Lu adalah Bot Kustom. Ikuti aturan ini apa adanya.';
    const { chatWithHeru } = await import('../src/modules/ai/heru/heru.service.js');
    await chatWithHeru(fakeDb(), 'halo', undefined, { system_prompt: custom });

    const messages = bodies[0]?.messages ?? [];
    expect(messages.filter((m: any) => m.role === 'system')).toEqual([{ role: 'system', content: custom }]);
  });

  it('does not fall back to another provider when its keys are rate-limited', async () => {
    vi.resetModules();
    process.env.HERMES_API_KEYS = 'k1';
    let calls = 0;
    vi.stubGlobal('fetch', async () => {
      calls++;
      return new Response(JSON.stringify({ error: { message: 'rate limit' } }), {
        status: 429,
        headers: { 'content-type': 'application/json' },
      });
    });

    const { chatWithHeru } = await import('../src/modules/ai/heru/heru.service.js');
    await expect(chatWithHeru(fakeDb(), 'halo', undefined)).rejects.toMatchObject({ code: 'HERMES_ALL_KEYS_EXHAUSTED' });
    // A second provider would have answered successfully after the retries.
    expect(calls).toBeLessThan(10);
  });

  it('heru only imports the one provider rotator', () => {
    const src = readFileSync(SRC, 'utf8');
    expect(src).not.toMatch(/groqRotator|withGroq|FALLBACK_MODEL/);
    // dist is only meaningful when a build exists; skip the stale build rather
    // than asserting against whatever happened to be there.
    let dist: string;
    try {
      dist = readFileSync(DIST, 'utf8');
    } catch {
      return;
    }
    const distAge = statSync(DIST).mtimeMs;
    if (distAge < statSync(SRC).mtimeMs) return; // built before the change
    expect(dist).not.toMatch(/groqRotator|withGroq/);
  });
});
