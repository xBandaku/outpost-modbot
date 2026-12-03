/* global document */
{
  const navigation = document.querySelector('nav.side');
  const serverName = navigation?.querySelector('.gname');
  if (serverName) {
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'btn nav-toggle';
    const setExpanded = (expanded) => {
      navigation.toggleAttribute('data-collapsed', !expanded);
      toggle.setAttribute('aria-expanded', String(expanded));
      toggle.textContent = expanded ? 'Hide sections' : 'Show sections';
    };
    toggle.addEventListener('click', () => setExpanded(navigation.hasAttribute('data-collapsed')));
    setExpanded(false);
    serverName.after(toggle);
  }

  const picker = document.createElement('dialog');
  picker.className = 'entity-picker';
  picker.setAttribute('aria-labelledby', 'entity-picker-title');
  picker.innerHTML = '<h2 id="entity-picker-title"></h2><input type="search" aria-label="Search options" autofocus><div class="entity-options"></div><button class="btn" type="button">Done</button>';
  document.body.append(picker);
  const search = picker.querySelector('input');
  const results = picker.querySelector('.entity-options');
  let active;

  function renderOptions() {
    const query = search.value.trim().toLowerCase();
    const options = [...active.options].filter((option) => option.text.toLowerCase().includes(query));
    results.replaceChildren(...options.map((option) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.disabled = option.disabled;
      button.textContent = option.text;
      button.setAttribute('aria-pressed', String(option.selected));
      button.addEventListener('click', () => {
        option.selected = !active.multiple || !option.selected;
        active.dispatchEvent(new Event('change', { bubbles: true }));
        if (active.multiple) button.setAttribute('aria-pressed', String(option.selected));
        else picker.close();
      });
      return button;
    }));
    if (!options.length) results.textContent = 'No matching options.';
  }

  search.addEventListener('input', renderOptions);
  picker.querySelector('.btn').addEventListener('click', () => picker.close());
  for (const select of document.querySelectorAll('main select')) {
    const example = [...select.options].find((option) => /^\d+$/.test(option.value) && /^[#@]/.test(option.text));
    if (!example || select.disabled) continue;
    const kind = example.text.startsWith('#') ? 'channel' : 'role';
    const label = select.closest('label');
    const name = label?.firstChild?.textContent.trim() || select.closest('.row')?.querySelector('.k')?.firstChild?.textContent.trim() || kind;
    const control = document.createElement('div');
    control.className = 'entity-control';
    const chips = document.createElement('span');
    chips.className = 'entity-chips';
    const open = document.createElement('button');
    open.className = 'btn small';
    open.type = 'button';
    open.setAttribute('aria-haspopup', 'dialog');
    control.append(chips, open);
    if (label) {
      const field = document.createElement('div');
      field.className = 'entity-field';
      const caption = document.createElement('span');
      caption.textContent = name;
      label.replaceWith(field);
      field.append(caption, select, control);
    } else select.after(control);
    select.hidden = true;

    function sync() {
      const options = [...select.selectedOptions].filter((option) => option.value);
      open.textContent = select.multiple ? `+ Add ${kind}` : (options[0]?.text ?? `Choose ${kind}`) + ' ▾';
      open.setAttribute('aria-label', `${name}: ${open.textContent}`);
      chips.replaceChildren(...(select.multiple ? options : []).map((option) => {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = option.text + ' ×';
        remove.setAttribute('aria-label', `Remove ${option.text} from ${name}`);
        remove.addEventListener('click', () => {
          option.selected = false;
          select.dispatchEvent(new Event('change', { bubbles: true }));
          open.focus();
        });
        return remove;
      }));
    }

    select.addEventListener('change', sync);
    select.form?.addEventListener('reset', () => queueMicrotask(sync));
    select.addEventListener('invalid', (event) => {
      event.preventDefault();
      if (!picker.open) {
        open.focus();
        open.click();
      }
    });
    open.addEventListener('click', () => {
      active = select;
      picker.querySelector('h2').textContent = name;
      search.placeholder = `Search ${kind}s`;
      search.value = '';
      renderOptions();
      picker.showModal();
    });
    sync();
  }
}
