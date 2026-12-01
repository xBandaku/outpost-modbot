// Fluxer (Outpost) OAuth2: authorization code + PKCE + client secret. Scopes: identify guilds.
export function createOAuth({ clientId, clientSecret, redirectUri, webUrl, apiUrl, fetchFn = fetch }) {
  const api = apiUrl.replace(/\/$/, '');
  async function call(path, { method = 'GET', token, form } = {}) {
    const res = await fetchFn(`${api}${path}`, {
      method,
      headers: { accept: 'application/json', 'user-agent': 'OutpostHeadBot-Dashboard', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
      body: form ? new URLSearchParams(form).toString() : undefined,
      signal: AbortSignal.timeout(10e3),
    });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
    if (!res.ok) throw Object.assign(new Error(`${path} → HTTP ${res.status}${json?.error ? ` (${json.error})` : ''}`), { status: res.status });
    return json;
  }
  return {
    configured: !!(clientId && clientSecret && redirectUri),
    authorizeUrl(state, challenge) {
      const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirectUri, scope: 'identify guilds', state, code_challenge: challenge, code_challenge_method: 'S256'});
      return `${webUrl.replace(/\/$/, '')}/oauth2/authorize?${q}`;
    },
    exchange: (code, verifier) => call('/oauth2/token', { method: 'POST', form: { grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: clientId, client_secret: clientSecret, code_verifier: verifier } }),
    me: (token) => call('/users/@me', { token }),
    guilds: (token) => call('/users/@me/guilds', { token }),
    revoke: (token) => call('/oauth2/token/revoke', { method: 'POST', form: { token, token_type_hint: 'access_token', client_id: clientId, client_secret: clientSecret } }).catch(() => null),
  };
}
