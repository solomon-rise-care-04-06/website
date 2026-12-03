#!/usr/bin/env node
// Placeholder newsletter about SRCA's three businesses, made by the SAME
// pipeline staff use (lib/newsletter.js createDraft), so it has the standard
// format, every figure links to its source entries (newsletter_source), and
// the AI can recreate it later. Owner: Michael.
//
//   node scripts/create-demo-newsletter.js          built-in template, no AI call, no cost
//   node scripts/create-demo-newsletter.js --real   the live AI driver (ANTHROPIC_API_KEY
//                                                   and ANTHROPIC_MODEL from .env)
// Same pattern as scripts/triage-accuracy.js: without --real it never calls
// the paid API, whatever AI_DRIVER in .env says.
//
// Why the fake driver is told to fail: the fake driver's canned reply is a
// valid (if empty) "AI draft", which would put the business numbers under a
// generic "In numbers" list. Making it fail sends createDraft down its
// documented fallback, the built-in template, which writes the
// "Small businesses" section. Nothing is called, nothing is logged as an AI
// cost, and the result is marked ai_generated = false, which is the truth.
//
// Needs: db/seed/demo_okr_and_newsletter.sql loaded (the approved October
// business numbers for 16-29 November 2026). Uses DATABASE_URL.
//
// It leaves the issue as a DRAFT on purpose. A staff member reviews,
// approves and publishes it at /admin/newsletters: that is also the hand-off
// test of "publish an update". Running it again finds the existing issue
// for the period, says so and exits 0.
require('dotenv').config({ quiet: true });

const PERIOD = Object.freeze({ start: '2026-11-16', end: '2026-11-29' });
const SUBJECT = 'Three SRCA businesses: November update';
// 1-300 characters (lib/newsletter.js LIMITS.summary); checked below.
// Only claims what the draft shows: the pipeline publishes each business's
// people employed and monthly revenue (not hours worked).
const SUMMARY = 'October results from Honiara Bakery, Auki Sewing Co-op and Gizo Coconut Oil: monthly sales and jobs, from field entries SRCA staff checked and approved in late November.';

// The AI factory createDraft should use. Exported for test/demo-seed.test.js.
function makeAiFactory({ real = false, createAi = require('../lib/ai').createAi } = {}) {
  if (real) return (timeoutMs) => createAi({ driver: 'anthropic', timeoutMs });
  return (timeoutMs) => createAi({
    driver: 'fake',
    failFeatures: 'newsletter_draft', // -> the built-in template (see above)
    onCall: async () => null,         // a demo run is not an AI cost worth logging
    timeoutMs,
  });
}

async function run({ argv = process.argv.slice(2), newsletter = require('../lib/newsletter'), db = require('../db/pool'), log = console.log } = {}) {
  const real = argv.includes('--real');
  if (SUMMARY.length < 1 || SUMMARY.length > 300) throw new Error('summary must be 1-300 characters');

  // createDraft is idempotent per period too; asking first gives a clearer
  // message and skips the work.
  const { rows: [existing] } = await db.query(
    'SELECT newsletter_id, status FROM newsletter WHERE period_start = $1 AND period_end = $2', [PERIOD.start, PERIOD.end]);
  if (existing) {
    log(`A newsletter for ${PERIOD.start} to ${PERIOD.end} already exists: id ${existing.newsletter_id} (${existing.status}). Nothing to do.`);
    return { result: 'exists', id: existing.newsletter_id };
  }

  const made = await newsletter.createDraft({
    start: PERIOD.start, end: PERIOD.end, userId: null, ip: null, makeAi: makeAiFactory({ real }),
  });
  if (made.result === 'exists') {
    log(`A newsletter for this period already exists: id ${made.id}. Nothing to do.`);
    return made;
  }
  if (made.result !== 'ok') {
    throw new Error(`createDraft returned "${made.result}"${made.error ? `: ${made.error}` : ''}. Is db/seed/demo_okr_and_newsletter.sql loaded?`);
  }

  // saveDraft rewrites subject, summary AND body, so pass back the body the
  // pipeline just wrote, unchanged: only the subject and summary are ours.
  const { rows: [row] } = await db.query('SELECT body_html FROM newsletter WHERE newsletter_id = $1', [made.id]);
  const saved = await newsletter.saveDraft({ id: made.id, subject: SUBJECT, summary: SUMMARY, body: row.body_html });
  if (saved.result !== 'ok') throw new Error(`saveDraft returned "${saved.result}"${saved.error ? `: ${saved.error}` : ''}`);

  log(`Created draft newsletter id ${made.id}: "${SUBJECT}" (${real ? 'live AI' : 'built-in template, no AI call'}).`);
  log('Review, approve and publish it at /admin/newsletters.');
  return { result: 'ok', id: made.id, aiGenerated: made.aiGenerated };
}

module.exports = { PERIOD, SUBJECT, SUMMARY, makeAiFactory, run };

// On Beanstalk/RDS the database password is in Secrets Manager (DB_SECRET_ARN),
// loaded before the pool exists: the same start-up as scripts/init-db.js and
// scripts/create-first-admin.js. Locally, DATABASE_URL is enough.
async function main() {
  const database = require('../db/pool');
  const { loadDbSecret } = require('../lib/aws-db-secret');
  const credentials = await loadDbSecret();
  if (credentials) database.initializePool(credentials);
  if (!database.pool) throw new Error('Set DB_SECRET_ARN or DATABASE_URL before making the demo newsletter.');
  return run();
}

if (require.main === module) {
  main()
    .then(() => require('../db/pool').pool?.end())
    .catch(async (err) => {
      console.error(err.message);
      await require('../db/pool').pool?.end().catch(() => {});
      process.exit(1);
    });
}
