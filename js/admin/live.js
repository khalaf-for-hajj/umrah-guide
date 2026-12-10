// إرسال الإعدادات الفورية إلى قاعدة البيانات: تصل لكل الأجهزة دون رفع ملف الدرس
import { el, toast } from '../core/dom.js';
import { rpc, relayConfigured } from '../core/relay.js';
import { modal } from '../core/ui.js';
import { pickLive, cleanLive, applyLive } from '../core/live-settings.js';
import { A, changed } from './state.js';

const getPass = () => { try { return sessionStorage.getItem('um.adminPass') || ''; } catch { return ''; } };
const setPass = v => { try { sessionStorage.setItem('um.adminPass', v); } catch { /* تجاهل */ } };

async function askPass(msg = '') {
  const inp = el('input', { type: 'password', placeholder: 'كلمة سر المشرف', autocomplete: 'current-password' });
  setTimeout(() => inp.focus(), 50);
  const ok = await modal('كلمة سر المشرف', el('div', { style: { display: 'grid', gap: '8px' } },
    el('p.small', {}, 'حتى يصل الإعداد لكل الأجهزة فوراً دون رفع ملف الدرس.'), msg ? el('p.pending', {}, msg) : null, inp),
  [{ label: 'إرسال', value: 1 }, { label: 'لاحقاً', value: 0, cls: 'ghost' }]);
  if (!ok || !inp.value) return '';
  setPass(inp.value);
  return inp.value;
}

let busy = Promise.resolve();
/** يرسل إعدادات المشرف الحالية؛ يعيد true عند النجاح */
export function syncLive() {
  busy = busy.then(async () => {
    if (!relayConfigured()) return false;
    let p = getPass() || await askPass();
    for (let i = 0; i < 2 && p; i++) {
      try {
        await rpc('um_admin_set_settings', { p_pass: p, p_settings: pickLive(A.pack.settings) });
        toast('✓ وصل الإعداد لكل الأجهزة فوراً');
        return true;
      } catch (e) {
        if (e.code === 'UM_BAD_ADMIN') { setPass(''); p = await askPass('كلمة السر غير صحيحة.'); continue; }
        toast('لم يصل الإعداد فوراً (' + e.message + '). سيصل مع النشر القادم.');
        return false;
      }
    }
    if (!p) toast('حُفظ في المحرر، وسيصل مع النشر القادم');
    return false;
  });
  return busy;
}

/** عند فتح المحرر: الإعدادات الفورية المحفوظة هي الأحدث */
export async function pullLive() {
  if (!relayConfigured()) return false;
  try {
    const ls = cleanLive(await rpc('um_settings', {}, { timeout: 5000 }));
    if (applyLive(A.pack, ls)) { changed(); return true; }
  } catch { /* بلا اتصال */ }
  return false;
}
