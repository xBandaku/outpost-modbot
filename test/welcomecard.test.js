import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildWelcomeSvg, escapeXml, nameFontSize, renderWelcomeCard, avatarDataUri } from '../src/welcomecard.js';

test('card: names are escaped so they cannot break the image', () => {
  assert.equal(escapeXml('<b>&"x\''), '&lt;b&gt;&amp;&quot;x&apos;');
  const svg = buildWelcomeSvg({ username: '<script>', serverName: 'A&B', memberCount: 3, avatar: null });
  assert.ok(svg.includes('&lt;script&gt;'));
  assert.ok(!svg.includes('<script>'));
  assert.ok(svg.includes('WELCOME TO A&amp;B'));
});

test('card: long names get a smaller font; no avatar shows the first letter', () => {
  assert.ok(nameFontSize('ALongerUsernameThatKeepsGoing') < nameFontSize('short'));
  assert.match(buildWelcomeSvg({ username: 'bear', serverName: 'S', memberCount: 1, avatar: null }), />B<\/text>/);
});

test('card: renders a real PNG', () => {
  const png = renderWelcomeCard({ username: 'tester', serverName: 'Test Server', memberCount: 9, avatar: null });
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  assert.ok(png.length > 1000);
});

test('card: avatar loader accepts PNG/JPEG, skips WebP and failures', async () => {
  const fake = (type, ok = true) => async () => ({ ok, headers: new Map([['content-type', type]]), arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer });
  assert.match(await avatarDataUri('x', fake('image/png')), /^data:image\/png;base64,AQID$/);
  assert.equal(await avatarDataUri('x', fake('image/webp')), null);
  assert.equal(await avatarDataUri('x', fake('image/png', false)), null);
  assert.equal(await avatarDataUri(null), null);
});
