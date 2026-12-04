// Smoke tests: the app boots with no database and each audience's entry page loads.
// Run with: npm test   (vitest run: runs once and exits)
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import app from '../app.js';
import { renderImpactMap } from '../donor-site/impact-map.js';
import { validateInquiry } from '../donor-site/inquiry-form.js';

describe('smoke', () => {
  it('health check returns ok', async () => {
    const res = await request(app).get('/healthz');
    expect(res.status).toBe(200);
  });

  it('public home page loads', async () => {
    const res = await request(app).get('/');
    expect(res.status).toBe(200);
    expect(res.text).toContain('Solomon Rise');
  });

  it('serves the current donor pages and assets from the combined app', async () => {
    const home = await request(app).get('/home').expect(200);
    expect(home.text).toContain('Our Three Pillars');
    expect(home.text).toMatch(/<footer\b[\s\S]*href="\/admin\/login">Staff login<\/a>/);
    expect(home.text.split('</header>')[0]).not.toContain('href="/admin/login"');
    expect(home.text).toMatch(/<footer\b[\s\S]*href="\/give">Donate<\/a>/);
    expect(home.text).toMatch(/<footer\b[\s\S]*href="\/accountability#data-privacy">Privacy<\/a>/);
    expect(home.text).toContain('href="/our-work/impact-map">Businesses &amp; Projects</a>');
    const directory = await request(app).get('/our-work/impact-map').expect(200);
    expect(directory.text).toContain('>Businesses &amp; Projects</h1>');
    expect(directory.text).toContain('id="business-pilots-title">Business pilots in planning</h2>');
    expect(directory.text).toContain('Café and shave ice shop.');
    const giving = await request(app).get('/give').expect(200);
    expect(giving.text).toContain('href="/contact?type=donor#inquiry"');
    const givingInquiry = await request(app).get('/contact?type=donor').expect(200);
    expect(givingInquiry.text).toContain('value="donor" selected');
    const accountability = await request(app).get('/accountability').expect(200);
    expect(accountability.text).toContain('Funding by category');
    expect(accountability.text).toContain('id="data-privacy"');
    const contact = await request(app).get('/contact').expect(200);
    expect(contact.text).toContain('/donor-assets/photos/contact-portrait.webp');
    expect(contact.text).toMatch(/<h1[^>]*>Contact<\/h1>[\s\S]*Office address[\s\S]*Mailing address[\s\S]*<h2[^>]*>Partnerships<\/h2>/);
    expect(contact.text).not.toContain('class="inquiry-form"');
    const partnership = await request(app).get('/contact?type=business').expect(200);
    expect(partnership.text).toContain('value="business" selected');
    const jobs = await request(app).get('/our-work/job-creation').expect(200);
    expect(jobs.text).toContain('<a class="srca-button srca-button--secondary" id="businesses" href="/our-work/impact-map#impact-map-search">Explore Businesses &amp; Projects</a>');
    expect(jobs.text).toContain('about 9,000 young people');
    expect(jobs.text).not.toMatch(/Read the World Bank update|Meet the businesses|Read the business pilot update|class="[^"]*\bbusiness-profile\b/);
    await request(app).get('/our-work/businesses').expect(302).expect('Location', '/our-work/impact-map#impact-map-search');
    await request(app).get('/donor-assets/css/tokens.css').expect(200).expect('Content-Type', /text\/css/);
    await request(app).get('/assets/leaflet/leaflet.js').expect(200).expect('Content-Type', /javascript/);
  });

  it('opens one newsletter signup on News from a footer link', async () => {
    for (const path of ['/home', '/about', '/contact?type=business']) {
      const response = await request(app).get(path).expect(200);
      expect(response.text).toMatch(/<footer\b[\s\S]*href="\/news\?subscribe=1#newsletter-signup">Subscribe to Newsletter<\/a>/);
      expect(response.text).not.toMatch(/action="\/news\/subscribe|name="newsletter_opt_in"/);
    }
    const closed = await request(app).get('/news').expect(200);
    expect(closed.text).not.toContain('id="business-pilots-title"');
    const signupDialog = /<dialog\b[^>]*id="newsletter-signup-dialog"[^>]*>/;
    expect(closed.text.match(signupDialog)?.[0]).toBeTruthy();
    expect(closed.text.match(signupDialog)[0]).not.toMatch(/\sopen\b/);
    expect(closed.text.split('action="/news/subscribe#newsletter-signup"')).toHaveLength(2);
    const opened = await request(app).get('/news?subscribe=1').expect(200);
    expect(opened.text.match(signupDialog)?.[0]).toMatch(/\sopen>/);

    const retry = await request(app).post('/news/subscribe').type('form').send({ email: 'test@example.org' }).expect(422);
    expect(retry.text.match(signupDialog)?.[0]).toMatch(/\sopen>/);
    expect(retry.text).toContain('Tick the box');
    expect(retry.text).toContain('value="test@example.org"');
    const subscribed = await request(app).get('/news?subscribed=1').expect(200);
    expect(subscribed.text.match(signupDialog)?.[0]).toMatch(/\sopen>/);
    expect(subscribed.text).toContain('Thanks for signing up.');
    await request(app).post('/news/subscribe').set('Sec-Fetch-Site', 'cross-site').expect(403);
    expect(validateInquiry({ newsletter_opt_in: 'on' }).values.newsletter_opt_in).toBe(false);
  });

  it('renders the bundled Impact Map project photos on the public cards', async () => {
    const projects = [
      ['auki-water-tanks', 'Auki Water Tanks', 'basic-needs', 'impact-map-water-tank.webp'],
      ['tanagai-school-library', 'Tanagai School Library', 'education', 'impact-map-education.webp'],
      ['honiara-business-incubator', 'Honiara Business Incubator', 'job-creation', 'impact-map-job-creation.webp'],
    ];
    const locations = projects.map(([id, name, category]) => ({ id, name, category }));
    Object.assign(locations[0], { latitude: -8.7676, longitude: 160.7034 });
    locations.push({ id: 'business-1', name: 'Auki Sewing Co-op', category: 'businesses' });
    const reports = new Map(projects.map(([slug]) => [slug, { slug }]));
    const businesses = new Map([['business-1', '<article>Business profile</article>']]);
    const html = renderImpactMap({ locations }, String, { reports, businesses });
    expect(html).toContain('Find a business or project');
    expect(html).toContain('placeholder="Enter a business or project"');
    expect(html).toContain('id="impact-map-title">Impact Map</h2>');
    expect(html.indexOf('data-map-search hidden')).toBeLessThan(html.indexOf('class="impact-map-layout"'));
    expect(html).toContain('data-map-search-text="Auki Sewing Co-op Business" data-map-id="business-1"');
    expect(html).toContain('data-map-search-text="Auki Water Tanks Water and shelter"');
    for (const [slug, , , file] of projects) {
      const src = `/donor-assets/photos/${file}`;
      const detail = html.slice(html.indexOf(`data-map-detail="${slug}"`)).split('</article>')[0];
      expect(detail).toContain(`src="${src}"`);
      await request(app).get(src).expect(200).expect('Content-Type', /image\/webp/);
    }
  });

  it('keeps internal content reminders out of local previews', async () => {
    const pages = ['/about', '/our-work/education', '/our-work/basic-needs', '/our-work/job-creation', '/accountability', '/contact'];
    for (const path of pages) {
      const response = await request(app).get(path).set('Host', 'localhost').expect(200);
      expect(response.text).not.toMatch(/preview-reminders|Content reminders/);
    }
  });

  it('admin redirects to login when signed out', async () => {
    const res = await request(app).get('/admin');
    expect(res.status).toBe(302);
    expect(res.headers.location).toMatch(/^\/admin\/login/);
  });

  it('field app shell loads', async () => {
    // /field redirects to /field/ so the service worker scope always matches.
    const res = await request(app).get('/field/');
    expect(res.status).toBe(200);
  });

  it('unknown pages return 404', async () => {
    const res = await request(app).get('/no-such-page');
    expect(res.status).toBe(404);
  });
});
