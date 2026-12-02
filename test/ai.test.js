// AI driver tests. The Anthropic driver is tested with a stand-in client, so
// no API key or network is needed and no money is spent.
import { describe, expect, it } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import aiModule from '../lib/ai.js';

const { createAi, AiUnavailableError } = aiModule;

describe('fake AI driver', () => {
  it('is the default in tests and returns fixed text', async () => {
    const ai = createAi();
    expect(ai.driver).toBe('fake');
    const a = await ai.complete({ feature: 'entry_summary', prompt: 'x' });
    const b = await ai.complete({ feature: 'entry_summary', prompt: 'x' });
    expect(a.text).toBe(b.text);
    expect(a.text).toMatch(/^Fake summary/);
  });

  it('reports every call so it can be written to ai_call_log', async () => {
    const calls = [];
    const ai = createAi({ driver: 'fake', onCall: async (r) => { calls.push(r); return { call_id: 1 }; } });
    const out = await ai.complete({ feature: 'coach_answer', system: 'be brief', prompt: 'How do I price bread?' });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ feature: 'coach_answer', status: 'ok', modelId: 'fake-model' });
    expect(calls[0].inputTokens).toBeGreaterThan(0);
    expect(out.callRecord).toEqual({ call_id: 1 });
  });

  it('can simulate the API being down, and logs the failure', async () => {
    const calls = [];
    const ai = createAi({ driver: 'fake', failFeatures: 'weekly_digest', onCall: async (r) => calls.push(r) });
    await expect(ai.complete({ feature: 'weekly_digest', prompt: 'x' })).rejects.toBeInstanceOf(AiUnavailableError);
    expect(calls[0]).toMatchObject({ status: 'error', feature: 'weekly_digest' });
    // Other features still work: one broken job type doesn't take down the rest.
    await expect(ai.complete({ feature: 'entry_summary', prompt: 'x' })).resolves.toHaveProperty('text');
  });

  it('rejects features ai_call_log would not accept', async () => {
    await expect(createAi().complete({ feature: 'poetry', prompt: 'x' })).rejects.toThrow(/Unknown AI feature/);
  });
});

describe('anthropic AI driver (stand-in client)', () => {
  // Stands in for new Anthropic(): records each request, returns `reply`.
  const standIn = (reply) => {
    const requests = [];
    return {
      requests,
      beta: { messages: { create: async (body, options) => {
        requests.push({ body, options });
        if (reply instanceof Error) throw reply;
        return reply;
      } } },
    };
  };
  const ok = (text = 'A short answer.\nNext step: count today\'s sales.', extra = {}) => ({
    stop_reason: 'end_turn',
    content: [{ type: 'thinking', thinking: '' }, { type: 'text', text }],
    usage: { input_tokens: 1000, output_tokens: 200 },
    ...extra,
  });

  it('sends US-only inference, low effort and server-side fallbacks, and no sampling settings', async () => {
    const client = standIn(ok());
    const ai = createAi({ driver: 'anthropic', client, timeoutMs: 1234 });
    await ai.complete({ feature: 'coach_answer', system: 'You are the SRCA Coach.', prompt: 'How do I price bread?' });
    const { body, options } = client.requests[0];
    expect(body).toMatchObject({
      model: 'claude-opus-5-5',
      system: 'You are the SRCA Coach.',
      messages: [{ role: 'user', content: 'How do I price bread?' }],
      inference_geo: 'us',
      output_config: { effort: 'low' },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      max_tokens: 4000,
    });
    // Removed on current models (a 400), so they must never be sent.
    for (const k of ['temperature', 'top_p', 'top_k']) expect(body).not.toHaveProperty(k);
    expect(options).toEqual({ timeout: 1234 });
  });

  it('model, region and effort come from env-style options', async () => {
    const client = standIn(ok());
    const ai = createAi({ driver: 'anthropic', client, model: 'claude-haiku-5-5', effort: 'medium' });
    expect(ai.modelId).toBe('claude-haiku-5-5');
    await ai.complete({ feature: 'coach_answer', prompt: 'x' });
    expect(client.requests[0].body).toMatchObject({ model: 'claude-haiku-5-5', output_config: { effort: 'medium' } });
  });

  it('returns only the text blocks and works out cost from config prices', async () => {
    const calls = [];
    const ai = createAi({ driver: 'anthropic', client: standIn(ok()), inputPerMTok: 4.4, outputPerMTok: 22,
      onCall: async (r) => { calls.push(r); return null; } });
    const out = await ai.complete({ feature: 'coach_answer', prompt: 'x' });
    expect(out.text).toBe('A short answer.\nNext step: count today\'s sales.');
    expect(out.modelId).toBe('claude-opus-5-5');
    // 1000 * $4.40/M + 200 * $22/M = $0.0088
    expect(out.costUsd).toBeCloseTo(0.0088, 6);
    expect(calls[0]).toMatchObject({ status: 'ok', inputTokens: 1000, outputTokens: 200 });
  });

  it('turns any API error into AiUnavailableError, logged by status and class only', async () => {
    const calls = [];
    const err = new Anthropic.RateLimitError(429, { type: 'error', error: { type: 'rate_limit_error' } }, 'Rate limited', new Headers());
    const ai = createAi({ driver: 'anthropic', client: standIn(err), onCall: async (r) => calls.push(r) });
    const p = ai.complete({ feature: 'coach_answer', prompt: 'secret question text' });
    await expect(p).rejects.toBeInstanceOf(AiUnavailableError);
    await expect(p).rejects.toMatchObject({ timedOut: false, refused: false });
    expect(calls[0]).toMatchObject({ status: 'error', error: 'Anthropic call failed: 429 RateLimitError' });
    expect(calls[0].error).not.toContain('secret question text');
  });

  it('a timeout is logged as "timeout"', async () => {
    const calls = [];
    const ai = createAi({ driver: 'anthropic', client: standIn(new Anthropic.APIConnectionTimeoutError()), onCall: async (r) => calls.push(r) });
    await expect(ai.complete({ feature: 'coach_answer', prompt: 'x' })).rejects.toMatchObject({ timedOut: true });
    expect(calls[0].status).toBe('timeout');
  });

  it('a refusal, an answer cut off at max_tokens, or an empty answer is a failure, not an answer', async () => {
    const refusal = createAi({ driver: 'anthropic', client: standIn(ok('', { stop_reason: 'refusal', content: [] })), onCall: async () => null });
    await expect(refusal.complete({ feature: 'coach_answer', prompt: 'x' })).rejects.toMatchObject({ refused: true });
    const cut = createAi({ driver: 'anthropic', client: standIn(ok('Half an ans', { stop_reason: 'max_tokens' })), onCall: async () => null });
    await expect(cut.complete({ feature: 'coach_answer', prompt: 'x' })).rejects.toMatchObject({ refused: false, message: /max_tokens/ });
    const empty = createAi({ driver: 'anthropic', client: standIn(ok('   ')), onCall: async () => null });
    await expect(empty.complete({ feature: 'coach_answer', prompt: 'x' })).rejects.toThrow(/empty answer/);
  });

  it('needs ANTHROPIC_API_KEY, and the error never shows a key', () => {
    expect(() => createAi({ driver: 'anthropic', apiKey: '' })).toThrow(/ANTHROPIC_API_KEY/);
    // vitest.config.mjs empties the env var, so a real key can't leak into tests.
    expect(process.env.ANTHROPIC_API_KEY).toBe('');
  });

  it('an unknown driver name is refused at start-up', () => {
    expect(() => createAi({ driver: 'nope' })).toThrow(/use fake or anthropic/);
  });
});
