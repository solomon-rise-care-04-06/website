// Builds the JSON the phone sends to POST /field/api/sync (plan §3.3) from
// what IndexedDB holds. Pure functions (no DOM, no IndexedDB), so the
// phone-equals-server hash test can run this exact code in Node.
import { payloadSha256 } from './canonical.js';

const METRIC_KEYS = ['reporting_month', 'employee_count', 'hours_worked', 'revenue_sbd', 'cogs_sbd', 'wages_sbd', 'other_costs_sbd', 'roadblocks'];

// Every key is always present (null when empty), so the server's zod schema
// never has to invent a default the phone didn't hash.
export function toWireEntry(entry, photos) {
  const byId = new Map(photos.map((p) => [p.photo_id, p]));
  return {
    entry_id: entry.entry_id,
    base_version: entry.base_version ?? 0,
    entry_type: entry.entry_type,
    project_id: entry.project_id ?? null,
    business_id: entry.business_id ?? null,
    entry_date: entry.entry_date,
    people_served: entry.people_served ?? null,
    latitude: entry.latitude ?? null,
    longitude: entry.longitude ?? null,
    gps_accuracy_m: entry.gps_accuracy_m ?? null,
    location_source: entry.location_source || 'project_default',
    note: entry.note ?? null,
    recorded_at: entry.recorded_at,
    metrics: entry.metrics
      ? Object.fromEntries(METRIC_KEYS.map((k) => [k, entry.metrics[k] === '' ? null : entry.metrics[k] ?? null]))
      : null,
    story: entry.story
      ? {
        story_id: entry.story.story_id,
        title: entry.story.title,
        body: entry.story.body,
        language: entry.story.language || 'en',
        consent_ids: entry.story.consent_ids || [],
      }
      : null,
    // In the order the agent added them (entry.photo_ids keeps that order).
    photos: (entry.photo_ids || []).map((id) => byId.get(id)).filter(Boolean).map((p) => ({
      photo_id: p.photo_id,
      has_people: !!p.has_people,
      alt_text: p.alt_text || null,
      consent_ids: p.has_people ? p.consent_ids || [] : [],
      width_px: p.width_px,
      height_px: p.height_px,
      file_bytes: p.file_bytes,
      sha256: p.sha256,
    })),
  };
}

export async function toWireEntryWithHash(entry, photos) {
  const wire = toWireEntry(entry, photos);
  wire.payload_sha256 = await payloadSha256(wire);
  return wire;
}

export function toWireConsent(c) {
  return {
    consent_id: c.consent_id,
    person_name: c.person_name,
    method: c.method,
    is_minor: !!c.is_minor,
    guardian_name: c.guardian_name || null,
    allow_website: !!c.allow_website,
    allow_newsletter: !!c.allow_newsletter,
    given_at: c.given_at,
  };
}
