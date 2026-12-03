// Screens other than the entry form (plan §4): sign in, set PIN, unlock,
// switch user, home, entry detail, me. (The Coach is in coach.js.)
import { h, render, field, showErrors, announce, formatDate, formatBytes, confirmDialog } from './ui.js';
import * as store from './db.js';
import { api } from './api.js';
import { hashPin, verifyPin, isValidPin, MAX_PIN_FAILS } from './pin.js';
import { ENTRY_TYPES } from './validate.js';
import { onWifi } from './sync-engine.js';

// ---------------------------------------------------------------------------
// Sign in (needs signal) -> Set PIN
// ---------------------------------------------------------------------------
export function signInScreen({ onSignedIn, message = null }) {
  const email = h('input', { type: 'email', autocomplete: 'username', inputmode: 'email', required: true });
  const password = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  let code;
  const heading = h('h1', {}, 'Sign in');
  const hint = h('p', {}, 'You need signal to sign in the first time. After that, the app works with no signal.');
  const status = h('p', { class: 'srca-error', id: 'signin-error', role: 'alert' });
  const submit = h('button', { type: 'submit', class: 'srca-button big' }, 'Sign in');
  const back = h('button', {
    type: 'button',
    class: 'srca-button srca-button--secondary field-sign-in-back',
    onclick: () => {
      password.value = '';
      signInScreen({ onSignedIn, message });
    },
  }, 'Back to sign in');

  const form = h('form', {
    novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      if (submit.disabled) return;
      status.textContent = '';
      const errors = {};
      if (code) {
        if (!/^\d{6}$/.test(code.value.trim())) errors['s-code'] = 'Enter the 6-digit code from your authenticator app.';
      } else {
        if (!email.value.trim()) errors['s-email'] = 'Enter your email.';
        if (!password.value) errors['s-password'] = 'Enter your password.';
      }
      if (!showErrors(form, errors)) return;
      if (!navigator.onLine) {
        status.textContent = 'You need signal to sign in.';
        return;
      }
      submit.disabled = true;
      back.disabled = true;
      try {
        const res = await api('/login', {
          method: 'POST',
          body: {
            email: email.value.trim(), password: password.value,
            ...(code ? { code: code.value.trim() } : { prompt_for_code: true }),
            device_id: await store.deviceId(),
            // Shown on Heidi's field-staff page to tell phones apart.
            device_label: (navigator.userAgentData?.platform || navigator.platform || 'Phone').slice(0, 60),
          },
        });
        if (res.code_required) {
          heading.textContent = 'Verify sign in';
          hint.hidden = true;
          submit.textContent = 'Verify and sign in';
          code = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, required: true });
          form.replaceChildren(
            field({ id: 's-code', label: 'Authenticator code', hint: 'Enter the 6-digit code from your authenticator app.', input: code }),
            status, submit, back);
          code.focus();
          return;
        }
        const old = await store.getUser(res.user.user_id);
        // Keep the old record (other fields), replace the token. The PIN is
        // set fresh after every sign-in.
        const user = { ...old, ...res.user, token: res.token, session_id: res.session_id, pin_hash: null, pin_salt: null, pin_fails: 0 };
        await store.putUser(user);
        await store.setCurrentUserId(user.user_id);
        password.value = '';
        if (code) code.value = '';
        onSignedIn(user);
      } catch (err) {
        if (err.code === 'bad_credentials') {
          if (code) {
            code.value = '';
            showErrors(form, { 's-code': 'That code was not accepted. Try the latest code from your authenticator app.' });
          } else {
            status.textContent = 'Email or password is incorrect.';
          }
        } else {
          status.textContent = err.message;
        }
      } finally {
        submit.disabled = false;
        back.disabled = false;
      }
    },
  },
  field({ id: 's-email', label: 'Email', input: email }),
  field({ id: 's-password', label: 'Password', input: password }),
  status,
  submit);

  render(h('div', { class: 'field-sign-in-page' },
    heading,
    message ? h('div', { class: 'banner alert', role: 'alert' }, h('p', {}, message)) : null,
    hint,
    form,
    // Cached by the service worker so it opens offline (plan §4).
    h('p', {}, h('a', { href: '/privacy' }, 'Privacy policy'))));
}

