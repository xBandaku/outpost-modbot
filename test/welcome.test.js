import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { formatWelcome } from '../src/welcome.js';

const config = JSON.parse(readFileSync(new URL('../config.json', import.meta.url)));
const info = { userId: '123', username: 'newbie', server: 'Test Server', count: 4, rulesChannelId: '999' };

test('welcome: fills every placeholder in the configured message', () => {
  const text = formatWelcome(config.welcome.message, info);
  assert.match(text, /<@123>/);
  assert.match(text, /\*\*Test Server\*\*/);
  assert.match(text, /#4/);
  assert.match(text, /<#999>/);
  assert.doesNotMatch(text, /\{\w+\}/);
});

test('welcome: {username} and repeated placeholders', () => {
  assert.equal(formatWelcome('{username} / {username}', info), 'newbie / newbie');
});

test('welcome: falls back when rules channel or count is missing', () => {
  const text = formatWelcome('{rules} {count}', { ...info, rulesChannelId: undefined, count: null });
  assert.equal(text, 'the rules ?');
});

test('goodbye: uses the plain username, not a mention', () => {
  const text = formatWelcome(config.goodbye.message, { ...info, count: 3 });
  assert.match(text, /\*\*newbie\*\*/);
  assert.match(text, /Test Server/);
  assert.match(text, /3 members/);
  assert.doesNotMatch(text, /<@/);
  assert.doesNotMatch(text, /\{\w+\}/);
});

test('welcome: unknown placeholders are left alone', () => {
  assert.equal(formatWelcome('hi {nope}', info), 'hi {nope}');
});
