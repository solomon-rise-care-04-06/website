// lib/scrub.js: phone numbers and emails next to punctuation. A number at the
// end of a sentence ("Call 749 1234.") used to get through to the AI, because
// any following comma or full stop stopped the match. Mid-sentence cases and
// the money-amount trade-off are checked here too (more in coach.test.js).
import { describe, expect, it } from 'vitest';
import scrubModule from '../lib/scrub.js';

const { scrub } = scrubModule;
const PUNCT = ['.', ',', ';', ':', ')', '!', '?'];
const PHONES = ['749 1234', '749-1234', '7491234', '+677 749 1234', '677 7491234', '+677 22 123'];
const EMAILS = ['mere.t@gmail.com', 'info@shop.com.sb'];

describe('scrub: punctuation around phone numbers and emails', () => {
  it('removes a phone number before . , ; : ) ! ?', () => {
    for (const phone of PHONES) {
      for (const p of PUNCT) {
        expect(scrub(`Call her on ${phone}${p} Thanks`), `${phone}${p}`).toBe(`Call her on [phone]${p} Thanks`);
      }
    }
  });

  it('removes a phone number at the very end of the text, and inside brackets', () => {
    for (const phone of PHONES) {
      expect(scrub(`Call her on ${phone}`), phone).toBe('Call her on [phone]');
      expect(scrub(`Call her on ${phone}.`), phone).toBe('Call her on [phone].');
      expect(scrub(`Mere (${phone}) asked`), phone).toBe('Mere ([phone]) asked');
    }
    expect(scrub('Phones: 749 1234,749 5678')).toBe('Phones: [phone],[phone]');
  });

  it('still removes phone numbers mid-sentence', () => {
    for (const phone of PHONES) {
      expect(scrub(`Call her on ${phone} please`), phone).toBe('Call her on [phone] please');
    }
    expect(scrub('Account 0012345678901 at the bank.')).toBe('Account [phone] at the bank.');
  });

  it('removes an email before . , ; : ) ! ? and at the end of the text', () => {
    for (const email of EMAILS) {
      for (const p of PUNCT) {
        expect(scrub(`Email ${email}${p} Thanks`), `${email}${p}`).toBe(`Email [email]${p} Thanks`);
      }
      expect(scrub(`Email ${email}`)).toBe('Email [email]');
      expect(scrub(`Email (${email})`)).toBe('Email ([email])');
      expect(scrub(`Email ${email} today`)).toBe('Email [email] today');
    }
  });

  it('keeps money amounts with commas or decimals, prices and dates, also before punctuation', () => {
    for (const text of ['We made SBD 1,500,000.', 'Revenue was 1500000.50, up a lot.', 'Pi is 3.1234567!',
      'Loaves cost 7.50.', 'On 2026-11-20, we sold 200.', 'We sold $1,500 last week, SBD 2000 in October.']) {
      expect(scrub(text), text).toBe(text);
    }
  });

  it('known trade-off (unchanged): a 7-digit amount without commas is read as a phone number, with or without punctuation', () => {
    expect(scrub('We made 1500000 this year')).toBe('We made [phone] this year');
    expect(scrub('We made 1500000.')).toBe('We made [phone].');
    // Not a real amount format either way; erring toward removing.
    expect(scrub('12,3456789')).toBe('12,[phone]');
  });
});
