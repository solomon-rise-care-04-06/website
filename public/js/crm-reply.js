// /admin/inquiries/<id>: the reply box's Copy button. Shown only when the
// browser can copy; without it, staff select the text themselves.
document.querySelectorAll('[data-copy-target]').forEach((button) => {
  if (!navigator.clipboard) return;
  const status = button.parentElement.querySelector('[data-copy-status]');
  button.hidden = false;
  button.addEventListener('click', async () => {
    const box = document.getElementById(button.dataset.copyTarget);
    try {
      await navigator.clipboard.writeText(box.value);
      if (status) status.textContent = 'Copied. Paste it into your email. It isn’t marked as sent: choose Mark responded after you send it.';
    } catch {
      box.select();
      if (status) status.textContent = 'Couldn’t copy automatically. The text is selected: press Ctrl+C (or Cmd+C).';
    }
  });
});
