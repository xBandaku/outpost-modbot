// Free game sources. Only free, keyless endpoints: Epic's public promotions JSON, GOG's public catalog
// (price 0 + discounted = a giveaway), Steam's store search (100% off), and the GamerPower API, which
// also covers itch.io, IndieGala, Ubisoft, Prime Gaming and Steam keys handed out by publishers.
// Every source returns the same shape:
//   { key, title, store, storeId, worth, endsAt (ms or null), url, image, description, source }

export const EPIC_URL = 'https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions?locale=en-US&country=US&allowCountries=US';
export const GAMERPOWER_URL = 'https://www.gamerpower.com/api/giveaways?type=game';
export const GOG_URL = 'https://catalog.gog.com/v1/catalog?limit=48&price=between:0,0&discounted=eq:true&productType=in:game,pack&order=desc:trending&countryCode=US&locale=en-US&currencyCode=USD&page=1';
export const STEAM_URL = 'https://store.steampowered.com/search/results/?query&start=0&count=50&maxprice=free&specials=1&infinite=1&cc=us&l=english';

export const STORES = {
  epic: 'Epic Games Store',
  steam: 'Steam',
  gog: 'GOG',
  itch: 'itch.io',
  ubisoft: 'Ubisoft Connect',
  ea: 'EA app',
  amazon: 'Prime Gaming',
  indiegala: 'IndieGala',
  other: 'Other PC store',
};

