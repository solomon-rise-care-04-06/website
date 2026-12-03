// Hash routing (plan §2): #/home, #/new, #/entry/<id>, #/entry/<id>/edit,
// #/coach, #/coach/card/<code>, #/coach/find/<n>, #/me. The hash never reaches the server, so the one cached
// index.html serves every screen, online or offline. (Python equivalent:
// Flask's URL routing, but done in the browser.)
export function parseHash(hash = location.hash) {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  return { name: parts[0] || 'home', params: parts.slice(1) };
}

export function go(path) {
  if (location.hash === `#${path}`) window.dispatchEvent(new HashChangeEvent('hashchange'));
  else location.hash = path;
}

// Mark the current tab for screen readers and sighted users alike
// (aria-current + a visible bar, not colour alone).
export function markTab(name) {
  document.querySelectorAll('#tabs a').forEach((a) => {
    if (a.dataset.tab === name || (name === 'entry' && a.dataset.tab === 'home')) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
}

// Unsaved-changes guard (one screen at a time: the entry form). The form
// registers { userId, isDirty(), isOnScreen(), leave() }; app.js asks it
// before routing away, and calls leave() once the agent really leaves, so
// photo previews are freed only then.
let leaveGuard = null;
export function setLeaveGuard(guard) { leaveGuard = guard; }
export function getLeaveGuard() { return leaveGuard; }

// One-time start values for the next New entry form, e.g. a Coach card's
// "Record the commitment" ({ entry_type, business_id, note }). The form
// takes them once; reopening New entry later starts blank as usual.
let entryPrefill = null;
export function setEntryPrefill(values) { entryPrefill = values; }
export function takeEntryPrefill() { const v = entryPrefill; entryPrefill = null; return v; }
