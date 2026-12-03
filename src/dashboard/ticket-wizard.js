/* global document */
const wizard = document.querySelector('.ticket-wizard');
const steps = [...wizard.querySelectorAll('[data-ticket-step]')];
const previous = wizard.querySelector('[data-previous]');
const next = wizard.querySelector('[data-next]');
const publish = wizard.querySelector('[data-publish]');
const count = wizard.querySelector('[data-step-count]');
const status = wizard.querySelector('[role=status]');
const roles = wizard.elements.namedItem('staffRole');
const channel = wizard.elements.namedItem('channel');
const logChannel = wizard.elements.namedItem('logChannel');
const selectedCategories = () => [...wizard.querySelectorAll('[name=category]:checked')];
let current = 0;

function showStep(step, focus = true) {
  current = step;
  steps.forEach((section, index) => { section.hidden = index !== step; });
  previous.hidden = step === 0;
  next.hidden = step === steps.length - 1;
  publish.hidden = !next.hidden;
  count.textContent = `Step ${step + 1} of ${steps.length}`;
  status.textContent = '';
  if (!publish.hidden) {
    const items = selectedCategories().map((category) => {
      const item = document.createElement('li');
      item.textContent = category.dataset.caption;
      return item;
    });
    wizard.querySelector('[data-panel-categories]').replaceChildren(...items);
    wizard.querySelector('[data-panel-destination]').textContent = `Post in ${channel.selectedOptions[0].text}.`;
    wizard.querySelector('[data-panel-roles]').textContent = `Invite staff with ${[...roles.selectedOptions].map((role) => role.text).join(', ')}.`;
    wizard.querySelector('[data-panel-log]').textContent = `Log ticket activity in ${logChannel.value ? logChannel.selectedOptions[0].text : 'the default moderation log'}.`;
  }
  if (focus) {
    const title = steps[step].querySelector('legend');
    title.tabIndex = -1;
    title.focus();
  }
}

previous.addEventListener('click', () => showStep(current - 1));
next.addEventListener('click', () => {
  if (current === 0 && !roles.value) status.textContent = 'Choose at least one staff role.';
  else if (current === 1 && !selectedCategories().length) status.textContent = 'Choose at least one ticket category.';
  else if (current === 1 && !channel.value) status.textContent = 'Choose a channel for the ticket panel.';
  else showStep(current + 1);
});
wizard.addEventListener('submit', (event) => {
  if (current !== steps.length - 1) event.preventDefault();
});
count.hidden = false;
showStep(0, false);
