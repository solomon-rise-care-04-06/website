import { escapeHtml } from './impact-map.js';

const monthFormat = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const numberFormat = new Intl.NumberFormat('en-US');

function renderProgress(progress) {
  const label = 'Progress toward self-sustaining';
  if (!Number.isFinite(progress)) {
    return `<div class="business-progress-pending"><p>${label}</p><p>Awaiting progress figures</p></div>`;
  }
  const value = Math.min(progress, 100);
  const percent = numberFormat.format(value);
  const targetMet = progress >= 100;
  return `
    <div class="business-progress-summary">
      <p>${label}</p>
      <p>${targetMet ? `<strong>${percent}% · Target met</strong>` : `<strong>${percent}%</strong> of monthly revenue target`}</p>
    </div>
    <progress max="100" value="${value}" aria-label="${label}" aria-valuetext="${percent} percent of monthly revenue target${targetMet ? ', target met' : ''}"></progress>`;
}

function renderReportingMonth(month) {
  if (!month) return '';
  return `<p class="business-report-month">Latest approved report · <time datetime="${month}">${monthFormat.format(new Date(`${month}-01`))}</time></p>`;
}

export function renderBusinessProfile({ name, description, startDate, employees, progress, reportingMonth }, renderDate) {
  return `
    <article class="srca-card business-profile impact-location-profile">
      <div class="impact-location-profile-copy">
        <h3 class="srca-heading--hunter">${escapeHtml(name)}</h3>
        ${description ? `<p>${escapeHtml(description)}</p>` : ''}
        <dl>
          <div><dt>People employed</dt><dd>${employees === null ? 'Awaiting report' : numberFormat.format(employees)}</dd></div>
          <div><dt>Started</dt><dd>${startDate ? renderDate(startDate) : 'Date pending'}</dd></div>
        </dl>
        <div class="business-progress">${renderProgress(progress)}</div>
        ${renderReportingMonth(reportingMonth)}
      </div>
    </article>`;
}
