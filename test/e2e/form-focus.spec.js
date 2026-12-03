const { test, expect } = require('@playwright/test');

const transparent = 'rgba(0, 0, 0, 0)';
const white = 'rgb(255, 255, 255)';

test.beforeEach(async ({ page }) => {
  // The old asset URL may still be served from the browser's HTTP cache.
  await page.route(/\/(?:donor-assets\/)?css\/components\.css$/, (route) => route.fulfill({
    contentType: 'text/css',
    body: 'input:focus, select:focus, textarea:focus { background: #dcebfa; }',
  }));
});

async function expectFocusInsideField(field, restingBackground) {
  await expect(field).toBeFocused();
  await expect(field).toHaveCSS('outline-style', 'none');
  await expect(field).toHaveCSS('background-color', restingBackground);
}

async function expectTextFieldFocus(field, restingBackground) {
  await expectFocusInsideField(field, restingBackground);
  await expect(field).toHaveCSS('box-shadow', /rgb\(16, 42, 67\).*inset/);
}

test('admin sign-in uses the same field focus treatment for pointer and keyboard', async ({ page }) => {
  await page.route('**/css/admin-auth.css', (route) => route.fulfill({ contentType: 'text/css', body: '' }));
  await page.goto('/admin/login');
  const email = page.getByLabel('Email', { exact: true });
  await expect(email).toHaveCSS('background-color', transparent);
  await email.click();
  await expectTextFieldFocus(email, transparent);

  await email.press('Tab');
  await expectTextFieldFocus(page.getByLabel('Password', { exact: true }), transparent);
  await expect(email).toHaveCSS('background-color', transparent);
});

test('donor inquiry dropdowns and text areas keep focus inside the field', async ({ page }) => {
  await page.goto('/contact?type=donor');
  const inquiryType = page.getByLabel('Inquiry type', { exact: true });
  const restingBackground = await inquiryType.evaluate(field => getComputedStyle(field).backgroundColor);
  await inquiryType.focus();
  await expectFocusInsideField(inquiryType, restingBackground);
  await expect(inquiryType).toHaveCSS('border-bottom-width', '2px');
  await expect(inquiryType).toHaveCSS('border-bottom-color', 'rgb(16, 42, 67)');

  const message = page.getByLabel('Message', { exact: true });
  await message.click();
  await expectTextFieldFocus(message, white);
});

test('field app sign-in keeps focus inside the field offline', async ({ page, context }) => {
  await page.goto('/field/');
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await context.setOffline(true);
  await page.reload();

  const email = page.getByLabel('Email', { exact: true });
  await email.click();
  await expectTextFieldFocus(email, white);

  await email.press('Tab');
  await expectTextFieldFocus(page.getByLabel('Password', { exact: true }), white);
});
