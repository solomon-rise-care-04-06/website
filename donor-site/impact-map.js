const categories = {
  education: 'Education',
  'basic-needs': 'Water and shelter',
  'job-creation': 'Job creation',
  businesses: 'Businesses',
};

// Interior points on each province's largest island, derived from Natural Earth
// boundaries in https://www.geoboundaries.org/api/current/gbOpen/SLB/ADM1/.
const provinceMapPoints = new Map([
  ['Central', [-9.061, 160.202]],
  ['Choiseul', [-7.016, 156.949]],
  ['Guadalcanal', [-9.592, 160.151]],
  ['Honiara', [-9.445, 159.994]],
  ['Isabel', [-8.047, 159.216]],
  ['Makira-Ulawa', [-10.523, 161.855]],
  ['Malaita', [-8.963, 160.967]],
  ['Rennell and Bellona', [-11.653, 160.334]],
  ['Temotu', [-10.758, 165.913]],
  ['Western', [-8.289, 157.683]],
]);

function mapPointFor({ latitude, longitude, category, province }) {
  if (Number.isFinite(latitude) && Number.isFinite(longitude)) return [latitude, longitude];
  return category === 'businesses' ? provinceMapPoints.get(province) : undefined;
}

const htmlEntities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = value => String(value).replace(/[&<>"']/g, character => htmlEntities[character]);

export function renderImpactMap({ locations, unavailable }, renderDate) {
  if (unavailable) return '<p class="srca-empty">Impact locations are currently unavailable.</p>';
  if (!locations.length) return '<p class="srca-empty">No impact locations have been added yet.</p>';

  const filterButtons = Object.entries({ all: 'All', ...categories }).map(([category, label]) =>
    `<button type="button" class="srca-button srca-button--secondary" data-map-filter="${category}" aria-pressed="${category === 'all'}" aria-controls="impact-location-list impact-map">${label}</button>`
  ).join('');
  const mapPoints = locations.map(mapPointFor);
  let pinNumber = 0;
  const list = locations.map(({ name, province, description, category, startDate }, index) => {
    const point = mapPoints[index];
    const pin = point ? ++pinNumber : null;
    const title = escapeHtml(name);
    const categoryLabel = category === 'businesses' ? 'Business' : categories[category];
    const metadata = [categoryLabel, province].filter(Boolean).map(escapeHtml).join(' · ');
    return `
    <li data-map-location data-category="${escapeHtml(category)}"${point ? ` data-map-pin="${pin}" data-latitude="${point[0]}" data-longitude="${point[1]}"` : ''}>
      <h3>${point ? `<button type="button" class="impact-map-result" data-map-result aria-controls="impact-map" disabled>
        <span class="impact-map-number">${pin}.</span> <span data-map-result-name>${title}</span>
      </button>` : title}</h3>
      ${metadata ? `<p class="impact-map-meta">${metadata}</p>` : ''}
      ${description ? `<p data-location-description>${escapeHtml(description)}</p>` : ''}
      ${startDate ? `<p data-location-start>Started ${renderDate(startDate)}</p>` : ''}
    </li>`;
  }).join('');
  const hasMap = mapPoints.some(Boolean);

  return `
    <section class="impact-locations" aria-labelledby="impact-locations-title" data-impact-map>
      <div class="impact-map-filter" role="group" aria-labelledby="impact-map-filter-label" hidden>
        <p id="impact-map-filter-label">Filter by category</p>
        <div class="impact-map-filter-buttons">${filterButtons}</div>
      </div>
      <div class="impact-map-layout">
        <div class="impact-map-sidebar">
          <div class="impact-map-list">
            <h2 class="impact-map-heading" id="impact-locations-title">Locations</h2>
            <ul id="impact-location-list" tabindex="0" aria-labelledby="impact-locations-title">${list}</ul>
            <p data-location-empty role="status" hidden>No locations in this category yet.</p>
          </div>
        </div>
        <div class="impact-map-panel" ${hasMap ? 'data-map-ready' : 'hidden'}>
          <button class="srca-button" type="button" data-map-load hidden>Load interactive map</button>
          <p data-map-status role="status" hidden></p>
          <div id="impact-map" role="region" aria-label="Map of project and business locations" tabindex="-1" hidden></div>
        </div>
      </div>
    </section>
    <script type="module" src="/donor-assets/impact-map.js"></script>`;
}
