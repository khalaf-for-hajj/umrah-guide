// الإعدادات الفورية: يحفظها المشرف في قاعدة البيانات فتصل لكل الأجهزة دون رفع ملف الدرس.
// تُطبَّق فوق إعدادات ملف الدرس، وتُحفظ آخر نسخة منها في الجهاز لتعمل بلا إنترنت.
import { rpc, relayConfigured } from './relay.js';
import { store } from './store.js';

export const LIVE_KEYS = ['explainFor', 'followLock', 'marjaMode', 'bookTitle', 'bookForSheikh', 'askOn', 'revealMode'];

/** ينظّف القيم القادمة من قاعدة البيانات */
export function cleanLive(o) {
  const out = {};
  if (!o || typeof o !== 'object') return out;
  if (o.explainFor === 'all' || o.explainFor === 'sheikh') out.explainFor = o.explainFor;
  if (typeof o.followLock === 'boolean') out.followLock = o.followLock;
  if (typeof o.marjaMode === 'string' && /^[a-z0-9_-]{1,40}$/i.test(o.marjaMode)) out.marjaMode = o.marjaMode;
  if (typeof o.bookTitle === 'string' && o.bookTitle.trim()) out.bookTitle = o.bookTitle.trim().slice(0, 120);
  if (typeof o.bookForSheikh === 'boolean') out.bookForSheikh = o.bookForSheikh;
  if (typeof o.askOn === 'boolean') out.askOn = o.askOn;
  if (o.revealMode === 'full' || o.revealMode === 'steps') out.revealMode = o.revealMode;
  return out;
}

export const pickLive = settings => cleanLive(Object.fromEntries(LIVE_KEYS.filter(k => k in (settings || {})).map(k => [k, settings[k]])));

/** يطبّق الإعدادات على الحزمة؛ يعيد true إذا تغيّر شيء */
export function applyLive(pack, ls) {
  let changed = false;
  for (const [k, v] of Object.entries(cleanLive(ls))) {
    if (JSON.stringify(pack.settings[k]) !== JSON.stringify(v)) { pack.settings[k] = v; changed = true; }
  }
  return changed;
}

export const applyCachedLive = pack => applyLive(pack, store.get('liveSettings', {}));

/** يجلب أحدث الإعدادات من قاعدة البيانات ويطبّقها؛ يعيد true إذا تغيّر شيء (بلا اتصال = false) */
export async function refreshLive(pack, { timeout = 5000 } = {}) {
  if (!relayConfigured()) return false;
  try {
    const ls = cleanLive(await rpc('um_settings', {}, { timeout }));
    store.set('liveSettings', ls);
    return applyLive(pack, ls);
  } catch { return false; }
}
