/* global document */
const templates = {
  alerts: { title: 'Game alerts', emoji: ['🎮', '🆓', '🔔'], unique: false },
  events: { title: 'Event pings', emoji: ['📅', '🏆', '🎉'], unique: false },
  colors: { title: 'Pick one color', emoji: ['🔴', '🔵', '🟢'], unique: true },
};
const chooser = document.querySelector('.role-templates');
const editors = [...document.querySelectorAll('[data-role-editor]')];
chooser.hidden = false;
editors.forEach((editor) => { editor.hidden = true; });
const buttons = [...chooser.querySelectorAll('[data-role-template]')];
for (const button of buttons) {
  button.setAttribute('aria-pressed', 'false');
  button.addEventListener('click', () => {
    const key = button.dataset.roleTemplate;
    const mode = key === 'existing' ? 'existing' : 'new';
    const editor = editors.find((item) => item.dataset.roleEditor === mode);
    editors.forEach((item) => { item.hidden = item !== editor; });
    buttons.forEach((item) => item.setAttribute('aria-pressed', String(item === button)));
    const template = templates[key];
    if (template) {
      const form = editor.querySelector('form');
      form.elements.namedItem('title').value = template.title;
      form.elements.namedItem('unique').checked = template.unique;
      [...form.querySelectorAll('[name=emoji]')].forEach((input, index) => {
        const role = form.querySelectorAll('[name=role]')[index];
        input.placeholder = template.emoji[index] ?? '';
        input.value = index === 0 || role.value ? input.placeholder : '';
        role.onchange = () => {
          if (role.value && !input.value) input.value = input.placeholder;
          else if (!role.value && index > 0 && input.value === input.placeholder) input.value = '';
        };
      });
    }
    editor.querySelector('h2').focus();
  });
}
