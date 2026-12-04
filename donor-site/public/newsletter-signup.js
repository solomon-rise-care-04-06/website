const dialog = document.getElementById('newsletter-signup-dialog');

if (dialog?.showModal) {
  const triggers = document.querySelectorAll('a[href="/news?subscribe=1#newsletter-signup"]');
  let returnFocus = document.querySelector('a[aria-controls="newsletter-signup-dialog"]');

  for (const trigger of triggers) {
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-controls', dialog.id);
    trigger.addEventListener('click', (event) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      returnFocus = trigger;
      dialog.showModal();
    });
  }

  dialog.addEventListener('close', () => returnFocus.focus({ preventScroll: true }));

  if (dialog.open) {
    dialog.removeAttribute('open');
    dialog.showModal();
  }
}
