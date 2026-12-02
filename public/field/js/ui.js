// Tiny DOM helpers. No framework (plan #17), so this file is our "template
// engine".
//
// h() builds elements with textContent, never innerHTML. Anything an agent
// typed (a note, a person's name) is therefore always shown as text and can
// never run as script: that is our XSS defence, and with the bearer token in
// IndexedDB it matters (plan §3.2). (Python equivalent: Jinja's autoescape,
// except here it's impossible to turn off by accident.)

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on') && typeof value === 'function') {
      el.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === 'class') {
      el.className = value;
    } else if (key === 'dataset') {
      Object.assign(el.dataset, value);
    } else if (key in el && typeof value !== 'string') {
      el[key] = value; // properties like checked, value, disabled
    } else {
      el.setAttribute(key, value === true ? '' : String(value));
    }
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

// Replace an element's contents, using the same rules as h(): nested arrays are
// flattened and null/false are skipped. The browser's own replaceChildren()
// doesn't flatten, so passing it an array prints "[object HTMLElement],..."
// instead of the elements. Use fill() whenever a child might be an array.
export function fill(el, ...children) {
  el.replaceChildren();
  append(el, children);
  return el;
}

// Replace the main screen. Focus moves to the new heading so screen-reader
// and keyboard users land at the top of the new screen (WCAG 2.4.3), the
// same thing a full page load would do.
export function render(...children) {
  const main = document.getElementById('main');
  main.replaceChildren(...children.flat().filter(Boolean));
  const heading = main.querySelector('h1');
  if (heading) {
    heading.setAttribute('tabindex', '-1');
    heading.focus({ preventScroll: false });
  } else {
    main.focus();
  }
  window.scrollTo(0, 0);
}

// Polite live-region message: "Saved on this phone", sync status, etc.
// Clearing first makes repeated identical messages get announced again.
export function announce(message) {
  const live = document.getElementById('live');
  live.textContent = '';
  setTimeout(() => { live.textContent = message; }, 50);
}

let toastTimer;
export function toast(message, action) {
  const el = document.getElementById('toast');
  clearTimeout(toastTimer);
  el.replaceChildren(h('span', {}, message), action ? h('button', { type: 'button', class: 'srca-button', onclick: action.onClick }, action.label) : null);
  el.hidden = false;
  announce(message);
  // Toasts with an action stay until used (no timeout that loses something,
  // WCAG 2.2.1); plain ones go away after 5 s.
  if (!action) toastTimer = setTimeout(() => { el.hidden = true; }, 5000);
}

// Form field with label, optional hint and an error slot, all wired together
// with aria-describedby so TalkBack reads the hint and the error with the
// field (plan §4 "Validation").
export function field({ id, label, hint, input }) {
  const hintId = hint ? `${id}-hint` : null;
  const errId = `${id}-error`;
  input.id = id;
  input.setAttribute('aria-describedby', [hintId, errId].filter(Boolean).join(' '));
  // Ash's shared form classes (components.css). Radio groups (fieldsets)
  // and checkboxes keep their own look; text inputs, selects and textareas
  // get srca-control.
  if (!['checkbox', 'radio'].includes(input.type) && input.tagName !== 'FIELDSET') input.classList.add('srca-control');
  return h('div', { class: 'field srca-field' },
    h('label', { for: id, class: 'srca-label' }, label),
    hint ? h('span', { class: 'srca-help', id: hintId }, hint) : null,
    input,
    h('p', { class: 'srca-error', id: errId }));
}

// Show validation errors next to their fields and move focus to the first
// broken one. errors = { fieldId: 'message' }.
export function showErrors(container, errors) {
  container.querySelectorAll('[aria-invalid]').forEach((el) => el.removeAttribute('aria-invalid'));
  container.querySelectorAll('.srca-error').forEach((el) => { el.textContent = ''; });
  let first = null;
  for (const [id, message] of Object.entries(errors)) {
    const input = container.querySelector(`#${CSS.escape(id)}`);
    const slot = container.querySelector(`#${CSS.escape(id)}-error`);
    if (slot) slot.textContent = message;
    if (input) {
      input.setAttribute('aria-invalid', 'true');
      first = first || input;
    }
  }
  if (first) first.focus();
  return !first;
}

export function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function formatBytes(n) {
  if (!n) return '0 KB';
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

// A small in-page "Are you sure?" (instead of window.confirm, which blocks
// the whole page and looks like a system error to many users).
export function confirmDialog(message, { yes = 'Yes, it’s right', no = 'Let me fix it', title = 'Please check' } = {}) {
  return new Promise((resolve) => {
    const done = (answer) => { dlg.close(); dlg.remove(); resolve(answer); };
    const dlg = h('dialog', { 'aria-labelledby': 'confirm-title' },
      h('h2', { id: 'confirm-title' }, title),
      h('p', {}, message),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'srca-button', onclick: () => done(true) }, yes),
        h('button', { type: 'button', class: 'srca-button srca-button--secondary', onclick: () => done(false) }, no)));
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); done(false); });
    document.body.append(dlg);
    dlg.showModal();
  });
}
