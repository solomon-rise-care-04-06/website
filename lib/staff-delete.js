// Deleting staff accounts (Staff page, admin only). Owner: Michael, Dec 2026.
//
// Meant for clearing out test accounts. An account can only be deleted when
// nothing it did is on record: about 40 tables point at app_user (field
// entries, reviews, approvals, newsletters, CRM notes...) without ON DELETE
// CASCADE, so Postgres itself refuses the DELETE (23503) for anyone with
// real work, and that account is kept. Staff are told to disable those
// instead, which keeps the history readable.
//
// What goes with a deleted account:
//   - its field phone sign-ins (field_session) and staff browser sessions;
//   - staff_pillar_focus and similar rows already ON DELETE CASCADE;
//   - audit_log rows it made stay exactly as written (the log is
//     append-only, #51; migration 011 removed audit_log's foreign key so
//     they don't block the delete). The delete itself is audited with the
//     account's email, name and role, so the log still says who it was.
//
// Each account runs in its own savepoint, so one kept account never stops
// the others. dryRun does the same work and rolls everything back, which is
// how the confirm page knows in advance which accounts will be kept.
const { pool } = require('../db/pool');

const STAFF_ROLES = ['admin', 'editor', 'viewer', 'field'];

async function deleteOne(client, { userId, actorId, ip, hasSessionTable }) {
  const { rows: [user] } = await client.query(
    `SELECT user_id, email, full_name, role FROM app_user WHERE user_id = $1 AND role = ANY($2::text[])`,
    [userId, STAFF_ROLES]);
  if (!user) return { user_id: userId, status: 'missing' };
  await client.query('SAVEPOINT staff_delete');
  try {
    await client.query(`DELETE FROM field_session WHERE user_id = $1`, [userId]);
    await client.query(`DELETE FROM app_user WHERE user_id = $1`, [userId]);
    if (hasSessionTable) {
      await client.query(`DELETE FROM "session" WHERE sess->'user'->>'user_id' = $1::text`, [String(userId)]);
    }
    await client.query(
      `INSERT INTO audit_log (user_id, action, table_name, record_id, details, ip_address)
       VALUES ($1, 'account_delete', 'app_user', $2, $3::jsonb, $4::inet)`,
      [actorId, String(userId), JSON.stringify({ email: user.email, full_name: user.full_name, role: user.role }), ip || null]);
    await client.query('RELEASE SAVEPOINT staff_delete');
    return { ...user, status: 'deleted' };
  } catch (error) {
    await client.query('ROLLBACK TO SAVEPOINT staff_delete');
    if (error.code === '23503') return { ...user, status: 'kept' };
    throw error;
  }
}

// ids: account ids to delete. The signed-in admin's own id is never deleted.
// Returns [{ user_id, email, full_name, role, status }] with status
// 'deleted' | 'kept' (has recorded work) | 'self' | 'missing'.
async function deleteStaff(ids, { actorId, ip, dryRun = false } = {}) {
  const unique = [...new Set(ids.map(Number))].filter((n) => Number.isSafeInteger(n) && n > 0);
  const client = await pool.connect();
  const results = [];
  try {
    await client.query('BEGIN');
    const hasSessionTable = (await client.query(`SELECT to_regclass('public.session') IS NOT NULL AS ok`)).rows[0].ok;
    for (const userId of unique) {
      if (userId === Number(actorId)) {
        results.push({ user_id: userId, status: 'self' });
        continue;
      }
      results.push(await deleteOne(client, { userId, actorId, ip, hasSessionTable }));
    }
    await client.query(dryRun ? 'ROLLBACK' : 'COMMIT');
    return results;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

// Form values arrive as one string or an array of strings.
function idsFrom(value) {
  const list = Array.isArray(value) ? value : value === undefined ? [] : [value];
  return list.map((v) => Number(v)).filter((n) => Number.isSafeInteger(n) && n > 0).slice(0, 200);
}

module.exports = { deleteStaff, idsFrom };
