// HEIMDALL — robot des directs.
// Trouve les directs YouTube de chaque filtre et de chaque ville du mur, vérifie qu'ils tournent,
// et écrit lives.json à côté de index.html. La page lit ce fichier : les visiteurs n'ont besoin
// d'aucune clé et ne consomment aucun quota.
//
// Deux sources de directs :
//  1. la recherche YouTube (quota « Search Queries » très limité par jour) ;
//  2. les chaînes de webcams déjà connues : leurs dernières vidéos sont lues sans recherche
//     (1 unité par chaîne), ce qui donne des centaines de directs en plus. Chaque direct trouvé
//     ainsi est rangé dans les filtres dont il contient les mots-clés.
//
// Lancement : YT_API_KEY=… node tools/update-lives.mjs   (Node 18 ou plus)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';
import { createHash } from 'node:crypto';

const KEY = process.env.YT_API_KEY;
if (!KEY) { console.error('YT_API_KEY manquante.'); process.exit(1); }
const MAX_SEARCHES = +(process.env.MAX_SEARCHES || 25);
const MAX_CRAWL = +(process.env.MAX_CRAWL || 150);          // chaînes lues par passage
const CRAWL_EVERY = 3 * 3600 * 1000;                        // relire une chaîne toutes les 3 h
const OLD = 20 * 3600 * 1000, RETRY_EMPTY = 2 * 3600 * 1000;

// Chaînes de webcams en direct connues pour démarrer (une poignée invalide ne coûte qu'une unité).
const SEED_HANDLES = ['EarthCam', 'SkylineWebcams', 'exploreorg', 'VirtualRailfan', 'africam', 'SeeTheView',
  'webcamtaxi', 'ipcamlive', 'NASA', 'LiveFromIceland', 'RailCamNetherlands', 'BigJetTV', 'AirlineVideosLive',
  'ozolio', 'camstreamer', 'WebcamsdeMexico', 'LiveCamsJapan', 'TokyoCam', 'NeverSeenCam', 'dutchtrainspotter'];

// Les filtres et les villes sont lus directement dans index.html : une seule source.
const html = readFileSync('index.html', 'utf8');
const grab = (name) => {
  const m = html.match(new RegExp('const ' + name + ' = ([\\s\\S]*?);\\n'));
  if (!m) throw new Error(name + ' introuvable dans index.html');
  return vm.runInNewContext('(' + m[1] + ')');
};
const CAMS = grab('CAMS'), LIVE = grab('LIVE'), FILTERS = grab('FILTERS');
const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const STOP = new Set(['live', 'cam', 'cams', 'camera', 'webcam', 'stream', 'the', 'and', 'from', 'new']);

// Pour chaque requête : nombre de résultats et mots-clés servant à ranger les directs des chaînes.
const queries = new Map();
for (const k of CAMS) {
  const q = (LIVE[k[0]] || k[0]) + ' live cam';
  queries.set(q, { max: 6, phrases: [norm(LIVE[k[0]] || k[0]), norm(k[0])] });
}
for (const [label, q] of FILTERS) {
  const words = new Set([norm(label), ...norm(q).split(/[^a-z0-9]+/)].filter((w) => w.length > 2 && !STOP.has(w)));
  queries.set(q, { max: 50, words: [...words] });
}
const matches = (v, spec) => {
  const t = ' ' + norm(v.title + ' ' + v.channel).replace(/[^a-z0-9]+/g, ' ') + ' ';
  if (spec.phrases) return spec.phrases.some((p) => t.includes(' ' + p.replace(/[^a-z0-9]+/g, ' ').trim() + ' '));
  return spec.words.some((w) => t.includes(' ' + w) );
};

// ---- État précédent (compatible avec l'ancien format)
const prev = existsSync('lives.json') ? JSON.parse(readFileSync('lives.json', 'utf8')) : {};
const videos = {}; // id -> { title, channel, ch, viewers }
const unpack = (x) => (typeof x === 'string' ? (prev.videos && prev.videos[x] ? { id: x, ...prev.videos[x] } : null) : x);
const found = {};  // requête -> [id] (résultats de recherche)
for (const [q, list] of Object.entries(prev.found || prev.sets || {})) {
  if (q === '*') continue;
  found[q] = [];
  for (const x of list) { const v = unpack(x); if (v) { videos[v.id] = { title: v.title, channel: v.channel, ch: v.ch || '', viewers: v.viewers || 0 }; found[q].push(v.id); } }
}
let extra = [];
for (const x of prev.extra || (prev.sets && prev.sets['*']) || []) { const v = unpack(x); if (v) { videos[v.id] = { title: v.title, channel: v.channel, ch: v.ch || '', viewers: v.viewers || 0 }; extra.push(v.id); } }
const meta = prev.meta || {}, channels = prev.channels || {}, handles = prev.handles || {};
for (const q of Object.keys(found)) if (!queries.has(q)) { delete found[q]; delete meta[q]; }

// ---- API
let units = 0;
const api = async (path, params, cost = 1) => {
  const url = 'https://www.googleapis.com/youtube/v3/' + path + '?' + new URLSearchParams({ ...params, key: KEY });
  for (let n = 0; ; n++) {
    const r = await fetch(url);
    const j = await r.json().catch(() => ({ error: { message: 'réponse illisible (' + r.status + ')' } }));
    if (!j.error) { units += cost; return j; }
    const why = ((j.error.errors && j.error.errors[0] && j.error.errors[0].reason) || '') + ' ' + (j.error.message || '');
    if (/quota|dailyLimit|per day/i.test(why)) { const e = new Error('quota : ' + why.trim()); e.quota = true; throw e; }
    if (r.status === 404 || /playlistNotFound|notFound/i.test(why)) { const e = new Error('introuvable'); e.missing = true; throw e; }
    if (n >= 3 || /key|referer|forbidden/i.test(why)) throw new Error(why.trim());
    await new Promise((res) => setTimeout(res, 1500 * (n + 1)));
  }
};
const decode = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

