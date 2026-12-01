// Game server checks for the status panel. Supported:
//   a2s      Steam/Source query over UDP (ARK, most Steam dedicated servers): name, map, players
//   palworld Palworld's REST API (/v1/api/info + /metrics, needs its admin password in .env)
//   tcp      is the port open?
//   http     does the URL answer?
// Each returns { online, players, maxPlayers, name, map, version, ping, error }.
import dgram from 'node:dgram';
import net from 'node:net';

const A2S_INFO = Buffer.concat([Buffer.from([0xff, 0xff, 0xff, 0xff, 0x54]), Buffer.from('Source Engine Query\0', 'latin1')]);

function readString(buf, offset) {
  const end = buf.indexOf(0, offset);
  if (end === -1) throw new Error('bad reply');
  return [buf.toString('utf8', offset, end), end + 1];
}

/** Parses an A2S_INFO reply (header 0x49). */
export function parseA2SInfo(buf) {
  if (buf.readInt32LE(0) !== -1 || buf[4] !== 0x49) throw new Error('not an A2S_INFO reply');
  let o = 6; // header + protocol byte
  let name; let map; let folder; let game;
  [name, o] = readString(buf, o);
  [map, o] = readString(buf, o);
  [folder, o] = readString(buf, o);
  [game, o] = readString(buf, o);
  o += 2; // app id
  const players = buf[o];
  const maxPlayers = buf[o + 1];
  const bots = buf[o + 2];
  o += 3 + 4; // bots, server type, environment, visibility, vac
  let version = null;
  try { [version] = readString(buf, o); } catch { /* old servers */ }
  return { name, map, folder, game, players, maxPlayers, bots, version };
}

export function queryA2S(host, port, { timeoutMs = 3000, socketFactory = () => dgram.createSocket('udp4') } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const sock = socketFactory();
    let done = false;
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); try { sock.close(); } catch { /* closed */ } resolve(r); };
    const timer = setTimeout(() => finish({ online: false, error: 'no reply (timeout)' }), timeoutMs);
    sock.on('error', (err) => finish({ online: false, error: err.message }));
    sock.on('message', (msg) => {
      try {
        if (msg[4] === 0x41) { // challenge: send the query again with it appended
          sock.send(Buffer.concat([A2S_INFO, msg.subarray(5, 9)]), port, host);
          return;
        }
        const info = parseA2SInfo(msg);
        finish({ online: true, ping: Date.now() - started, ...info });
      } catch (err) { finish({ online: false, error: err.message }); }
    });
    sock.send(A2S_INFO, port, host, (err) => { if (err) finish({ online: false, error: err.message }); });
  });
}

export function queryTcp(host, port, { timeoutMs = 3000 } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const s = net.connect({ host, port });
    const done = (r) => { s.destroy(); resolve(r); };
    s.setTimeout(timeoutMs, () => done({ online: false, error: 'timeout' }));
    s.on('connect', () => done({ online: true, ping: Date.now() - started }));
    s.on('error', (err) => done({ online: false, error: err.code ?? err.message }));
  });
}

export async function queryHttp(url, { timeoutMs = 5000, fetchFn = fetch } = {}) {
  const started = Date.now();
  try {
    const res = await fetchFn(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    return { online: res.status < 500, ping: Date.now() - started, error: res.status >= 500 ? `HTTP ${res.status}` : null };
  } catch (err) { return { online: false, error: err.name === 'TimeoutError' ? 'timeout' : err.message }; }
}

export async function queryPalworld(host, port, { password, timeoutMs = 5000, fetchFn = fetch } = {}) {
  if (!password) return { online: false, error: 'no admin password set (PALWORLD_ADMIN_PASSWORD)' };
  const auth = `Basic ${Buffer.from(`admin:${password}`).toString('base64')}`;
  const base = `http://${host}:${port}/v1/api`;
  const started = Date.now();
  try {
    const get = async (p) => {
      const r = await fetchFn(`${base}/${p}`, { headers: { authorization: auth, accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    };
    const info = await get('info');
    const metrics = await get('metrics').catch(() => ({}));
    return { online: true, ping: Date.now() - started, name: info.servername ?? null, version: info.version ?? null, players: metrics.currentplayernum ?? null, maxPlayers: metrics.maxplayernum ?? null, map: null };
  } catch (err) { return { online: false, error: err.name === 'TimeoutError' ? 'timeout' : err.message }; }
}

/** Runs the right check for a configured server. */
export function queryServer(server, deps = {}) {
  const { type, host, port } = server;
  if (type === 'a2s') return queryA2S(host, port, deps);
  if (type === 'tcp') return queryTcp(host, port, deps);
  if (type === 'http') return queryHttp(server.url ?? `http://${host}:${port}/`, deps);
  if (type === 'palworld') return queryPalworld(host, port, { ...deps, password: deps.env?.[server.passwordEnv ?? 'PALWORLD_ADMIN_PASSWORD'] ?? process.env[server.passwordEnv ?? 'PALWORLD_ADMIN_PASSWORD'] });
  return Promise.resolve({ online: false, error: `unknown type ${type}` });
}
