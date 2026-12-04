// New entry / edit entry form (plan §4 screen 4).
//
// One scrolling form; the four type buttons at the top show and hide groups
// of fields (#5). Hidden groups stay in the page, so switching type by
// mistake doesn't wipe what was typed. Only the active type's fields are
// saved.
//
// Nothing here needs a connection. Save writes to IndexedDB and that's it;
// the sync engine sends it later.
import { filterPlaces, filterStatusText, placeKindsFor, pickablePlaces, moveActive } from './place-filter.js';
import { setLeaveGuard } from './router.js';
import { h, render, field, showErrors, announce, formatDate, confirmDialog } from './ui.js';
import * as store from './db.js';
import { startGps } from './gps.js';
import { compressPhoto } from './photo.js';
import { pickConsents } from './consent.js';
import { ENTRY_TYPES, MAX_PHOTOS, validateEntry, needsRevenueConfirm, localToday } from './validate.js';

// keep: what "Add another here" carries over (place, date, location, type
// and the people who gave consent this visit), or what a Coach card's
// "Record the commitment" starts with (type visit, the business, a note).
export async function entryForm({ user, entryId = null, keep = null }) {
  const [projects, businesses] = await Promise.all([store.getRef('projects'), store.getRef('businesses')]);
  if (!projects.length) {
    render(
      h('h1', {}, 'New entry'),
      h('p', {}, 'This phone doesn’t have the project list yet. Connect to the internet once and tap “Sync now” on Home.'),
      h('a', { class: 'srca-button', href: '#/home' }, 'Back to Home'));
    return;
  }

  // ---------- load the entry being edited, if any ----------
  const existing = entryId ? await store.getEntry(entryId) : null;
  if (entryId && (!existing || existing.user_id !== user.user_id)) {
    render(h('h1', {}, 'Entry not found'), h('a', { class: 'srca-button', href: '#/home' }, 'Back to Home'));
    return;
  }
  // Approved entries are read-only (#10). While a reviewer is choosing
  // between two versions (conflict), a third edit would only add confusion.
  if (existing && ['locked', 'conflict'].includes(existing.sync_state)) {
    location.hash = `#/entry/${entryId}`;
    return;
  }

  const state = {
    photos: [],            // { photo_id, blob, thumb, ..., previewUrl, isNew }
    removedPhotoIds: [],
    visitConsents: keep?.visitConsents ? [...keep.visitConsents] : [],
    newConsents: new Map(), // consent_id -> consent (made in this form, not yet saved)
    storyConsentIds: existing?.story?.consent_ids || [],
    location: keep?.location || null,
  };

  if (existing) {
    const photos = await store.photosForEntry(existing.entry_id);
    state.photos = photos.map((p) => ({ ...p, isNew: false, previewUrl: p.thumb ? URL.createObjectURL(p.thumb) : null }));
    const ids = new Set([...photos.flatMap((p) => p.consent_ids || []), ...state.storyConsentIds]);
    state.visitConsents = (await Promise.all([...ids].map((id) => store.getConsent(id)))).filter(Boolean);
    if (existing.latitude != null) {
      state.location = existing.location_source === 'gps'
        ? { state: 'ok', latitude: existing.latitude, longitude: existing.longitude, accuracy: existing.gps_accuracy_m }
        : { state: 'fallback', reason: 'Saved with the project location.' };
    }
  }

  const v = existing || {};
  const preType = existing?.entry_type || keep?.entry_type || 'visit';

  // ---------- place ("Which project or business?"): one combobox ----------
  // One text box with a pop-up list, the WAI-ARIA APG "combobox with listbox
  // popup" pattern: the input is role="combobox" (aria-expanded,
  // aria-controls, aria-activedescendant), the list is role="listbox" with
  // one role="group" per kind of place. Tap the box (or its ▾ button) for
  // every place, grouped under Projects and Businesses; type to narrow it
  // (place-filter.js: every word, any order, accents ignored); tap a name to
  // choose it. Arrow keys move through the list, Enter chooses, Escape
  // closes (or, when closed, empties the box).
  //
  // The choice is kept as "p:<id>" or "b:<id>" in a hidden field
  // (#f-place-value), which save() reads. An entry is about exactly ONE
  // place (schema CHECK entry_project_or_business): picking a business saves
  // business_id only (project_id: null) and just SHOWS its project, read
  // from business.project_id; picking a project saves project_id only (plan §4).
  const projectById = new Map(projects.map((p) => [p.project_id, p]));
  // Archived (closed) places can't be picked for new entries; this entry's
  // own place stays (place-filter.js pickablePlaces).
  const pickProjects = pickablePlaces(projects, 'project_id', v.project_id || keep?.project_id);
  const pickBusinesses = pickablePlaces(businesses, 'business_id', v.business_id || keep?.business_id);
  const placeGroups = [
    { label: 'Projects', key: 'p', options: pickProjects.map((p) => ({ value: `p:${p.project_id}`, text: p.name })) },
    { label: 'Businesses', key: 'b', options: pickBusinesses.map((b) => {
      const parent = projectById.get(b.project_id);
      return { value: `b:${b.business_id}`, text: parent ? `${b.name} (${parent.name})` : b.name };
    }) },
  ];
  const optionText = new Map(placeGroups.flatMap((g) => g.options.map((o) => [o.value, o.text])));
  const noPlaces = optionText.size === 0;

  const placeValue = h('input', { type: 'hidden', id: 'f-place-value' });
  let query = '';          // what's typed to narrow the list ('' = everything)
  let activeValue = null;  // the option the arrow keys are on

  const optionEls = new Map();
  const groupEls = new Map();
  const listbox = h('div', { role: 'listbox', id: 'f-place-list', class: 'combo-list', 'aria-label': 'Projects and businesses', hidden: true },
    placeGroups.map((g) => {
      const headId = `f-place-group-${g.key}`;
      const el = h('ul', { role: 'group', class: 'combo-group', 'aria-labelledby': headId },
        h('li', { role: 'presentation', class: 'combo-group-label', id: headId }, g.label),
        g.options.map((o) => {
          const li = h('li', { role: 'option', class: 'combo-option', id: `f-place-opt-${o.value.replace(':', '-')}`, 'aria-selected': 'false', onclick: () => choose(o.value) }, o.text);
          optionEls.set(o.value, li);
          return li;
        }));
      groupEls.set(g.label, el);
      return el;
    }));

  const comboInput = h('input', {
    type: 'text', role: 'combobox', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
    'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': 'f-place-list',
    placeholder: 'Tap, or type a name',
    oninput: () => {
      query = comboInput.value.trim();
      // Typing over a chosen place un-chooses it: what's in the box is a search now.
      if (placeValue.value) { placeValue.value = ''; dirty = true; updatePillar(); }
      clearBtn.hidden = comboInput.value === '';
      openList();
      setActive(null);
    },
    onclick: () => { if (!isOpen()) openList(); },
    onkeydown: (e) => onComboKey(e),
  });
  // The ▾ and × buttons keep focus in the box (mousedown), so the list
  // doesn't close under the tap. ▾ is out of the Tab order, as in the APG
  // example: the arrow keys do the same from the box.
  const keepFocus = (e) => e.preventDefault();
  const clearBtn = h('button', {
    type: 'button', class: 'combo-btn combo-clear', 'aria-label': 'Clear the place', hidden: true,
    onmousedown: keepFocus,
    onclick: () => { setPlace(''); dirty = true; closeList(); comboInput.focus(); announce('Cleared. Choose a project or business.'); },
  }, h('span', { 'aria-hidden': 'true' }, '×'));
  const toggleBtn = h('button', {
    type: 'button', class: 'combo-btn combo-toggle', tabindex: '-1', 'aria-label': 'Show the list',
    'aria-expanded': 'false', 'aria-controls': 'f-place-list',
    onmousedown: keepFocus,
    onclick: () => { if (isOpen()) closeList(); else openList(); comboInput.focus(); },
  }, h('span', { 'aria-hidden': 'true' }, '▾'));
  // Tapping a name must not blur the box first (that would close the list).
  listbox.addEventListener('mousedown', keepFocus);

  const isOpen = () => !listbox.hidden;
  const visibleValues = () => [...optionEls].filter(([, el]) => !el.hidden && !el.parentElement.hidden).map(([value]) => value);

  function setActive(value) {
    if (activeValue) optionEls.get(activeValue)?.setAttribute('aria-selected', 'false');
    optionEls.get(activeValue)?.classList.remove('is-active');
    activeValue = value;
    const el = value ? optionEls.get(value) : null;
    if (el) {
      el.setAttribute('aria-selected', 'true');
      el.classList.add('is-active');
      comboInput.setAttribute('aria-activedescendant', el.id);
      el.scrollIntoView({ block: 'nearest' });
    } else {
      comboInput.removeAttribute('aria-activedescendant');
    }
  }
  function setExpanded(open) {
    listbox.hidden = !open;
    comboInput.setAttribute('aria-expanded', String(open));
    toggleBtn.setAttribute('aria-expanded', String(open));
  }
  function openList() {
    if (noPlaces) return;
    // The box showing the chosen name isn't a search: open on everything.
    if (placeValue.value) query = '';
    setExpanded(true);
    applyFilter();
  }
  function closeList() {
    setActive(null);
    setExpanded(false);
    // Back to the chosen name, if there is one.
    if (placeValue.value) { comboInput.value = optionText.get(placeValue.value); query = ''; }
    applyFilter();
  }
  // Sets the hidden value and what the box shows (no "unsaved" flag: used
  // when the form opens and when the type puts a project aside).
  function setPlace(value) {
    const ok = optionText.has(value) ? value : '';
    placeValue.value = ok;
    comboInput.value = ok ? optionText.get(ok) : '';
    query = '';
    clearBtn.hidden = comboInput.value === '';
    for (const [val, el] of optionEls) el.classList.toggle('is-chosen', val === ok);
    if (typeGroup) { applyFilter(); updatePillar(); }
  }
  function choose(value) {
    setPlace(value);
    dirty = true;
    closeList();
    comboInput.focus();
  }
  function onComboKey(e) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!isOpen()) { openList(); if (e.altKey) return; }
      setActive(moveActive(visibleValues(), activeValue, e.key === 'ArrowDown' ? 1 : -1));
    } else if (e.key === 'Enter') {
      // Never submits the form from here.
      e.preventDefault();
      if (isOpen() && activeValue) choose(activeValue);
    } else if (e.key === 'Escape') {
      if (isOpen()) { e.preventDefault(); closeList(); } else if (comboInput.value) { e.preventDefault(); clearBtn.click(); }
    } else if (e.key === 'Tab' && isOpen()) {
      closeList();
    }
  }

  // The entry type decides which groups can show at all (business numbers:
  // businesses only); what's typed then narrows within them.
  // (Read from typeGroup, defined below; applyFilter only runs after it exists.)
  const currentType = () => typeGroup.querySelector('input[name=entry_type]:checked')?.value || preType;
  const filterStatus = h('div', { class: 'filter-status', id: 'f-filter-status', role: 'status' });
  function applyFilter() {
    const kinds = placeKindsFor(currentType());
    const { visible, groupsShown, count } = filterPlaces(placeGroups, query, { kinds });
    for (const [value, el] of optionEls) el.hidden = !visible.has(value);
    for (const g of placeGroups) groupEls.get(g.label).hidden = !groupsShown.has(g.label);
    if (activeValue && !visible.has(activeValue)) setActive(null);
    // A VISIBLE line under the box ("2 matches", "No matches. …"). The
    // container is role="status", so TalkBack announces it too.
    if (noPlaces) return;
    const text = filterStatusText(query, count);
    filterStatus.replaceChildren(...(text ? [h('p', { class: 'filter-status-text' }, text)] : []));
  }
  if (noPlaces) {
    comboInput.disabled = true;
    toggleBtn.disabled = true;
    filterStatus.append(h('p', { class: 'srca-notice' }, 'No projects or businesses are set up for you yet. Ask an admin.'));
  }

  // One short line under the box once a place is chosen, e.g.
  // "Basic Needs · Auki Water Tanks" (a business adds its project). Hidden
  // until then, and read by TalkBack with the box (aria-describedby).
  const pillarText = h('span', { id: 'f-pillar' });
  const projectText = h('span', { id: 'f-project' });
  const placeSummary = h('p', { class: 'place-summary', id: 'f-place-summary', hidden: true }, pillarText, ' · ', projectText);
  const place = () => {
    const [kind, id] = placeValue.value.split(':');
    const b = kind === 'b' ? businesses.find((x) => String(x.business_id) === id) : undefined;
    const p = kind === 'p' ? projectById.get(Number(id)) : b ? projectById.get(b.project_id) : undefined;
    return { b, p, best: b || p };
  };
  const updatePillar = () => {
    const { b, p, best } = place();
    placeSummary.hidden = !best;
    pillarText.textContent = best ? best.pillar : '';
    projectText.textContent = b ? (p ? `${b.name} · ${p.name}` : b.name) : p ? p.name : '';
    updateLocationChip();
  };
  // Where the form starts: the entry's place, or what "Add another here" /
  // a Coach card brought along. (typeGroup isn't built yet, so setPlace
  // skips the list; showType() at the end draws it.)
  let typeGroup = null;
  const startBiz = v.business_id || keep?.business_id;
  const startProj = v.project_id || keep?.project_id;
  setPlace(startBiz ? `b:${startBiz}` : startProj ? `p:${startProj}` : '');

  // ---------- type switcher ----------
  typeGroup = h('fieldset', { class: 'types', id: 'f-type', 'aria-describedby': 'f-type-error' },
    h('legend', { class: 'srca-visually-hidden' }, 'Type of entry'),
    Object.entries(ENTRY_TYPES).map(([value, label]) =>
      h('label', {}, h('input', { type: 'radio', name: 'entry_type', value, checked: value === preType, onchange: () => showType(value) }), h('span', {}, label))));

  // ---------- date + location ----------
  const today = localToday();
  const dateInput = h('input', { type: 'date', max: today, value: v.entry_date || keep?.entry_date || today });

  const chipText = h('span', {});
  const retryBtn = h('button', { type: 'button', class: 'srca-button srca-button--secondary', onclick: () => runGps() }, 'Retry GPS');
  const chip = h('div', { class: 'row', id: 'f-location' }, h('span', { class: 'chip' }, chipText), retryBtn);
  function updateLocationChip() {
    const loc = state.location;
    if (!loc || loc.state === 'waiting') chipText.textContent = 'Finding location…';
    // "Your location", not "Location": this is where the PHONE is (GPS),
    // which agents mixed up with the project choice above it (Dec 2026).
    else if (loc.state === 'ok') chipText.textContent = `Your location saved (±${loc.accuracy} m)`;
    else chipText.textContent = `Using ${place().b ? 'business' : 'project'} location (approximate)`;
    retryBtn.hidden = loc?.state === 'ok' || loc?.state === 'waiting' || !loc;
  }
  let gps;
  function runGps() {
    gps?.cancel();
    gps = startGps((result) => {
      state.location = result;
      updateLocationChip();
      if (result.state === 'ok') announce(`Location found, accurate to ${result.accuracy} metres.`);
      if (result.state === 'fallback') announce(`${result.reason} Using the project location.`);
    });
  }
  // GPS starts as soon as the form opens (plan §4), unless "Add another
  // here" already brought a location along.
  if (!state.location) runGps();

  // ---------- fields by type ----------
  const num = (attrs = {}) => h('input', { type: 'number', inputmode: 'decimal', min: '0', step: 'any', ...attrs });
  const peopleInput = num({ inputmode: 'numeric', step: '1', value: v.people_served ?? '' });
  const peopleLabel = h('span', {});
  const peopleField = field({ id: 'f-people', label: '', input: peopleInput });
  peopleField.querySelector('label').append(peopleLabel);

  const m = v.metrics || {};
  const monthInput = h('input', { type: 'month', max: today.slice(0, 7), value: m.reporting_month ? m.reporting_month.slice(0, 7) : '' });
  const metricInputs = {
    employee_count: num({ inputmode: 'numeric', step: '1', value: m.employee_count ?? '' }),
    hours_worked: num({ value: m.hours_worked ?? '' }),
    revenue_sbd: num({ value: m.revenue_sbd ?? '' }),
    cogs_sbd: num({ value: m.cogs_sbd ?? '' }),
    wages_sbd: num({ value: m.wages_sbd ?? '' }),
    other_costs_sbd: num({ value: m.other_costs_sbd ?? '' }),
  };
  const roadblocksInput = h('textarea', { maxlength: 2000 }, m.roadblocks || '');
  const metricsGroup = h('div', { 'data-for': 'business_metrics' },
    field({ id: 'f-month', label: 'Month these numbers cover', input: monthInput }),
    field({ id: 'f-employee_count', label: 'Employees', input: metricInputs.employee_count }),
    field({ id: 'f-hours_worked', label: 'Hours worked (all staff, this month)', input: metricInputs.hours_worked }),
    field({ id: 'f-revenue_sbd', label: 'Revenue (SBD)', input: metricInputs.revenue_sbd }),
    field({ id: 'f-cogs_sbd', label: 'Cost of goods sold (SBD)', hint: 'What the things they sold cost them', input: metricInputs.cogs_sbd }),
    field({ id: 'f-wages_sbd', label: 'Wages paid (SBD)', input: metricInputs.wages_sbd }),
    field({ id: 'f-other_costs_sbd', label: 'Other costs (SBD)', input: metricInputs.other_costs_sbd }),
    field({ id: 'f-roadblocks', label: 'Roadblocks', hint: 'Internal only. Never shown publicly.', input: roadblocksInput }));

  const s = v.story || {};
  const storyTitle = h('input', { type: 'text', maxlength: 120, value: s.title || '' });
  const storyBody = h('textarea', { rows: 8 }, s.body || '');
  const storyLang = h('select', {}, h('option', { value: 'en' }, 'English'), h('option', { value: 'pis' }, 'Pijin'));
  storyLang.value = s.language || 'en';
  const storyPeople = h('p', {});
  const drawStoryPeople = () => {
    const names = state.storyConsentIds.map((id) => consentById(id)?.person_name).filter(Boolean);
    storyPeople.textContent = names.length ? `People named, with consent: ${names.join(', ')}` : 'No people named.';
  };
  const storyGroup = h('div', { 'data-for': 'story' },
    field({ id: 'f-story-title', label: 'Story title', input: storyTitle }),
    field({ id: 'f-story-body', label: 'The story', input: storyBody }),
    field({ id: 'f-story-lang', label: 'Language of the story', input: storyLang }),
    h('div', { class: 'srca-card' },
      h('p', {}, 'Does the story name any people? Each person named needs their consent.'),
      storyPeople,
      h('button', {
        type: 'button', class: 'srca-button srca-button--secondary',
        onclick: async () => {
          const res = await pickConsents({ title: 'Who is named in this story?', visitConsents: allVisitConsents(), selectedIds: state.storyConsentIds, userId: user.user_id });
          if (!res) return;
          dirty = true;
          res.newConsents.forEach(addNewConsent);
          state.storyConsentIds = res.consentIds;
          drawStoryPeople();
        },
      }, 'Choose people named')));

  const noteInput = h('textarea', { maxlength: 4000 }, v.note || keep?.note || '');
  const noteLabel = h('span', {});
  const noteField = field({ id: 'f-note', label: '', input: noteInput });
  noteField.querySelector('label').append(noteLabel);

  // ---------- photos ----------
  const photoList = h('div', { class: 'photos', id: 'f-photos', tabindex: '-1' });
  const cameraInput = h('input', { type: 'file', accept: 'image/*', capture: 'environment', class: 'file-input', tabindex: '-1', 'aria-hidden': 'true', onchange: (e) => addPhoto(e.target) });
  const galleryInput = h('input', { type: 'file', accept: 'image/*', class: 'file-input', tabindex: '-1', 'aria-hidden': 'true', onchange: (e) => addPhoto(e.target) });
  const takeBtn = h('button', { type: 'button', class: 'srca-button', onclick: () => cameraInput.click() }, 'Take photo');
  const galleryBtn = h('button', { type: 'button', class: 'srca-button srca-button--secondary', onclick: () => galleryInput.click() }, 'Choose from gallery');
  const photoCount = h('p', { class: 'srca-help' });

  function consentById(id) {
    return state.newConsents.get(id) || state.visitConsents.find((c) => c.consent_id === id);
  }
  function allVisitConsents() {
    const seen = new Map(state.visitConsents.map((c) => [c.consent_id, c]));
    state.newConsents.forEach((c, id) => seen.set(id, c));
    return [...seen.values()];
  }
  function addNewConsent(c) {
    state.newConsents.set(c.consent_id, c);
  }

  async function addPhoto(input) {
    const file = input.files?.[0];
    input.value = ''; // let the same file be picked again later
    if (!file) return;
    if (state.photos.length >= MAX_PHOTOS) return;
    announce('Shrinking the photo…');
    takeBtn.disabled = galleryBtn.disabled = true;
    try {
      // One photo at a time (plan §3.4): the next one can't start until this
      // one is compressed, because the buttons are disabled meanwhile.
      const out = await compressPhoto(file);
      state.photos.push({
        photo_id: crypto.randomUUID(),
        blob: out.blob, thumb: out.thumb,
        width_px: out.width, height_px: out.height, file_bytes: out.bytes, sha256: out.sha256,
        has_people: null, alt_text: '', consent_ids: [],
        upload_state: 'waiting', attempts: 0,
        isNew: true, previewUrl: URL.createObjectURL(out.thumb),
      });
      drawPhotos();
      announce(`Photo added (${Math.round(out.bytes / 1024)} KB). Add a caption and answer the people question.`);
      photoList.querySelector('.photo-item:last-child input[type=text]')?.focus();
    } catch {
      announce('That file couldn’t be read as a photo. Try again.');
    } finally {
      takeBtn.disabled = galleryBtn.disabled = state.photos.length >= MAX_PHOTOS;
    }
  }

  function drawPhotos() {
    photoCount.textContent = `${state.photos.length} of ${MAX_PHOTOS} photos`;
    takeBtn.disabled = galleryBtn.disabled = state.photos.length >= MAX_PHOTOS;
    photoList.replaceChildren(...state.photos.map((p, i) => {
      const n = i + 1;
      const uploaded = p.upload_state === 'done';
      const caption = h('input', { type: 'text', maxlength: 250, value: p.alt_text || '', oninput: (e) => { p.alt_text = e.target.value; } });
      const names = (p.consent_ids || []).map((id) => consentById(id)?.person_name).filter(Boolean);
      const peopleSet = h('fieldset', { id: `f-photo-${i}-people`, tabindex: '-1', 'aria-describedby': `f-photo-${i}-people-error` },
        h('legend', {}, 'Are there people in this photo?'),
        h('label', { class: 'choice' }, h('input', { type: 'radio', name: `people-${p.photo_id}`, checked: p.has_people === false, onchange: () => { p.has_people = false; p.consent_ids = []; drawPhotos(); } }), 'No'),
        h('label', { class: 'choice' }, h('input', { type: 'radio', name: `people-${p.photo_id}`, checked: p.has_people === true, onchange: () => { p.has_people = true; drawPhotos(); choosePeople(p); } }), 'Yes'),
        p.has_people ? h('div', {},
          h('p', {}, names.length ? `With consent: ${names.join(', ')}` : 'No consent added yet.'),
          h('button', { type: 'button', class: 'srca-button srca-button--secondary', onclick: () => choosePeople(p) }, 'Who is in it?')) : null,
        h('p', { class: 'srca-error', id: `f-photo-${i}-people-error` }));
      return h('div', { class: 'srca-card photo-item' },
        p.previewUrl ? h('img', { src: p.previewUrl, alt: p.alt_text || `Photo ${n}`, width: 96, height: 96 }) : h('span', {}),
        h('div', {},
          field({ id: `f-photo-${i}-caption`, label: `Photo ${n} caption`, hint: 'One line, e.g. “Mary’s bakery stall at the market”', input: caption }),
          peopleSet,
          uploaded ? h('p', { class: 'srca-help' }, 'Already uploaded, so it can’t be removed here.')
            : h('button', { type: 'button', class: 'link srca-link', onclick: () => removePhoto(i) }, `Remove photo ${n}`)));
    }));
  }

  async function choosePeople(p) {
    const res = await pickConsents({ title: 'Who is in this photo?', visitConsents: allVisitConsents(), selectedIds: p.consent_ids, userId: user.user_id });
    if (!res) return;
    dirty = true;
    res.newConsents.forEach(addNewConsent);
    p.consent_ids = res.consentIds;
    drawPhotos();
  }

  function removePhoto(i) {
    const [p] = state.photos.splice(i, 1);
    if (p.previewUrl) URL.revokeObjectURL(p.previewUrl);
    if (!p.isNew) state.removedPhotoIds.push(p.photo_id);
    drawPhotos();
    announce('Photo removed.');
    (photoList.querySelector('input') || takeBtn).focus();
  }

  // ---------- show/hide by type ----------
  const visitOrPeople = h('div', { 'data-for': 'visit people_served' }, peopleField);
  let projectSetAside = null;
  function showType(type) {
    for (const el of form.querySelectorAll('[data-for]')) el.hidden = !el.dataset.for.split(' ').includes(type);
    peopleLabel.textContent = type === 'people_served' ? 'Total people served (required)' : 'People present (optional)';
    noteLabel.textContent = type === 'visit' ? 'Note' : 'Note (optional)';
    // Business numbers: businesses only, with one line saying why. A project
    // chosen before switching is put aside (not lost) and comes back if the
    // agent switches to another type while nothing else was chosen.
    const numbers = type === 'business_metrics';
    // Emptied as well as hidden: aria-describedby reads hidden text aloud.
    placeHint.hidden = !numbers;
    placeHint.textContent = numbers ? 'Choose the business these numbers are for.' : '';
    if (numbers && placeValue.value.startsWith('p:')) {
      projectSetAside = placeValue.value;
      setPlace('');
    } else if (!numbers && projectSetAside && placeValue.value === '') {
      setPlace(projectSetAside);
      projectSetAside = null;
    }
    applyFilter();
    updatePillar();
  }

  // ---------- save ----------
  const saveBtn = h('button', { type: 'submit', class: 'srca-button big' }, 'Save on this phone');
  // The form is grouped into cards (What happened, Which project or
  // business?, Numbers, Photos and consent, Note). The type comes first
  // because it decides what the place list offers (business numbers:
  // businesses only), so the agent never meets a business-numbers hint
  // before choosing a type. Each card starts with an <h2>, so TalkBack users can
  // jump between them by heading. (Not aria-labelledby on the section: that
  // would give the card the same accessible name as the field inside it,
  // e.g. two things called "What happened".)
  const card = (id, title, attrs, ...children) => h('section', { class: 'form-card', ...attrs }, h('h2', { id }, title), ...children);
  // One choice, one control: the "Project or business" combobox, with the
  // status line, the list and the "Education · Tanagai School Library"
  // summary under it, then the location chip.
  const placeField = field({ id: 'f-place', label: 'Project or business', hint: 'Choose the business these numbers are for.', input: comboInput });
  const placeHint = placeField.querySelector('#f-place-hint');
  const comboRow = h('div', { class: 'combo-row' });
  comboInput.replaceWith(comboRow);
  comboRow.append(comboInput, clearBtn, toggleBtn);
  comboRow.after(filterStatus, listbox, placeSummary, placeValue);
  placeField.classList.add('combo');
  comboInput.setAttribute('aria-describedby', `${comboInput.getAttribute('aria-describedby')} f-place-summary`);
  // Leaving the box (Tab, or a tap anywhere else) closes the list.
  placeField.addEventListener('focusout', (e) => { if (isOpen() && !placeField.contains(e.relatedTarget)) closeList(); });
  const form = h('form', { class: 'field-entry-form', novalidate: true, onsubmit: (e) => { e.preventDefault(); save(); } },
    card('fc-what', 'What happened', {},
      typeGroup,
      h('p', { class: 'srca-error', id: 'f-type-error' }),
      field({ id: 'f-date', label: 'Date', input: dateInput }),
      visitOrPeople,
      storyGroup),
    card('fc-place', 'Which project or business?', {},
      h('p', { class: 'srca-help' }, 'Every entry is about one SRCA project or business.'),
      placeField,
      chip),
    card('fc-numbers', 'Numbers', { 'data-for': 'business_metrics' }, metricsGroup),
    card('fc-photos', 'Photos and consent', {},
      h('p', { class: 'srca-help' }, `Up to ${MAX_PHOTOS}. Each one is shrunk on the phone before it’s saved.`),
      h('div', { class: 'row' }, takeBtn, galleryBtn, cameraInput, galleryInput),
      photoCount,
      photoList,
      h('p', { class: 'srca-error', id: 'f-photos-error' })),
    card('fc-note', 'Note', {}, noteField),
    // At the end of the form, in the normal flow (not sticky), so it never
    // covers anything. Leaving with unsaved changes asks first (app.js).
    h('div', { class: 'save-row' }, saveBtn));

  async function save() {
    const type = form.querySelector('input[name=entry_type]:checked')?.value;
    const { b, p, best } = place();
    const loc = state.location?.state === 'ok'
      ? { latitude: state.location.latitude, longitude: state.location.longitude, gps_accuracy_m: state.location.accuracy, location_source: 'gps' }
      // Still searching or no fix: save with the place's own location rather
      // than make the agent wait (#8). It's marked as approximate.
      : { latitude: best?.latitude ?? null, longitude: best?.longitude ?? null, gps_accuracy_m: null, location_source: 'project_default' };

    const blankToNull = (x) => (x === '' || x === undefined ? null : x);
    const numOrNull = (x) => (x === '' || x === undefined || x === null ? null : Number(x));

    const entry = {
      entry_id: existing?.entry_id || crypto.randomUUID(),
      user_id: user.user_id,
      entry_type: type,
      // Exactly one place: a business entry never stores a project.
      project_id: b ? null : p ? p.project_id : null,
      business_id: b ? b.business_id : null,
      entry_date: dateInput.value,
      people_served: ['visit', 'people_served'].includes(type) ? numOrNull(peopleInput.value) : null,
      ...loc,
      note: blankToNull(noteInput.value.trim()),
      recorded_at: existing?.recorded_at || new Date().toISOString(),
      metrics: type === 'business_metrics' ? {
        reporting_month: monthInput.value ? `${monthInput.value}-01` : '',
        ...Object.fromEntries(Object.entries(metricInputs).map(([k, el]) => [k, numOrNull(el.value)])),
        roadblocks: blankToNull(roadblocksInput.value.trim()),
      } : null,
      story: type === 'story' ? {
        story_id: existing?.story?.story_id || crypto.randomUUID(),
        title: storyTitle.value.trim(),
        body: storyBody.value.trim(),
        language: storyLang.value,
        consent_ids: state.storyConsentIds,
      } : null,
      photo_ids: state.photos.map((x) => x.photo_id),
      // base_version: 0 for a brand-new entry; for an edit, the server
      // version this phone last saw (the server uses it to spot conflicts).
      base_version: existing?.base_version ?? 0,
      sync_state: 'local',
      server_status: existing?.server_status || { status: 'pending', note: null },
      updated_local_at: new Date().toISOString(),
    };

    const errors = validateEntry(entry, { today, photos: state.photos });
    if (!showErrors(form, errors)) {
      announce(`Please fix ${Object.keys(errors).length} problem${Object.keys(errors).length > 1 ? 's' : ''} before saving.`);
      return;
    }
    if (needsRevenueConfirm(entry) && !(await confirmDialog(`Revenue of ${Number(entry.metrics.revenue_sbd).toLocaleString()} SBD is very high. Is that right?`))) {
      metricInputs.revenue_sbd.focus();
      return;
    }

    // Only the consents this entry actually uses get saved (a person added
    // and then un-ticked is dropped).
    const usedIds = new Set([...state.photos.flatMap((x) => x.has_people ? x.consent_ids : []), ...(entry.story?.consent_ids || [])]);
    const consents = [...state.newConsents.values()].filter((c) => usedIds.has(c.consent_id));

    const photos = state.photos.map(({ isNew, previewUrl, ...rest }) => ({ // eslint-disable-line no-unused-vars
      ...rest,
      entry_id: entry.entry_id,
      user_id: user.user_id,
      consent_ids: rest.has_people ? rest.consent_ids : [],
    }));

    saveBtn.disabled = true;
    try {
      await store.saveEntryBundle({ entry, photos, consents, removedPhotoIds: state.removedPhotoIds });
    } catch (err) {
      saveBtn.disabled = false;
      // Most likely cause on a cheap phone: storage full.
      announce('Could not save on this phone. The phone may be out of storage space.');
      showErrors(form, { 'f-photos': `Could not save: ${err.message}` });
      return;
    }
    gps?.cancel();
    cleanup();
    setLeaveGuard(null); // saved: nothing left to lose
    // app.js listens: asks for a Background Sync and, with signal, syncs now.
    window.dispatchEvent(new CustomEvent('field:saved', { detail: { entry_id: entry.entry_id } }));
    const visit = [...allVisitConsents()].filter((c) => !state.newConsents.has(c.consent_id) || usedIds.has(c.consent_id));
    savedScreen({ entry, keep: { project_id: entry.project_id, business_id: entry.business_id, entry_date: entry.entry_date, entry_type: entry.entry_type, location: state.location, visitConsents: visit } });
  }

  // Free the photo previews when leaving the form (plan §6: no photo data
  // held in memory between saves).
  function cleanup() {
    state.photos.forEach((x) => x.previewUrl && URL.revokeObjectURL(x.previewUrl));
    state.photos = [];
    window.removeEventListener('beforeunload', warnOnClose);
  }

  // Unsaved changes: anything the agent typed, chose or photographed.
  // Typing in the "Project or business" box alone doesn't count (it only
  // narrows the list); choosing, clearing or un-choosing a place does.
  // A note filled in by a Coach card ("Record the commitment") counts as
  // unsaved too: leaving would lose it.
  let dirty = Boolean(!existing && keep?.note);
  form.addEventListener('input', (e) => { if (e.target !== comboInput) dirty = true; });
  form.addEventListener('change', (e) => { if (e.target !== comboInput) dirty = true; });
  const isDirty = () => dirty || state.photos.some((x) => x.isNew) || state.removedPhotoIds.length > 0;
  // app.js asks this before routing away (tab, link, Back) and calls leave()
  // only when the agent really leaves. Closing or reloading the tab gets the
  // browser's own "Leave site?" prompt.
  function warnOnClose(e) { if (isDirty()) { e.preventDefault(); e.returnValue = ''; } }
  window.addEventListener('beforeunload', warnOnClose);
  setLeaveGuard({ userId: user.user_id, isDirty, isOnScreen: () => form.isConnected, leave: () => { gps?.cancel(); cleanup(); } });

  render(
    h('h1', {}, existing ? 'Edit entry' : 'New entry'),
    existing?.server_status?.status === 'rejected'
      ? h('div', { class: 'banner alert' }, h('p', {}, `Reviewer’s note: ${existing.server_status.note || '(no note)'}`)) : null,
    form);
  showType(preType);
  updatePillar();
  drawPhotos();
  drawStoryPeople();

  function savedScreen({ entry, keep: next }) {
    render(
      h('h1', {}, 'Saved on this phone'),
      h('p', {}, `${ENTRY_TYPES[entry.entry_type]} for ${formatDate(entry.entry_date)}. It will be sent when the phone has signal.`),
      h('div', { class: 'stack' },
        h('button', { type: 'button', class: 'srca-button big', onclick: () => entryForm({ user, keep: next }) }, 'Add another here'),
        h('a', { class: 'srca-button srca-button--secondary big', href: '#/home' }, 'Done')));
    announce('Saved on this phone.');
  }
}
