// AI driver: AI_DRIVER=fake | bedrock. In the field app it's used by the
// Coach only (plan §7); Heidi's admin AI features may reuse it.
//
// Why a driver: tests must never call a paid API, the demo must survive Bedrock
// being down or not yet approved for our account, and the Coach needs a
// predictable failure to test "unanswered, retry next sync". (Python
// equivalent: an abstract client class with a FakeClient for pytest, the way
// you'd mock boto3.)
//
// What this file does NOT do: decide what data is allowed into a prompt. That
// is lib/scrub.js plus the never-send list in plan §7, applied by lib/coach.js
// before complete() is called. Keeping the two apart means this file can be
// tested without any personal data in the fixtures.
//
// Every call, success or failure, writes one ai_call_log row (plan §7), which
// is where the cost numbers for the AI service sheet come from.
const db = require('../db/pool');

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
  constructor(message, cause, { timedOut = false } = {}) {
    super(message);
    this.name = 'AiUnavailableError';
    this.cause = cause;
    // ai_call_log.status has a separate 'timeout' value. Telling timeouts
    // apart from errors matters for the runbook: timeouts mean "Bedrock is
    // slow, the 15 s cap is working"; errors mean "check model access / IAM".
    this.timedOut = timedOut;
  }
}

// Default logger: one ai_call_log row per call, parameterized SQL through
// db/pool.js. Returns { call_id } so a caller can link its output row to
// the call that produced it. If there's no database (some unit tests), it
// does nothing rather than crash the AI call.
async function logAiCall(record) {
  if (!db.pool) return null;
  const { rows } = await db.query(
    `INSERT INTO ai_call_log (feature, model_id, input_tokens, output_tokens, cost_usd, status, error_message)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING call_id`,
    [record.feature, record.modelId, record.inputTokens, record.outputTokens,
     record.costUsd, record.status, record.error]
  );
  return { call_id: Number(rows[0].call_id) };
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
      // AI_FAKE_FAIL=timeout simulates a call that runs past the time cap.
      if (failFeatures.has('timeout')) {
        throw new AiUnavailableError(`Fake AI timeout for ${feature}`, null, { timedOut: true });
      }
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
        // AbortSignal.timeout() rejects with a TimeoutError.
        const timedOut = err.name === 'TimeoutError' || err.name === 'AbortError';
        throw new AiUnavailableError(`Bedrock call failed: ${err.name || 'Error'}`, err, { timedOut });
      }
      const text = (res.output?.message?.content || []).map((c) => c.text || '').join('').trim();
      if (!text) throw new AiUnavailableError('Bedrock returned an empty answer');
      return { text, inputTokens: res.usage?.inputTokens ?? 0, outputTokens: res.usage?.outputTokens ?? 0 };
    },
  };
}

function createAi(opts = {}) {
  const driverName = opts.driver || process.env.AI_DRIVER || 'fake';
  const rawOnCall = opts.onCall || logAiCall;
  // A failed log write must not turn a good answer into a failure (or, worse,
  // log the same call twice from the catch block below). Log the problem and
  // carry on; the answer matters more to the agent than the cost row.
  const onCall = async (record) => {
    try {
      return await rawOnCall(record);
    } catch (err) {
      console.error('[ai] could not write ai_call_log:', err.message);
      return null;
    }
  };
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
        // onCall returns the logged row ({ call_id }) so whatever the answer is
        // saved into can point back at the ai_call_log row that produced it.
        const logged = await onCall(record);
        return { text: out.text, ...record, callRecord: logged || null };
      } catch (err) {
        const unavailable = err instanceof AiUnavailableError ? err : new AiUnavailableError(err.message, err);
        await onCall({
          feature, modelId: driver.modelId, status: unavailable.timedOut ? 'timeout' : 'error',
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

module.exports = { createAi, logAiCall, AiUnavailableError, FEATURES };
