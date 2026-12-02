const form = document.querySelector('.inquiry-form');
if (form) {
  const type = form.elements.inquiryType;
  const groups = [
    [form.querySelector('[data-inquiry-giving]'), ['donor', 'funder']],
    [form.querySelector('[data-inquiry-university]'), ['university']],
  ];
  function updateFields() {
    for (const [group, types] of groups) {
      const visible = types.includes(type.value);
      group.hidden = !visible;
      const field = group.querySelector('input, select');
      field.required = visible;
      field.disabled = !visible;
    }
  }
  type.addEventListener('change', updateFields);
  updateFields();
  const organization = form.querySelector('[data-inquiry-organization]');
  function updateOrganization() {
    const visible = form.elements.contact_kind.value === 'organization';
    organization.hidden = !visible;
    for (const field of organization.querySelectorAll('input')) {
      field.required = visible;
      field.disabled = !visible;
    }
  }
  form.elements.contact_kind.addEventListener('change', updateOrganization);
  updateOrganization();
  try {
    const previous = new URL(document.referrer);
    if (previous.origin === location.origin) form.elements.source_page.value = previous.pathname.slice(0, 200);
  } catch { /* Direct visits use /contact. */ }

  const sendButton = form.querySelector('button[type="submit"]');
  if (!sendButton.disabled) {
    form.addEventListener('submit', () => { sendButton.disabled = true; });
    window.addEventListener('pageshow', () => { sendButton.disabled = false; });
  }
}
