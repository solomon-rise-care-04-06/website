// lib/alert-labels.js: the review list's one-chip summary and the entry
// page's plain reasons. No database.
import { describe, expect, it } from 'vitest';
import labels from '../lib/alert-labels.js';

const { flagSummary, RULES, labelFor } = labels;

describe('flagSummary', () => {
  it('no alerts and no conflict: not flagged', () => {
    expect(flagSummary([], false)).toMatchObject({ level: null, count: 0, label: 'Not flagged' });
  });

  it('yellow when every alert is yellow; counts and tooltip in plain words', () => {
    const f = flagSummary([
      { rule_key: 'entry_gps_far', severity: 'yellow', message: 'Entry GPS is 7.7 km from Test Bakery.' },
      { rule_key: 'revenue_spike', severity: 'yellow', message: 'Revenue 900 SBD is over 3x last month (200 SBD).' },
    ]);
    expect(f).toMatchObject({ level: 'yellow', count: 2, serious: 0, label: 'Flagged: 2 checks' });
    expect(f.tooltip).toBe('Entry GPS is 7.7 km from Test Bakery.\nRevenue 900 SBD is over 3x last month (200 SBD).');
    expect(f.reasons.map((r) => r.title)).toEqual(['Location far from the place', 'Revenue jumped']);
  });

  it('red when any alert is red, or a conflict is open (counted once)', () => {
    expect(flagSummary([{ rule_key: 'photo_missing_consent', severity: 'red', message: 'm' }, { rule_key: 'entry_gps_far', severity: 'yellow', message: 'g' }]))
      .toMatchObject({ level: 'red', count: 2, serious: 1, label: 'Flagged: 2 checks, 1 serious' });
    expect(flagSummary([], true)).toMatchObject({ level: 'red', count: 1, serious: 1, label: 'Flagged: 1 check, 1 serious' });
    const both = flagSummary([{ rule_key: 'unresolved_conflict', severity: 'red', message: 'Conflict 4.' }], true);
    expect(both.count).toBe(1);
    expect(both.reasons[0]).toMatchObject({ conflict: true, title: 'Two versions of this entry' });
  });

  it('every rule has a title and never shows its key; unknown keys fall back', () => {
    for (const [key, r] of Object.entries(RULES)) {
      expect(r.title).toBeTruthy();
      expect(`${r.title} ${r.action}`).not.toContain(key);
      expect(`${r.title} ${r.action}`).not.toContain(key.replace(/_/g, ' '));
    }
    expect(labelFor('some_new_rule').title).toBe('Needs a check');
    expect(flagSummary([{ rule_key: 'some_new_rule', severity: 'yellow', message: null }]).tooltip).toBe('Needs a check');
  });
});
