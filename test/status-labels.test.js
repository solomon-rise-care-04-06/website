// lib/status-labels.js: a capitalised label (one word, bar two CRM names) for every status;
// unknown values are capitalised, nothing logged; tables use it.
import { describe, expect, it, vi } from 'vitest';
import labels from '../lib/status-labels.js';

const { statusLabel, LABELS } = labels;

describe('statusLabel', () => {
  it.each([
    ['draft', 'Draft'], ['published', 'Published'], ['on_news', 'Published'], ['sent', 'Sent'],
    ['pending', 'Pending'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['new', 'New'],
    ['contacted', 'Contacted'], ['closed', 'Closed'], ['in_conversation', 'In conversation'],
    ['partner_donor', 'Partner/Donor'], ['submitted', 'Submitted'], ['open', 'Open'], ['startup', 'Startup'],
  ])('%s -> %s', (value, label) => {
    expect(statusLabel(value)).toBe(label);
  });

  it('every mapped label starts with a capital; one word except the CRM names from the brief', () => {
    const crmNames = ['In conversation', 'Partner/Donor'];
    for (const label of Object.values(LABELS)) {
      expect(label).toMatch(crmNames.includes(label) ? /^[A-Z]/ : /^[A-Z][a-z]+$/);
    }
  });

  it('unknown values: first letter capitalised, underscores to spaces, nothing logged', () => {
    const log = vi.spyOn(console, 'log');
    const warn = vi.spyOn(console, 'warn');
    const error = vi.spyOn(console, 'error');
    expect(statusLabel('mystery')).toBe('Mystery');
    expect(statusLabel('needs_more_work')).toBe('Needs more work');
    expect(statusLabel('')).toBe('');
    expect(statusLabel(null)).toBe('');
    expect(statusLabel('toString')).toBe('ToString');   // not the Object prototype's
    expect(log).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
