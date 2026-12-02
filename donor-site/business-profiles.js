import { escapeHtml } from './impact-map.js';

const monthFormat = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const numberFormat = new Intl.NumberFormat('en-US');

function renderProgressBar(progress, label) {
  const percent = numberFormat.format(progress);
  return `
    <progress max="100" value="${Math.min(progress, 100)}" aria-label="${escapeHtml(label)}" aria-valuetext="${percent} percent of monthly revenue target"></progress>
    <p><strong>${percent}%</strong> of monthly revenue target</p>`;
}

function renderReportingMonth(month) {
  if (!month) return '';
  return `<p class="business-report-month">Latest approved report · <time datetime="${month}">${monthFormat.format(new Date(`${month}-01`))}</time></p>`;
}

export function renderBusinessProfiles(profiles, renderDate) {
  if (!profiles.length) return '<p>Business profiles will appear here as they become available.</p>';
  const cards = profiles.map(({ name, description, startDate, employees, progress, reportingMonth }) => `
    <article class="srca-card business-profile">
      <h3 class="srca-heading--hunter">${escapeHtml(name)}</h3>
      ${description ? `<p>${escapeHtml(description)}</p>` : ''}
      <dl>
        <div><dt>People employed</dt><dd>${employees === null ? 'Awaiting report' : numberFormat.format(employees)}</dd></div>
        <div><dt>Started</dt><dd>${startDate ? renderDate(startDate) : 'Date pending'}</dd></div>
      </dl>
      <div class="business-progress">
        <p>Progress toward self-sustaining</p>
        ${Number.isFinite(progress) ? renderProgressBar(progress, 'Progress toward self-sustaining')
          : '<p>Awaiting progress figures</p>'}
      </div>
      ${renderReportingMonth(reportingMonth)}
    </article>`).join('');
  return `<div class="business-profiles">${cards}</div>`;
}
