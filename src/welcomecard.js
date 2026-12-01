// Welcome image card: an SVG design rendered to PNG with resvg (no native build tools needed).
import { Resvg } from '@resvg/resvg-js';

const W = 900;
const H = 300;

export const escapeXml = (s) => String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]);

/** Shrinks long names so they still fit on the card. */
export function nameFontSize(name) {
  const len = [...String(name)].length;
  if (len <= 12) return 56;
  if (len <= 18) return 46;
  if (len <= 24) return 38;
  return 30;
}

/** The card design as SVG. `avatar` is a data: URI or null (then a placeholder circle is drawn). */
export function buildWelcomeSvg({ username, serverName, memberCount, avatar, accent = '#5b4ce0', accent2 = '#6fe6ea' }) {
  const name = escapeXml([...String(username)].slice(0, 32).join(''));
  const size = nameFontSize(username);
  const avatarSvg = avatar
    ? `<image href="${avatar}" x="60" y="60" width="180" height="180" clip-path="url(#round)" preserveAspectRatio="xMidYMid slice"/>`
    : `<circle cx="150" cy="150" r="90" fill="#1b1f33"/><text x="150" y="172" text-anchor="middle" font-size="72" fill="${accent2}" font-weight="700">${escapeXml([...String(username)][0] ?? '?').toUpperCase()}</text>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#0b0c14"/>
      <stop offset="1" stop-color="#171a2b"/>
    </linearGradient>
    <linearGradient id="glow" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="${accent}"/>
      <stop offset="1" stop-color="${accent2}"/>
    </linearGradient>
    <clipPath id="round"><circle cx="150" cy="150" r="90"/></clipPath>
    <clipPath id="card"><rect width="${W}" height="${H}" rx="28"/></clipPath>
  </defs>
  <g clip-path="url(#card)">
  <rect width="${W}" height="${H}" fill="url(#bg)"/>
  <rect x="0" y="${H - 8}" width="${W}" height="8" fill="url(#glow)"/>
  <circle cx="${W - 60}" cy="40" r="140" fill="${accent}" opacity="0.10"/>
  <circle cx="${W - 10}" cy="${H - 20}" r="90" fill="${accent2}" opacity="0.07"/>
  <circle cx="150" cy="150" r="98" fill="url(#glow)"/>
  ${avatarSvg}
  <text x="290" y="110" font-size="24" letter-spacing="6" fill="${accent2}" font-weight="700">WELCOME TO ${escapeXml(String(serverName).toUpperCase())}</text>
  <text x="290" y="${118 + size}" font-size="${size}" fill="#f2f4ff" font-weight="800">${name}</text>
  <text x="290" y="${160 + size}" font-size="26" fill="#aeb5d1">You're member #${escapeXml(memberCount ?? '?')} · Glad you made it! 🐼</text>
  </g>
</svg>`;
}

/** Fetches an avatar and returns it as a data: URI (or null if it can't be loaded). */
export async function avatarDataUri(url, fetchImpl = fetch) {
  if (!url) return null;
  try {
    const res = await fetchImpl(url);
    if (!res.ok) return null;
    const type = res.headers.get('content-type') ?? 'image/png';
    if (!/png|jpe?g|gif/.test(type)) return null; // resvg reads PNG/JPEG/GIF
    const bytes = Buffer.from(await res.arrayBuffer());
    return `data:${type.split(';')[0]};base64,${bytes.toString('base64')}`;
  } catch {
    return null;
  }
}

/** Renders the card to a PNG Buffer. */
export function renderWelcomeCard(options) {
  const svg = buildWelcomeSvg(options);
  return new Resvg(svg, {
    fitTo: { mode: 'width', value: W },
    font: { loadSystemFonts: true, defaultFontFamily: 'Segoe UI' },
  }).render().asPng();
}
