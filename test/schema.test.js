// Checks that the setup flow (db/schema.sql + the test seed) built everything
// the field app depends on, and that the AI driver really writes ai_call_log.
// If schema.sql and the field app ever drift apart, this file fails first.
import { afterAll, expect, it } from 'vitest';
import { describeDb, hasTestDb } from './helpers/db.js';
import poolModule from '../db/pool.js';
import aiModule from '../lib/ai.js';

const { pool, query } = poolModule;
const { createAi, AiUnavailableError } = aiModule;

// The tables the field app reads or writes (plan §0 contracts table + §3).
const FIELD_TABLES = [
  'app_user', 'project', 'business', 'pillar', 'field_session', 'field_entry',
  'business_metric', 'story', 'story_consent', 'photo', 'photo_consent',
  'consent_record', 'sync_log', 'sync_conflict', 'alert', 'alert_rule',
  'coach_question', 'coach_question_card', 'playbook_card', 'playbook_card_text',
  'ai_call_log', 'ai_job', 'audit_log', 'project_supporter',
];
const VIEWS = ['v_public_results', 'v_map_points', 'v_public_photos'];

describeDb('schema.sql setup flow', () => {
  afterAll(async () => {
    if (hasTestDb && pool) await pool.end();
  });

  it('has every table the field app uses', async () => {
    const { rows } = await query(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name = ANY($1)`,
      [FIELD_TABLES]
    );
    expect(rows.map((r) => r.table_name).sort()).toEqual([...FIELD_TABLES].sort());
  });

  it('has the public views', async () => {
    const { rows } = await query(
      `SELECT table_name FROM information_schema.views WHERE table_schema = 'public' AND table_name = ANY($1)`,
      [VIEWS]
    );
    expect(rows.map((r) => r.table_name).sort()).toEqual([...VIEWS].sort());
  });

  it('has the four entry-level alert rules the sync API writes (plan §3.3)', async () => {
    const { rows } = await query(
      `SELECT rule_key FROM alert_rule WHERE rule_key = ANY($1)`,
      [['entry_gps_far', 'revenue_spike', 'duplicate_photo', 'photo_missing_consent']]
    );
    expect(rows).toHaveLength(4);
  });

  it('loaded the test seed: one agent, one editor, two projects, two businesses', async () => {
    // Look up the seed's own rows: other test files may add users of their
    // own (they share one database), so counting all users would be flaky.
    const users = await query(
      `SELECT email, role FROM app_user WHERE email IN ('agent@example.org', 'editor@example.org') ORDER BY role`
    );
    expect(users.rows.map((r) => r.role)).toEqual(['editor', 'field']);
    const counts = await query(`SELECT (SELECT COUNT(*) FROM project)::int AS p, (SELECT COUNT(*) FROM business)::int AS b`);
    expect(counts.rows[0]).toEqual({ p: 2, b: 2 });
  });

  it('requires every business to belong to a project', async () => {
    const linked = await query(
      `SELECT b.slug, p.slug AS project FROM business b JOIN project p USING (project_id) ORDER BY b.slug`);
    expect(linked.rows).toEqual([
      { slug: 'test-bakery', project: 'test-market-vendors' },
      { slug: 'test-sewing-group', project: 'test-market-vendors' },
    ]);
    await expect(query(
      `INSERT INTO business (pillar_id, name, slug) VALUES (1, 'Orphan', 'orphan-biz')`
    )).rejects.toThrow(/project_id/);
  });

  it('writes one ai_call_log row per Coach call, including failures', async () => {
    await query(`DELETE FROM ai_call_log`);

    // Default onCall = the real ai_call_log insert.
    const ok = await createAi({ driver: 'fake', inputPerMTok: 1, outputPerMTok: 5 })
      .complete({ feature: 'coach_answer', prompt: 'How should I price bread?' });
    expect(ok.callRecord.call_id).toBeGreaterThan(0);

    await expect(
      createAi({ driver: 'fake', failFeatures: 'coach_answer' }).complete({ feature: 'coach_answer', prompt: 'x' })
    ).rejects.toBeInstanceOf(AiUnavailableError);
    await expect(
      createAi({ driver: 'fake', failFeatures: 'timeout' }).complete({ feature: 'coach_answer', prompt: 'x' })
    ).rejects.toBeInstanceOf(AiUnavailableError);

    const { rows } = await query(
      `SELECT feature, model_id, status, input_tokens > 0 AS has_tokens, cost_usd IS NOT NULL AS has_cost, error_message
         FROM ai_call_log ORDER BY call_id`
    );
    expect(rows.map((r) => r.status)).toEqual(['ok', 'error', 'timeout']);
    expect(rows[0]).toMatchObject({ feature: 'coach_answer', model_id: 'fake-model', has_tokens: true, has_cost: true });
    expect(rows[1].error_message).toMatch(/Fake AI failure/);
  });
});