// Pays d'où le mur est regardé : un direct bloqué en France est écarté.
const BLOCK_CHECK = ['FR'];
// Garde les vidéos réellement en direct et intégrables (1 unité pour 50 vidéos) et note leur chaîne.
async function verify(ids) {
  const alive = new Set();
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const j = await api('videos', { part: 'snippet,liveStreamingDetails,status,contentDetails', id: chunk.join(','), maxResults: '50' });
    for (const it of j.items || []) {
      const L = it.liveStreamingDetails || {}, sn = it.snippet || {};
      if (L.actualEndTime || !L.actualStartTime || sn.liveBroadcastContent !== 'live' || (it.status && it.status.embeddable === false)) continue;
      // Illisibles hors de YouTube pour le public visé : réservés aux adultes, privés, ou bloqués en France / en Europe.
      const cd = it.contentDetails || {}, rr = cd.regionRestriction || {};
      if (cd.contentRating && cd.contentRating.ytRating === 'ytAgeRestricted') continue;
      if (it.status && it.status.privacyStatus && it.status.privacyStatus !== 'public') continue;
      if ((rr.blocked && rr.blocked.some((c) => BLOCK_CHECK.includes(c))) || (rr.allowed && !BLOCK_CHECK.every((c) => rr.allowed.includes(c)))) continue;
      videos[it.id] = { title: sn.title || '', channel: sn.channelTitle || '', ch: sn.channelId || '', viewers: +L.concurrentViewers || 0 };
      alive.add(it.id);
      if (sn.channelId && !channels[sn.channelId]) channels[sn.channelId] = { title: sn.channelTitle || '', t: 0, n: 0 };
    }
  }
  return alive;
}
async function search(q, max) {
  const j = await api('search', { part: 'snippet', type: 'video', eventType: 'live', videoEmbeddable: 'true', maxResults: String(max), q }, 100);
  const seen = new Set(), ids = [];
  for (const it of j.items || []) {
    if (!it.id || !it.id.videoId) continue;
    const k = norm(decode(it.snippet.channelTitle) + '|' + decode(it.snippet.title)).replace(/[^a-z0-9|]+/g, '');
    if (seen.has(it.id.videoId) || seen.has(k)) continue;
    seen.add(it.id.videoId); seen.add(k); ids.push(it.id.videoId);
  }
  const alive = await verify(ids);
  return ids.filter((id) => alive.has(id));
}

const notes = [];
const byViewers = (a, b) => (videos[b].viewers || 0) - (videos[a].viewers || 0);

// 1) Revérifie tout ce qui est déjà connu.
try {
  const known = [...new Set([...Object.values(found).flat(), ...extra])];
  const alive = await verify(known);
  for (const q of Object.keys(found)) found[q] = found[q].filter((id) => alive.has(id)).sort(byViewers);
  extra = extra.filter((id) => alive.has(id));
} catch (e) { notes.push('vérification : ' + e.message); }

// 2) Recherches (les plus urgentes d'abord), tant que le quota de recherche le permet.
let searches = 0, searchStop = '';
const now = Date.now();
const todo = [...queries].map(([q, spec]) => {
  const n = (found[q] || []).length, t = (meta[q] && meta[q].searched) || 0;
  const low = n < Math.max(2, Math.ceil(spec.max / 4));
  const due = !t || now - t > OLD || (low && now - t > (n ? RETRY_EMPTY / 2 : RETRY_EMPTY));
  return { q, max: spec.max, n, t, due, score: !t ? 0 : n === 0 ? 1 : low ? 2 : 3 };
}).filter((x) => x.due).sort((a, b) => a.score - b.score || a.t - b.t);
for (const x of todo) {
  if (searchStop || searches >= MAX_SEARCHES) break;
  try { found[x.q] = await search(x.q, x.max); searches++; meta[x.q] = { searched: Date.now() }; console.log(`✓ recherche « ${x.q} » : ${found[x.q].length}`); }
  catch (e) { searchStop = e.message; }
}
if (searchStop) notes.push('recherche arrêtée : ' + searchStop.slice(0, 120));

// 3) Chaînes de départ (résolues une fois par semaine).
for (const h of SEED_HANDLES) {
  if (handles[h] && now - handles[h].t < 7 * 86400000) continue;
  try {
    const j = await api('channels', { part: 'snippet', forHandle: '@' + h });
    const it = (j.items || [])[0];
    handles[h] = { id: it ? it.id : '', t: Date.now() };
    if (it && !channels[it.id]) channels[it.id] = { title: it.snippet.title, t: 0, n: 0 };
  } catch (e) { if (e.quota) { notes.push('chaînes : ' + e.message.slice(0, 80)); break; } handles[h] = { id: '', t: Date.now() }; }
}

// 4) Lecture des chaînes : leurs 50 dernières vidéos, dont les directs en cours. Sans recherche.
let crawled = 0;
const newIds = new Set();
const order = Object.entries(channels).filter(([, c]) => now - (c.t || 0) > CRAWL_EVERY && !c.dead)
  .sort((a, b) => (a[1].t || 0) - (b[1].t || 0) || (b[1].n || 0) - (a[1].n || 0));
for (const [id, c] of order) {
  if (crawled >= MAX_CRAWL) break;
  try {
    const j = await api('playlistItems', { part: 'contentDetails', playlistId: 'UU' + id.slice(2), maxResults: '50' });
    for (const it of j.items || []) { const vid = it.contentDetails && it.contentDetails.videoId; if (vid && !videos[vid]) newIds.add(vid); }
    c.t = Date.now(); crawled++;
  } catch (e) {
    if (e.quota) { notes.push('lecture des chaînes : ' + e.message.slice(0, 80)); break; }
    c.t = Date.now(); if (e.missing) c.dead = true;
  }
}
let added = 0;
try {
  const alive = await verify([...newIds]);
  for (const id of alive) if (!extra.includes(id)) { extra.push(id); added++; }
} catch (e) { notes.push('vérification des chaînes : ' + e.message.slice(0, 80)); }
for (const c of Object.values(channels)) c.n = 0;
for (const id of extra) { const ch = videos[id] && videos[id].ch; if (ch && channels[ch]) channels[ch].n++; }
extra.sort(byViewers);