export function setPinScreen({ user, onDone }) {
  const pin = h('input', { type: 'password', inputmode: 'numeric', autocomplete: 'new-password', maxlength: 4, class: 'pin-input' });
  const again = h('input', { type: 'password', inputmode: 'numeric', autocomplete: 'new-password', maxlength: 4, class: 'pin-input' });
  const form = h('form', {
    novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      const errors = {};
      if (!isValidPin(pin.value)) errors['p-pin'] = 'The PIN must be exactly 4 numbers.';
      else if (pin.value !== again.value) errors['p-again'] = 'The two PINs don’t match.';
      if (!showErrors(form, errors)) return;
      Object.assign(user, await hashPin(pin.value), { pin_fails: 0 });
      pin.value = ''; again.value = '';
      await store.putUser(user);
      announce('PIN set.');
      onDone(user);
    },
  },
  field({ id: 'p-pin', label: 'Choose a 4-number PIN', hint: 'You’ll use it to open the app, even with no signal. It never leaves this phone.', input: pin }),
  field({ id: 'p-again', label: 'Type the PIN again', input: again }),
  h('button', { type: 'submit', class: 'srca-button big' }, 'Set PIN'));
  render(h('div', { class: 'field-pin-setup' },
    h('h1', {}, `Welcome, ${user.full_name}`),
    form));
}

// ---------------------------------------------------------------------------
// Unlock: drawn in the #lock overlay so the screen underneath survives.
// ---------------------------------------------------------------------------
export function showLock({ user, onUnlock, onSignedOut, onSwitch }) {
  const lockEl = document.getElementById('lock');
  const lockedContent = document.querySelectorAll('.skip-link, .topbar, #main');
  function setLocked(locked) {
    lockEl.hidden = !locked;
    lockedContent.forEach((element) => { element.inert = locked; });
  }
  const pin = h('input', { type: 'password', inputmode: 'numeric', autocomplete: 'off', maxlength: 4, class: 'pin-input' });
  const form = h('form', {
    novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      const ok = isValidPin(pin.value) && (await verifyPin(pin.value, user));
      pin.value = '';
      if (ok) {
        user.pin_fails = 0;
        await store.putUser(user);
        setLocked(false);
        lockEl.replaceChildren();
        onUnlock(user);
        return;
      }
      user.pin_fails = (user.pin_fails || 0) + 1;
      if (user.pin_fails >= MAX_PIN_FAILS) {
        // 5 wrong PINs: sign out ON THIS PHONE (forget the token and PIN)
        // but keep the agent's unsynced entries; they sync after the agent
        // signs in again (plan §3.2).
        Object.assign(user, { token: null, pin_hash: null, pin_salt: null, pin_fails: 0 });
        await store.putUser(user);
        setLocked(false);
        onSignedOut('Too many wrong PINs, so you were signed out. Your saved entries are still on this phone. Sign in again to continue.');
        return;
      }
      await store.putUser(user);
      showErrors(form, { 'u-pin': `Wrong PIN. ${MAX_PIN_FAILS - user.pin_fails} tries left before you are signed out.` });
    },
  },
  field({ id: 'u-pin', label: 'Enter your PIN to open the app.', input: pin }),
  h('div', { class: 'lock-actions' },
    h('button', { type: 'submit', class: 'srca-button' }, 'Enter'),
    h('button', {
      type: 'button',
      class: 'srca-button srca-button--secondary',
      onclick: () => {
        setLocked(false);
        onSwitch();
      },
    }, 'Not you? Switch user')));

  lockEl.replaceChildren(h('div', { class: 'lock-panel' },
    h('h1', { id: 'lock-title', tabindex: '-1' }, `Hello, ${user.full_name}`),
    form));
  // Keep the app and its navigation out of the tab order while it is locked.
  setLocked(true);
  pin.focus();
}

export async function switchUserScreen({ onPick, onNewSignIn }) {
  const users = (await store.allUsers()).filter((u) => u.token && u.pin_hash);
  render(
    h('h1', {}, 'Who is using the phone?'),
    h('p', {}, 'Each agent’s entries stay separate and are never deleted when you switch.'),
    h('div', { class: 'stack' },
      users.map((u) => h('button', { type: 'button', class: 'srca-button srca-button--secondary big', onclick: () => onPick(u) }, u.full_name)),
      h('button', { type: 'button', class: 'srca-button big', onclick: onNewSignIn }, 'Sign in another agent')));
}

