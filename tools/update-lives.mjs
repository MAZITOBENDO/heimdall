// HEIMDALL — robot des directs.
// Cherche les directs YouTube de chaque filtre et de chaque ville du mur, vérifie qu'ils tournent,
// et écrit lives.json à côté de index.html. La page lit ce fichier : les visiteurs n'ont besoin
// d'aucune clé et ne consomment aucun quota.
//
// Lancement : YT_API_KEY=… node tools/update-lives.mjs   (Node 18 ou plus)
// Quota : chaque recherche coûte 100 unités (10 000 par jour) ; la vérification ~1 unité pour 50 vidéos.
// Le robot revérifie tout à chaque passage et ne relance une recherche que lorsqu'elle est vieille
// de plus de 20 h ou qu'il ne reste presque plus de directs. Il s'arrête net si le quota est épuisé
// et garde alors les résultats précédents.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';

const KEY = process.env.YT_API_KEY;
if (!KEY) { console.error('YT_API_KEY manquante.'); process.exit(1); }
const MAX_SEARCHES = +(process.env.MAX_SEARCHES || 25);
const OLD = 20 * 3600 * 1000, RETRY_EMPTY = 2 * 3600 * 1000;

// Les filtres et les villes sont lus directement dans index.html : une seule source.
const html = readFileSync('index.html', 'utf8');
const grab = (name) => {
  const m = html.match(new RegExp('const ' + name + ' = ([\\s\\S]*?);\\n'));
  if (!m) throw new Error(name + ' introuvable dans index.html');
  return vm.runInNewContext('(' + m[1] + ')');
};
const CAMS = grab('CAMS'), LIVE = grab('LIVE'), FILTERS = grab('FILTERS');
const queries = new Map();
for (const k of CAMS) queries.set((LIVE[k[0]] || k[0]) + ' live cam', 6);
for (const [, q] of FILTERS) queries.set(q, 50);

const prev = existsSync('lives.json') ? JSON.parse(readFileSync('lives.json', 'utf8')) : {};
const sets = prev.sets || {}, meta = prev.meta || {};
for (const q of Object.keys(sets)) if (!queries.has(q)) { delete sets[q]; delete meta[q]; }

const api = async (path, params) => {
  const url = 'https://www.googleapis.com/youtube/v3/' + path + '?' + new URLSearchParams({ ...params, key: KEY });
  for (let n = 0; ; n++) {
    const r = await fetch(url);
    const j = await r.json().catch(() => ({ error: { message: 'réponse illisible (' + r.status + ')' } }));
    if (!j.error) return j;
    const why = ((j.error.errors && j.error.errors[0] && j.error.errors[0].reason) || '') + ' ' + (j.error.message || '');
    if (/quota|dailyLimit|per day/i.test(why)) { const e = new Error('quota : ' + why.trim()); e.quota = true; throw e; }
    if (n >= 3 || /key|referer|forbidden/i.test(why)) throw new Error(why.trim());
    await new Promise((res) => setTimeout(res, 1500 * (n + 1)));
  }
};
const decode = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9|]+/g, '');

// Garde les vidéos réellement en direct et intégrables, les plus regardées d'abord.
async function verify(list) {
  const out = [];
  for (let i = 0; i < list.length; i += 50) {
    const chunk = list.slice(i, i + 50);
    const j = await api('videos', { part: 'liveStreamingDetails,status', id: chunk.map((v) => v.id).join(','), maxResults: '50' });
    const m = new Map((j.items || []).map((it) => [it.id, it]));
    for (const v of chunk) {
      const it = m.get(v.id); if (!it) continue;
      const L = it.liveStreamingDetails || {};
      if (L.actualEndTime || !L.actualStartTime || (it.status && it.status.embeddable === false)) continue;
      out.push({ ...v, viewers: +L.concurrentViewers || 0 });
    }
  }
  return out.sort((a, b) => b.viewers - a.viewers);
}
async function search(q, max) {
  const j = await api('search', { part: 'snippet', type: 'video', eventType: 'live', videoEmbeddable: 'true', maxResults: String(max), q });
  const seen = new Set(), vs = [];
  for (const it of j.items || []) {
    if (!it.id || !it.id.videoId) continue;
    const v = { id: it.id.videoId, title: decode(it.snippet.title), channel: decode(it.snippet.channelTitle) };
    const k = norm(v.channel + '|' + v.title);
    if (seen.has(v.id) || seen.has(k)) continue;
    seen.add(v.id); seen.add(k); vs.push(v);
  }
  return verify(vs);
}

let units = 0, searches = 0, stopped = '';
// 1) Revérifie tout ce qui est déjà connu (peu coûteux).
const known = [...new Map(Object.values(sets).flat().map((v) => [v.id, v])).values()];
try {
  const alive = new Map((await verify(known)).map((v) => [v.id, v]));
  units += Math.ceil(known.length / 50);
  for (const q of Object.keys(sets)) sets[q] = sets[q].filter((v) => alive.has(v.id)).map((v) => alive.get(v.id)).sort((a, b) => b.viewers - a.viewers);
} catch (e) { stopped = 'vérification : ' + e.message; }

// 2) Relance les recherches manquantes, vieilles ou presque vides, les plus urgentes d'abord.
const now = Date.now();
const todo = [...queries].map(([q, max]) => {
  const n = (sets[q] || []).length, t = (meta[q] && meta[q].searched) || 0;
  const low = n < Math.max(2, Math.ceil(max / 4));
  const due = !t || now - t > OLD || (low && now - t > (n ? RETRY_EMPTY / 2 : RETRY_EMPTY));
  return { q, max, n, t, due, score: !t ? 0 : n === 0 ? 1 : low ? 2 : 3 };
}).filter((x) => x.due).sort((a, b) => a.score - b.score || a.t - b.t);

for (const x of todo) {
  if (stopped || searches >= MAX_SEARCHES) break;
  try {
    sets[x.q] = await search(x.q, x.max); searches++; units += 100 + 1;
    meta[x.q] = { searched: Date.now() };
    console.log(`✓ ${x.q} : ${sets[x.q].length} directs`);
  } catch (e) { stopped = x.q + ' : ' + e.message; }
}

const total = new Set(Object.values(sets).flat().map((v) => v.id)).size;
// Rien trouvé du tout (quota du jour épuisé dès le départ) : on ne publie pas de liste vide.
if (total) writeFileSync('lives.json', JSON.stringify({ updated: new Date().toISOString(), total, sets, meta }) + '\n');
console.log(`${total} directs différents · ${searches} recherches · ~${units} unités${stopped ? ' · arrêt : ' + stopped : ''}`);
// Le quota épuisé n'est pas une panne : le robot réessaiera à l'heure suivante.
if (stopped && !total && !/quota/.test(stopped)) process.exit(1);
