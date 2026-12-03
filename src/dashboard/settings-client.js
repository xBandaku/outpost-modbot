/* global document, window */
const toolbar = document.querySelector('.batch-settings');
const rows = [...document.querySelectorAll('form.row')].filter((form) => form.elements.namedItem('revision'));
const values = (row) => new FormData(row).getAll('value');
const initial = new Map(rows.map((row) => [row, JSON.stringify(values(row))]));
const button = toolbar.querySelector('button');
const status = toolbar.querySelector('[role=status]');
const sections = [...document.querySelectorAll('.settings-section')];
let reviewButton;
let discardButton;
let saving = false;
let saved = false;
const rowErrors = new Map();

function clearRowError(row) {
  const error = rowErrors.get(row);
  if (!error) return;
  error.field?.removeAttribute('aria-invalid');
  error.field?.removeAttribute('aria-errormessage');
  error.message.remove();
  rowErrors.delete(row);
}

function showRowError(key, text) {
  const row = rows.find((item) => item.elements.namedItem('key').value === key);
  if (!row) return;
  clearRowError(row);
  if (row.hidden) toolbar.dispatchEvent(new Event('settings:reveal'));
  const field = row.querySelector('.entity-control > [aria-haspopup]') ?? row.querySelector('[name=value]:not([type=hidden])');
  const message = document.createElement('p');
  message.className = 'setting-error';
  message.id = 'setting-error-' + key;
  message.textContent = text.startsWith(key + ': ') ? text.slice(key.length + 2) : text;
  row.append(message);
  field?.setAttribute('aria-invalid', 'true');
  field?.setAttribute('aria-errormessage', message.id);
  rowErrors.set(row, { field, message });
  row.scrollIntoView({ block: 'center' });
  field?.focus({ preventScroll: true });
}

function pending() {
  return rows.filter((row) => JSON.stringify(values(row)) !== initial.get(row));
}

function refresh() {
  const changed = new Set(pending());
  const count = changed.size;
  button.disabled = saving || count === 0;
  if (reviewButton) reviewButton.disabled = button.disabled;
  if (discardButton) discardButton.disabled = button.disabled;
  for (const row of rows) row.classList.toggle('is-changed', changed.has(row));
  status.textContent = count ? `${count} unsaved ${count === 1 ? 'setting' : 'settings'}` : 'No unsaved settings';
}

if (sections.length) {
  const search = document.createElement('input');
  search.type = 'search';
  search.placeholder = 'Search settings';
  search.setAttribute('aria-label', 'Search settings');
  const actions = document.createElement('div');
  actions.className = 'settings-save-actions';
  actions.innerHTML = '<button type="button" class="btn">Discard changes</button><button type="button" class="btn">Review changes</button>';
  [discardButton, reviewButton] = actions.querySelectorAll('button');
  actions.append(button);
  toolbar.prepend(search);
  toolbar.append(actions);
  const empty = document.createElement('p');
  empty.className = 'panel muted';
  empty.textContent = 'No settings match your search.';
  empty.hidden = true;
  empty.setAttribute('role', 'status');
  sections.at(-1).after(empty);
  const dialog = document.createElement('dialog');
  dialog.className = 'entity-picker settings-review';
  dialog.setAttribute('aria-labelledby', 'settings-review-heading');
  dialog.innerHTML = '<h2 id="settings-review-heading">Review changes</h2><table><thead><tr><th scope="col">Setting</th><th scope="col">Saved</th><th scope="col">New</th></tr></thead><tbody></tbody></table><div class="settings-save-actions"><button class="btn" type="button">Back to editing</button><button class="btn" type="button">Save all</button></div>';
  document.body.append(dialog);

  const field = (row) => row.querySelector('select[name=value], input[name=value]:not([type=hidden]), textarea[name=value]');
  const title = (row) => row.querySelector('.k').firstChild.textContent.trim();
  const format = (control, selected) => {
    if (control.tagName === 'SELECT') return selected.filter(Boolean).map((value) => [...control.options].find((option) => option.value === value)?.text ?? value).join(', ') || 'Not set';
    if (control.type === 'checkbox') return selected.includes(control.value) ? 'On' : 'Off';
    return selected[0] || 'Not set';
  };
  function filter() {
    const terms = search.value.toLowerCase().trim().split(/\s+/);
    for (const row of rows) {
      const haystack = (row.querySelector('.k').textContent + ' ' + row.elements.namedItem('key').value).toLowerCase();
      row.hidden = !terms.every((term) => haystack.includes(term));
    }
    for (const section of sections) section.hidden = !section.querySelector('.row:not([hidden])');
    empty.hidden = sections.some((section) => !section.hidden);
  }
  search.addEventListener('input', filter);

  discardButton.addEventListener('click', () => {
    for (const row of pending()) {
      const control = field(row);
      const original = JSON.parse(initial.get(row));
      if (control.tagName === 'SELECT') {
        for (const option of control.options) option.selected = original.includes(option.value);
      } else if (control.type === 'checkbox') control.checked = original.includes(control.value);
      else control.value = original[0] ?? '';
      control.dispatchEvent(new Event('change', { bubbles: true }));
    }
    refresh();
    status.textContent = 'Unsaved changes discarded.';
  });

  reviewButton.addEventListener('click', () => {
    const body = dialog.querySelector('tbody');
    body.replaceChildren();
    for (const row of pending()) {
      const control = field(row);
      const entry = body.insertRow();
      const name = document.createElement('th');
      name.scope = 'row';
      name.textContent = title(row);
      entry.append(name);
      entry.insertCell().textContent = format(control, JSON.parse(initial.get(row)));
      entry.insertCell().textContent = format(control, values(row));
    }
    dialog.showModal();
  });
  const [close, confirm] = dialog.querySelectorAll('button');
  close.addEventListener('click', () => dialog.close());
  confirm.addEventListener('click', () => {
    dialog.close();
    button.click();
  });
  toolbar.addEventListener('settings:reveal', () => { search.value = ''; filter(); });
}