// ---------------------------------------------------------------------------
// Home
// ---------------------------------------------------------------------------
export const STATUS = {
  local: { cls: 'local', text: 'On this phone' },
  sent: { cls: 'sent', text: 'Sent' },
  approved: { cls: 'approved', text: 'Approved, now on the map' },
  rejected: { cls: 'rejected', text: 'Needs fixing' },
  conflict: { cls: 'conflict', text: 'Reviewer is checking a conflict' },
  // The server refused it (e.g. a place that was deleted): fix and save again.
  invalid: { cls: 'rejected', text: 'Not accepted, needs fixing' },
};
export function statusOf(e) {
  if (e.sync_state === 'conflict') return STATUS.conflict;
  if (e.sync_state === 'local' && e.last_error) return STATUS.invalid;
  if (e.sync_state === 'locked' || e.server_status?.status === 'approved') return STATUS.approved;
  if (e.server_status?.status === 'rejected' && e.sync_state !== 'local') return STATUS.rejected;
  if (e.sync_state === 'local') return STATUS.local;
  return STATUS.sent;
}
const pill = (st) => h('span', { class: `srca-badge pill ${st.cls}` }, st.text);

export async function bannerText(user, { syncing = false, lastError = null } = {}) {
  const { entriesWaiting, photosWaiting, needsAttention } = await store.queueCounts(user.user_id);
  const { wifi_only_photos: wifiOnly } = await store.getSettings();
  const plural = (n, w) => `${n} ${n === 1 ? w : w.replace(/y$/, 'ie') + 's'}`; // entry -> entries
  if (syncing) return { cls: '', text: 'Syncing…' };
  if (needsAttention) return { cls: 'alert', text: `${plural(needsAttention, 'entry')} need${needsAttention === 1 ? 's' : ''} your attention` };
  if (entriesWaiting || photosWaiting) {
    const parts = [];
    if (entriesWaiting) parts.push(plural(entriesWaiting, 'entry'));
    if (photosWaiting) parts.push(plural(photosWaiting, 'photo'));
    // Plan §3.4: "4 photos waiting for Wi-Fi" when only photos are left and
    // the Wi-Fi-only setting is holding them back.
    if (!entriesWaiting && wifiOnly && !onWifi() && navigator.onLine) {
      return { cls: 'warn', text: `${plural(photosWaiting, 'photo')} waiting for Wi-Fi` };
    }
    const where = !navigator.onLine ? ' · No signal' : lastError ? ' · Will try again soon' : '';
    return { cls: 'warn', text: `${parts.join(' and ')} waiting${where}` };
  }
  return { cls: '', text: 'All synced' };
}

export async function homeScreen({ user, onSyncNow, syncState }) {
  const entries = await store.entriesFor(user.user_id);
  const [projects, businesses] = await Promise.all([store.getRef('projects'), store.getRef('businesses')]);
  const placeName = (e) => businesses.find((b) => b.business_id === e.business_id)?.name
    || projects.find((p) => p.project_id === e.project_id)?.name || 'Unknown place';

  const banner = await bannerText(user, syncState);
  const bannerEl = h('div', { class: `banner ${banner.cls}`, id: 'sync-banner' },
    // role=status: TalkBack announces changes to the sync state (plan §4).
    h('p', { role: 'status', id: 'sync-banner-text' }, banner.text),
    h('button', { type: 'button', class: 'srca-button srca-button--secondary', onclick: onSyncNow, disabled: syncState?.syncing }, 'Sync now'));

  const recentEntries = entries.length
    ? h('ul', { class: 'entry-list' }, entries.slice(0, 50).map((e) => h('li', {},
        h('a', { href: `#/entry/${e.entry_id}` },
          h('span', {},
            h('strong', {}, ENTRY_TYPES[e.entry_type]), h('br'),
            h('span', { class: 'meta' }, `${placeName(e)} · ${formatDate(e.entry_date)}`),
            e.server_status?.status === 'rejected' && e.server_status.note ? [h('br'), h('span', { class: 'meta' }, `Reviewer: ${e.server_status.note}`)] : null),
          pill(statusOf(e))))))
    : h('p', {}, 'No entries yet. Choose “New entry” to record your first one.');

  render(h('div', { class: 'field-home' },
    h('div', { class: 'field-home-heading' },
      h('h1', {}, `Hello, ${user.full_name.split(' ')[0]}`),
      h('p', {}, "An entry is one record from your work: a visit, people served, a business's monthly numbers, or a story, with photos if you take them.")),
    h('div', { class: 'field-home-actions' },
      bannerEl,
      h('a', { class: 'srca-button big', href: '#/new' }, 'New entry')),
    h('section', { class: 'field-home-recent', 'aria-labelledby': 'recent-entries-title' },
      h('h2', { id: 'recent-entries-title' }, 'Recent entries'),
      recentEntries)));
}

// Re-draw only the banner (called on sync status changes and online/offline)
// so focus and scroll position on Home aren't disturbed.
export async function refreshBanner(user, syncState) {
  const text = document.getElementById('sync-banner-text');
  if (!text) return;
  const b = await bannerText(user, syncState);
  text.textContent = b.text;
  text.parentElement.className = `banner ${b.cls}`;
  const btn = text.parentElement.querySelector('button');
  if (btn) btn.disabled = !!syncState?.syncing;
}