/** "Bread & Fred: Deluxe!" -> "bread fred deluxe": lets the same game from two sources match. */
export const normTitle = (t) => String(t ?? '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/&/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();

const parseMoney = (s) => (s && /\d/.test(s) && Number(String(s).replace(/[^0-9.]/g, '')) > 0 ? String(s).trim() : null);

/** Epic: offers whose current promotion takes the price to 0 (not games that are always free). */
export function parseEpic(json, now = Date.now()) {
  const els = json?.data?.Catalog?.searchStore?.elements ?? [];
  const out = [];
  for (const el of els) {
    const offers = (el.promotions?.promotionalOffers ?? []).flatMap((g) => g.promotionalOffers ?? []);
    const live = offers.find((o) => o.discountSetting?.discountPercentage === 0
      && Date.parse(o.startDate) <= now && now < Date.parse(o.endDate));
    if (!live) continue;
    const price = el.price?.totalPrice ?? {};
    if (price.discountPrice !== 0 && price.discountPrice !== undefined && price.discountPrice > 0) continue;
    const original = parseMoney(price.fmtPrice?.originalPrice);
    if (!original) continue; // always-free game with a "promotion" (free-to-play)
    const slug = el.productSlug?.replace(/\/home$/, '') || el.catalogNs?.mappings?.find((m) => m.pageType === 'productHome')?.pageSlug
      || el.catalogNs?.mappings?.[0]?.pageSlug || el.offerMappings?.[0]?.pageSlug || el.urlSlug;
    const img = (el.keyImages ?? []).find((k) => k.type === 'OfferImageWide') ?? (el.keyImages ?? []).find((k) => k.type === 'Thumbnail') ?? el.keyImages?.[0];
    out.push({
      key: `epic:${el.id ?? normTitle(el.title)}`, title: el.title, store: STORES.epic, storeId: 'epic', worth: original,
      endsAt: Date.parse(live.endDate), url: slug ? `https://store.epicgames.com/p/${slug}` : 'https://store.epicgames.com/free-games',
      image: img?.url ?? null, description: el.description && el.description !== el.title ? el.description : null, source: 'Epic',
    });
  }
  return out;
}

/** Epic: games that will be free in the next promotion (Epic announces them a week ahead). */
export function parseEpicUpcoming(json, now = Date.now()) {
  const els = json?.data?.Catalog?.searchStore?.elements ?? [];
  const out = [];
  for (const el of els) {
    const offers = (el.promotions?.upcomingPromotionalOffers ?? []).flatMap((g) => g.promotionalOffers ?? []);
    const next = offers.find((o) => o.discountSetting?.discountPercentage === 0 && Date.parse(o.startDate) > now);
    if (!next) continue;
    const original = parseMoney(el.price?.totalPrice?.fmtPrice?.originalPrice);
    const slug = el.productSlug?.replace(/\/home$/, '') || el.catalogNs?.mappings?.find((m) => m.pageType === 'productHome')?.pageSlug
      || el.catalogNs?.mappings?.[0]?.pageSlug || el.offerMappings?.[0]?.pageSlug || el.urlSlug;
    const img = (el.keyImages ?? []).find((k) => k.type === 'OfferImageWide') ?? (el.keyImages ?? []).find((k) => k.type === 'Thumbnail') ?? el.keyImages?.[0];
    out.push({
      key: `epic-upcoming:${el.id ?? normTitle(el.title)}:${next.startDate}`, title: el.title, store: STORES.epic, storeId: 'epic', worth: original,
      startsAt: Date.parse(next.startDate), endsAt: Date.parse(next.endDate),
      url: slug ? `https://store.epicgames.com/p/${slug}` : 'https://store.epicgames.com/free-games',
      image: img?.url ?? null, description: el.description && el.description !== el.title ? el.description : null, source: 'Epic',
    });
  }
  return out.sort((a, b) => a.startsAt - b.startsAt);
}

/** Which store a GamerPower giveaway is for, from its platforms and "(Store)" title suffix. */
export function gamerPowerStore(g) {
  const p = `${g.platforms ?? ''} ${g.title ?? ''}`.toLowerCase();
  if (/android|ios|playstation|xbox|switch|\bvr\b|oculus|rift|quest/.test(String(g.platforms ?? '').toLowerCase()) && !/\bpc\b/i.test(g.platforms ?? '')) return null;
  if (/\bepic\b/.test(p)) return 'epic';
  if (/\bsteam\b/.test(p)) return 'steam';
  if (/\bgog\b/.test(p)) return 'gog';
  if (/\bitch(\.io)?\b/.test(p)) return 'itch';
  if (p.includes('ubisoft')) return 'ubisoft';
  if (p.includes('origin') || /\bea\b/.test(p)) return 'ea';
  if (/\bprime gaming\b|\bamazon\b/.test(p)) return 'amazon';
  if (p.includes('indiegala')) return 'indiegala';
  if (/\bpc\b/.test(p) || p.includes('drm-free')) return 'other';
  return null;
}

/** GamerPower sometimes gives a placeholder ".../n-a" link; send people to a store search instead. */
export function storeSearch(storeId, title) {
  const q = encodeURIComponent(title);
  return {
    epic: `https://store.epicgames.com/browse?q=${q}`, steam: `https://store.steampowered.com/search/?term=${q}`,
    gog: `https://www.gog.com/en/games?query=${q}`, itch: `https://itch.io/search?q=${q}`,
  }[storeId] ?? `https://www.gamerpower.com/giveaways/pc/game`;
}

/** Turns HTML entities (&amp;, &nbsp;, &#39;, &#x27;...) back into characters. Store APIs send them in titles and text. */
export const decode = (s) => s
  .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&amp;/g, '&').trim();

export function parseGamerPower(list, now = Date.now()) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const g of list) {
    if (g.status && g.status !== 'Active') continue;
    if (g.type && g.type !== 'Game') continue;
    const storeId = gamerPowerStore(g);
    if (!storeId) continue;
    const endsAt = g.end_date && g.end_date !== 'N/A' ? Date.parse(`${g.end_date.replace(' ', 'T')}Z`) : null;
    if (endsAt && endsAt < now) continue;
    const label = g.title?.match(/\(([^)]+)\)\s*(?:key\s*)?giveaway\s*$/i)?.[1];
    const title = decode(String(g.title ?? '')).replace(/\s*\([^)]*\)\s*(?:key\s*)?giveaway\s*$/i, '').replace(/\s*giveaway\s*$/i, '').trim();
    out.push({
      key: `gp:${g.id}`, title, store: storeId === 'other' && label ? label : STORES[storeId], storeId,
      worth: parseMoney(g.worth === 'N/A' ? null : g.worth), endsAt: Number.isFinite(endsAt) ? endsAt : null,
      url: [g.open_giveaway_url, g.gamerpower_url].find((u) => u && !/\/n-a\/?$/.test(u)) ?? storeSearch(storeId, title), image: g.image || g.thumbnail || null,
      description: g.description ? decode(g.description) : null, source: 'GamerPower',
    });
  }
  return out;
}

