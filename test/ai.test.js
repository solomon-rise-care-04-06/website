// AI driver tests. The Bedrock driver is tested with a stand-in client, so no
// AWS account or network is needed and no money is spent.
import { describe, expect, it } from 'vitest';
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

  it('can simulate Bedrock being down, and logs the failure', async () => {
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

describe('bedrock AI driver (stand-in client)', () => {
  const okClient = {
    async send(cmd) {
      // Check we build a proper Converse request.
      expect(cmd.input.modelId).toBe('test-haiku');
      expect(cmd.input.messages[0].content[0].text).toBe('Summarize this');
      return {
        output: { message: { content: [{ text: 'A short summary.' }] } },
        usage: { inputTokens: 1000, outputTokens: 200 },
      };
    },
  };

  it('maps the Converse response and works out cost from config prices', async () => {
    const ai = createAi({ driver: 'bedrock', modelId: 'test-haiku', client: okClient, inputPerMTok: 1, outputPerMTok: 5 });
    const out = await ai.complete({ feature: 'entry_summary', prompt: 'Summarize this' });
    expect(out.text).toBe('A short summary.');
    expect(out.inputTokens).toBe(1000);
    // 1000 * $1/M + 200 * $5/M = $0.002
    expect(out.costUsd).toBeCloseTo(0.002, 6);
  });

  it('turns any AWS error into AiUnavailableError so the fallback runs', async () => {
    const throttled = { async send() { const e = new Error('Rate exceeded'); e.name = 'ThrottlingException'; throw e; } };
    const ai = createAi({ driver: 'bedrock', modelId: 'test-haiku', client: throttled });
    await expect(ai.complete({ feature: 'coach_answer', prompt: 'x' })).rejects.toBeInstanceOf(AiUnavailableError);
  });

  it('needs a model id', () => {
    expect(() => createAi({ driver: 'bedrock', modelId: '' })).toThrow(/BEDROCK_MODEL_ID/);
  });
});
