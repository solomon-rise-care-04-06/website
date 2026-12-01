// AI driver: AI_DRIVER=fake | bedrock.
//
// Why a driver: tests must never call a paid API, the demo must survive Bedrock
// being down or not yet approved for our account, and the job runner (Phase 5)
// needs a predictable failure to test its fallbacks. (Python equivalent: an
// abstract client class with a FakeClient for pytest, the way you'd mock boto3.)
//
// What this file does NOT do: decide what data is allowed into a prompt. That
// is lib/scrub.js plus the never-send list in plan §7, applied by lib/jobs.js
// before complete() is called. Keeping the two apart means this file can be
// tested without any personal data in the fixtures.
//
// Every call, success or failure, is reported through onCall(record). Phase 5
// wires onCall to an INSERT into ai_call_log. It's injected rather than
// hard-coded because ai_call_log is one of Frankie's base tables and its
// columns aren't committed yet (see the Phase 0 notes).

// Allowed values for ai_call_log.feature (schema additions C6). Rejecting
// anything else here catches typos before they become a CHECK violation.
const FEATURES = new Set([
  'triage', 'draft_reply', 'entry_summary', 'supporter_email',
  'weekly_digest', 'newsletter_draft', 'coach_answer',
]);

// Thrown for anything that should trigger the plan §7 fallback (timeout,
// throttling, no model access, AWS outage). Callers check `instanceof`
// instead of parsing AWS error names.
class AiUnavailableError extends Error {
  constructor(message, cause) {
    super(message);
    this.name = 'AiUnavailableError';
    this.cause = cause;
  }
}

// Bedrock bills per token. Prices come from config (USD per million tokens) so
// they can be updated without a code change when AWS changes them. With no
// price set we log cost as null rather than invent a number.
function costUsd(inputTokens, outputTokens, prices) {
  if (prices.inputPerMTok == null || prices.outputPerMTok == null) return null;
  return (inputTokens * prices.inputPerMTok + outputTokens * prices.outputPerMTok) / 1_000_000;
}

// Rough token estimate (about 4 characters per token in English) so the fake
// driver produces realistic-looking ai_call_log rows for the cost sheet demo.
const estimateTokens = (text) => Math.ceil(String(text || '').length / 4);

// ---------------------------------------------------------------------------
// fake driver: fixed text per feature. Deterministic on purpose, so tests can
// assert on the exact output and the demo looks the same every run.
// ---------------------------------------------------------------------------
const FAKE_TEXT = {
  entry_summary: 'Fake summary: the agent recorded progress at this project. Numbers are in the entry.',
  supporter_email: 'Fake supporter update: this month the project reported new results [source: entry 00000000].',
  weekly_digest: 'Fake weekly digest: entries were reviewed this week. See the alert list for details.',
  newsletter_draft: 'Fake newsletter draft: highlights from approved entries go here.',
  coach_answer: 'Fake coach answer based on the matching playbook cards. Next step: write down today\'s sales.',
  triage: 'Fake triage: general inquiry.',
  draft_reply: 'Fake reply draft: thank you for contacting SRCA.',
};

function fakeDriver({ failFeatures }) {
  return {
    name: 'fake',
    modelId: 'fake-model',
    async converse({ feature, system, prompt }) {
      // AI_FAKE_FAIL=all (or a comma list of features) simulates Bedrock being
      // down, so the fallbacks in plan §7 can be demoed and tested.
      if (failFeatures.has('all') || failFeatures.has(feature)) {
        throw new AiUnavailableError(`Fake AI failure for ${feature}`);
      }
      const text = FAKE_TEXT[feature];
      return { text, inputTokens: estimateTokens(system) + estimateTokens(prompt), outputTokens: estimateTokens(text) };
    },
  };
}

