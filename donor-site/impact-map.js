const categories = {
  education: 'Education',
  'basic-needs': 'Water and shelter',
  'job-creation': 'Job creation',
  businesses: 'Businesses',
};
const numberFormat = new Intl.NumberFormat('en-US');
const projectPhotos = new Map([
  ['auki-water-tanks', { file: 'impact-map-water-tank.webp', alt: 'A rainwater tank on a raised concrete stand' }],
  ['tanagai-school-library', { file: 'impact-map-education.webp', alt: 'Children gathered on a village road' }],
  ['honiara-business-incubator', { file: 'impact-map-job-creation.webp', alt: 'A local crew mixes concrete at a worksite' }],
]);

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

function renderProjectProfile({ name, province, description, startDate }, report, renderDate, photo) {
  const facts = [
    ['Province', province && escapeHtml(province)],
    ['Started', startDate && renderDate(startDate)],
    ['People served (reported)', report?.peopleServed != null && numberFormat.format(report.peopleServed)],
    ['Latest approved field report', report?.latestReport && renderDate(report.latestReport)],
  ].filter(([, value]) => value);
  return `
    <article class="srca-card impact-project-profile impact-location-profile">
      ${photo ? `<img class="impact-project-photo" src="/donor-assets/photos/${photo.file}" alt="${escapeHtml(photo.alt)}" loading="lazy" width="800" height="600">` : ''}
      <div class="impact-location-profile-copy">
        <h3 class="srca-heading--hunter">${escapeHtml(name)}</h3>
        ${description ? `<p>${escapeHtml(description)}</p>` : ''}
        ${facts.length ? `<dl>${facts.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>` : ''}
        ${report && !report.latestReport ? '<p>No approved field reports yet.</p>' : ''}
      </div>
    </article>`;
}

export function renderImpactMap(
  { locations, unavailable }, renderDate, { businesses = new Map(), reports = new Map() } = {},
) {
  if (unavailable) return '<p class="srca-empty">Impact locations are currently unavailable.</p>';
  if (!locations.length) return '<p class="srca-empty">No impact locations have been added yet.</p>';

  const filterButtons = Object.entries({ all: 'All', ...categories }).map(([category, label]) =>
    `<button type="button" class="srca-button srca-button--secondary" data-map-filter="${category}" aria-pressed="${category === 'all'}" aria-controls="impact-location-list impact-map">${label}</button>`
  ).join('');
  const mapPoints = locations.map(mapPointFor);
  const profiles = locations.map(location => {
    if (location.category === 'businesses') return businesses.get(location.id);
    const report = reports.get(location.id);
    const photo = projectPhotos.get(report?.slug);
    return renderProjectProfile(location, report, renderDate, photo);
  });
  let pinNumber = 0;
  const list = locations.map(({ id, name, province, description, category, startDate }, index) => {
    const point = mapPoints[index];
    const pin = point ? ++pinNumber : null;
    const hasDetails = Boolean(profiles[index]);
    const controls = [point && 'impact-map', hasDetails && 'impact-location-details'].filter(Boolean).join(' ');
    const title = escapeHtml(name);
    const categoryLabel = category === 'businesses' ? 'Business' : categories[category];
    const metadata = [categoryLabel, province].filter(Boolean).map(escapeHtml).join(' · ');
    return `
    <li data-map-location data-category="${escapeHtml(category)}" data-map-search-text="${[name, province, categoryLabel, description].filter(Boolean).map(escapeHtml).join(' ')}"${point ? ` data-map-pin="${pin}" data-latitude="${point[0]}" data-longitude="${point[1]}"` : ''}${hasDetails ? ` data-map-id="${escapeHtml(id)}"` : ''}>
      <h3>${controls ? `<button type="button" class="impact-map-result" data-map-result aria-controls="${controls}" disabled>
        ${pin ? `<span class="impact-map-number">${pin}.</span>` : ''} <span data-map-result-name>${title}</span>
      </button>` : title}</h3>
      ${metadata ? `<p class="impact-map-meta">${metadata}</p>` : ''}
      ${description ? `<p data-location-description>${escapeHtml(description)}</p>` : ''}
      ${startDate ? `<p data-location-start>Started ${renderDate(startDate)}</p>` : ''}
    </li>`;
  }).join('');
  const hasMap = mapPoints.some(Boolean);
  const details = profiles.map((card, index) => card
    ? `<div data-map-detail="${escapeHtml(locations[index].id)}" hidden>${card}</div>` : '').join('');

  return `
    <section class="impact-locations" id="impact-map-search" aria-labelledby="impact-locations-title" data-impact-map>
      <div class="impact-map-search" role="search" aria-label="Businesses and projects" data-map-search hidden>
        <label class="srca-label" for="impact-location-query">Find a business or project</label>
        <input class="srca-control" type="search" id="impact-location-query" placeholder="Enter a business or project" autocomplete="off" aria-controls="impact-location-list">
        <p data-location-count role="status"></p>
      </div>
      <div class="impact-map-tools">
        <h2 class="srca-h3 srca-heading--hunter" id="impact-map-title"${hasMap ? '' : ' hidden'}>Impact Map</h2>
        <div class="impact-map-filter" role="group" aria-labelledby="impact-map-filter-label" hidden>
          <p id="impact-map-filter-label">Filter by category</p>
          <div class="impact-map-filter-buttons">${filterButtons}</div>
        </div>
      </div>
      <div class="impact-map-layout">
        <div class="impact-map-sidebar">
          <div class="impact-map-list">
            <h2 class="impact-map-heading" id="impact-locations-title">Businesses and projects</h2>
            <ul id="impact-location-list" tabindex="0" aria-labelledby="impact-locations-title">${list}</ul>
            <p data-location-empty hidden>No locations in this category yet.</p>
          </div>
        </div>
        <div class="impact-map-panel" ${hasMap ? 'data-map-ready' : 'hidden'}>
          <button class="srca-button" type="button" data-map-load hidden>Load interactive map</button>
          <p data-map-status role="status" hidden></p>
          <div id="impact-map" role="region" aria-labelledby="impact-map-title" tabindex="-1" hidden></div>
        </div>
      </div>
      ${details ? `<div aria-live="polite">
        <section id="impact-location-details" class="impact-location-details" aria-labelledby="impact-location-details-title" tabindex="-1" hidden>
          <h2 class="srca-heading--hunter" id="impact-location-details-title">Location details</h2>
          ${details}
        </section>
      </div>` : ''}
    </section>
    <script type="module" src="/donor-assets/impact-map.js"></script>`;
}
