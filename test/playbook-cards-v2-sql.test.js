// db/seed/playbook_cards_v2.sql, the upgrade RDS gets. Starting from the v1
// cards (test/fixtures/playbook_cards_v1.sql, as on RDS now) with one card
// a staff member edited and one whose Pijin text was approved, it must:
//   * rewrite only the cards nobody on staff touched, and bump their
//     version and updated_at so phones download them;
//   * add the six new cards once;
//   * never touch staff-edited or approved cards, the demo cards or others;
//   * do nothing at all the second time.
// Everything runs in one transaction that is rolled back, so the test
// database keeps only its own test card (field-auth.test.js counts cards).
import fs from 'fs';
import { createRequire } from 'module';
import { afterAll, expect, it } from 'vitest';
import { describeDb } from './helpers/db.js';
import poolModule from '../db/pool.js';
import { parseCard } from '../public/field/js/card-format.js';

const { pool } = poolModule;
const require = createRequire(import.meta.url);
const { CARDS, NEW_CODES } = require('../db/seed/playbook-cards-v2.js');

const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8')
  .replace(/^BEGIN;$/m, '').replace(/^COMMIT;$/m, '');
const V1 = read('./fixtures/playbook_cards_v1.sql');
const V2 = read('../db/seed/playbook_cards_v2.sql');
const FRESH = read('../db/seed/playbook_cards.sql');
const OLD = new Date('2026-01-01T00:00:00Z');

describeDb('playbook_cards_v2.sql (the RDS upgrade)', () => {
  afterAll(async () => { await pool.end(); });

  const snapshot = async (c) => (await c.query(
    `SELECT c.card_code, c.version, c.updated_at, c.updated_by, t.lang, t.title, t.problem_signs, t.what_to_say, t.exercise
       FROM playbook_card c LEFT JOIN playbook_card_text t USING (card_id)
      ORDER BY c.card_code, t.lang`)).rows;
  const byCode = (rows) => {
    const m = new Map();
    for (const r of rows) {
      const e = m.get(r.card_code) || { version: r.version, updated_at: r.updated_at, updated_by: r.updated_by, texts: {} };
      if (r.lang) e.texts[r.lang] = { title: r.title, problem_signs: r.problem_signs, what_to_say: r.what_to_say, exercise: r.exercise };
      m.set(r.card_code, e);
    }
    return m;
  };

  it('updates untouched cards only, adds the new ones, bumps versions, and is a no-op the second time', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(V1);
      const staffId = (await client.query(`SELECT user_id FROM app_user WHERE email = 'editor@example.org'`)).rows[0].user_id;
      // The two demo cards from db/seed.sql (staff-owned, old free text).
      await client.query(
        `INSERT INTO playbook_card (card_code, topic, sort_order, version, updated_by) VALUES ('PRICE-01', 'pricing', 1, 2, $1), ('CASH-02', 'cash_flow', 2, 1, $1)`, [staffId]);
      await client.query(
        `INSERT INTO playbook_card_text (card_id, lang, title, problem_signs, what_to_say, exercise)
         SELECT card_id, 'pis', 'Setem praes', 'Salem lus', 'Iumi ademap kost.', 'Kaontem kost.' FROM playbook_card WHERE card_code = 'PRICE-01'`);
      // A staff member rewrote PB-CSH-02's English in the card editor.
      await client.query(`UPDATE playbook_card_text SET what_to_say = 'Staff wording: save in good weeks.'
                           WHERE lang = 'en' AND card_id = (SELECT card_id FROM playbook_card WHERE card_code = 'PB-CSH-02')`);
      await client.query(`UPDATE playbook_card SET updated_by = $1, version = version + 1 WHERE card_code = 'PB-CSH-02'`, [staffId]);
      // PB-PRC-03's Pijin was approved on /admin/playbook (sets updated_by).
      await client.query(`UPDATE playbook_card_text SET title = replace(title, ' (DRAFT, needs SRCA review.)', '')
                           WHERE lang = 'pis' AND card_id = (SELECT card_id FROM playbook_card WHERE card_code = 'PB-PRC-03')`);
      await client.query(`UPDATE playbook_card SET updated_by = $1, version = version + 1 WHERE card_code = 'PB-PRC-03'`, [staffId]);
      // An untouched card that lost its Pijin row gets it back.
      await client.query(`DELETE FROM playbook_card_text WHERE lang = 'pis' AND card_id = (SELECT card_id FROM playbook_card WHERE card_code = 'PB-TEM-02')`);
      // "Last synced" for every phone: before this upgrade.
      await client.query(`UPDATE playbook_card SET updated_at = $1`, [OLD]);

      const before = byCode(await snapshot(client));
      await client.query(V2);
      const after = byCode(await snapshot(client));

      // 30 PB cards now, plus the test card and the two demo cards.
      expect([...after.keys()].filter((k) => k.startsWith('PB-'))).toHaveLength(30);
      expect(after.size).toBe(33);

      const PROTECTED = ['PB-CSH-02', 'PB-PRC-03', 'PRICE-01', 'CASH-02', 'T-PRICE'];
      for (const code of PROTECTED) expect(after.get(code), code).toEqual(before.get(code));

      for (const card of CARDS) {
        const a = after.get(card.code);
        if (PROTECTED.includes(card.code)) continue;
        // v2 text in both languages, readable by the phone's parser.
        expect(a.texts, card.code).toEqual(card.texts);
        expect(parseCard(a.texts.en).v2, card.code).toBe(true);
        if (NEW_CODES.includes(card.code)) {
          expect(before.has(card.code)).toBe(false);
          expect(a.version, card.code).toBe(1);
        } else {
          expect(a.version, card.code).toBe(before.get(card.code).version + 1);
          expect(a.updated_at.getTime(), card.code).toBeGreaterThan(OLD.getTime());
        }
      }

      // What a phone that last synced before the upgrade downloads: every
      // card except the protected ones (bootstrap's "updated_at > since").
      const since = new Date('2026-06-01T00:00:00Z');
      const fetched = [...after].filter(([, v]) => v.updated_at > since).map(([k]) => k).sort();
      expect(fetched).toEqual(CARDS.map((c) => c.code).filter((c) => !PROTECTED.includes(c)).sort());

      // Second run: nothing changes, nothing is bumped.
      await client.query(V2);
      expect(byCode(await snapshot(client))).toEqual(after);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('on a database with no PB cards it adds all 30, the same as the fresh seed file', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(V2);
      const viaUpgrade = byCode(await snapshot(client));
      await client.query('ROLLBACK');
      await client.query('BEGIN');
      await client.query(FRESH);
      await client.query(FRESH); // safe to run twice
      const viaFresh = byCode(await snapshot(client));
      const texts = (m) => Object.fromEntries([...m].map(([k, v]) => [k, v.texts]));
      expect(texts(viaUpgrade)).toEqual(texts(viaFresh));
      expect([...viaFresh.keys()].filter((k) => k.startsWith('PB-'))).toHaveLength(30);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
