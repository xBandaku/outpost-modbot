import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changeLines, commitList, commitsBetween } from '../src/features/deploynotice.js';

test('changeLines: bullets win (wrapped ones joined, labels and the trailer dropped)', () => {
  const body = 'Security\n- Palworld checks only run for trusted servers: they send\n  the owner\'s password.\n- Private addresses are blocked.\n\nFeatures\n- RSS stops at 300 items.\n\nCo-Authored-By: Someone <a@b.c>\n';
  assert.deepEqual(changeLines(body), [
    'Palworld checks only run for trusted servers: they send the owner\'s password.',
    'Private addresses are blocked.',
    'RSS stops at 300 items.',
  ]);
});

test('changeLines: with no bullets the first paragraph becomes one line per sentence; long lines are cut', () => {
  const body = 'Channel settings held names. A rename could send posts to the wrong place! findChannel now takes IDs.\n\nSecond paragraph is ignored.\n\nCo-Authored-By: x';
  assert.deepEqual(changeLines(body), ['Channel settings held names.', 'A rename could send posts to the wrong place!', 'findChannel now takes IDs.']);
  assert.equal(changeLines('- ' + 'x'.repeat(300))[0].length, 160);
  assert.deepEqual(changeLines(''), []);
  assert.deepEqual(changeLines('Co-Authored-By: x'), []);
  assert.equal(changeLines(Array.from({ length: 12 }, (_, i) => `- item ${i}`).join('\n')).length, 6, 'at most six lines per commit');
});

test('commitsBetween reads real commits (no merges) with their changes; commitList lists them and cuts at a whole commit', async () => {
  let asked;
  const stdout = 'aaaaaaa\x1fAdd !whois\x1f- shows joins\n- shows roles\n\nCo-Authored-By: x\n\x1e\nbbbbbbb\x1fFix the starboard\x1f\x1e\n';
  const commits = await commitsBetween('.', 'x', 'y', { exec: async (_c, args) => { asked = args; return { stdout }; } });
  assert.ok(asked.includes('--no-merges'), 'the merge commit is skipped');
  assert.deepEqual(commits, [
    { hash: 'aaaaaaa', subject: 'Add !whois', changes: ['shows joins', 'shows roles'] },
    { hash: 'bbbbbbb', subject: 'Fix the starboard', changes: [] },
  ]);
  assert.equal(commitList(commits), '• `aaaaaaa` **Add !whois**\n   ◦ shows joins\n   ◦ shows roles\n• `bbbbbbb` **Fix the starboard**');
  const cut = commitList(commits, 70);
  assert.match(cut, /Add !whois[\s\S]*\n…$/);
  assert.doesNotMatch(cut, /Fix the starboard/, 'the second commit would not fit, so it is left out whole');
});
