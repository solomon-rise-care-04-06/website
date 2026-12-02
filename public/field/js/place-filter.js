// "Find a place" matching for the entry form. Pure functions, no DOM, so
// they're unit-tested in test/field-client.test.js.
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

// groups: [{ label, options: [{ value, text }] }]
// Returns which options and groups to show, how many match, and the single
// match (if exactly one) so the form can select it.
export function filterPlaces(groups, query) {
  const visible = new Set();
  const groupsShown = new Set();
  for (const g of groups) {
    for (const o of g.options) {
      if (placeMatches(o.text, query)) { visible.add(o.value); groupsShown.add(g.label); }
    }
  }
  const count = visible.size;
  return { visible, groupsShown, count, only: count === 1 ? [...visible][0] : null };
}
