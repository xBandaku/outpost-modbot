import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Events } from '@fluxerjs/core';
import { createContext } from '../src/context.js';
import { setupHealth } from '../src/features/health.js';

test('after a crash: the log card and a DM to bot owners say why and where the details are', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'modbot-health-'));
  writeFileSync(join(dataDir, 'state.json'), JSON.stringify({ cleanExit: false, lastBeat: Date.now() - 5 * 60e3, lastError: "Cannot read properties of undefined (reading 'id')\n    at x" }));
  const handlers = new Map();
  const dms = [];
  const guild = { id: 'g1', name: 'Test', channels: { size: 1 } };
  const client = {
    on: (ev, fn) => handlers.set(ev, [...(handlers.get(ev) ?? []), fn]),
    guilds: new Map([['g1', guild]]),
    users: { resolve: async (id) => ({ id, send: async (t) => dms.push([id, t]) }) },
  };
  const ctx = createContext({ client, config: { prefix: '!', roles: { exempt: [] }, channels: { automodLog: 'automod-log' }, botOwners: ['12345'] }, dataDir });
  const logged = [];
  ctx.log = async (_g, _ch, card) => logged.push(card);
  ctx.card = (c) => c;
  ctx.withGuild = (_g, fn) => fn();
  const EVENTS = ['SIGINT', 'SIGTERM', 'message', 'unhandledRejection', 'uncaughtException'];
  const before = Object.fromEntries(EVENTS.map((ev) => [ev, new Set(process.listeners(ev))]));
  setupHealth(ctx);
  try {
    for (const fn of handlers.get(Events.Ready)) await fn();
    assert.equal(logged.length, 1);
    assert.match(logged[0].title, /restarted after a crash/);
    assert.match(logged[0].details[0], /Last error: `Cannot read properties of undefined \(reading 'id'\)`$/);
    assert.ok(logged[0].details.some((d) => /pm2 logs modbot/.test(d)));
    assert.equal(dms.length, 1);
    assert.equal(dms[0][0], '12345');
    assert.match(dms[0][1], /went down about \*\*5m\*\* ago[\s\S]*Last error/);
    for (const fn of handlers.get(Events.Ready)) await fn();
    assert.equal(dms.length, 1, 'reported once, even if Ready fires again');
  } finally {
    // Don't leave this test's shutdown handlers on the test runner.
    for (const ev of EVENTS) for (const l of process.listeners(ev)) if (!before[ev].has(l)) process.removeListener(ev, l);
  }
});
