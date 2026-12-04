// Unit tests for the phone-side modules that don't need a browser: entry
// validation and PIN hashing. Node 22 has the same WebCrypto
// (globalThis.crypto.subtle) as Chrome, so pin.js runs here unchanged.
import { describe, expect, it } from 'vitest';
import { validateEntry, validateConsent, needsRevenueConfirm, localToday } from '../public/field/js/validate.js';
import { hashPin, verifyPin, isValidPin } from '../public/field/js/pin.js';
import { backoffDelay, BATCH_SIZE, applyServerRow } from '../public/field/js/sync-engine.js';
import { statusOf, STATUS } from '../public/field/js/screens.js';
import { placeMatches, filterPlaces, queryWords, placeKindsFor, filterStatusText, moveActive } from '../public/field/js/place-filter.js';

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

// Bootstrap rows -> the phone's entry record (Phase 4: conflicts).
describe('applyServerRow', () => {
  const mine = { entry_id: 'e1', user_id: 1, entry_type: 'visit', project_id: 3, business_id: null, entry_date: '2026-11-20',
    people_served: 15, note: 'Phone edit', metrics: null, story: null, photo_ids: ['p1'], base_version: 1, sync_state: 'conflict' };

  it('an open conflict shows "Reviewer is checking a conflict" and blocks nothing else', () => {
    const e = applyServerRow({ ...mine, sync_state: 'sent' }, { entry_id: 'e1', version: 2, review_status: 'pending', has_open_conflict: true });
    expect(e.sync_state).toBe('conflict');
    expect(statusOf(e)).toBe(STATUS.conflict);
    expect(STATUS.conflict.text).toBe('Reviewer is checking a conflict');
    expect(e.base_version).toBe(1);
  });

  it('after resolution: normal status, new version, and the server copy replaces the losing content', () => {
    const row = { entry_id: 'e1', version: 3, review_status: 'pending', has_open_conflict: false,
      server_copy: { entry_id: 'e1', version: 3, entry_type: 'visit', project_id: 3, business_id: null, entry_date: '2026-11-20',
        people_served: 10, note: 'Reviewer fix', metrics: null, story: null, photos: [{ photo_id: 'server-photo' }] } };
    const e = applyServerRow(mine, row);
    expect(e).toMatchObject({ sync_state: 'sent', base_version: 3, people_served: 10, note: 'Reviewer fix' });
    expect(statusOf(e)).toBe(STATUS.sent);
    expect(e.photo_ids).toEqual(['p1']);   // photos are never touched
  });

  it('the rejected loser of a pair shows "Needs fixing" with the note', () => {
    const e = applyServerRow(mine, { entry_id: 'e1', version: 1, review_status: 'rejected',
      review_note: 'Replaced during conflict resolution.', has_open_conflict: false });
    expect(statusOf(e)).toBe(STATUS.rejected);
    expect(e.server_status.note).toBe('Replaced during conflict resolution.');
  });

  it('unsent edits on the phone are kept, with the OLD base_version, so the server records a conflict', () => {
    const local = { ...mine, sync_state: 'local' };
    const e = applyServerRow(local, { entry_id: 'e1', version: 3, review_status: 'pending', has_open_conflict: false,
      server_copy: { note: 'Reviewer fix', people_served: 10 } });
    expect(e).toMatchObject({ sync_state: 'local', base_version: 1, note: 'Phone edit', people_served: 15 });
  });
});

