// Choosing the entry's place in the field app's "Project or business"
// combobox, the way an agent does it: tap the box (the full list opens,
// grouped), tap the name. The choice lands in the hidden #f-place-value
// ("p:<id>" or "b:<id>") that the form saves.
const { expect } = require('@playwright/test');

async function choosePlace(page, name) {
  const box = page.getByRole('combobox', { name: 'Project or business' });
  await box.click();
  await page.locator('#f-place-list').getByRole('option', { name, exact: true }).click();
  await expect(box).toHaveValue(name);
}

module.exports = { choosePlace };
