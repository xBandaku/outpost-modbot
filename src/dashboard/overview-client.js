/* global document */
const filters = document.querySelector('.module-filters');
const search = filters.querySelector('[type=search]');
const category = filters.querySelector('select');
const enabled = filters.querySelector('[type=checkbox]');
const cards = [...document.querySelectorAll('.module-card')];
const status = filters.querySelector('[role=status]');

function filterModules() {
  const terms = search.value.toLowerCase().trim();
  let count = 0;
  for (const card of cards) {
    const matches = card.textContent.toLowerCase().includes(terms)
      && (!category.value || card.dataset.category === category.value)
      && (!enabled.checked || card.dataset.enabled === 'true');
    card.hidden = !matches;
    if (matches) count++;
  }
  status.textContent = count ? `${count} of ${cards.length} modules` : 'No modules match.';
}

filters.addEventListener('input', filterModules);
filters.hidden = false;
filterModules();
