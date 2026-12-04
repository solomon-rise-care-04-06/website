// AI driver: AI_DRIVER=fake | anthropic. In the field app it's used by the
// Coach (plan §7) and the conflict merge suggestion (lib/conflicts.js);
// Heidi's admin AI features may reuse it.
//
// IS 403 (external API): our call to the Anthropic Messages API. Main
// decisions: every caller has a fallback when the API fails (AiUnavailableError
// below), and staff-facing output (inquiry triage, reply drafts, conflict
// merges) is only a suggestion: staff accept or change it, press Send, or
// press Resolve themselves (lib/crm-ai.js, lib/conflicts.js).
//
// Why a driver: tests must never call a paid API, the demo must survive the
// Anthropic API being down or the key not being set yet, and the Coach needs
// a predictable failure to test "unanswered, retry next sync". (Python
// equivalent: an abstract client class with a FakeClient for pytest, the way
// you'd mock the anthropic package.)
//
// The key: ANTHROPIC_API_KEY only, never in code or git. Locally it's in .env
// (git-ignored). On Beanstalk it's an environment secret: Beanstalk reads it
// from AWS Secrets Manager when an instance starts (docs/runbook.md). Nothing
// in this file logs it.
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
  'weekly_digest', 'newsletter_draft', 'coach_answer', 'conflict_merge',
]);

