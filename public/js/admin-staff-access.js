document.querySelectorAll('.admin-staff-access-trigger').forEach((button) => {
  const dialog = document.getElementById(button.getAttribute('aria-controls'));
  const picker = dialog.querySelector('.admin-role-picker');
  const roleSummary = picker.querySelector('summary');
  const roleValue = picker.querySelector('.admin-role-value');
  const roleForm = picker.closest('form');
  const checkedRole = () => picker.querySelector('input:checked');

  const updateRole = () => {
    roleValue.textContent = checkedRole().labels[0].textContent.trim();
  };
  const closePicker = () => {
    picker.open = false;
    roleSummary.focus();
  };

  button.addEventListener('click', () => dialog.showModal());
  picker.addEventListener('toggle', () => {
    if (picker.open) checkedRole().focus({ preventScroll: true });
  });
  picker.addEventListener('change', updateRole);
  picker.addEventListener('click', (event) => {
    const option = event.target.closest('label')?.control;
    if (!option || (event.target === option && event.detail === 0)) return;
    if (event.target !== option) event.preventDefault();
    option.checked = true;
    updateRole();
    closePicker();
  });
  picker.addEventListener('keydown', (event) => {
    if (!picker.open) return;
    const confirming = event.target.matches('input[type="radio"]') && ['Enter', ' '].includes(event.key);
    if (event.key === 'Escape' || confirming) {
      event.preventDefault();
      event.stopPropagation();
      closePicker();
    }
  });
  dialog.addEventListener('click', (event) => {
    if (!picker.contains(event.target)) picker.open = false;
  });
  dialog.addEventListener('close', () => {
    picker.open = false;
    roleForm.reset();
    updateRole();
    button.focus();
  });
});
