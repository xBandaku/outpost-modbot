/* global document */
const form = document.querySelector('.feed-form');
const button = form.querySelector('[data-check-feed]');
const input = form.elements.namedItem('url');
const status = form.querySelector('[role=status]');
let request = 0;
button.hidden = false;

input.addEventListener('input', () => {
  request++;
  button.disabled = false;
  status.hidden = true;
});

button.addEventListener('click', async () => {
  if (!input.reportValidity()) return;
  const current = ++request;
  const body = new URLSearchParams({ url: input.value.trim(), csrf: form.elements.namedItem('csrf').value });
  button.disabled = true;
  status.hidden = false;
  status.removeAttribute('data-error');
  status.textContent = 'Checking feed…';
  try {
    const response = await fetch(form.dataset.inspect, { method: 'POST', body });
    if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('Could not check the feed. Reload the dashboard and try again.');
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not check the feed.');
    if (request !== current) return;
    status.textContent = result.latest ? `${result.title} · Latest entry: ${result.latest}` : `${result.title} · No entries yet.`;
  } catch (error) {
    if (request !== current) return;
    status.setAttribute('data-error', '');
    status.textContent = error.message;
  } finally {
    if (request === current) button.disabled = false;
  }
});
