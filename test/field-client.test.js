// Unit tests for the phone-side modules that don't need a browser: entry
// validation and PIN hashing. Node 22 has the same WebCrypto
// (globalThis.crypto.subtle) as Chrome, so pin.js runs here unchanged.
import { describe, expect, it } from 'vitest';
import { validateEntry, validateConsent, needsRevenueConfirm, localToday } from '../public/field/js/validate.js';
import { hashPin, verifyPin, isValidPin } from '../public/field/js/pin.js';
import { backoffDelay, BATCH_SIZE } from '../public/field/js/sync-engine.js';

const base = { entry_type: 'visit', project_id: 1, entry_date: '2026-11-28' };
const opts = { today: '2026-12-01' };

describe('validateEntry', () => {
  it('accepts a minimal visit', () => {
    expect(validateEntry(base, opts)).toEqual({});
  });

  it('needs a project and a date that is not in the future', () => {
    // Both set is as wrong as neither: an entry is about exactly one place.
    expect(validateEntry({ ...base, business_id: 2 }, opts)['f-place']).toBeTruthy();
    expect(validateEntry({ ...base, project_id: null, business_id: 2 }, opts)['f-place']).toBeUndefined();
    const e = validateEntry({ ...base, project_id: null, entry_date: '2026-12-02' }, opts);
    expect(Object.keys(e).sort()).toEqual(['f-date', 'f-place']);
  });

  it('requires a whole, non-negative total for people served (#6)', () => {
    expect(validateEntry({ ...base, entry_type: 'people_served' }, opts)).toHaveProperty('f-people');
    expect(validateEntry({ ...base, entry_type: 'people_served', people_served: -3 }, opts)).toHaveProperty('f-people');
    expect(validateEntry({ ...base, entry_type: 'people_served', people_served: 2.5 }, opts)).toHaveProperty('f-people');
    expect(validateEntry({ ...base, entry_type: 'people_served', people_served: 0 }, opts)).toEqual({});
  });

  it('checks business numbers: business, month, no negatives', () => {
    const e = validateEntry({ ...base, entry_type: 'business_metrics', metrics: { reporting_month: '2027-01-01', revenue_sbd: -1 } }, opts);
    expect(Object.keys(e).sort()).toEqual(['f-month', 'f-place', 'f-revenue_sbd']);
  });

  it('asks "are you sure" above 1,000,000 SBD revenue, without blocking', () => {
    const e = { ...base, entry_type: 'business_metrics', project_id: null, business_id: 1, metrics: { reporting_month: '2026-11-01', revenue_sbd: 1_500_000 } };
    expect(validateEntry(e, opts)).toEqual({});
    expect(needsRevenueConfirm(e)).toBe(true);
  });

  it('needs a story title and text', () => {
    expect(Object.keys(validateEntry({ ...base, entry_type: 'story', story: { title: '', body: '' } }, opts)).sort())
      .toEqual(['f-story-body', 'f-story-title']);
  });

  it('every photo needs a caption and a people answer; "yes" needs consent (#7)', () => {
    const photos = [
      { alt_text: '', has_people: null },
      { alt_text: 'Stall', has_people: true, consent_ids: [] },
      { alt_text: 'Bread', has_people: false },
      { alt_text: 'Group', has_people: true, consent_ids: ['c1'] },
    ];
    expect(Object.keys(validateEntry(base, { ...opts, photos })).sort())
      .toEqual(['f-photo-0-caption', 'f-photo-0-people', 'f-photo-1-people']);
  });

  it('allows at most 5 photos', () => {
    const photos = Array.from({ length: 6 }, () => ({ alt_text: 'x', has_people: false }));
    expect(validateEntry(base, { ...opts, photos })).toHaveProperty('f-photos');
  });

  it('uses the phone’s local date, not UTC (Honiara is UTC+11)', () => {
    // 8 am on Dec 1 in Honiara is still Nov 30 in UTC.
    const morning = new Date(2026, 11, 1, 8, 0, 0);
    expect(localToday(morning)).toBe('2026-12-01');
  });
});

describe('validateConsent', () => {
  it('needs a name and a method; a child needs a guardian', () => {
    expect(Object.keys(validateConsent({ person_name: '', method: 'nope' })).sort()).toEqual(['c-method', 'c-name']);
    expect(validateConsent({ person_name: 'Mere Tagini', method: 'verbal', is_minor: true })).toHaveProperty('c-guardian');
    expect(validateConsent({ person_name: 'Mere Tagini', method: 'thumbprint', is_minor: true, guardian_name: 'John Tagini' })).toEqual({});
  });
});

describe('PIN', () => {
  it('only accepts exactly 4 digits', () => {
    expect(isValidPin('1234')).toBe(true);
    expect(['123', '12345', 'abcd', ''].some(isValidPin)).toBe(false);
  });

  it('stores a salted PBKDF2 hash, never the PIN, and verifies it', async () => {
    const a = await hashPin('2580');
    const b = await hashPin('2580');
    expect(a.pin_hash).not.toContain('2580');
    expect(a.pin_salt).not.toBe(b.pin_salt); // random salt: same PIN, different hash
    expect(a.pin_hash).not.toBe(b.pin_hash);
    expect(await verifyPin('2580', a)).toBe(true);
    expect(await verifyPin('2581', a)).toBe(false);
    expect(await verifyPin('2580', {})).toBe(false);
  });
});

// Retry delays (plan §3.4): 10 s, 30 s, 2 min, 10 min, then every 30 min.
describe('sync engine backoff', () => {
  it('follows the plan’s schedule and stays at 30 min', () => {
    expect([1, 2, 3, 4, 5, 6, 50].map(backoffDelay)).toEqual([10e3, 30e3, 120e3, 600e3, 1800e3, 1800e3, 1800e3]);
    expect(BATCH_SIZE).toBe(25);
  });
});
