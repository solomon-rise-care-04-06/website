// Checks that the setup flow (schema.sql + field app additions) built
// everything the field app depends on. If Frankie's base schema and the
// additions ever drift apart, this is the first test to fail.
import { afterAll, expect, it } from 'vitest';
import { describeDb, hasTestDb } from './helpers/db.js';
import poolModule from '../db/pool.js';

const { pool, query } = poolModule;

const FIELD_TABLES = [
  'consent_record', 'story', 'photo_consent', 'story_consent', 'sync_conflict',
  'playbook_card', 'playbook_card_text', 'ai_digest', 'field_session', 'sync_log',
  'entry_ai', 'ai_job', 'project_supporter',
];
const VIEWS = ['v_public_results', 'v_map_points', 'v_public_photos'];

describeDb('field app schema', () => {
  afterAll(async () => {
    if (hasTestDb && pool) await pool.end();
  });

  it('has every field app table', async () => {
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

  it('allows the field role', async () => {
    await query(`INSERT INTO app_user (email, role) VALUES ('schema-test@example.org', 'field')`);
    const { rows } = await query(`SELECT role FROM app_user WHERE email = 'schema-test@example.org'`);
    expect(rows[0].role).toBe('field');
  });
});
