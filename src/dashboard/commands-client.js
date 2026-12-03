/* global document */
for (const button of document.querySelectorAll('[data-copy-command]')) {
  if (!navigator.clipboard?.writeText) break;
  button.hidden = false;
  button.addEventListener('click', async () => {
    const command = button.closest('.module-command').querySelector('code').textContent;
    const status = button.closest('.panel').querySelector('[role=status]');
    try {
      await navigator.clipboard.writeText(command);
      status.textContent = 'Copied ' + command;
    } catch {
      status.textContent = 'Clipboard unavailable. Select the command text to copy it.';
    }
  });
}