// 5) Caméras publiques hors YouTube : caméras de circulation publiées en données ouvertes par les
//    villes et les États (images rafraîchies en continu, parfois de la vraie vidéo). Jamais de caméras
//    privées : seulement des flux publiés pour être regardés.
const getJSON = async (url) => {
  const r = await fetch(url, { headers: { 'User-Agent': 'heimdall-robot (github actions)', Accept: 'application/json' } });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
};
const cams = {}, sources = {};
async function five11(url, pre, region, tz, src, page) {
  const j = await getJSON(url);
  let n = 0;
  for (const c of Array.isArray(j) ? j : []) {
    const views = c.Views || [{ Url: c.Url, Status: c.Status }];
    views.forEach((v, i) => {
      if (!v || !/^https:/.test(v.Url || '') || (v.Status && !/enabled|active/i.test(v.Status))) return;
      cams[pre + ':' + (c.Id || c.ID) + ':' + i] = { name: c.Location || c.Name || c.Description || 'Caméra', place: (c.Roadway ? c.Roadway + ', ' : '') + region, img: v.Url, tz, every: 60000, src, page };
      n++;
    });
  }
  return n;
}
// États américains : vidéo en direct lue dans la liste officielle de chaque département des transports
// (liste et flux publics, sans clé ni jeton). Le Texas, la Floride, la Pennsylvanie, la Caroline du Nord et
// le New Jersey sont absents : leurs flux exigent un jeton.
// Lecture d'une liste officielle avec en-têtes propres à chaque site (Referer, Origin…).
const getAs = async (url, headers = {}, as = 'json', init = {}) => {
  const r = await fetch(url, { ...init, headers: { 'User-Agent': 'heimdall-robot (github actions)', ...headers }, signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return as === 'json' ? r.json() : r.text();
};
const inBox = (lng, lat, b) => lng >= b[0] && lng <= b[2] && lat >= b[1] && lat <= b[3];
// Flux sans jeton seulement : un lien signé expire et une redirection vers un lien signé aussi.
const plainHls = (u) => typeof u === 'string' && /^https:\/\/[^/]+\/.+\.m3u8(\?|$)/i.test(u) && !/token=|[?&](wmsAuthSign|hdnts|Expires|Signature)=/i.test(u);
const clean = (s) => String(s || '').replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const US_SOURCES = {
  // Caroline du Sud — SCDOT (511sc.org) : ~800 caméras, photo + vidéo.
  sc: async () => {
    const j = await getAs('https://sc.cdn.iteris-atis.com/geojson/icons/metadata/icons.cameras.geojson', { Referer: 'https://www.511sc.org/' });
    let n = 0;
    for (const f of j.features || []) {
      const p = f.properties || {}, [lng, lat] = (f.geometry && f.geometry.coordinates) || [];
      if (p.active === false || p.problem_stream || !plainHls(p.https_url) || !inBox(lng, lat, [-83.4, 32, -78.5, 35.3])) continue;
      cams['sc:' + (p.name || p.id)] = { name: clean(p.description) || 'Caméra', place: (p.jurisdiction ? p.jurisdiction + ', ' : '') + 'Caroline du Sud', hls: p.https_url, img: /^https:/.test(p.image_url || '') ? p.image_url : '', tz: -5, every: 15000, src: 'SCDOT', page: 'https://www.511sc.org/' };
      n++;
    }
    return n;
  },
  // Missouri — MoDOT Traveler Information : ~400 caméras vidéo (Kansas City côté Kansas compris).
  mo: async () => {
    const j = await getAs('https://traveler.modot.org/timconfig/feed/desktop/StreamingCams2.json', { Referer: 'https://traveler.modot.org/' });
    let n = 0;
    for (const c of Array.isArray(j) ? j : []) {
      // Les liens « tisvc/api/…/CameraStream » redirigent vers un flux signé : ignorés.
      if (!plainHls(c.html) || /\/tisvc\//i.test(c.html) || !inBox(+c.x, +c.y, [-95.9, 35.9, -88.9, 40.7])) continue;
      const id = (c.html.match(/\/([^/]+)\/playlist\.m3u8/) || [])[1] || createHash('sha1').update(c.html).digest('hex').slice(0, 12);
      cams['mo:' + id] = { name: clean(c.location) || 'Caméra', place: (+c.x < -94.6 ? 'Kansas City, ' : '') + 'Missouri', hls: c.html, tz: -6, every: 15000, src: 'MoDOT', page: 'https://traveler.modot.org/map/' };
      n++;
    }
    return n;
  },
  // Maryland — MDOT SHA CHART : ~550 caméras vidéo.
  md: async () => {
    const j = await getAs('https://chartexp1.sha.maryland.gov/CHARTExportClientService/getCameraMapDataJSON.do');
    let n = 0;
    for (const c of j.data || []) {
      if (!c.id || !/^[\w.-]+\.maryland\.gov$/.test(c.cctvIp || '') || (c.commMode && c.commMode !== 'ONLINE') || (c.opStatus && c.opStatus !== 'OK') || !inBox(+c.lon, +c.lat, [-79.6, 37.8, -74.9, 39.9])) continue;
      const nm = /^\d*$/.test(String(c.name || '').trim()) ? c.description : c.name;
      cams['md:' + c.id] = { name: clean(String(nm || '').replace(/\(CAM \d+\)/gi, '')) || 'Caméra', place: (c.cameraCategories && c.cameraCategories[0] ? c.cameraCategories[0] + ', ' : '') + 'Maryland', hls: 'https://' + c.cctvIp + '/rtplive/' + c.id + '/playlist.m3u8', tz: -5, every: 15000, src: 'MDOT SHA', page: 'https://chart.maryland.gov/' };
      n++;
    }
    return n;
  },
  // Mississippi — MDOT Traffic : ~500 sites, souvent plusieurs caméras par site, photo + vidéo.
  ms: async () => {
    const j = await getAs('https://www.mdottraffic.com/default.aspx/LoadCameraData', { 'Content-Type': 'application/json' }, 'json', { method: 'POST', body: '{}' });
    const sites = [];
    for (const s of j.d || []) { const m = /site=(\d+)/.exec(s.framehtml || ''); if (m && inBox(+s.lon, +s.lat, [-91.7, 30, -88, 35.1])) sites.push({ id: m[1], tip: clean(s.tooltip) }); }
    let n = 0, k = 0;
    // Une page par site, 3 à la fois avec une petite pause, pour rester discret.
    await Promise.all(Array.from({ length: 3 }, async () => {
      while (k < sites.length) {
        const s = sites[k++];
        try {
          const html = await getAs('https://www.mdottraffic.com/mapbubbles/camerasite.aspx?site=' + s.id, {}, 'text');
          for (const m of html.matchAll(/switchImage\('([^']+)',\s*'(\d+)',\s*'([^']*)'/g)) {
            const host = (/^https:\/\/(streaming\w+)\.mdottraffic\.com\//.exec(m[1]) || [])[1];
            if (!host || cams['ms:' + m[2]]) continue;
            cams['ms:' + m[2]] = { name: clean(m[3]) || s.tip || 'Caméra', place: 'Mississippi', hls: 'https://' + host + '.mdottraffic.com/rtplive/' + m[2] + '.stream/playlist.m3u8', img: m[1].replace(/&amp;/g, '&'), tz: -6, every: 15000, src: 'MDOT Mississippi', page: 'https://www.mdottraffic.com/' };
            n++;
          }
        } catch (_) {}
        await new Promise((r) => setTimeout(r, 150));
      }
    }));
    if (!n) throw new Error('aucune caméra lue sur ' + sites.length + ' sites');
    return n;
  },
  // Delaware — DelDOT : ~370 caméras vidéo.
  de: async () => {
    const j = await getAs('https://tmc.deldot.gov/json/videocamera.json?id=4yte', { Referer: 'https://deldot.gov/' });
    let n = 0;
    for (const c of j.videoCameras || []) {
      const u = c.urls && c.urls.m3u8s;
      if (!c.id || c.enabled === false || (c.status && c.status !== 'Active') || !plainHls(u) || !inBox(+c.lon, +c.lat, [-75.85, 38.4, -74.98, 39.9])) continue;
      cams['de:' + c.id] = { name: clean(c.title) || 'Caméra', place: (c.county ? c.county + ' County, ' : '') + 'Delaware', hls: u, tz: -5, every: 15000, src: 'DelDOT', page: 'https://deldot.gov/map/' };
      n++;
    }
    return n;
  },
  // Oklahoma — ODOT OKTraffic : caméras vidéo regroupées par mât.
  ok: async () => {
    const filter = JSON.stringify({ include: [{ relation: 'mapCameras', scope: { include: 'streamDictionary', where: { type: 'Web' } } }] });
    const j = await getAs('https://oktraffic.org/api/CameraPoles', { Origin: 'https://oktraffic.org', Referer: 'https://oktraffic.org/', filter });
    let n = 0;
    for (const p of Array.isArray(j) ? j : []) for (const c of p.mapCameras || []) {
      const u = c.streamDictionary && c.streamDictionary.streamSrc;
      if (!c.id || /out of service|offline/i.test(c.status || '') || !plainHls(u) || !inBox(+c.longitude, +c.latitude, [-103.1, 33.5, -94.3, 37.1])) continue;
      cams['ok:' + c.id] = { name: clean(c.location || p.name) || 'Caméra', place: (c.city ? c.city + ', ' : '') + 'Oklahoma', hls: u, tz: -6, every: 15000, src: 'ODOT OKTraffic', page: 'https://oktraffic.org/' };
      n++;
    }
    return n;
  },
  // Virginie-Occidentale — WV511 : ~130 caméras vidéo.
  wv: async () => {
    const s = await getAs('https://wv511.org/wsvc/gmap.asmx/buildCamerasJSONjs', { Referer: 'https://wv511.org/' }, 'text');
    const m = /(\[\s*\{"origin"[\s\S]*?\}\s*\])/.exec(s);
    if (!m) throw new Error('liste introuvable');
    let n = 0;
    for (const c of JSON.parse(m[1])) {
      if (!/^[\w-]+$/.test(c.md5 || '') || !/STREAMING:1/.test(c.description || '') || !inBox(+c.start_lng, +c.start_lat, [-82.8, 37.1, -77.6, 40.7])) continue;
      const loc = clean((/camDescription">([\s\S]*?)<span/.exec(c.description || '') || [])[1]).replace(/^\[\w+\]\s*/, '');
      cams['wv:' + c.md5] = { name: loc || clean(c.title) || 'Caméra', place: (c.title ? clean(c.title) + ', ' : '') + 'Virginie-Occidentale', hls: 'https://vtc1.roadsummary.com/rtplive/' + c.md5 + '/playlist.m3u8', tz: -5, every: 15000, src: 'WVDOT', page: 'https://wv511.org/' };
      n++;
    }
    return n;
  }
};
const CAM_SOURCES = {
  // New York City DOT — ~900 caméras, image mise à jour toutes les 1 à 2 s.
  nyc: async () => {
    const j = await getJSON('https://webcams.nyctmc.org/api/cameras');
    const list = Array.isArray(j) ? j : j.cameras || j.data || [];
    let n = 0;
    for (const c of list) {
      if (!c || !c.id || c.isOnline === false || c.isOnline === 'false') continue;
      cams['nyc:' + c.id] = { name: c.name || 'Caméra', place: (c.area ? c.area + ', ' : '') + 'New York', img: c.imageUrl || 'https://webcams.nyctmc.org/api/cameras/' + c.id + '/image', tz: -5, every: 3000, src: 'NYC DOT', page: 'https://webcams.nyctmc.org/' };
      n++;
    }
    return n;
  },
  // Caltrans (Californie) — milliers de caméras, beaucoup avec un flux vidéo HLS.
  caltrans: async () => {
    let n = 0; const errs = [];
    for (let d = 1; d <= 12; d++) {
      const dd = String(d).padStart(2, '0');
      try {
        const j = await getJSON('https://cwwp2.dot.ca.gov/data/d' + d + '/cctv/cctvStatusD' + dd + '.json');
        for (const e of j.data || []) {
          const c = e.cctv; if (!c || String(c.inService) !== 'true') continue;
          const im = c.imageData || {}, st = im.static || {}, loc = c.location || {};
          const img = st.currentImageURL; if (!img) continue;
          cams['ca:' + d + ':' + c.index] = { name: loc.locationName || 'Caméra', place: (loc.nearbyPlace || loc.county || '') + (loc.nearbyPlace || loc.county ? ', ' : '') + 'Californie', img, hls: im.streamingVideoURL && /^https:/.test(im.streamingVideoURL) ? im.streamingVideoURL : '', tz: -8, every: 15000, src: 'Caltrans', page: 'https://cwwp2.dot.ca.gov/vm/iframemap.htm' };
          n++;
        }
      } catch (e) { errs.push('D' + dd + ' ' + e.message); }
    }
    if (!n && errs.length) throw new Error(errs.slice(0, 3).join(', '));
    return n;
  },
  // Ontario 511 — caméras des autoroutes de l'Ontario.
  // Londres — Transport for London JamCams (~900), image + court clip vidéo toutes les ~5 min.
  london: async () => {
    const j = await getJSON('https://api.tfl.gov.uk/Place/Type/JamCam');
    let n = 0;
    for (const c of Array.isArray(j) ? j : []) {
      const p = Object.fromEntries((c.additionalProperties || []).map((a) => [a.key, a.value]));
      if (!p.imageUrl || p.available === 'false') continue;
      cams['tfl:' + c.id] = { name: c.commonName || 'Caméra', place: 'Londres, Royaume-Uni', img: p.imageUrl, mp4: /^https:/.test(p.videoUrl || '') ? p.videoUrl : '', tz: 0, every: 60000, src: 'Transport for London', page: 'https://tfl.gov.uk/traffic/status/' };
      n++;
    }
    return n;
  },
  // Finlande — Digitraffic, caméras routières et météo (~1 500 vues), image toutes les ~10 min.
  finland: async () => {
    const r = await fetch('https://tie.digitraffic.fi/api/weathercam/v1/stations', { headers: { 'Digitraffic-User': 'heimdall-robot', 'Accept-Encoding': 'gzip', Accept: 'application/json' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    let n = 0;
    for (const f of j.features || []) {
      const pr = f.properties || {};
      if (pr.collectionStatus && pr.collectionStatus !== 'GATHERING') continue;
      const name = String(pr.name || 'Caméra').replace(/_/g, ' ');
      for (const ps of pr.presets || []) {
        if (ps.inCollection === false) continue;
        cams['fi:' + ps.id] = { name, place: 'Finlande', img: 'https://weathercam.digitraffic.fi/' + ps.id + '.jpg', tz: 2, every: 120000, src: 'Digitraffic', page: 'https://www.digitraffic.fi/en/road-traffic/' };
        n++;
      }
    }
    return n;
  },
  // Autres caméras vidéo (flux HLS en direct) recensées par OpenTrafficCamMap (liste libre, licence MIT) :
  // aujourd'hui surtout le Tennessee et Hawaï. La Californie vient déjà de Caltrans ; les flux non sécurisés
  // (http://, refusés par le navigateur sur une page https) sont ignorés. Pas de photo : vérifiées sur leur vidéo (5c).
  otcm: async () => {
    const j = await getJSON('https://raw.githubusercontent.com/AidanWelch/OpenTrafficCamMap/master/cameras/USA.json');
    const NOMS = { Hawaii: 'Hawaï' }, TZ = { Hawaii: () => -10, Tennessee: (lon) => (lon > -85.4 ? -5 : -6) };
    let n = 0;
    const walk = (x, path) => {
      if (Array.isArray(x)) { for (const y of x) walk(y, path); return; }
      if (!x || typeof x !== 'object') return;
      if (!('url' in x)) { for (const [k, v] of Object.entries(x)) walk(v, path.concat(k)); return; }
      const st = path[0] || '';
      if (x.format !== 'M3U8' || !/^https:\/\/[^/]+\/.+\.m3u8/.test(x.url || '') || st === 'California') return;
      const lon = +x.longitude || 0;
      cams['us:' + createHash('sha1').update(x.url).digest('hex').slice(0, 12)] = {
        name: x.description || 'Caméra', place: (path[1] && !/^other$/i.test(path[1]) ? path[1] + ', ' : '') + (NOMS[st] || st), hls: x.url,
        tz: TZ[st] ? TZ[st](lon) : Math.round(lon / 15), every: 15000, src: 'DOT ' + (NOMS[st] || st) + ' (OpenTrafficCamMap)', page: 'https://github.com/AidanWelch/OpenTrafficCamMap'
      };
      n++;
    };
    walk(j, []);
    return n;
  },
  // Hong Kong — Transport Department, instantanés routiers (~200), toutes les 2 min.
  hongkong: async () => {
    const r = await fetch('https://static.data.gov.hk/td/traffic-snapshot-images/code/Traffic_Camera_Locations_En.xml', { headers: { 'User-Agent': 'heimdall-robot (github actions)' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const x = await r.text();
    const tag = (b, t) => ((b.match(new RegExp('<' + t + '>([\\s\\S]*?)</' + t + '>')) || [])[1] || '').replace(/<!\[CDATA\[|\]\]>/g, '').trim();
    let n = 0;
    for (const b of x.match(/<image>[\s\S]*?<\/image>/g) || []) {
      const key = tag(b, 'key'), url = tag(b, 'url');
      if (!key || !/^https:/.test(url)) continue;
      cams['hk:' + key] = { name: tag(b, 'description') || key, place: (tag(b, 'district') ? tag(b, 'district') + ', ' : '') + 'Hong Kong', img: url, tz: 8, every: 60000, src: 'Transport Department HK', page: 'https://www.td.gov.hk/' };
      n++;
    }
    return n;
  },
  ...US_SOURCES
};
for (const [name, fn] of Object.entries(CAM_SOURCES)) {
  try { sources[name] = await fn(); } catch (e) { sources[name] = 'erreur : ' + String(e.message).slice(0, 120); }
}

// 5b) Vérifie les images des caméras à chaque passage : on retire celles qui ne répondent pas et les images
// « hors service » (« Temporarily Unavailable » blanches, écrans noirs, ou même image exacte sur plusieurs caméras).
// Au passage, chaque image est réduite en vignette 64×36 : elles forment la mosaïque affichée quand on dézoome.
// L'état des vérifications est gardé à part (cam-check.json) pour ne pas alourdir lives.json.
const checkFile = existsSync('cam-check.json') ? JSON.parse(readFileSync('cam-check.json', 'utf8')) : {};
const camCheck = checkFile.cams || {}, badHash = new Set(checkFile.bad || []);
let jpeg = null; try { jpeg = (await import('jpeg-js')).default; } catch (_) {}
const TW = 64, TH = 36, thumbs = new Map();
const decodeJpg = (buf) => { try { return jpeg.decode(buf, { useTArray: true, formatAsRGBA: false, maxMemoryUsageInMB: 512 }); } catch (_) { return null; } };
// Part de pixels presque blancs / presque noirs (échantillonnés).
const looks = (im) => {
  let n = 0, white = 0, black = 0;
  for (let i = 0; i < im.data.length; i += 3 * 17) { const r = im.data[i], g = im.data[i + 1], b = im.data[i + 2]; n++; if (r > 232 && g > 232 && b > 232) white++; else if (r < 14 && g < 14 && b < 14) black++; }
  return { white: white / (n || 1), black: black / (n || 1) };
};
// Vignette 16:9 recadrée au centre, moyenne par bloc.
const thumbOf = (im) => {
  const { width: w, height: h, data } = im; if (!w || !h) return null;
  let cw = w, ch = Math.round((w * 9) / 16); if (ch > h) { ch = h; cw = Math.round((h * 16) / 9); }
  const x0 = (w - cw) >> 1, y0 = (h - ch) >> 1, out = Buffer.alloc(TW * TH * 3);
  for (let ty = 0; ty < TH; ty++) for (let tx = 0; tx < TW; tx++) {
    const sx0 = x0 + Math.floor((tx * cw) / TW), sx1 = Math.max(sx0 + 1, x0 + Math.floor(((tx + 1) * cw) / TW));
    const sy0 = y0 + Math.floor((ty * ch) / TH), sy1 = Math.max(sy0 + 1, y0 + Math.floor(((ty + 1) * ch) / TH));
    const stx = Math.max(1, (sx1 - sx0) >> 2), sty = Math.max(1, (sy1 - sy0) >> 2);
    let r = 0, g = 0, b = 0, n = 0;
    for (let y = sy0; y < sy1; y += sty) for (let x = sx0; x < sx1; x += stx) { const i = (y * w + x) * 3; r += data[i]; g += data[i + 1]; b += data[i + 2]; n++; }
    const o = (ty * TW + tx) * 3; out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n;
  }
  return out;
};
// Téléchargements regroupés par serveur (8 à la fois par serveur, pour ne pas se faire refuser).
const byHost = async (ids, urlOf, fn, per = 8) => {
  const groups = {};
  for (const id of ids) { let h = ''; try { h = new URL(urlOf(id)).host; } catch (_) {} (groups[h] ||= []).push(id); }
  // Serveurs qui refusent quand on va trop vite : un seul téléchargement à la fois, avec une petite pause.
  const SLOW = { 'weathercam.digitraffic.fi': 3 };
  await Promise.all(Object.entries(groups).map(([host, g]) => { let k = 0; const slow = SLOW[host]; return Promise.all(Array.from({ length: Math.min(slow || per, g.length) }, async () => { while (k < g.length) { await fn(g[k++]); if (slow) await new Promise((r) => setTimeout(r, 80)); } })); }));
};
const UA = { 'User-Agent': 'heimdall-robot (github actions)' };
{
  const now = Date.now(), all = Object.keys(cams).filter((id) => cams[id].img), hashes = {}, unknown = new Set();
  await byHost(all, (id) => cams[id].img, async (id) => {
    let ok = false, h = '', hs = 0;
    try {
      const r = await fetch(cams[id].img, { signal: AbortSignal.timeout(15000), headers: UA });
      // Serveur saturé : on ne conclut rien, on garde l'avis précédent.
      if (r.status === 429 || r.status >= 500) { unknown.add(id); return; }
      const ct = r.headers.get('content-type') || '';
      if (r.ok && !/html|json|text/.test(ct)) {
        const buf = Buffer.from(await r.arrayBuffer());
        const im = jpeg && /jpe?g/i.test(ct + cams[id].img) ? decodeJpg(buf) : null;
        const lk = im ? looks(im) : null;
        if (lk && (lk.white > 0.55 || lk.black > 0.92)) hs = 1;
        else if (buf.length > 2000) {
          ok = true; h = createHash('sha1').update(buf).digest('hex').slice(0, 16); (hashes[h] ||= []).push(id);
          if (im) { const t = thumbOf(im); if (t) thumbs.set(id, t); }
        }
      }
    } catch (e) { if (e && e.name === 'TimeoutError') { unknown.add(id); return; } }
    camCheck[id] = { t: now, ok, h, hs };
  });
  for (const [h, g] of Object.entries(hashes)) if (g.length >= 3) badHash.add(h);
  // Si aucune image d'une source ne répond au robot, c'est le robot qui est bloqué (pas les caméras) : on les garde.
  const okBy = {};
  for (const id of all) if (camCheck[id] && camCheck[id].ok) okBy[id.split(':')[0]] = 1;
  const stat = {};
  for (const id of all) {
    const c = camCheck[id], src = id.split(':')[0];
    const st = (stat[src] ||= { ok: 0, mort: 0, hs: 0, incertain: 0 });
    if (!okBy[src]) { st.ok++; st.nonVérifiable = true; continue; }
    if (unknown.has(id) && (!c || c.ok)) { st.incertain++; continue; }
    if (c && c.hs) { st.hs++; delete cams[id]; }
    else if (!c || !c.ok) { st.mort++; delete cams[id]; }
    else if (badHash.has(c.h)) { st.hs++; delete cams[id]; thumbs.delete(id); }
    else st.ok++;
  }
  const known = new Set(all);
  for (const id of Object.keys(camCheck)) if (!known.has(id)) delete camCheck[id];
  writeFileSync('cam-check.json', JSON.stringify({ cams: camCheck, bad: [...badHash].slice(-500) }) + '\n');
  sources.verif = { vérifiées: all.length, ...stat };
}
// 5c) Flux vidéo des caméras (HLS) : gardés seulement s'ils répondent et autorisent la lecture
// depuis un autre site (en-tête CORS) ; sinon la caméra reste en images, ou disparaît si elle n'a pas de photo.
{
  const withHls = Object.keys(cams).filter((id) => cams[id].hls);
  let ok = 0;
  await byHost(withHls, (id) => cams[id].hls, async (id) => {
    let good = false;
    const pl = async (u) => {
      const r = await fetch(u, { signal: AbortSignal.timeout(10000), headers: { ...UA, Origin: 'https://example.github.io' } });
      const acao = r.headers.get('access-control-allow-origin') || '';
      const t = r.ok && (acao === '*' || /github\.io/.test(acao)) ? await r.text() : '';
      return /#EXTM3U/.test(t.slice(0, 200)) ? t : '';
    };
    try {
      const t = await pl(cams[id].hls);
      // Playlist principale : on ouvre aussi la sous-playlist (flux réellement en cours, non chiffré).
      if (t && /#EXT-X-STREAM-INF/.test(t)) {
        const v = t.split('\n').find((x) => x.trim() && !x.startsWith('#'));
        let sub = '';
        for (let i = 0; i < 2 && !sub && v; i++) sub = await pl(new URL(v.trim(), cams[id].hls).href).catch(() => '');
        good = /#EXTINF/.test(sub) && !/#EXT-X-KEY:METHOD=(?!NONE)/.test(sub);
      } else good = /#EXTINF/.test(t) && !/#EXT-X-KEY:METHOD=(?!NONE)/.test(t);
    } catch (_) {}
    if (good) ok++; else if (cams[id].img) cams[id].hls = ''; else delete cams[id];
  }, 12);
  sources.videoDirect = ok + ' / ' + withHls.length + ' flux vidéo lisibles';
}
const camIds = Object.keys(cams);

// 6) Range chaque direct des chaînes dans les filtres et les villes dont il contient les mots-clés.
const sets = {};
for (const [q, spec] of queries) {
  const ids = [...(found[q] || [])];
  const have = new Set(ids);
  for (const id of extra) if (!have.has(id) && matches({ title: videos[id].title, channel: videos[id].channel }, spec)) { ids.push(id); have.add(id); }
  ids.sort(byViewers);
  // Caméras publiques : toutes dans Trafic ; New York aussi dans Rue et Ville ; les autres selon leurs mots-clés.
  if (spec.words) for (const id of camIds) {
    const c = cams[id];
    if (/traffic/.test(q) || (/^(nyc|tfl|hk):/.test(id) && /street|city/.test(q)) || matches({ title: c.name, channel: c.place }, spec)) ids.push(id);
  }
  sets[q] = ids;
}
sets['*'] = extra;
sets['*cams'] = camIds;

const used = new Set(Object.values(sets).flat());
const outVideos = {};
for (const id of used) if (videos[id]) outVideos[id] = videos[id];
const total = used.size;

// 6 bis) Caméras sans photo exploitable (vidéo seule, ou photo PNG) : une image prise directement dans le flux
// ou la photo (ffmpeg), pour qu'elles aient elles aussi leur vignette dans la mosaïque au lieu d'une case grise.
// Ces vignettes sont gardées d'une heure à l'autre (reprises dans les planches déjà publiées) : seul un sixième
// est retiré à chaque passage, plus les caméras nouvelles, pour rester bien sous la limite de temps du robot.
if (jpeg) {
  const { execFile } = await import('node:child_process');
  const hasFf = await new Promise((r) => execFile('ffmpeg', ['-version'], (e) => r(!e)));
  const isJpg = (u) => /\.jpe?g(\?|$)|format=jpe?g/i.test(u || '');
  const need = Object.keys(cams).filter((id) => !thumbs.has(id) && (cams[id].hls || cams[id].mp4 || (cams[id].img && !isJpg(cams[id].img))));
  // Vignettes du passage précédent, découpées dans ses planches (si planches et lives.json sont bien de la même heure).
  const old = new Map(), ps = prev.sprites, pc = prev.cams || {};
  if (ps && ps.n && need.length) {
    try {
      const mr = await fetch(ps.base + 'meta.json?v=' + ps.v, { signal: AbortSignal.timeout(15000), headers: UA });
      const meta = mr.ok ? await mr.json() : null;
      if (!meta || meta.v !== ps.v) throw new Error(meta ? 'planches d\'une autre heure' : 'pas encore de repère (premier passage)');
      const want = {};
      for (const id of need) if (pc[id] && Number.isInteger(pc[id].sp)) (want[Math.floor(pc[id].sp / (ps.per * ps.per))] ||= []).push(id);
      for (const [k, ids] of Object.entries(want)) {
        const r = await fetch(ps.base + 's' + k + '.jpg?v=' + ps.v, { signal: AbortSignal.timeout(30000), headers: UA });
        const im = r.ok ? decodeJpg(Buffer.from(await r.arrayBuffer())) : null;
        if (!im) continue;
        for (const id of ids) {
          const i = pc[id].sp % (ps.per * ps.per), cx = (i % ps.per) * TW, cy = Math.floor(i / ps.per) * TH;
          if (cy + TH > im.height) continue;
          const t = Buffer.alloc(TW * TH * 3);
          for (let y = 0; y < TH; y++) t.set(im.data.subarray(((cy + y) * im.width + cx) * 3, ((cy + y) * im.width + cx + TW) * 3), y * TW * 3);
          old.set(id, t);
        }
      }
    } catch (e) { notes.push('vignettes précédentes : ' + String(e.message).slice(0, 60)); }
  }
  const slot = new Date().getUTCHours() % 6, mine = (id) => createHash('sha1').update(id).digest()[0] % 6 === slot;
  const grabIds = need.filter((id) => !old.has(id) || mine(id));
  for (const id of need) if (old.has(id)) thumbs.set(id, old.get(id));
  if (hasFf && grabIds.length) {
    const grab = (url) => new Promise((res) => execFile('ffmpeg', ['-v', 'error', '-rw_timeout', '8000000', '-i', url, '-frames:v', '1', '-vf', 'scale=320:-2', '-f', 'image2pipe', '-vcodec', 'mjpeg', '-'],
      { encoding: 'buffer', timeout: 15000, maxBuffer: 4 << 20 }, (e, out) => res(e ? null : out)));
    const from = (id) => (cams[id].img && !isJpg(cams[id].img) ? cams[id].img : cams[id].hls || cams[id].mp4);
    let got = 0;
    await byHost(grabIds, from, async (id) => {
      const b = await grab(from(id)); const im = b && b.length > 1000 ? decodeJpg(b) : null; const t = im && thumbOf(im);
      if (t) { thumbs.set(id, t); got++; }
    }, 6);
    sources.vignettesVideo = got + ' / ' + grabIds.length + ' images tirées des flux, ' + old.size + ' reprises';
  } else sources.vignettesVideo = old.size + ' reprises';
}

// 7) Mosaïque : vignettes des directs YouTube (image du direct) et des caméras, rangées en planches de 64×64.
// Les planches sont publiées sur la branche « sprites » (pas dans l'historique de main) ; la page les affiche
// tout de suite, avant que chaque image ne se charge, et seules quand on dézoome.
let sprites = null;
if (jpeg && total) {
  await byHost(Object.keys(outVideos), () => 'https://i.ytimg.com/', async (id) => {
    for (const u of ['mqdefault_live.jpg', 'mqdefault.jpg']) {
      try {
        const r = await fetch('https://i.ytimg.com/vi/' + id + '/' + u, { signal: AbortSignal.timeout(10000), headers: UA });
        if (!r.ok) continue;
        const im = decodeJpg(Buffer.from(await r.arrayBuffer())); const t = im && thumbOf(im);
        if (t) { thumbs.set('yt:' + id, t); return; }
      } catch (_) {}
    }
  }, 16);
  const order = Object.keys(outVideos).map((id) => 'yt:' + id).concat(camIds.filter((id) => id in cams)).filter((k) => thumbs.has(k));
  const PER = 64, N = PER * PER, sheets = Math.ceil(order.length / N);
  const { mkdirSync, rmSync } = await import('node:fs');
  rmSync('sprites', { recursive: true, force: true }); mkdirSync('sprites');
  for (let k = 0; k < sheets; k++) {
    const part = order.slice(k * N, (k + 1) * N), rows = Math.ceil(part.length / PER), W = PER * TW, H = rows * TH;
    const data = Buffer.alloc(W * H * 4, 255);
    part.forEach((key, i) => {
      const t = thumbs.get(key), cx = (i % PER) * TW, cy = Math.floor(i / PER) * TH;
      for (let y = 0; y < TH; y++) for (let x = 0; x < TW; x++) { const s = (y * TW + x) * 3, d = ((cy + y) * W + cx + x) * 4; data[d] = t[s]; data[d + 1] = t[s + 1]; data[d + 2] = t[s + 2]; }
      const idx = k * N + i;
      if (key.startsWith('yt:')) outVideos[key.slice(3)].sp = idx; else cams[key].sp = idx;
    });
    writeFileSync('sprites/s' + k + '.jpg', jpeg.encode({ width: W, height: H, data }, 72).data);
  }
  const repo = process.env.GITHUB_REPOSITORY, v = Date.now();
  // meta.json : permet au passage suivant de vérifier que les planches vont avec ce lives.json avant de les reprendre.
  writeFileSync('sprites/meta.json', JSON.stringify({ v, n: sheets }) + '\n');
  sprites = { base: repo ? 'https://raw.githubusercontent.com/' + repo + '/sprites/' : 'sprites/', n: sheets, t: order.length, per: PER, w: TW, h: TH, v };
  sources.mosaique = order.length + ' vignettes, ' + sheets + ' planche(s)';
}
// 8) Webcams Windy, rangées par thème (plage, port, aéroport, montagne…). Clé gratuite dans le secret
// WINDY_API_KEY (jamais publiée). Rafraîchies une fois par jour seulement (60 appels environ), écrites à part
// dans windy.json. On ne garde que ce qui n'expire pas : identifiant, titre, catégories, lieu et liens du lecteur
// Windy (les liens d'images, eux, expirent au bout de 15 minutes et ne sont pas stockés).
{
  const WKEY = process.env.WINDY_API_KEY;
  const old = existsSync('windy.json') ? JSON.parse(readFileSync('windy.json', 'utf8')) : null;
  const fresh = old && Date.now() - Date.parse(old.updated) < 20 * 3600e3 && !process.env.WINDY_FORCE;
  if (!WKEY) sources.windy = 'pas de clé (secret WINDY_API_KEY absent)';
  else if (fresh) sources.windy = old.list.length + ' webcams (liste du ' + old.updated.slice(0, 10) + ')';
  else {
    const CATS = ['beach', 'coast', 'port', 'airport', 'mountain', 'lake', 'river', 'forest', 'city', 'square', 'village', 'landscape', 'meteo', 'observatory', 'sportArea'];
    const PAGES = 4, byId = new Map(); let calls = 0, err = '', sample = null;
    const wget = async (params) => {
      const url = 'https://api.windy.com/webcams/api/v3/webcams?' + new URLSearchParams(params);
      for (let n = 0; ; n++) {
        const r = await fetch(url, { headers: { 'x-windy-api-key': WKEY, ...UA }, signal: AbortSignal.timeout(30000) }).catch((e) => ({ ok: false, status: 0, e }));
        calls++;
        if (r.ok) return r.json();
        if (n >= 2 || r.status === 401 || r.status === 403) throw new Error('HTTP ' + r.status);
        await new Promise((res) => setTimeout(res, 2000 * (n + 1)));
      }
    };
    try {
      for (const cat of CATS) for (let pg = 0; pg < PAGES; pg++) {
        const j = await wget({ categories: cat, limit: 50, offset: pg * 50, sortKey: 'popularity', sortDirection: 'desc', include: 'categories,location,player,urls', lang: 'fr' });
        const list = j.webcams || [];
        for (const w of list) {
          if (!sample) sample = w;
          if (w.status && w.status !== 'active') continue;
          const L = w.location || {}, P = w.player || {}, U = w.urls || {};
          byId.set(w.webcamId, { id: w.webcamId, t: w.title, c: (w.categories || []).map((c) => c.id), city: L.city || '', region: L.region || '', country: L.country || '', cc: L.country_code || '',
            lat: L.latitude, lon: L.longitude, live: P.live || '', day: P.day || '', page: U.detail || '', up: w.lastUpdatedOn || '' });
        }
        if (list.length < 50) break;
        await new Promise((res) => setTimeout(res, 300));
      }
    } catch (e) { err = e.message; }
    if (sample) console.log('Windy, exemple de réponse :', JSON.stringify(sample).slice(0, 1500));
    const list = [...byId.values()];
    if (list.length) writeFileSync('windy.json', JSON.stringify({ updated: new Date().toISOString(), list }) + '\n');
    sources.windy = (list.length ? list.length + ' webcams, dont ' + list.filter((w) => w.live).length + ' avec lecteur direct' : (old ? old.list.length + ' webcams (ancienne liste)' : '0 webcam')) + ' · ' + calls + ' appels' + (err ? ' · erreur : ' + err : '');
  }
}
if (total) writeFileSync('lives.json', JSON.stringify({ updated: new Date().toISOString(), total, youtube: Object.keys(outVideos).length, sources, sprites, videos: outVideos, cams, sets, found, extra, meta, channels, handles }) + '\n');
console.log(`${total} directs différents (${Object.keys(outVideos).length} YouTube, ${camIds.length} caméras publiques ${JSON.stringify(sources)}) · ${searches} recherches · ${crawled} chaînes lues (+${added}) · ${Object.keys(channels).length} chaînes connues · ~${units} unités${notes.length ? ' · ' + notes.join(' · ') : ''}`);
if (!total && notes.some((n) => !/quota/.test(n))) process.exit(1);