// ---------------------------------------------------------------------------
// bedrock driver: the Converse API, which uses the same request shape for
// every model, so switching Haiku versions is only an env var change.
// ---------------------------------------------------------------------------
function bedrockDriver({ modelId, region, client, timeoutMs }) {
  if (!modelId) throw new Error('AI_DRIVER=bedrock needs BEDROCK_MODEL_ID');
  const { BedrockRuntimeClient, ConverseCommand } = require('@aws-sdk/client-bedrock-runtime');
  // maxAttempts 2: one quick SDK retry for a network blip. Longer retries
  // (1/5/30 min) belong to the job runner, which doesn't hold a request open.
  const bedrock = client || new BedrockRuntimeClient({ region, maxAttempts: 2 });

  return {
    name: 'bedrock',
    modelId,
    async converse({ system, prompt, maxTokens }) {
      let res;
      try {
        res = await bedrock.send(
          new ConverseCommand({
            modelId,
            system: system ? [{ text: system }] : undefined,
            messages: [{ role: 'user', content: [{ text: prompt }] }],
            // Low temperature: summaries and emails should report the numbers,
            // not get creative with them.
            inferenceConfig: { maxTokens, temperature: 0.2 },
          }),
          // A hung call must not keep a job "running" forever.
          { abortSignal: AbortSignal.timeout(timeoutMs) }
        );
      } catch (err) {
        throw new AiUnavailableError(`Bedrock call failed: ${err.name || 'Error'}`, err);
      }
      const text = (res.output?.message?.content || []).map((c) => c.text || '').join('').trim();
      if (!text) throw new AiUnavailableError('Bedrock returned an empty answer');
      return { text, inputTokens: res.usage?.inputTokens ?? 0, outputTokens: res.usage?.outputTokens ?? 0 };
    },
  };
}

function createAi(opts = {}) {
  const driverName = opts.driver || process.env.AI_DRIVER || 'fake';
  const onCall = opts.onCall || (async () => {});
  const prices = {
    inputPerMTok: opts.inputPerMTok ?? numOrNull(process.env.AI_PRICE_INPUT_PER_MTOK),
    outputPerMTok: opts.outputPerMTok ?? numOrNull(process.env.AI_PRICE_OUTPUT_PER_MTOK),
  };

  let driver;
  if (driverName === 'fake') {
    const fail = opts.failFeatures ?? (process.env.AI_FAKE_FAIL || '');
    driver = fakeDriver({ failFeatures: new Set(String(fail).split(',').map((s) => s.trim()).filter(Boolean)) });
  } else if (driverName === 'bedrock') {
    driver = bedrockDriver({
      modelId: opts.modelId || process.env.BEDROCK_MODEL_ID,
      region: opts.region || process.env.BEDROCK_REGION || 'ap-southeast-2',
      client: opts.client,
      timeoutMs: opts.timeoutMs || 20_000,
    });
  } else {
    throw new Error(`Unknown AI_DRIVER "${driverName}" (use fake or bedrock)`);
  }

  return {
    driver: driver.name,
    modelId: driver.modelId,

    // One call to the model. Returns { text, modelId, inputTokens, outputTokens,
    // costUsd, latencyMs, callRecord } or throws AiUnavailableError.
    async complete({ feature, system = '', prompt, maxTokens = 400 }) {
      if (!FEATURES.has(feature)) throw new Error(`Unknown AI feature "${feature}"`);
      if (!prompt) throw new Error('prompt is required');

      const started = Date.now();
      try {
        const out = await driver.converse({ feature, system, prompt, maxTokens });
        const record = {
          feature, modelId: driver.modelId, status: 'ok', error: null,
          inputTokens: out.inputTokens, outputTokens: out.outputTokens,
          costUsd: costUsd(out.inputTokens, out.outputTokens, prices),
          latencyMs: Date.now() - started,
        };
        // onCall returns the logged row (e.g. { call_id }) so entry_ai.call_id
        // can point back at the ai_call_log row that produced it.
        const logged = await onCall(record);
        return { text: out.text, ...record, callRecord: logged || null };
      } catch (err) {
        const unavailable = err instanceof AiUnavailableError ? err : new AiUnavailableError(err.message, err);
        await onCall({
          feature, modelId: driver.modelId, status: 'error',
          // ai_call_log.error is short; never log the prompt itself here.
          error: unavailable.message.slice(0, 300),
          inputTokens: 0, outputTokens: 0, costUsd: null, latencyMs: Date.now() - started,
        });
        throw unavailable;
      }
    },
  };
}

function numOrNull(v) {
  if (v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

module.exports = { createAi, AiUnavailableError, FEATURES };
