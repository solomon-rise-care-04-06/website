// Entry-level alert rules, run by lib/sync.js after an entry is inserted or
// updated (plan §3.3). Plain SQL and arithmetic: NO AI at sync time (#13).
//
// The four rules (keys match alert_rule.rule_key in db/schema.sql):
//   entry_gps_far          GPS more than 5 km from the business/project
//   revenue_spike          revenue over 3x the business's previous month
//   duplicate_photo        same photo SHA-256 already on another entry
//   photo_missing_consent  photo marked "has people" with no consent linked
//
// Runs on the sync transaction's client, so alerts commit or roll back with
// the entry they describe.

const GPS_FAR_KM = 5;
const SPIKE_FACTOR = 3;
const ENTRY_RULES = ['entry_gps_far', 'revenue_spike', 'duplicate_photo', 'photo_missing_consent'];

// Great-circle distance in km (haversine). Plenty accurate for "is it more
// than 5 km away". (Python equivalent: geopy.distance.great_circle.)
function distanceKm(lat1, lon1, lat2, lon2) {
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
}

// Insert an alert unless the same rule is already open for the same thing,
// so re-syncing never stacks duplicate alerts.
async function raise(client, ruleKey, entityType, entityId, message) {
  await client.query(
    `INSERT INTO alert (rule_id, entity_type, entity_id, message)
     SELECT r.rule_id, $2::varchar, $3::varchar, $4::varchar FROM alert_rule r
      WHERE r.rule_key = $1
        AND NOT EXISTS (SELECT 1 FROM alert a
                         WHERE a.rule_id = r.rule_id AND a.entity_type = $2::varchar
                           AND a.entity_id = $3::varchar AND a.resolved_at IS NULL)`,
    // Explicit casts: $2/$3 are both selected and compared, and Postgres
    // can't infer one type for a parameter used both ways.
    [ruleKey, entityType, String(entityId), message.slice(0, 300)]
  );
}

// entry: the saved values. Exactly one of project_id / business_id is set.
// photos: the photos sent with it. isUpdate: when an agent fixes an entry,
// alerts that no longer apply (e.g. consent now added) are closed first,
// then the rules run again on the new values.
async function runEntryAlerts(client, { entry, photos, isUpdate }) {
  const photoIds = photos.map((p) => p.photo_id);
  if (isUpdate) {
    await client.query(
      `UPDATE alert a SET resolved_at = now()
         FROM alert_rule r
        WHERE a.rule_id = r.rule_id AND r.rule_key = ANY($1) AND a.resolved_at IS NULL
          AND ((a.entity_type = 'field_entry' AND a.entity_id = $2)
            OR (a.entity_type = 'photo' AND a.entity_id = ANY($3)))`,
      [ENTRY_RULES, entry.entry_id, photoIds]
    );
  }

  // 1. entry_gps_far: only real GPS fixes (a project_default location IS the
  //    place's location, so it can't be far). A business entry is measured
  //    from the business's own lat/lng; a project entry from the project's.
  if (entry.location_source === 'gps' && entry.latitude != null && entry.longitude != null) {
    const { rows: [place] } = entry.business_id
      ? await client.query(`SELECT latitude::float AS lat, longitude::float AS lon, name FROM business WHERE business_id = $1`, [entry.business_id])
      : await client.query(`SELECT latitude::float AS lat, longitude::float AS lon, name FROM project WHERE project_id = $1`, [entry.project_id]);
    if (place && place.lat != null && place.lon != null) {
      const km = distanceKm(entry.latitude, entry.longitude, place.lat, place.lon);
      if (km > GPS_FAR_KM) {
        await raise(client, 'entry_gps_far', 'field_entry', entry.entry_id,
          `Entry GPS is ${km.toFixed(1)} km from ${place.name}.`);
      }
    }
  }

  // 2. revenue_spike: compare with the same business's previous month
  //    (ignoring rejected entries, which aren't real numbers).
  const m = entry.metrics;
  if (entry.entry_type === 'business_metrics' && m && m.revenue_sbd != null && entry.business_id) {
    const { rows: [prev] } = await client.query(
      `SELECT bm.revenue_sbd::float AS revenue
         FROM business_metric bm JOIN field_entry fe ON fe.entry_id = bm.entry_id
        WHERE fe.business_id = $1 AND fe.entry_id <> $3 AND fe.review_status <> 'rejected'
          AND bm.reporting_month = ($2::date - interval '1 month')::date
          AND bm.revenue_sbd IS NOT NULL
        ORDER BY fe.recorded_at DESC LIMIT 1`,
      [entry.business_id, m.reporting_month, entry.entry_id]
    );
    if (prev && prev.revenue > 0 && m.revenue_sbd > SPIKE_FACTOR * prev.revenue) {
      await raise(client, 'revenue_spike', 'field_entry', entry.entry_id,
        `Revenue ${m.revenue_sbd} SBD is over ${SPIKE_FACTOR}x last month (${prev.revenue} SBD).`);
    }
  }

  for (const p of photos) {
    // 3. duplicate_photo: the same bytes on a different entry.
    if (p.sha256) {
      const { rows: [dup] } = await client.query(
        `SELECT entry_id FROM photo WHERE sha256 = $1 AND entry_id <> $2 AND NOT is_withdrawn LIMIT 1`,
        [p.sha256, entry.entry_id]
      );
      if (dup) await raise(client, 'duplicate_photo', 'photo', p.photo_id, `Same photo as on entry ${dup.entry_id}.`);
    }
    // 4. photo_missing_consent: the phone blocks this, so seeing it means an
    //    old app version or a tampered request. Red alert, photo stays hidden
    //    from the public site by v_public_photos either way.
    if (p.has_people && !(p.consent_ids || []).length) {
      await raise(client, 'photo_missing_consent', 'photo', p.photo_id, 'Photo shows people but has no consent attached.');
    }
  }
}

module.exports = { runEntryAlerts, raise, distanceKm, ENTRY_RULES };
