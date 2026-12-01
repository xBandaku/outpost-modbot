import { test } from 'node:test';
import assert from 'node:assert/strict';
import Anthropic from '@anthropic-ai/sdk';
import { AiModerator, DailyBudget, Verdict, meetsSeverity, shouldCheck, SYSTEM_PROMPT } from '../src/ai.js';

// A stand-in for the Claude client: records the request and returns a canned response.
function fakeClient(respond) {
  const calls = [];
  return {
    calls,
    messages: {
      parse: async (req) => {
        calls.push(req);
        return respond(req);
      },
    },
  };
}

const ok = (verdict) => () => ({ stop_reason: 'end_turn', parsed_output: verdict });
const clean = { flagged: false, category: 'none', severity: 'low', reason: 'Fine.' };

test('shouldCheck: skips tiny or letterless messages', () => {
  assert.equal(shouldCheck('lol', 4), false);
  assert.equal(shouldCheck('😂😂😂😂', 4), false);
  assert.equal(shouldCheck('12345', 4), false);
  assert.equal(shouldCheck('   ', 4), false);
  assert.equal(shouldCheck('you are awful', 4), true);
});

test('meetsSeverity: compares levels in order', () => {
  assert.equal(meetsSeverity('high', 'medium'), true);
  assert.equal(meetsSeverity('medium', 'medium'), true);
  assert.equal(meetsSeverity('low', 'medium'), false);
});

test('DailyBudget: stops at the limit and resets the next day', () => {
  const b = new DailyBudget(2);
  const d1 = new Date('2026-11-30T10:00:00Z');
  assert.equal(b.take(d1), true);
  assert.equal(b.take(d1), true);
  assert.equal(b.take(d1), false);
  assert.equal(b.take(new Date('2026-12-01T00:00:01Z')), true);
});

test('Verdict schema: accepts valid output, rejects unknown categories', () => {
  assert.ok(Verdict.safeParse({ flagged: true, category: 'scam', severity: 'high', reason: 'Phishing link.' }).success);
  assert.equal(Verdict.safeParse({ flagged: true, category: 'spam', severity: 'high', reason: 'x' }).success, false);
});

test('check: sends Haiku 5.5 request with thinking off, low effort, message in tags', async () => {
  const client = fakeClient(ok(clean));
  const mod = new AiModerator({ model: 'claude-haiku-5-5', maxChecksPerDay: 10, client });
  assert.deepEqual(await mod.check('gg everyone'), clean);

  const req = client.calls[0];
  assert.equal(req.model, 'claude-haiku-5-5');
  assert.deepEqual(req.thinking, { type: 'disabled' });
  assert.equal(req.output_config.effort, 'low');
  assert.ok(req.output_config.format, 'structured output format is set');
  assert.equal(req.system, SYSTEM_PROMPT);
  assert.equal(req.messages[0].content, '<message>\ngg everyone\n</message>');
});

test('check: returns the flagged verdict from the model', async () => {
  const bad = { flagged: true, category: 'harassment', severity: 'high', reason: 'Tells someone to kill themselves.' };
  const mod = new AiModerator({ model: 'claude-haiku-5-5', maxChecksPerDay: 10, client: fakeClient(ok(bad)) });
  assert.deepEqual(await mod.check('kys loser'), bad);
});

test('check: a refusal becomes a flag for a human, not a silent pass', async () => {
  const client = fakeClient(() => ({ stop_reason: 'refusal', parsed_output: null }));
  const v = await new AiModerator({ model: 'm', maxChecksPerDay: 10, client }).check('something');
  assert.equal(v.flagged, true);
  assert.equal(v.severity, 'medium');
});

test('check: API errors return null instead of crashing the bot', async () => {
  const client = fakeClient(() => {
    throw new Anthropic.APIError(500, { message: 'boom' }, 'boom', new Headers());
  });
  assert.equal(await new AiModerator({ model: 'm', maxChecksPerDay: 10, client }).check('hello there'), null);
});

test('check: no API call once the daily limit is used up', async () => {
  const client = fakeClient(ok(clean));
  const mod = new AiModerator({ model: 'm', maxChecksPerDay: 1, client });
  await mod.check('first message');
  assert.equal(await mod.check('second message'), null);
  assert.equal(client.calls.length, 1);
});
