// The newsletter email: ONE fixed layout for every issue. Owner: Frankie.
//
// Neither the AI nor staff control the layout. They only control the
// subject, the summary and the body text, which arrive here already
// rendered by lib/newsletter.js renderBody() at send time, so the email
// shows exactly what /news shows: approved figures, and stories only while
// their newsletter consent stands.
//
// No photos. Photo links are short-lived signed S3 URLs that expire, and
// many inboxes block images anyway. The "Read it on our website" button
// goes to /news/<slug>, where photos show with consent checked.
//
// Email-safe HTML: tables, inline CSS only, one 600 px column, plus a
// plain-text version for clients that don't show HTML.
const BRAND = {
  hunter: '#215B33', navy: '#102A43', cream: '#FBFAF2', white: '#FFFFFF', sage: '#6A9773', jasmine: '#FFD374',
  font: "'Nunito Sans', Arial, Helvetica, sans-serif",
};
const ORG_NAME = 'Solomon Rise & Care Association';
const ORG_CONTACT = 'staff@solomonrisecare.com';
const ORG_SITE = 'https://www.solomonrisecare.com';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// The body only ever contains the newsletter allowlist (p, h2, h3, ul, ol,
// li, strong, em, a[href]) plus story wrappers; give each tag inline style.
// The structured issue (Dec 2026) uses h2 per section, h3 per business,
// ul/li fact lists with <strong> labels.
const TAG_STYLE = {
  p: `margin:0 0 16px;font-size:16px;line-height:1.6;color:${BRAND.navy}`,
  h2: `margin:28px 0 12px;font-size:20px;line-height:1.3;font-weight:600;color:${BRAND.hunter}`,
  h3: `margin:20px 0 8px;font-size:17px;line-height:1.3;font-weight:600;color:${BRAND.hunter}`,
  ul: 'margin:0 0 16px;padding:0 0 0 22px',
  ol: 'margin:0 0 16px;padding:0 0 0 22px',
  li: `margin:0 0 6px;font-size:16px;line-height:1.5;color:${BRAND.navy}`,
  strong: `font-weight:700;color:${BRAND.hunter}`,
  em: 'font-style:italic',
  a: `color:${BRAND.hunter};text-decoration:underline`,
};
function styleBody(html) {
  return String(html || '')
    .replace(/<div class="news-story">/g, `<div style="margin:0 0 20px;padding:12px 16px;border-left:4px solid ${BRAND.sage};background:${BRAND.cream}">`)
    .replace(/<(p|h2|h3|ul|ol|li|strong|em)>/g, (m, tag) => `<${tag} style="${TAG_STYLE[tag]}">`)
    .replace(/<a href="/g, `<a style="${TAG_STYLE.a}" href="`);
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#123': '{', '#125': '}', nbsp: ' ' };
function htmlToText(html) {
  return String(html || '')
    .replace(/<a [^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (m, href, label) => `${label} (${href})`)
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<\/(ul|ol)>/gi, '')
    .replace(/<\/(p|h2|h3|li|div)>/gi, '\n')
    .replace(/<(h2|h3)[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(amp|lt|gt|quot|#39|#123|#125|nbsp);/g, (m, e) => ENTITIES[e])
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// issue: { subject, summary, periodLabel, bodyHtml } (bodyHtml from renderBody)
// links: { issueUrl, unsubscribeUrl }
// returns { subject, html, text }
function renderEmail(issue, { issueUrl, unsubscribeUrl }) {
  const subject = String(issue.subject || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 150);
  const summary = String(issue.summary || '').trim();
  const period = String(issue.periodLabel || '').trim();
  const why = `You're getting this email because you signed up for updates from ${ORG_NAME}.`;

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(subject)}</title>
</head>
<body style="margin:0;padding:0;background:${BRAND.cream}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(summary)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${BRAND.cream}">
<tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:${BRAND.white};border-radius:12px;font-family:${BRAND.font}">
<tr><td style="background:${BRAND.hunter};border-radius:12px 12px 0 0;padding:20px 32px">
<p style="margin:0;font-size:22px;font-weight:600;letter-spacing:1px;color:${BRAND.white}">SR&amp;C</p>
<p style="margin:4px 0 0;font-size:14px;color:${BRAND.jasmine}">${esc(ORG_NAME)} · Rising Together, Caring Forever</p>
</td></tr>
<tr><td style="padding:32px 32px 8px">
<p style="margin:0 0 8px;font-size:14px;color:${BRAND.sage}">${esc(period)}</p>
<h1 style="margin:0 0 16px;font-size:26px;line-height:1.25;font-weight:600;color:${BRAND.hunter}">${esc(subject)}</h1>
${summary ? `<p style="margin:0 0 24px;font-size:17px;line-height:1.5;font-style:italic;color:${BRAND.navy}">${esc(summary)}</p>` : ''}
${styleBody(issue.bodyHtml)}
</td></tr>
<tr><td align="center" style="padding:8px 32px 32px">
<a href="${esc(issueUrl)}" style="display:inline-block;padding:14px 28px;background:${BRAND.hunter};color:${BRAND.white};font-size:16px;font-weight:600;text-decoration:none;border-radius:4px">Read it on our website</a>
</td></tr>
<tr><td style="padding:24px 32px;border-top:1px solid #E5E5DC;font-size:13px;line-height:1.6;color:${BRAND.navy}">
<p style="margin:0 0 8px">${esc(why)}</p>
<p style="margin:0 0 8px">${esc(ORG_NAME)} · <a href="${ORG_SITE}" style="color:${BRAND.hunter}">solomonrisecare.com</a> · <a href="mailto:${ORG_CONTACT}" style="color:${BRAND.hunter}">${ORG_CONTACT}</a></p>
<p style="margin:0"><a href="${esc(unsubscribeUrl)}" style="color:${BRAND.hunter}">Unsubscribe</a> from these updates.</p>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>
`;

  const text = [
    `${ORG_NAME}`,
    period,
    '',
    subject,
    summary ? `\n${summary}` : null,
    '',
    htmlToText(issue.bodyHtml),
    '',
    `Read it on our website: ${issueUrl}`,
    '',
    '--',
    why,
    `${ORG_NAME} · ${ORG_SITE} · ${ORG_CONTACT}`,
    `Unsubscribe: ${unsubscribeUrl}`,
    '',
  ].filter((line) => line !== null).join('\n');

  return { subject, html, text };
}

module.exports = { renderEmail, htmlToText, styleBody, BRAND };
