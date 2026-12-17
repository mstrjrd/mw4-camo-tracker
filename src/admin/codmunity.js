import DATA from '../data.json';
import { DV, DV_TEXT } from '../constants';
import { CODMUNITY_SLUGS, slugify } from '../catalog';

/**
 * Import of new weapons from codmunity.gg.
 *
 * - Weapons, images and challenge texts (English): public camo-tracker API, CORS-enabled.
 * - French translations: codmunity's i18n dictionary, which has no CORS header, so it goes through
 *   the same-origin rewrite /codmunity-i18n/* (vite.config.js in dev, vercel.json in production).
 */
const TRACKER_URL = 'https://codmunity.gg/api/public/camo-tracker/mw4';
const I18N_URL = '/codmunity-i18n/fr';

// Same size as the images bundled in public/weapons (trimmed to the weapon, 520 px wide).
const IMAGE_WIDTH = 520;

// Completionist camos → our camo index (0-2 are the 3 special camos)
const COMPLETIONIST = { gold: 3, platinum: 4, 'harmonic break': 5 };
const MODE_FIELDS = { multi: 'Challenge', dmz: 'ChallengeDMZ', warzone: 'ChallengeWZ' };

// Weapons bundled with the site have their image in public/weapons/<id>.webp
const BUNDLED_IDS = new Set(DATA.categories.flatMap(c => c.weapons.map(w => w.id)));

const key = s => String(s ?? '').trim().toLowerCase();
const capitalizeFirst = s => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
// codmunity texts use non-breaking spaces; ours use plain ones
const clean = s => String(s).replace(/[  ]/g, ' ').replace(/\s+/g, ' ').trim();

