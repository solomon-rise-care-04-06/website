import { readFileSync } from 'node:fs';
import pg from 'pg';

const snapshot = JSON.parse(readFileSync(new URL('../data/impact-snapshot.json', import.meta.url), 'utf8'));

const { DATABASE_URL, RDS_HOSTNAME, RDS_PORT, RDS_DB_NAME, RDS_USERNAME, RDS_PASSWORD, RDS_CA_FILE } = process.env;
const regionalCA = RDS_HOSTNAME?.endsWith('.ap-southeast-2.rds.amazonaws.com')
  ? new URL('./ap-southeast-2-bundle.pem', import.meta.url)
  : null;
const caFile = RDS_CA_FILE || regionalCA;
const connection = DATABASE_URL ? { connectionString: DATABASE_URL } : RDS_HOSTNAME ? {
  host: RDS_HOSTNAME,
  port: Number(RDS_PORT || 5432),
  database: RDS_DB_NAME,
  user: RDS_USERNAME,
  password: RDS_PASSWORD,
} : null;

const impactDatabaseConfig = connection && {
  ...connection,
  connectionTimeoutMillis: 3000,
  ...(caFile ? { ssl: { ca: readFileSync(caFile, 'utf8'), rejectUnauthorized: true } }
    : RDS_HOSTNAME && !DATABASE_URL ? { ssl: true } : {}),
};

const pool = impactDatabaseConfig && new pg.Pool({
  ...impactDatabaseConfig,
  statement_timeout: 4000,
  options: '-c default_transaction_read_only=on',
});

pool?.on('error', error => console.error('Idle impact database connection failed:', error.code || error.name));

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
  const label = scope === 'education' ? 'People served by education projects' : 'People served by basic-needs projects';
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
