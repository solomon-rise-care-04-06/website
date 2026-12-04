// Matching for the entry form's "Project or business" combobox. Pure
// functions, no DOM, so they're unit-tested in test/field-client.test.js.
//
// Every word typed must appear somewhere in the place's name, in any order,
// ignoring case and accents: "auki water" and "water auki" both find
// "Auki Water Tanks". (Python equivalent: all(w in name.lower() for w in words).)

const fold = (s) => String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();

export function queryWords(query) {
  return fold(query).split(/\s+/).filter(Boolean);
}

export function placeMatches(name, query) {
  const text = fold(name);
  return queryWords(query).every((w) => text.includes(w));
}

// Which kinds of place an entry type can be about. Option values are
// "p:<id>" (project) or "b:<id>" (business). Business numbers are always
// about one business (validate.js says so too), so for that type the form
// hides the Projects group instead of letting the agent pick a project and
// only find out at Save. Every other type can be about either.
export function placeKindsFor(entryType) {
  return entryType === 'business_metrics' ? ['b'] : ['p', 'b'];
}
const kindOf = (value) => String(value).split(':')[0];

// groups: [{ label, options: [{ value, text }] }]
// kinds: which kinds of place are allowed (placeKindsFor); default both.
// Returns which options and groups to show, how many match, and the single
// match (if exactly one) so the form can select it. Options of a kind the
// entry type doesn't allow never show, whatever is typed.
export function filterPlaces(groups, query, { kinds = ['p', 'b'] } = {}) {
  const visible = new Set();
  const groupsShown = new Set();
  for (const g of groups) {
    for (const o of g.options) {
      if (kinds.includes(kindOf(o.value)) && placeMatches(o.text, query)) { visible.add(o.value); groupsShown.add(g.label); }
    }
  }
  const count = visible.size;
  return { visible, groupsShown, count, only: count === 1 ? [...visible][0] : null };
}

// The pick list for an entry: closed (archived) places are left out, except
// the one this entry already uses, so editing an old entry still shows its
// place. The phone keeps closed places in its store for exactly that (and for
// the entry list); only new picks are blocked. idKey: 'project_id' or
// 'business_id'; keepId: the entry's current place id, if any.
export function pickablePlaces(list, idKey, keepId = null) {
  return list.filter((p) => p.status !== 'closed' || (keepId != null && String(p[idKey]) === String(keepId)));
}

// The visible line under the "Project or business" box while typing, so an
// agent who types a name that matches several places sees how many there
// are, and one who mistypes sees why the list is empty. Nothing typed: no
// line. (The wording is the PO's, Dec 2026. Choosing is always a tap now,
// so a single match is no longer chosen for the agent.)
export function filterStatusText(query, count) {
  if (String(query ?? '').trim() === '') return '';
  if (count === 0) return 'No matches. Check the spelling or clear the search.';
  return count === 1 ? '1 match' : `${count} matches`;
}

// Arrow keys in the combobox: the next (dir 1) or previous (dir -1) of the
// options now shown, wrapping round at the ends. Nothing active yet: Down
// starts at the first, Up at the last. No options: null.
export function moveActive(values, current, dir) {
  if (!values.length) return null;
  const i = values.indexOf(current);
  if (i === -1) return dir > 0 ? values[0] : values[values.length - 1];
  return values[(i + dir + values.length) % values.length];
}