for (const row of rows) {
  const changed = () => { clearRowError(row); refresh(); };
  row.addEventListener('input', changed);
  row.addEventListener('change', changed);
}

for (const row of document.querySelectorAll('.settings-grid > form.row')) {
  const save = row.querySelector('button[value=save]');
  if (!save) continue;
  save.disabled = true;
  save.hidden = true;
  const actions = save.closest('.actions');
  if (!actions.querySelector('button:not([hidden])')) actions.hidden = true;
  row.addEventListener('submit', (event) => {
    if (!event.submitter || event.submitter.value === 'save') event.preventDefault();
  });
}

window.addEventListener('beforeunload', (event) => {
  if (saved || !pending().length) return;
  event.preventDefault();
  event.returnValue = true;
});

button.addEventListener('click', async () => {
  const changed = pending();
  if (saving || !changed.length) return;
  const invalid = changed.find((row) => [...row.elements].some((control) => control.willValidate && !control.validity.valid));
  if (invalid) {
    if (invalid.hidden) toolbar.dispatchEvent(new Event('settings:reveal'));
    return invalid.reportValidity();
  }
  const edits = changed.map((row) => ({
    key: row.elements.namedItem('key').value,
    revision: row.elements.namedItem('revision').value,
    values: values(row),
  }));
  saving = true;
  refresh();
  status.textContent = 'Saving settings…';
  changed.forEach(clearRowError);
  rows.forEach((row) => { row.inert = true; });
  try {
    const result = await fetch(toolbar.dataset.action, {
      method: 'POST',
      body: new URLSearchParams({ csrf: toolbar.dataset.csrf, edits: JSON.stringify(edits) }),
    });
    const destination = new URL(result.url);
    const error = destination.searchParams.get('err');
    if (error) throw Object.assign(new Error(error), { settingKey: destination.searchParams.get('field') });
    if (!result.ok || !destination.searchParams.has('ok')) throw new Error('Could not save settings. Check your session and try again.');
    saved = true;
    window.location.assign(destination);
  } catch (error) {
    saving = false;
    rows.forEach((row) => { row.inert = false; });
    refresh();
    status.textContent = error.message;
    if (error.settingKey) showRowError(error.settingKey, error.message);
  }
});

toolbar.hidden = false;
refresh();

for (const editor of document.querySelectorAll('.member-editor')) {
  const { kind } = editor.dataset;
  const rowValue = (key) => [...editor.querySelectorAll('form.row')]
    .find((row) => row.elements.namedItem('key').value === key)?.querySelector('[name=value]');
  const channel = rowValue(kind);
  const message = rowValue(kind + 'message');
  const rules = rowValue('rules');
  const preview = editor.querySelector('[data-message-preview]');
  const form = editor.querySelector('.member-test');
  const { server, count } = editor.closest('.member-panels').dataset;
  const submit = form.querySelector('button');

  function render() {
    const sample = {
      user: '@Sample member', username: 'Sample member', server, count,
      rules: rules?.value ? rules.selectedOptions[0].text : 'the rules',
    };
    preview.textContent = message.value.replace(/\{(\w+)\}/g, (match, key) => Object.hasOwn(sample, key) ? sample[key] : match)
      || 'Enter a message to see the preview.';
    form.elements.namedItem('channel').value = channel.value;
    form.elements.namedItem('message').value = message.value;
    form.elements.namedItem('rules').value = rules?.value ?? '';
    submit.disabled = !channel.value || !message.value.trim();
  }
  editor.addEventListener('input', render);
  editor.addEventListener('change', render);
  form.hidden = false;
  render();
}

for (const testForm of document.querySelectorAll('.channel-test')) testForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const submit = testForm.querySelector('button');
  const feedback = testForm.querySelector('[role=status]');
  if (submit.disabled) return;
  submit.disabled = true;
  feedback.textContent = 'Sending test message…';
  try {
    const result = await fetch(testForm.action, {
      method: 'POST',
      body: new URLSearchParams(new FormData(testForm)),
    });
    const params = new URL(result.url).searchParams;
    feedback.textContent = params.get('ok') ?? params.get('err') ?? 'The dashboard could not confirm delivery.';
  } catch {
    feedback.textContent = 'The dashboard could not confirm delivery.';
  } finally {
    submit.disabled = false;
  }
});