describe('"Search projects and businesses" matching (place-filter.js)', () => {
  const GROUPS = [
    { label: 'Projects', options: [
      { value: 'p:1', text: 'Auki Water Tanks' },
      { value: 'p:2', text: 'Honiara School Literacy' },
    ] },
    { label: 'Businesses', options: [
      { value: 'b:1', text: 'Auki Sewing Co-op (Auki Water Tanks)' },
      { value: 'b:2', text: 'Tausinga Bakery (Honiara Market)' },
    ] },
  ];

  it('matches every typed word anywhere in the name, in any order, ignoring case', () => {
    expect(placeMatches('Auki Water Tanks', 'auki water')).toBe(true);
    expect(placeMatches('Auki Water Tanks', 'water auki')).toBe(true);
    expect(placeMatches('Auki Water Tanks', 'WATER')).toBe(true);
    expect(placeMatches('Auki Water Tanks', 'tank')).toBe(true);          // part of a word
    expect(placeMatches('Auki Water Tanks', 'auki bakery')).toBe(false);  // every word must match
    expect(placeMatches('Auki Water Tanks', '  auki   water  ')).toBe(true);
    expect(placeMatches('Café Lola', 'cafe')).toBe(true);                 // accents ignored
    expect(placeMatches('Auki Water Tanks', '')).toBe(true);              // empty search shows all
    expect(queryWords('  Water  AUKI ')).toEqual(['water', 'auki']);
  });

  it('counts matches, hides a group with no matches, and names the single match', () => {
    const r = filterPlaces(GROUPS, 'water tanks auki');
    expect([...r.visible].sort()).toEqual(['b:1', 'p:1']);  // the business shows its project's name
    expect(r.count).toBe(2);
    expect(r.only).toBeNull();

    const bakery = filterPlaces(GROUPS, 'bakery');
    expect(bakery).toMatchObject({ count: 1, only: 'b:2' });
    expect([...bakery.groupsShown]).toEqual(['Businesses']);  // Projects group hidden

    const none = filterPlaces(GROUPS, 'zzz');
    expect(none).toMatchObject({ count: 0, only: null });
    expect(none.groupsShown.size).toBe(0);

    expect(filterPlaces(GROUPS, '').count).toBe(4);
    expect(filterPlaces([], 'water').count).toBe(0);  // no places at all
  });

  it('business numbers list businesses only: the projects are hidden, whatever is typed', () => {
    expect(placeKindsFor('business_metrics')).toEqual(['b']);
    for (const type of ['visit', 'people_served', 'story']) expect(placeKindsFor(type)).toEqual(['p', 'b']);

    const kinds = placeKindsFor('business_metrics');
    const all = filterPlaces(GROUPS, '', { kinds });
    expect([...all.visible].sort()).toEqual(['b:1', 'b:2']);
    expect([...all.groupsShown]).toEqual(['Businesses']);
    // "auki" matches a project and a business; only the business counts,
    // so it is the single match and gets selected.
    expect(filterPlaces(GROUPS, 'auki', { kinds })).toMatchObject({ count: 1, only: 'b:1' });
    expect(filterPlaces(GROUPS, 'honiara school', { kinds }).count).toBe(0);
    // Without kinds (or for a visit) both groups count, as before.
    expect(filterPlaces(GROUPS, 'auki').count).toBe(2);
    expect(filterPlaces(GROUPS, 'auki', { kinds: placeKindsFor('visit') }).count).toBe(2);
  });

  it('says how many match, visibly, in the agreed wording', () => {
    expect(filterStatusText('', 4)).toBe('');
    expect(filterStatusText('   ', 0)).toBe('');
    expect(filterStatusText('auki', 2)).toBe('2 matches');
    expect(filterStatusText('bakery', 1)).toBe('1 match');
    expect(filterStatusText('zzz', 0)).toBe('No matches. Check the spelling or clear the search.');
  });

  it('moves the combobox\'s active option with the arrow keys, wrapping at the ends', () => {
    const vals = ['p:1', 'p:2', 'b:1'];
    expect(moveActive(vals, null, 1)).toBe('p:1');    // Down with nothing active: first
    expect(moveActive(vals, null, -1)).toBe('b:1');   // Up with nothing active: last
    expect(moveActive(vals, 'p:1', 1)).toBe('p:2');
    expect(moveActive(vals, 'b:1', 1)).toBe('p:1');   // wraps
    expect(moveActive(vals, 'p:1', -1)).toBe('b:1');  // wraps back
    expect(moveActive(vals, 'p:9', 1)).toBe('p:1');   // active one filtered out: start again
    expect(moveActive([], null, 1)).toBeNull();
  });
});
