// Password + authenticator-code check shared by /admin login and /field login.
//
// >>> STUB. Owner: Heidi. <<<
// Heidi's admin login (routes/admin.js) will use bcrypt + otplib. Until she
// fills this in, the field app calls this stub so Phase 1 can be built and
// tested. The SIGNATURE is the contract; only the body should change:
//
//   verifyPasswordAndTotp(email, password, code)
//     -> { user_id, full_name, role }   when all three are right and the
//                                        account is active
//     -> null                           for ANY failure (unknown email, wrong
//                                        password, wrong code, inactive). One
//                                        answer for all of them, so a caller
//                                        can't tell which email addresses exist.
//
// Stub behaviour, so it can never ship as an open door:
//   * only works when NODE_ENV is 'development' or 'test' AND
//     FIELD_STUB_PASSWORD is set; otherwise it throws
//   * accepts FIELD_STUB_PASSWORD as every user's password and 000000 as the code
//   * still looks the user up in app_user, so roles and is_active are real
const crypto = require('crypto');
const { query } = require('../db/pool');

async function verifyPasswordAndTotp(email, password, code) {
  const env = process.env.NODE_ENV;
  const stubPassword = process.env.FIELD_STUB_PASSWORD;
  if (!['development', 'test'].includes(env) || !stubPassword) {
    throw new Error('verifyPasswordAndTotp is a stub (lib/auth.js) and is disabled outside development/test.');
  }

  const { rows } = await query(
    `SELECT user_id, full_name, role FROM app_user WHERE email = $1 AND is_active`,
    [String(email || '')]
  );
  // Constant-time comparisons, the way the real bcrypt check would behave.
  const passOk = safeEqual(String(password || ''), stubPassword);
  const codeOk = safeEqual(String(code || ''), '000000');
  if (!rows[0] || !passOk || !codeOk) return null;
  return rows[0];
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

module.exports = { verifyPasswordAndTotp };
