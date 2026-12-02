import { escapeHtml } from './impact-map.js';

const currency = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', maximumFractionDigits: 2, minimumFractionDigits: 0,
});
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });
const categoryStyles = new Map([
  ['education', { label: 'Education', color: 'jasmine' }],
  ['basic-needs', { label: 'Basic needs', color: 'sage' }],
  ['job-creation', { label: 'Job creation', color: 'hunter' }],
  ['admin', { label: 'Operations', color: 'navy' }],
  ['operations', { label: 'Operations', color: 'navy' }],
  ['fundraising', { label: 'Fundraising', color: 'slate' }],
]);
const colorOrder = ['jasmine', 'sage', 'hunter', 'navy', 'slate'];
const exampleAllocations = [
  { category: 'program', pillar_slug: 'education', amount_usd: 42000 },
  { category: 'program', pillar_slug: 'basic-needs', amount_usd: 61000 },
  { category: 'program', pillar_slug: 'job-creation', amount_usd: 55000 },
  { category: 'admin', amount_usd: 22000 },
];

export function renderExampleFundingAllocations() {
  return renderFundingAllocations(exampleAllocations, true);
}

export function renderFundingAllocations(rows, preview = false) {
  if (!rows.length) return '';
  const total = rows.reduce((sum, row) => sum + Number(row.amount_usd), 0);
  if (!Number.isFinite(total) || total <= 0) return '';

  const allocations = rows.map(row => {
    const key = row.category === 'program' ? row.pillar_slug : row.category;
    const category = categoryStyles.get(key);
    const fallbackLabel = row.category.replace(/[_-]/g, ' ').replace(/^./, char => char.toUpperCase());
    return {
      label: category?.label || row.pillar_name || fallbackLabel,
      color: category?.color || 'slate',
      amount: Number(row.amount_usd),
      share: Number(row.amount_usd) / total,
    };
  }).sort((first, second) => colorOrder.indexOf(first.color) - colorOrder.indexOf(second.color));
  const bars = allocations.map(({ label, color, amount, share }) => `
    <div class="allocation-row">
      <dt>${escapeHtml(label)}</dt>
      <dd>
        <span class="allocation-track" aria-hidden="true">
          <span class="allocation-fill allocation-color-${color}" style="inline-size:${(share * 100).toFixed(4)}%"></span>
        </span>
        <span class="allocation-value"><strong>${percent.format(share)}</strong> <span>${currency.format(amount)}</span></span>
      </dd>
    </div>`).join('');
  const { fiscal_year: fiscalYear, source_title: sourceTitle } = rows[0];

  const caption = preview
    ? `<strong>Example figures</strong> · ${currency.format(total)} USD illustrative total`
    : `FY ${escapeHtml(fiscalYear)} · ${currency.format(total)} USD allocated`;
  const source = preview
    ? 'Verified funding figures will be added when available.'
    : `Source · ${escapeHtml(sourceTitle)}`;

  return `
    <figure class="srca-card accountability-allocation" aria-labelledby="accountability-allocation-title">
      <figcaption>
        <h2 class="srca-h3 srca-heading--sage-large" id="accountability-allocation-title">Funding by category</h2>
        <p class="allocation-period">${caption}</p>
      </figcaption>
      <dl class="allocation-breakdown">${bars}</dl>
      <div class="allocation-scale" aria-hidden="true"><span>0%</span><span>100%</span></div>
      <p class="allocation-source">${source}</p>
    </figure>`;
}
