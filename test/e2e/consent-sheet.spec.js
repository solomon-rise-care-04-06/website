// The consent picker's "Add a person" form (field-combobox-consent): hidden
// behind a "+ Add a person" button, opened as a full-screen sheet on top of
// "Who is in this photo?". Checks: hidden by default (also when nobody has
// consented yet), opens and closes (Cancel, Escape), focus goes to the
// sheet heading and back to the button, the existing rules still apply,
// the new person comes back ticked, and the consent saved on the phone has
// exactly the same fields as before. At 360x740.
// Screenshots go to SHOT_DIR when it is set, e.g.
//   SHOT_DIR=docs/quality npx playwright test consent-sheet
const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;
const { choosePlace } = require('../helpers/field-place');

const SHOT_DIR = process.env.SHOT_DIR;
test.use({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 1 });

async function shot(page, name) {
  if (!SHOT_DIR) return;
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOT_DIR, name) });
}

test('Add a person opens as a sheet, and the new person comes back ticked', async ({ page, context }) => {
  const problems = [];
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: -9.4319, longitude: 159.9556, accuracy: 20 });
  await page.goto('/field/');
  await page.getByLabel('Email').fill('agent@example.org');
  await page.getByLabel('Password').fill('test-only-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByLabel('Choose a 4-number PIN').fill('2580');
  await page.getByLabel('Type the PIN again').fill('2580');
  await page.getByRole('button', { name: 'Set PIN' }).click();
  await expect(page.locator('#sync-banner-text')).toHaveText('All synced');
  // Offline: the entry and consent stay on the phone, where we read them.
  await context.setOffline(true);

  await page.locator('#tabs a[data-tab=new]').click();
  await choosePlace(page, 'Test School Literacy');
  await page.locator('input[type=file][capture]').setInputFiles(path.join(__dirname, '..', 'fixtures', 'photo-portrait-exif.jpg'));
  await page.getByLabel('Photo 1 caption').fill('Teacher at the library');
  await page.getByRole('group', { name: 'Are there people in this photo?' }).getByLabel('Yes').check();

  const dialog = page.getByRole('dialog', { name: 'Who is in this photo?' });
  const sheet = page.getByRole('dialog', { name: 'Add a person' });
  const addBtn = dialog.getByRole('button', { name: 'Add a person' });

  // ---------- nobody yet: only the button, the form stays hidden ----------
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Nobody has given consent yet this visit.')).toBeVisible();
  await expect(addBtn).toBeVisible();
  await expect(addBtn).toHaveText('+ Add a person');
  await expect(sheet).toHaveCount(0);
  await expect(page.getByLabel('Their name')).toHaveCount(0);

  // ---------- open: full screen, focus on the heading ----------
  await addBtn.click();
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('heading', { name: 'Add a person' })).toBeFocused();
  const box = await sheet.boundingBox();
  expect(Math.round(box.width)).toBe(360);
  expect(Math.round(box.height)).toBe(740);
  // Everything the old inline form had is there.
  await expect(sheet.getByText('Read this to them first:')).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Show in Pijin' })).toBeVisible();
  await expect(sheet.getByLabel('Their name')).toBeVisible();
  await expect(sheet.getByRole('group', { name: 'How did they give consent?' })).toBeVisible();
  await expect(sheet.getByLabel('Under 18?')).toBeVisible();
  await expect(sheet.getByLabel('Parent or guardian’s name')).toBeHidden();
  await expect(sheet.getByRole('button', { name: 'Save person' })).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Cancel' })).toBeVisible();
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({ scrollWidth: document.querySelector('dialog.sheet').scrollWidth, innerWidth: window.innerWidth }));
  expect(scrollWidth).toBeLessThanOrEqual(innerWidth);
  await sheet.getByRole('button', { name: 'Show in Pijin' }).click();
  await expect(sheet.getByText('Pijin text is a draft until SRCA staff check it.')).toBeVisible();
  await sheet.getByRole('button', { name: 'Show in English' }).click();

  // ---------- Escape closes it, focus back on the button; the picker stays ----------
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(addBtn).toBeFocused();

  // ---------- Cancel too; nothing is added ----------
  await addBtn.click();
  await sheet.getByLabel('Their name').fill('Not saved');
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(addBtn).toBeFocused();
  await expect(dialog.getByRole('checkbox')).toHaveCount(0);

  // ---------- the rules are unchanged: name, method, guardian for a child ----------
  await addBtn.click();
  await expect(sheet.getByLabel('Their name')).toHaveValue(''); // a fresh form each time
  await sheet.getByRole('button', { name: 'Save person' }).click();
  await expect(sheet).toBeVisible();
  await expect(sheet.locator('#c-name-error')).toHaveText('Enter the person’s name.');
  await expect(sheet.locator('#c-method-error')).toHaveText('Choose how consent was given.');
  await sheet.getByLabel('Their name').fill('Rose Kiko');
  await sheet.getByLabel('Thumbprint on a form').check();
  await sheet.getByLabel('Under 18?').check();
  await expect(sheet.getByLabel('Parent or guardian’s name')).toBeVisible();
  await sheet.getByRole('button', { name: 'Save person' }).click();
  await expect(sheet.locator('#c-guardian-error')).toHaveText('A child needs a parent or guardian’s consent. Enter their name.');
  await sheet.getByLabel('Parent or guardian’s name').fill('Ellen Kiko');
  await sheet.getByLabel('OK to show on the SRCA website?').check();
  await page.evaluate(() => { document.querySelector('dialog.sheet').scrollTop = 0; }); // the heading in the picture
  await shot(page, 'field-consent-add-person-sheet-360.png');
  const violations = (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).include('dialog.sheet').analyze()).violations;

  // ---------- Save: sheet closes, the person is listed and ticked ----------
  await sheet.getByRole('button', { name: 'Save person' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(addBtn).toBeFocused();
  const rose = dialog.getByRole('checkbox', { name: 'Rose Kiko (child, guardian: Ellen Kiko)' });
  await expect(rose).toBeChecked();
  await expect(dialog.getByRole('status')).toHaveText('Rose Kiko added and ticked.');
  await expect(dialog.getByText('Nobody has given consent yet this visit.')).toHaveCount(0);
  await shot(page, 'field-consent-list-with-button-360.png');
  violations.push(...(await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).include('dialog').analyze()).violations);
  expect(violations.map((v) => `${v.id} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`)).toEqual([]);
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByText('With consent: Rose Kiko')).toBeVisible();

  // ---------- saved consent: the same fields and values as before ----------
  await page.getByRole('button', { name: 'Save on this phone' }).click();
  await expect(page.getByRole('heading', { name: 'Saved on this phone' })).toBeVisible();
  const stored = await page.evaluate(async () => {
    const store = await import('/field/js/db.js');
    const d = await store.db();
    return { consents: await d.getAll('consents'), photos: (await d.getAll('photos')).map((p) => p.consent_ids) };
  });
  expect(stored.consents).toHaveLength(1);
  const [c] = stored.consents;
  expect(Object.keys(c).sort()).toEqual(['allow_newsletter', 'allow_website', 'consent_id', 'given_at', 'guardian_name', 'is_minor', 'method', 'person_name', 'synced', 'user_id']);
  expect(c).toMatchObject({ person_name: 'Rose Kiko', method: 'thumbprint', is_minor: true, guardian_name: 'Ellen Kiko', allow_website: true, allow_newsletter: false, synced: false });
  expect(stored.photos).toEqual([[c.consent_id]]);

  // ---------- "Add another here": people from this visit are listed, the form still isn't open ----------
  await page.getByRole('button', { name: 'Add another here' }).click();
  await page.locator('input[type=file][capture]').setInputFiles(path.join(__dirname, '..', 'fixtures', 'photo-portrait-exif.jpg'));
  await page.getByLabel('Photo 1 caption').fill('Second photo');
  await page.getByRole('group', { name: 'Are there people in this photo?' }).getByLabel('Yes').check();
  await expect(dialog.getByRole('checkbox', { name: /Rose Kiko/ })).not.toBeChecked();
  await expect(sheet).toHaveCount(0);
  await expect(addBtn).toBeVisible();

  expect(problems).toEqual([]);
});