async function fetchJson(url) {
  const res = await fetch(url, { headers: { Accept: 'application/json' }, credentials: 'omit' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** French dictionary of codmunity (lowercase English → French), or null when unreachable. */
async function fetchDictionary() {
  try {
    const json = await fetchJson(I18N_URL);
    return json?.dict && typeof json.dict === 'object' ? json.dict : null;
  } catch {
    return null;
  }
}

const translator = dict => text => {
  if (!text || text === '0') return '';
  const fr = dict?.[key(text)];
  return typeof fr === 'string' && fr.trim() ? clean(capitalizeFirst(fr.trim())) : null;
};

/** Is this catalog weapon the same as this codmunity weapon? */
function sameWeapon(w, cm, frName) {
  const slug = CODMUNITY_SLUGS[w.id] ?? w.id;
  if (slug === cm.slug) return true;
  const name = slugify(w.name);
  return name === slugify(cm.WeaponName) || (frName && name === slugify(frName));
}

/** "Season 2 Battle Pass" → 2; anything else → the latest season of the catalog (at least 1). */
function seasonOf(unlock, latest) {
  const m = /season\s*(\d+)/i.exec(String(unlock));
  return m ? Number(m[1]) : latest;
}

/** Most common value of a list. */
function mostCommon(list) {
  const counts = new Map();
  for (const x of list) if (x) counts.set(x, (counts.get(x) || 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
}

/** The 7 challenges of each mode for a codmunity weapon, translated; `missing` counts texts left blank. */
function challengesOf(cm, challenges, tr) {
  const own = challenges.filter(c => key(c.WeaponName) === key(cm.WeaponName));
  const specials = own
    .filter(c => key(c.SubCategory) === 'special camos')
    .sort((a, b) => a.Order - b.Order || a.ID - b.ID)
    .slice(0, 3);
  const byIndex = new Map(specials.map((c, i) => [i, c]));
  for (const c of own) if (key(c.Name) in COMPLETIONIST) byIndex.set(COMPLETIONIST[key(c.Name)], c);

  let missing = 0;
  const out = {};
  for (const [mode, field] of Object.entries(MODE_FIELDS)) {
    out[mode] = Array.from({ length: 7 }, (_, i) => {
      if (i === DV) return DV_TEXT;
      const c = byIndex.get(i);
      if (!c || !c[field] || c[field] === '0') return '';
      const fr = tr(c[field]);
      if (fr === null) missing++;
      return fr || '';
    });
  }
  return { ...out, missing };
}

/**
 * Compare codmunity with the catalog.
 * Returns { weapons: drafts of the weapons missing from the catalog, images: catalog weapons without an image
 * that codmunity has one for, translated: false when the French dictionary could not be loaded }.
 */
export async function scanCodmunity(catalogWeapons) {
  const [tracker, dict] = await Promise.all([fetchJson(TRACKER_URL), fetchDictionary()]);
  const page = tracker?.page;
  if (!Array.isArray(page?.weapons) || !Array.isArray(page?.challenges)) throw new Error('Réponse de codmunity inattendue.');
  const tr = translator(dict);

  // codmunity category → ours, learned from the weapons both sides already have
  const seen = {};
  const matches = page.weapons.map(cm => {
    const frName = tr(cm.WeaponName);
    const w = catalogWeapons.find(x => sameWeapon(x, cm, frName));
    if (w) (seen[cm.Category] ??= []).push(w.category);
    return { cm, frName, w };
  });
  const categoryOf = cat => mostCommon(seen[cat] || []) || tr(cat) || cat;

  const latest = Math.max(1, ...catalogWeapons.map(w => w.season || 0));
  const nextOrder = {};
  const orderIn = cat => {
    nextOrder[cat] ??= Math.max(0, ...catalogWeapons.filter(w => w.category === cat).map(w => w.sortOrder || 0));
    return (nextOrder[cat] += 10);
  };
  const iconOf = cm => (typeof cm.Icon === 'string' && cm.Icon.startsWith('https://') ? cm.Icon : null);

  const weapons = matches
    .filter(m => !m.w && slugify(m.cm.slug || m.cm.WeaponName))
    .map(({ cm, frName }) => {
      const category = categoryOf(cm.Category);
      const { missing, ...modes } = challengesOf(cm, page.challenges, tr);
      return {
        // codmunity's slug as id: it is permanent and keeps the codmunity builds link working
        id: slugify(cm.slug || cm.WeaponName),
        name: frName || clean(cm.WeaponName),
        category,
        level: Number.isFinite(Number(cm.Unlock)) ? Math.max(1, Number(cm.Unlock)) : 1,
        season: seasonOf(cm.Unlock, latest),
        image: null,
        ...modes,
        prestige: [true, true, true, true],
        mastery: false,
        sortOrder: orderIn(category),
        icon: iconOf(cm),
        missing,
      };
    });

  const images = matches
    .filter(m => m.w && !m.w.image && !BUNDLED_IDS.has(m.w.id) && iconOf(m.cm))
    .map(m => ({ weapon: m.w, icon: iconOf(m.cm) }));

  return { weapons, images, translated: !!dict };
}

/**
 * Download a codmunity weapon image, trim its transparent margins and shrink it to IMAGE_WIDTH,
 * like the images bundled with the site. Returns a WebP blob (PNG if the browser can't encode WebP).
 */
export async function prepareImage(url) {
  const res = await fetch(url, { credentials: 'omit' });
  if (!res.ok) throw new Error(`Image introuvable (HTTP ${res.status})`);
  const bitmap = await createImageBitmap(await res.blob());

  const src = document.createElement('canvas');
  src.width = bitmap.width;
  src.height = bitmap.height;
  const ctx = src.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0);
  const { data, width, height } = ctx.getImageData(0, 0, src.width, src.height);

  // Bounding box of the non-transparent pixels
  let top = height, left = width, right = -1, bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 8) {
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
  }
  if (right < 0) { left = 0; top = 0; right = width - 1; bottom = height - 1; }
  const w = right - left + 1, h = bottom - top + 1;
  const scale = Math.min(1, IMAGE_WIDTH / w);

  const out = document.createElement('canvas');
  out.width = Math.round(w * scale);
  out.height = Math.round(h * scale);
  const octx = out.getContext('2d');
  octx.imageSmoothingQuality = 'high';
  octx.drawImage(src, left, top, w, h, 0, 0, out.width, out.height);
  bitmap.close?.();

  const blob = await new Promise(resolve => out.toBlob(resolve, 'image/webp', 0.85));
  if (!blob) throw new Error("Impossible de convertir l'image.");
  return blob;
}
