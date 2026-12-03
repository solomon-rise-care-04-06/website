// Removes personal details from a Coach question before it goes to the AI
// (plan §7, never-send list). Owner: Michael.
//
// Replaced with placeholders:
//   [name]      names from consent_record that THIS agent recorded (people
//               and guardians), whole names and each part of 3+ letters
//   [business]  business names (the AI never learns which business it is)
//   [phone]     +677 numbers, 7-digit local numbers (e.g. 749 1234), and any
//               run of 8+ digits
//   [email]     email addresses
//
// The phone also warns "Don't include names or phone numbers" before sending;
// this is the server-side safety net, so it errs toward removing too much.
// Known trade-off: a 7-digit amount typed without commas (e.g. 1500000) is
// read as a phone number, also when punctuation follows it ("1500000.").
// With commas (1,500,000) or decimals (1500000.50) it's kept. Business
// numbers reach the AI separately, from the database, so the answer still
// has them.

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Letters on either side mean "part of a longer word": Mere must not match
// inside Meremere. Apostrophes count as part of a name (Ta'ake).
const wordRe = (phrase) => new RegExp(`(?<![\\p{L}'’])${escapeRe(phrase).replace(/\s+/g, '\\s+')}(?![\\p{L}'’])`, 'giu');

// People: the whole name and each part ("Rose", "Ramofafia"), since a
// question usually says just one of them. Businesses: the whole name only,
// or "Honiara Bakery" would also wipe "Honiara" and "bakery" from every
// question, and those words are what finds the right cards.
function namePatterns(names, { parts = true } = {}) {
  const phrases = new Set();
  for (const raw of names) {
    const name = String(raw || '').trim();
    if (!name) continue;
    phrases.add(name);
    if (parts) for (const part of name.split(/\s+/)) if (part.replace(/['’]/g, '').length >= 3) phrases.add(part);
  }
  // Longest first, so "Rose Ramofafia" goes as one [name], not two.
  return [...phrases].sort((a, b) => b.length - a.length).map(wordRe);
}

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu;
// +677 (or plain 677) then 5-7 digits with optional spaces/dashes. Only a
// "+" may sit before the 677, so the space before a number is kept.
const PHONE_INTL = /(?<!\d)(?:\+\s?)?677[\s-]?\d(?:[\s-]?\d){4,6}\b/g;
// Solomon Islands mobiles are 7 digits (7xx xxxx / 8xx xxxx); also catch any
// 7-digit group written 3+4 or solid. It must not be part of a longer number,
// so no digit on either side, and no decimal point between digits
// (1234567.89 / 3.1234567 are left alone). Ordinary punctuation after it is
// fine: "Call 749 1234." / "749 1234," / "(749 1234)" are all phone numbers.
// (Before, any comma or full stop after the number let it through.)
const PHONE_LOCAL = /(?<!\d|\d\.)\d{3}[\s-]?\d{4}(?!\d|\.\d)/g;
const LONG_DIGITS = /\d{8,}/g;

function scrub(text, { names = [], businesses = [] } = {}) {
  let out = String(text || '');
  out = out.replace(EMAIL, '[email]');
  out = out.replace(PHONE_INTL, '[phone]');
  out = out.replace(LONG_DIGITS, '[phone]');
  out = out.replace(PHONE_LOCAL, '[phone]');
  for (const re of namePatterns(businesses, { parts: false })) out = out.replace(re, '[business]');
  for (const re of namePatterns(names)) out = out.replace(re, '[name]');
  return out;
}

module.exports = { scrub };
