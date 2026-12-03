import { readFileSync } from 'node:fs';
import { createPool, impactConnection } from './connection.js';

const snapshot = JSON.parse(readFileSync(new URL('../data/impact-snapshot.json', import.meta.url), 'utf8'));

const pool = createPool(impactConnection, 'impact', { options: '-c default_transaction_read_only=on' });

const employmentLabels = new Map([
  ['people_employed', 'Employees at reporting businesses'],
  ['businesses_reporting', 'Businesses submitting operating reports'],
]);
const headlineLabels = new Map([
  ['people_served', 'People served in field reports'],
  ['site_visits', 'Site visits recorded'],
  ...employmentLabels,
]);

async function loadFieldReportMetrics(scope) {
  if (scope === 'headline' || scope === 'job-creation') {
    const labels = scope === 'headline' ? headlineLabels : employmentLabels;
    const { rows } = await pool.query(`
      SELECT metric, value
      FROM public.v_public_results
      WHERE metric = ANY($1::text[]) AND as_of IS NOT NULL
    `, [[...labels.keys()]]);
    const values = new Map(rows.map(({ metric, value }) => [metric, value]));
    return [...labels].filter(([metric]) => values.has(metric))
      .map(([metric, label]) => ({ label, value: values.get(metric) }));
  }

  const { rows: [result] } = await pool.query(`
    SELECT sum(entry.people_served) AS value
    FROM public.field_entry AS entry
    JOIN public.project AS project USING (project_id)
    JOIN public.pillar AS pillar USING (pillar_id)
    WHERE project.is_public
      AND pillar.slug = $1
      AND entry.review_status = 'approved'
  `, [scope]);
  if (result.value === null) return [];
  const label = scope === 'education' ? 'People counted in education field reports' : 'People served by basic-needs projects';
  return [{ label, value: result.value }];
}

export async function loadImpactMeasures(scope) {
  const reported = snapshot.measures.filter(measure =>
    scope === 'headline' ? measure.headline : measure.pillar === scope
  );
  if (!pool) return { reported, fieldReports: [], unavailable: false };

  try {
    return { reported, fieldReports: await loadFieldReportMetrics(scope), unavailable: false };
  } catch (error) {
    console.error('Impact measures query failed:', error.code || error.name);
    return { reported, fieldReports: [], unavailable: true };
  }
}

export async function loadMapLocations() {
  if (!pool) return { locations: [], asOf: null, unavailable: true };
  const { rows: locations } = await pool.query(`
    SELECT 'project-' || p.project_id AS id, p.name, pillar.slug AS category, province.name AS province,
           p.summary AS description, p.latitude::float8 AS latitude, p.longitude::float8 AS longitude,
           to_char(p.start_date, 'YYYY-MM-DD') AS "startDate",
           to_char(greatest(p.created_at, p.updated_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS "asOf"
    FROM project p
    JOIN pillar USING (pillar_id)
    LEFT JOIN province USING (province_id)
    WHERE p.is_public
    UNION ALL
    SELECT 'business-' || b.business_id, b.name, 'businesses', province.name,
           b.what_it_does, b.latitude::float8, b.longitude::float8,
           to_char(b.start_date, 'YYYY-MM-DD'),
           to_char(greatest(b.created_at, b.updated_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD')
    FROM business b
    LEFT JOIN province USING (province_id)
    WHERE b.is_public
    ORDER BY name, id
  `);
  const asOf = locations.reduce((latest, location) => !latest || location.asOf > latest ? location.asOf : latest, null);
  return { locations, asOf, unavailable: false };
}

export async function loadProjectReportDetails() {
  if (!pool) return [];
  const { rows } = await pool.query(`
    SELECT 'project-' || p.project_id AS id, p.slug,
           sum(e.people_served) AS "peopleServed",
           to_char(max(e.entry_date), 'YYYY-MM-DD') AS "latestReport"
    FROM public.project p
    LEFT JOIN public.field_entry e ON e.project_id = p.project_id AND e.review_status = 'approved'
    WHERE p.is_public
    GROUP BY p.project_id
  `);
  return rows;
}

export async function loadFundingAllocations() {
  if (!pool) return [];
  const { rows } = await pool.query(`
    WITH latest_report AS (
      SELECT a.fiscal_year, d.document_id, d.title
      FROM public.fund_allocation a
      JOIN public.governance_document d ON d.document_id = a.source_document_id
      WHERE d.is_public AND d.published_at <= now() AND a.amount_usd > 0
      ORDER BY a.fiscal_year DESC, d.published_at DESC, d.document_id DESC
      LIMIT 1
    )
    SELECT r.fiscal_year, r.title AS source_title, a.category,
           p.slug AS pillar_slug, p.name AS pillar_name, sum(a.amount_usd) AS amount_usd
    FROM latest_report r
    JOIN public.fund_allocation a
      ON a.source_document_id = r.document_id AND a.fiscal_year = r.fiscal_year
    LEFT JOIN public.pillar p ON p.pillar_id = a.pillar_id
    WHERE a.amount_usd > 0
    GROUP BY r.fiscal_year, r.title, a.category, p.slug, p.name, p.sort_order
    ORDER BY p.sort_order NULLS LAST, a.category
  `);
  return rows;
}

export async function loadBusinessProfiles({ includeNonOperating = false } = {}) {
  if (!pool) return [];
  const { rows } = await pool.query(`
    SELECT 'business-' || b.business_id AS id, b.name, b.what_it_does AS description,
           to_char(b.start_date, 'YYYY-MM-DD') AS "startDate",
           v.employee_count AS employees, v.progress_pct::float8 AS progress,
           to_char(v.as_of, 'YYYY-MM') AS "reportingMonth"
    FROM public.business b
    LEFT JOIN public.v_business_progress v USING (business_id)
    WHERE b.is_public AND ($1::boolean OR b.status = 'operating')
    ORDER BY b.name, b.business_id
  `, [includeNonOperating]);
  return rows;
}
