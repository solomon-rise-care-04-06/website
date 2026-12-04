// Search and filters for long admin lists, one pattern for all of them.
// Owner: Michael, Dec 2026. Used by /admin/review (lib/review.js) and
// /admin/projects (routes/admin-projects.js).
//
// A list describes its filters once, as a spec:
//
//   const SPEC = {
//     q:      { kind: 'search', label: 'Search', columns: ['p.name', 'e.note'] },
//     pillar: { kind: 'slug',   label: 'Pillar', column: 'pl.slug' },
//     type:   { kind: 'enum',   label: 'Type',   column: 'e.entry_type', values: ['visit', 'story'] },
//     project:{ kind: 'id',     label: 'Project', column: 'p.project_id' },
//     from:   { kind: 'date',   label: 'From',   column: 'e.entry_date', op: '>=' },
//     to:     { kind: 'date',   label: 'To',     column: 'e.entry_date', op: '<=' },
//   };
//
// parseFilters(SPEC, req.query) checks every value with zod. A bad value is
// dropped (never guessed at) and reported in `errors`, so the page can say
// which filter was ignored. buildWhere(SPEC, values, params) turns the good
// values into SQL conditions with $n placeholders and pushes the values onto
// params; user input never goes into the SQL text. Columns come only from
// the spec, which is code. toQuery(values) rebuilds the URL so filters live
// in the address bar (back, bookmarks, reload); it never includes `page`,
// so changing a filter starts again at page 1.
//
// Search: up to 5 words, each must appear (any order) in at least one of the
// columns, case-insensitive. % and _ are escaped, so they match literally.
// (Python equivalent: a small marshmallow schema plus psycopg's %s params.)
const { z } = require('zod');

const MAX_WORDS = 5;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const realDate = (s) => {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

// One zod schema per kind. Each takes the raw query value (a string; arrays
// from ?a=1&a=2 are refused rather than guessed at).
function schemaFor(def) {
  const text = z.string().trim();
  switch (def.kind) {
    case 'search': return text.max(100, 'Search is limited to 100 characters.');
    case 'slug': return text.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Choose from the list.').max(50);
    case 'enum': return z.enum(def.values, { error: 'Choose from the list.' });
    case 'id': return text.regex(/^[1-9]\d{0,9}$/, 'Choose from the list.')
      .transform(Number).refine((n) => n <= 2147483647, 'Choose from the list.');
    case 'date': return text.refine(realDate, 'Enter a date as YYYY-MM-DD.');
    default: throw new Error(`list-filters: unknown kind ${def.kind}`);
  }
}

// -> { values: { key: value }, errors: [{ key, label, message }], active }
function parseFilters(spec, query = {}) {
  const values = {};
  const errors = [];
  for (const [key, def] of Object.entries(spec)) {
    const raw = query[key];
    if (raw === undefined || raw === '') continue;
    if (typeof raw !== 'string') {
      errors.push({ key, label: def.label, message: 'Choose one value.' });
      continue;
    }
    const out = schemaFor(def).safeParse(raw);
    if (!out.success) {
      errors.push({ key, label: def.label, message: out.error.issues[0].message });
      continue;
    }
    if (out.data === '') continue; // only spaces
    values[key] = out.data;
  }
  // A from-date after the to-date can't match anything: say so, use neither.
  const dates = Object.entries(spec).filter(([, d]) => d.kind === 'date' && d.column);
  for (const [fromKey, from] of dates.filter(([, d]) => d.op === '>=')) {
    for (const [toKey, to] of dates.filter(([, d]) => d.op === '<=' && d.column === from.column)) {
      if (values[fromKey] && values[toKey] && values[fromKey] > values[toKey]) {
        errors.push({ key: fromKey, label: from.label, message: `${from.label} is after ${to.label}.` });
        delete values[fromKey];
        delete values[toKey];
      }
    }
  }
  return { values, errors, active: Object.keys(values).length > 0 };
}

const words = (q) => q.split(/\s+/).filter(Boolean).slice(0, MAX_WORDS);
const likePattern = (w) => `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// -> { clauses: ['cond', ...], params } (params is the same array, extended).
// Join the clauses with AND yourself, after your own conditions, so the
// $n numbers line up: pass the params you already have.
function buildWhere(spec, values, params = []) {
  const clauses = [];
  const add = (v) => { params.push(v); return `$${params.length}`; };
  for (const [key, def] of Object.entries(spec)) {
    const v = values[key];
    if (v === undefined || (!def.column && !def.columns)) continue;
    if (def.kind === 'search') {
      for (const w of words(v)) {
        const p = add(likePattern(w));
        clauses.push(`(${def.columns.map((c) => `${c} ILIKE ${p} ESCAPE '\\'`).join(' OR ')})`);
      }
    } else if (def.kind === 'date') {
      clauses.push(`${def.column} ${def.op === '<=' ? '<=' : '>='} ${add(v)}::date`);
    } else {
      clauses.push(`${def.column} = ${add(v)}`);
    }
  }
  return { clauses, params };
}

// The same test in JavaScript, for rows that don't come from one SQL query
// (e.g. university projects, which lib/university.js lists). `fields` maps a
// filter key to the row's value(s) for it: search -> array of strings.
function matchRow(spec, values, fields) {
  return Object.entries(spec).every(([key, def]) => {
    const v = values[key];
    if (v === undefined || !(key in fields)) return true;
    const f = fields[key];
    if (def.kind === 'search') {
      const hay = [].concat(f).filter(Boolean).map((s) => String(s).toLowerCase());
      return words(v).every((w) => hay.some((s) => s.includes(w.toLowerCase())));
    }
    if (def.kind === 'date') return f != null && (def.op === '<=' ? f <= v : f >= v);
    return f === v;
  });
}

// URL query string for these values plus `extra` (e.g. { status, page }).
function toQuery(values, extra = {}) {
  return Object.entries({ ...values, ...extra })
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
}

module.exports = { parseFilters, buildWhere, matchRow, toQuery, MAX_WORDS };