// ---------------------------------------------------------------------------
// Entry detail
// ---------------------------------------------------------------------------
export async function entryDetailScreen({ user, entryId }) {
  const e = await store.getEntry(entryId);
  if (!e || e.user_id !== user.user_id) {
    render(h('h1', {}, 'Entry not found'), h('a', { class: 'srca-button', href: '#/home' }, 'Back to Home'));
    return;
  }
  const [projects, businesses, photos] = await Promise.all([store.getRef('projects'), store.getRef('businesses'), store.photosForEntry(entryId)]);
  // A business entry has no project_id of its own: its project is the
  // business's (same rule as COALESCE(e.project_id, b.project_id) on the server).
  const business = businesses.find((b) => b.business_id === e.business_id);
  const project = projects.find((p) => p.project_id === (e.project_id ?? business?.project_id));
  const consentIds = new Set([...photos.flatMap((p) => p.consent_ids || []), ...(e.story?.consent_ids || [])]);
  const consents = new Map((await Promise.all([...consentIds].map((id) => store.getConsent(id)))).filter(Boolean).map((c) => [c.consent_id, c]));

  const urls = [];
  const thumb = (p) => {
    if (!p.thumb) return h('span', {});
    const url = URL.createObjectURL(p.thumb);
    urls.push(url);
    return h('img', { src: url, alt: p.alt_text || 'Photo', width: 96, height: 96 });
  };
  window.addEventListener('hashchange', () => urls.forEach((u) => URL.revokeObjectURL(u)), { once: true });

  const st = statusOf(e);
  const editable = !['locked', 'conflict'].includes(e.sync_state);
  const rows = [
    ['Status', pill(st)],
    ['Project', project?.name || '—'],
    business ? ['Business', business.name] : null,
    ['Pillar', (business || project)?.pillar || '—'],
    ['Date', formatDate(e.entry_date)],
    ['Location', e.location_source === 'gps' ? `GPS, ±${e.gps_accuracy_m} m` : 'Project location (approximate)'],
    e.people_served != null ? [e.entry_type === 'people_served' ? 'People served' : 'People present', String(e.people_served)] : null,
    e.note ? [e.entry_type === 'visit' ? 'What happened' : 'Note', e.note] : null,
  ].filter(Boolean);
  const m = e.metrics;

  render(
    h('h1', {}, ENTRY_TYPES[e.entry_type]),
    st === STATUS.rejected ? h('div', { class: 'banner alert' }, h('p', {}, `Reviewer’s note: ${e.server_status.note || '(no note)'}`)) : null,
    // Why the server refused it, in the server's own words (plan §3.3).
    st === STATUS.invalid ? h('div', { class: 'banner alert' },
      h('p', {}, e.last_error.status === 'forbidden'
        ? 'This entry belongs to another agent on the server, so it can’t be sent from here.'
        : `The server didn’t accept this entry: ${(e.last_error.errors || []).map((x) => x.message).join(' ') || 'unknown reason'}. Edit it and save to send it again.`)) : null,
    h('dl', { class: 'kv' }, rows.map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
    m ? [h('h2', {}, `Business numbers, ${m.reporting_month?.slice(0, 7)}`),
      h('dl', { class: 'kv' },
        [['Employees', m.employee_count], ['Hours worked', m.hours_worked], ['Revenue (SBD)', m.revenue_sbd],
          ['Cost of goods (SBD)', m.cogs_sbd], ['Wages (SBD)', m.wages_sbd], ['Other costs (SBD)', m.other_costs_sbd],
          ['Roadblocks (internal)', m.roadblocks]]
          .filter(([, val]) => val !== null && val !== undefined && val !== '')
          .map(([k, val]) => [h('dt', {}, k), h('dd', {}, String(val))]))] : null,
    e.story ? [h('h2', {}, e.story.title), h('p', { lang: e.story.language }, e.story.body),
      e.story.consent_ids?.length ? h('p', {}, `People named: ${e.story.consent_ids.map((id) => consents.get(id)?.person_name).filter(Boolean).join(', ')}`) : null] : null,
    photos.length ? [h('h2', {}, `Photos (${photos.length})`),
      h('div', { class: 'photos' }, photos.map((p) => h('div', { class: 'srca-card photo-item' }, thumb(p),
        h('div', {},
          h('p', {}, p.alt_text),
          h('p', { class: 'srca-help' }, p.has_people
            ? `People: ${(p.consent_ids || []).map((id) => consents.get(id)?.person_name).filter(Boolean).join(', ')}`
            : 'No people in this photo'),
          h('p', { class: 'srca-help' }, p.upload_state === 'done' ? 'Uploaded' : 'Waiting to upload')))))] : null,
    h('div', { class: 'row' },
      editable ? h('a', { class: 'srca-button', href: `#/entry/${e.entry_id}/edit` }, st === STATUS.rejected ? 'Fix and resubmit' : 'Edit') : null,
      !editable ? h('p', {}, e.sync_state === 'locked' ? 'Approved entries can’t be changed.' : 'A reviewer is comparing two versions of this entry. You can’t change it until they finish.') : null,
      h('a', { class: 'srca-button srca-button--secondary', href: '#/home' }, 'Back')));
}

// ---------------------------------------------------------------------------
// Me
// ---------------------------------------------------------------------------
export async function meScreen({ user, onSwitch, onSignOut }) {
  const settings = await store.getSettings();
  const lastSync = await store.getMeta(`last_sync_at:${user.user_id}`);
  const usage = await store.getMeta('data_used', { month: '', bytes: 0 });
  const thisMonth = new Date().toISOString().slice(0, 7);
  const est = navigator.storage?.estimate ? await navigator.storage.estimate() : null;
  const persisted = navigator.storage?.persisted ? await navigator.storage.persisted() : false;

  const wifi = h('input', {
    type: 'checkbox', checked: settings.wifi_only_photos,
    onchange: async (e) => { await store.saveSettings({ wifi_only_photos: e.target.checked }); announce(e.target.checked ? 'Photos will wait for Wi-Fi.' : 'Photos will upload on any connection.'); },
  });
  // Recommend an authenticator once, here only, until the agent dismisses it.
  // mfa_enabled comes from sign-in; older saved users without it get no note.
  const noteKey = `mfa_note_dismissed:${user.user_id}`;
  let mfaNote = null;
  if (user.role === 'field' && user.mfa_enabled === false && !(await store.getMeta(noteKey, false))) {
    mfaNote = h('section', { class: 'banner', 'aria-labelledby': 'mfa-note-title' },
      h('h2', { id: 'mfa-note-title' }, 'Recommended: add an authenticator to protect your account'),
      h('p', {}, 'With an authenticator app, someone who learns your password still can’t sign in as you. To set one up, open solomonrisecare.com/admin/login on any device with signal, sign in with your email and password, and follow “Set up an authenticator”. After that, enter its 6-digit code when you sign in here.'),
      h('button', {
        type: 'button', class: 'srca-button srca-button--secondary',
        onclick: async () => { await store.setMeta(noteKey, true); mfaNote.remove(); announce('Reminder hidden.'); },
      }, 'Dismiss'));
  }

  render(
    h('h1', {}, 'Me'),
    mfaNote,
    h('p', { class: 'large-sage' }, user.full_name),
    h('dl', { class: 'kv' },
      h('dt', {}, 'Role'), h('dd', {}, user.role),
      h('dt', {}, 'Last sync'), h('dd', {}, lastSync ? new Date(lastSync).toLocaleString() : 'Never'),
      h('dt', {}, 'Data used this month'), h('dd', {}, `${formatBytes(usage.month === thisMonth ? usage.bytes : 0)} (estimate)`),
      h('dt', {}, 'Storage used'), h('dd', {}, est ? `${formatBytes(est.usage)}${persisted ? '' : ' (the phone may clear it if storage runs low)'}` : 'Unknown')),
    h('h2', {}, 'Settings'),
    h('label', { class: 'choice' }, wifi, 'Upload photos on Wi-Fi only'),
    h('p', { class: 'srca-help' }, 'Entries still send on mobile data. Photos wait until Wi-Fi.'),
    h('div', { class: 'stack' },
      h('button', { type: 'button', class: 'srca-button srca-button--secondary big', onclick: onSwitch }, 'Switch user'),
      h('button', {
        type: 'button', class: 'srca-button srca-button--secondary big',
        onclick: async () => {
          const { entriesWaiting, photosWaiting } = await store.queueCounts(user.user_id);
          if (entriesWaiting || photosWaiting) {
            const ok = await confirmDialog(
              `You have ${entriesWaiting} entries and ${photosWaiting} photos that haven’t been sent yet. They will stay on this phone and send next time you sign in. Sign out anyway?`,
              { title: 'Not everything is sent', yes: 'Sign out', no: 'Stay signed in' });
            if (!ok) return;
          }
          onSignOut();
        },
      }, 'Sign out')));
}
