// Location for an entry (plan §4 "Location chip", decision #8).
//
// GPS starts as soon as the form opens, so by the time the agent has filled
// it in there's usually a fix. If there's no fix after 30 s (indoors, cheap
// GPS chip, permission refused) we fall back to the project's or business's
// own location and say so. location_source records which one we used, so
// the review queue knows the GPS-vs-project distance check doesn't apply.
//
// GPS works with no data connection: it listens to satellites, not the
// network. It does need HTTPS (or localhost) in Chrome.
export const GPS_TIMEOUT_MS = 30_000;
const MAX_AGE_MS = 5 * 60 * 1000; // a fix from the last 5 minutes is fine

// Returns a handle; onChange gets { state: 'waiting' | 'ok' | 'fallback', ... }.
export function startGps(onChange) {
  let done = false;
  const finish = (result) => {
    if (done) return;
    done = true;
    onChange(result);
  };

  onChange({ state: 'waiting' });
  if (!('geolocation' in navigator)) {
    finish({ state: 'fallback', reason: 'This phone has no GPS.' });
    return { cancel() { done = true; } };
  }

  navigator.geolocation.getCurrentPosition(
    (pos) => finish({
      state: 'ok',
      latitude: round(pos.coords.latitude, 6),
      longitude: round(pos.coords.longitude, 6),
      accuracy: Math.round(pos.coords.accuracy),
    }),
    (err) => finish({
      state: 'fallback',
      reason: err.code === err.PERMISSION_DENIED
        ? 'Location permission is off for this app.'
        : 'No GPS signal after 30 seconds.',
    }),
    { enableHighAccuracy: true, timeout: GPS_TIMEOUT_MS, maximumAge: MAX_AGE_MS }
  );
  return { cancel() { done = true; } };
}

// 6 decimals is about 11 cm, more than GPS gives anyway, and matches the
// NUMERIC(9,6) columns in schema.sql.
function round(n, places) {
  const f = 10 ** places;
  return Math.round(n * f) / f;
}