// Thrown for anything that should trigger the plan §7 fallback (timeout,
// rate limit, bad or missing key, Anthropic outage, a refusal). Callers check
// `instanceof` instead of parsing API error names.
class AiUnavailableError extends Error {
  constructor(message, cause, { timedOut = false, refused = false } = {}) {
    super(message);
    this.name = 'AiUnavailableError';
    this.cause = cause;
    // ai_call_log.status has a separate 'timeout' value. Telling timeouts
    // apart from errors matters for the runbook: timeouts mean "the API is
    // slow, the 15 s cap is working"; errors mean "check the key / status page".
    this.timedOut = timedOut;
    // The model declined this request (stop_reason "refusal"). Retrying the
    // same question gets the same result, so callers shouldn't queue it again.
    this.refused = refused;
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

// Anthropic bills per token. Prices come from config (USD per million tokens)
// so they can be updated without a code change when prices change. With no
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
  // JSON like the real reply (lib/newsletter.js parseAiDraft); the pillar
  // and business slots are left out, so they get template sentences.
  newsletter_draft: JSON.stringify({
    subject: 'Fake newsletter subject', summary: 'Fake newsletter summary.',
    intro: 'Fake newsletter draft: highlights from approved entries go here.',
  }),
  coach_answer: 'Fake coach answer based on the matching playbook cards. Next step: write down today\'s sales.',
  // Triage: JSON like the real reply, from a few keyword rules over the
  // prompt (lib/crm-ai.js), so tests and the CI accuracy run are meaningful.
  triage: (prompt) => fakeTriage(prompt),
  draft_reply: 'Thank you for getting in touch with Solomon Rise and Care. A member of our team will read your message and follow up with you.',
  // JSON, like the real reply. Picks for fields that don't differ are
  // ignored by lib/conflicts.js, so one fixed reply works for any conflict.
  conflict_merge: JSON.stringify({
    summary: 'Fake suggestion: B is newer and fills in more detail. Keep B for the fields that differ, then check the note.',
    keep: 'B',
    picks: { people_served: 'B', note: 'B', entry_date: 'B', location: 'B', revenue_sbd: 'B', hours_worked: 'B', cogs_sbd: 'B', roadblocks: 'B' },
  }),
};

function fakeTriage(prompt) {
  const p = String(prompt);
  const message = (p.split('Message:')[1] || p).toLowerCase();
  const chosen = (p.match(/^Type chosen by the submitter: (\w+)/m) || [])[1] || 'other';
  const spam = /\b(prize|crypto|bitcoin|casino|backlinks?|seo services|click here|winner|forex|cheap pills)\b/.test(message);
  const pillars = [];
  if (/\b(school|schools|book|books|teacher|student|students|literacy|tuition|scholarship|library|mentor|reading)\b/.test(message)) pillars.push('education');
  if (/\b(water|food|health|clinic|shelter|sanitation|tank|tanks|housing|homes?|roof|emergency|cyclone|toilets?)\b/.test(message)) pillars.push('basic-needs');
  if (/\b(business|businesses|jobs?|loans?|market|entrepreneurs?|livelihoods?|employment|skills|apprentice\w*|sewing|bakery)\b/.test(message)) pillars.push('job-creation');
  if (!pillars.length && !spam) pillars.push('education');
  const value = spam ? 'low'
    : /\b(foundation|grant|grants|endowment|board|\d{2,3},000|million|annual budget|multi-year)\b/.test(message) ? 'high'
      : /\b(volunteer|question|small|student|\$?\d{2,3}\b)\b/.test(message) ? 'low' : 'medium';
  const owner = (p.match(/^- Staff (\d+):/m) || [])[1];
  return JSON.stringify({
    type: spam ? 'other' : chosen, pillars: spam ? [] : pillars, value, spam,
    owner_id: spam || !owner ? null : Number(owner), confidence: 0.5, reason: 'Fake triage from keyword rules.',
  });
}

function fakeDriver({ failFeatures }) {
  return {
    name: 'fake',
    modelId: 'fake-model',
    async converse({ feature, system, prompt }) {
      // AI_FAKE_FAIL=all (or a comma list of features) simulates the API being
      // down, so the fallbacks in plan §7 can be demoed and tested.
      // AI_FAKE_FAIL=timeout simulates a call that runs past the time cap.
      if (failFeatures.has('timeout')) {
        throw new AiUnavailableError(`Fake AI timeout for ${feature}`, null, { timedOut: true });
      }
      if (failFeatures.has('all') || failFeatures.has(feature)) {
        throw new AiUnavailableError(`Fake AI failure for ${feature}`);
      }
      const text = typeof FAKE_TEXT[feature] === 'function' ? FAKE_TEXT[feature](prompt) : FAKE_TEXT[feature];
      return { text, inputTokens: estimateTokens(system) + estimateTokens(prompt), outputTokens: estimateTokens(text) };
    },
  };
}

// ---------------------------------------------------------------------------
// anthropic driver: the Messages API through the official SDK.
//   * model: ANTHROPIC_MODEL, default claude-opus-5-5
//   * inference_geo "us": inference runs only in the US (Anthropic bills this
//     at 1.1x). That's what the AI disclosure promises, so keep it.
//   * effort "low": Coach answers are under 120 words; more thinking only
//     adds cost and time inside the 15 s cap. Opus 5.5 always thinks, and
//     thinking counts toward max_tokens, so max_tokens is a roomy ceiling.
//   * fallbacks "default": if the model declines, Anthropic re-runs the same
//     request on a suitable fallback model inside the same call.
// ---------------------------------------------------------------------------
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

function anthropicDriver({ apiKey, model, inferenceGeo, effort, client, timeoutMs }) {
  if (!client && !apiKey) {
    throw new Error('AI_DRIVER=anthropic needs ANTHROPIC_API_KEY (.env locally, a Beanstalk environment secret on AWS)');
  }
  const Anthropic = require('@anthropic-ai/sdk').default;
  // Required here, not at the top of the file, so tests and the fake driver
  // never load the SDK.
  // maxRetries 1: one quick SDK retry for a 429/5xx or network blip. The
  // Coach retries for real on the next sync, without holding a request open.
  const anthropic = client || new Anthropic({ apiKey, maxRetries: 1 });

  return {
    name: 'anthropic',
    modelId: model,
    async converse({ system, prompt, maxTokens }) {
      let res;
      try {
        res = await anthropic.beta.messages.create({
          model,
          max_tokens: maxTokens,
          ...(system ? { system } : {}),
          messages: [{ role: 'user', content: prompt }],
          output_config: { effort },
          inference_geo: inferenceGeo,
          betas: [FALLBACK_BETA],
          fallbacks: 'default',
        }, { timeout: timeoutMs }); // a hung call must not outlive the caller's cap
      } catch (err) {
        const timedOut = err instanceof Anthropic.APIConnectionTimeoutError || err?.name === 'APIConnectionTimeoutError';
        // Status and class name only: enough for the runbook (401 = key,
        // 429 = rate limit, 5xx = outage), and never the prompt or the key.
        const what = [err?.status, err?.constructor?.name || err?.name || 'Error'].filter(Boolean).join(' ');
        throw new AiUnavailableError(`Anthropic call failed: ${what}`, err, { timedOut });
      }
      if (res.stop_reason === 'refusal') {
        throw new AiUnavailableError('Anthropic declined to answer (refusal)', null, { refused: true });
      }
      // A cut-off answer is worse than none: treat it as a failure.
      if (res.stop_reason === 'max_tokens') throw new AiUnavailableError('Anthropic answer hit max_tokens');
      const text = (res.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
      if (!text) throw new AiUnavailableError('Anthropic returned an empty answer');
      return { text, inputTokens: res.usage?.input_tokens ?? 0, outputTokens: res.usage?.output_tokens ?? 0 };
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
  } else if (driverName === 'anthropic') {
    driver = anthropicDriver({
      apiKey: opts.apiKey ?? process.env.ANTHROPIC_API_KEY,
      model: opts.model || process.env.ANTHROPIC_MODEL || 'claude-opus-5-5',
      inferenceGeo: opts.inferenceGeo || process.env.ANTHROPIC_INFERENCE_GEO || 'us',
      effort: opts.effort || process.env.ANTHROPIC_EFFORT || 'low',
      client: opts.client,
      timeoutMs: opts.timeoutMs || 20_000,
    });
  } else {
    throw new Error(`Unknown AI_DRIVER "${driverName}" (use fake or anthropic)`);
  }

  return {
    driver: driver.name,
    modelId: driver.modelId,

    // One call to the model. Returns { text, modelId, inputTokens, outputTokens,
    // costUsd, latencyMs, callRecord } or throws AiUnavailableError.
    async complete({ feature, system = '', prompt, maxTokens = 4000 }) {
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