export function parseGog(json) {
  return (json?.products ?? []).filter((p) => {
    const f = p.price?.finalMoney?.amount ?? p.price?.final;
    return f !== undefined && Number(String(f).replace(/[^0-9.]/g, '')) === 0 && parseMoney(p.price?.base ?? p.price?.baseMoney?.amount);
  }).map((p) => ({
    key: `gog:${p.id}`, title: p.title, store: STORES.gog, storeId: 'gog', worth: p.price?.base ?? null, endsAt: null,
    url: p.storeLink || (p.slug ? `https://www.gog.com/en/game/${p.slug.replace(/-/g, '_')}` : 'https://www.gog.com/'),
    image: p.coverHorizontal || p.coverVertical || null, description: null, source: 'GOG',
  }));
}


/** Steam search results HTML (infinite=1 JSON): rows discounted by 100%. */
export function parseSteam(json) {
  const html = json?.results_html ?? '';
  const out = [];
  for (const row of html.split(/<a\s/).slice(1)) {
    if (!/-100%/.test(row)) continue;
    const appid = row.match(/data-ds-appid="(\d+)"/)?.[1];
    const title = row.match(/<span class="title">([^<]+)<\/span>/)?.[1];
    if (!appid || !title) continue;
    const href = row.match(/href="([^"]+)"/)?.[1]?.replace(/\?snr=[^"]*$/, '') ?? `https://store.steampowered.com/app/${appid}/`;
    const original = row.match(/discount_original_price">([^<]+)</)?.[1] ?? row.match(/<strike>([^<]+)<\/strike>/)?.[1] ?? null;
    out.push({
      key: `steam:${appid}`, title: decode(title), store: STORES.steam, storeId: 'steam', worth: original ? decode(original) : null, endsAt: null,
      url: href, image: `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/header.jpg`, description: null, source: 'Steam',
    });
  }
  return out;
}

/**
 * Same game from two sources (Epic's own feed and GamerPower, say) -> keep one, preferring the
 * store's own data and filling gaps (end date, price) from the other.
 */
export function mergeOffers(lists) {
  const byGame = new Map();
  for (const offer of lists.flat()) {
    const id = `${offer.storeId}:${normTitle(offer.title)}`;
    const prev = byGame.get(id);
    if (!prev) { byGame.set(id, { ...offer, aliases: [offer.key] }); continue; }
    const direct = prev.source === 'GamerPower' && offer.source !== 'GamerPower' ? offer : prev;
    const other = direct === offer ? prev : offer;
    byGame.set(id, {
      ...direct, aliases: [...new Set([...(prev.aliases ?? [prev.key]), offer.key])],
      endsAt: direct.endsAt ?? other.endsAt, worth: direct.worth ?? other.worth, image: direct.image ?? other.image,
      description: direct.description ?? other.description,
    });
  }
  return [...byGame.values()];
}

async function getJson(fetchFn, url, timeoutMs) {
  const res = await fetchFn(url, { headers: { accept: 'application/json', 'user-agent': 'OutpostHeadBot/1.1 (+free game alerts)' }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/**
 * Fetches every source. One failing source doesn't stop the others; its error is returned so the
 * caller can log it. Returns { offers, errors }.
 */
export async function fetchFreeGames({ fetchFn = fetch, now = Date.now(), timeoutMs = 15000, sources = ['epic', 'gamerpower', 'gog', 'steam'] } = {}) {
  let upcoming = [];
  const jobs = {
    epic: async () => {
      const json = await getJson(fetchFn, EPIC_URL, timeoutMs);
      upcoming = parseEpicUpcoming(json, now);
      return parseEpic(json, now);
    },
    gamerpower: async () => parseGamerPower(await getJson(fetchFn, GAMERPOWER_URL, timeoutMs), now),
    gog: async () => parseGog(await getJson(fetchFn, GOG_URL, timeoutMs)),
    steam: async () => parseSteam(await getJson(fetchFn, STEAM_URL, timeoutMs)),
  };
  const errors = {};
  const results = await Promise.all(sources.filter((s) => jobs[s]).map(async (s) => {
    try { return await jobs[s](); } catch (err) { errors[s] = err.message; return []; }
  }));
  return { offers: mergeOffers(results), upcoming, errors };
}
