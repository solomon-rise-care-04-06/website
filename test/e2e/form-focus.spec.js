const { test, expect } = require('@playwright/test');

async function expectFocusInsideField(field) {
  await expect(field).toBeFocused();
  await expect(field).toHaveCSS('outline-style', 'none');
  await expect(field).toHaveCSS('background-color', 'rgb(220, 235, 250)');
}

async function expectTextFieldFocus(field) {
  await expectFocusInsideField(field);
  await expect(field).toHaveCSS('box-shadow', /rgb\(16, 42, 67\).*inset/);
}

test('admin sign-in uses the same field focus treatment for pointer and keyboard', async ({ page }) => {
  await page.goto('/admin/login');
  const email = page.getByLabel('Email', { exact: true });
  await email.click();
  await expectTextFieldFocus(email);

  await email.press('Tab');
  await expectTextFieldFocus(page.getByLabel('Password', { exact: true }));
  await expect(email).toHaveCSS('background-color', 'rgb(255, 255, 255)');
});

test('donor inquiry dropdowns and text areas keep focus inside the field', async ({ page }) => {
  await page.goto('/contact?type=donor');
  const inquiryType = page.getByLabel('Inquiry type', { exact: true });
  await inquiryType.focus();
  await expectFocusInsideField(inquiryType);
  await expect(inquiryType).toHaveCSS('border-bottom-width', '2px');
  await expect(inquiryType).toHaveCSS('border-bottom-color', 'rgb(16, 42, 67)');

  const message = page.getByLabel('Message', { exact: true });
  await message.click();
  await expectTextFieldFocus(message);
});

test('field app sign-in keeps focus inside the field offline', async ({ page, context }) => {
  await page.goto('/field/');
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await context.setOffline(true);
  await page.reload();

  const email = page.getByLabel('Email', { exact: true });
  await email.click();
  await expectTextFieldFocus(email);

  await email.press('Tab');
  await expectTextFieldFocus(page.getByLabel('Password', { exact: true }));
});
