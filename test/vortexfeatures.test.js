import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkMessage } from '../src/automod.js';
import { dehoistedName } from '../src/dehoist.js';

const settings = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8')).automod;
const msg = (content) => ({ content, author: { id: 'u' }, mentions: [] });

test('anti-everyone catches @everyone / @here attempts, and can be switched off', () => {
  assert.equal(checkMessage(msg('hey @everyone free stuff'), settings).rule, 'Mass ping attempt');
  assert.equal(checkMessage(msg('@HERE look'), settings).rule, 'Mass ping attempt');
  assert.equal(checkMessage(msg('email me at everyone@example.com'), settings), null, 'not an email address');
  assert.equal(checkMessage(msg('hey @everyone'), { ...settings, antiEveryone: false }), null);
});

test('max lines catches wall-of-text spam', () => {
  const wall = Array.from({ length: 31 }, (_, i) => `line ${i}`).join('\n');
  assert.equal(checkMessage(msg(wall), settings).rule, 'Too many lines');
  assert.equal(checkMessage(msg('a\nb\nc'), settings), null);
  assert.equal(checkMessage(msg(wall), { ...settings, maxLines: 0 }), null, '0 means no limit');
});

test('dehoisting strips leading symbols, leaves normal names alone', () => {
  assert.equal(dehoistedName('!!!CoolGuy'), 'CoolGuy');
  assert.equal(dehoistedName('  . Zed'), 'Zed');
  assert.equal(dehoistedName('!!'), 'Moderated name');
  assert.equal(dehoistedName('Bear'), null);
  assert.equal(dehoistedName('xX_gamer'), null, 'letters first: no change');
  assert.equal(dehoistedName(null), null);
});
