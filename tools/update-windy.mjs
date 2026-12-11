// Webcams Windy, rangées par thème (plage, port, aéroport, montagne…), pour le mur HEIMDALL.
// Lancé chaque jour par .github/workflows/windy.yml (une minute environ, une soixantaine d'appels).
// Clé gratuite dans le secret WINDY_API_KEY (jamais publiée). On ne garde que ce qui n'expire pas :
// identifiant, titre, catégories, lieu et page Windy ; les cases du mur montrent le lecteur officiel de Windy.
// En cas d'erreur, l'ancienne liste est gardée et l'erreur est notée dans windy.json (champ « error »).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const KEY = process.env.WINDY_API_KEY;
const CATS = ['beach', 'coast', 'port', 'airport', 'mountain', 'lake', 'river', 'forest', 'city', 'square', 'village', 'landscape', 'meteo', 'observatory', 'sportArea'];
const PAGES = 4; // 4 × 50 webcams par catégorie, les plus regardées d'abord
const UA = { 'User-Agent': 'heimdall-robot (github actions)' };
const old = existsSync('windy.json') ? JSON.parse(readFileSync('windy.json', 'utf8')) : null;

const get = async (params) => {
  const url = 'https://api.windy.com/webcams/api/v3/webcams?' + new URLSearchParams(params);
  for (let n = 0; ; n++) {
    let r = null;
    try { r = await fetch(url, { headers: { 'x-windy-api-key': KEY, ...UA }, signal: AbortSignal.timeout(30000) }); } catch (e) { if (n >= 2) throw new Error('réseau : ' + e.message); }
    if (r && r.ok) return r.json();
    if (r && (r.status === 401 || r.status === 403 || n >= 2)) throw new Error('HTTP ' + r.status + ' ' + (await r.text().catch(() => '')).slice(0, 200));
    await new Promise((res) => setTimeout(res, 2000 * (n + 1)));
  }
};

// Source d'origine : quand c'est un direct YouTube, on note son identifiant (la vraie vidéo est là-bas).
const yt = (u) => { const m = /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|live\/|embed\/)|youtu\.be\/)([\w-]{11})/.exec(u || ''); return m ? m[1] : ''; };
const byId = new Map(); let calls = 0, error = '';
if (!KEY) error = 'pas de clé (secret WINDY_API_KEY absent)';
else try {
  for (const cat of CATS) for (let pg = 0; pg < PAGES; pg++) {
    const j = await get({ categories: cat, limit: 50, offset: pg * 50, sortKey: 'popularity', sortDirection: 'desc', include: 'categories,location,urls,player', lang: 'fr' });
    calls++;
    const list = j.webcams || [];
    for (const w of list) {
      if (w.status && w.status !== 'active') continue;
      const L = w.location || {}, U = w.urls || {};
      byId.set(w.webcamId, { id: w.webcamId, t: w.title, c: (w.categories || []).map((c) => c.id), city: L.city || '', country: L.country || '', cc: L.country_code || '',
        lat: L.latitude, lon: L.longitude, page: U.detail || '', up: w.lastUpdatedOn || '', src: U.provider || '', ...(yt(U.provider) ? { yt: yt(U.provider) } : {}) });
    }
    if (list.length < 50) break;
    await new Promise((res) => setTimeout(res, 300));
  }
} catch (e) { error = e.message; }

const list = [...byId.values()];
const out = list.length ? { updated: new Date().toISOString(), calls, list, ...(error ? { error } : {}) }
  : { updated: old ? old.updated : new Date().toISOString(), checked: new Date().toISOString(), error: error || 'aucune webcam reçue', list: old ? old.list : [] };
writeFileSync('windy.json', JSON.stringify(out) + '\n');
const by = {}; for (const w of list) for (const c of w.c) by[c] = (by[c] || 0) + 1;
const hosts = {}; for (const w of list) { let h = ''; try { h = new URL(w.src).host.replace(/^www\./, ''); } catch (_) {} hosts[h] = (hosts[h] || 0) + 1; }
console.log('sources :', JSON.stringify(Object.entries(hosts).sort((a, b) => b[1] - a[1]).slice(0, 30)));
console.log(list.length + ' webcams Windy · ' + calls + ' appels' + (error ? ' · erreur : ' + error : '') + ' · ' + JSON.stringify(by));
