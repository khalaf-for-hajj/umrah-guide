// أسئلة المعتمرين عند الشيخ: زر «❓ الأسئلة» مع عدد الجديد، ونافذة بقسمين (المعتمرون / المعتمرات)،
// ولكل سؤال: نسخ (للصقه في قروب النساء مثلاً) و«✓ أُجيب». تُحدَّث كل 25 ثانية.
import { el, toast } from './core/dom.js';
import { modal, seg } from './core/ui.js';
import { rpc } from './core/relay.js';
import { store } from './core/store.js';

const AR = '٠١٢٣٤٥٦٧٨٩';
const arNum = n => String(n).replace(/\d/g, d => AR[d]);
const G = { m: 'معتمر', f: 'معتمرة' };
const hhmm = t => { try { return new Date(t).toLocaleTimeString('ar-SA-u-nu-arab', { hour: 'numeric', minute: '2-digit' }); } catch { return ''; } };
const qText = q => `سؤال من ${G[q.g]}:\n${q.text}`;

async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('نُسخ ✓ الصقه حيث تريد'); }
  catch {
    const ta = el('textarea', { style: { position: 'fixed', opacity: 0 } }, text); document.body.append(ta); ta.select();
    try { document.execCommand('copy'); toast('نُسخ ✓'); } catch { toast('تعذّر النسخ'); } ta.remove();
  }
}

export function createQuestions(auth) {
  const Q = { items: [], timer: null, buttons: new Set(), tab: store.get('sh.qTab', 'm'), open: null };
  const seen = () => new Set(store.get('sh.qSeen', []));
  const fresh = () => { const s = seen(); return Q.items.filter(q => !q.done && !s.has(q.id)).length; };

  function paintOne(b) {
    const n = fresh(), all = Q.items.filter(q => !q.done).length;
    b.replaceChildren('❓', el('span.q-lbl', {}, ' الأسئلة'), all ? el('span.q-count' + (n ? '.new' : ''), { 'aria-label': `${all} سؤالاً` }, arNum(n || all)) : '');
    b.classList.toggle('has-new', n > 0);
  }
  function paintButtons() {
    // الأزرار التي خرجت من الصفحة تُنسى (الزر الجديد يُرسم قبل إضافته للصفحة فيُحتفظ به حتى ذلك)
    for (const b of Q.buttons) { if (!b.isConnected && b.dataset.mounted) Q.buttons.delete(b); else { if (b.isConnected) b.dataset.mounted = '1'; paintOne(b); } }
  }
  async function load() {
    try { Q.items = (await rpc('um_questions', auth(), { timeout: 8000 })).items || []; }
    catch { return; }
    paintButtons();
    Q.open?.();
  }
  function start() { stop(); load(); Q.timer = setInterval(() => { if (!document.hidden) load(); }, 25000); }
  function stop() { clearInterval(Q.timer); Q.timer = null; }

  function button(cls = 'btn.ghost') {
    const b = el('button.' + cls + '.q-btn', { type: 'button', onclick: openPanel });
    Q.buttons.add(b); paintOne(b);
    return b;
  }

  function openPanel() {
    const body = el('div.q-panel');
    const draw = () => {
      const list = Q.items.filter(q => q.g === Q.tab);
      const cnt = g => Q.items.filter(q => q.g === g && !q.done).length;
      const open = list.filter(q => !q.done), done = list.filter(q => q.done);
      body.replaceChildren(
        seg([['m', `المعتمرون (${arNum(cnt('m'))})`], ['f', `المعتمرات (${arNum(cnt('f'))})`]], Q.tab, v => { Q.tab = v; store.set('sh.qTab', v); draw(); }, 'نوع الأسئلة'),
        list.length ? null : el('p.muted.center', { style: { padding: '18px 0' } }, 'لا توجد أسئلة هنا بعد.'),
        ...[...open, ...done].map(q => el('div.q-item' + (q.done ? '.done' : ''), {},
          el('div.q-text', {}, q.text),
          el('div.q-meta', {},
            el('span.small.muted', {}, hhmm(q.at)),
            el('span.grow'),
            el('button.tool', { type: 'button', onclick: () => copy(qText(q)) }, '📋 نسخ'),
            el('button.tool' + (q.done ? '' : '.ok'), { type: 'button', onclick: async () => {
              q.done = !q.done; draw(); paintButtons();
              try { await rpc('um_question_done', { ...auth(), p_id: q.id, p_done: q.done }); } catch (e) { toast(e.message); }
            } }, q.done ? '↩ لم يُجب' : '✓ أُجيب')))),
        open.length > 1 ? el('button.btn.ghost.block', { type: 'button', onclick: () => copy(open.map(qText).join('\n\n')) }, `📋 نسخ كل أسئلة ${Q.tab === 'f' ? 'المعتمرات' : 'المعتمرين'} غير المُجابة`) : null,
        Q.items.some(q => q.done) ? el('button.btn.ghost.block', { type: 'button', onclick: async () => {
          try { await rpc('um_questions_clear', { ...auth(), p_only_done: true }); Q.items = Q.items.filter(q => !q.done); draw(); paintButtons(); toast('مُسحت الأسئلة المُجاب عنها'); } catch (e) { toast(e.message); }
        } }, '🗑 مسح المُجاب عنها') : null);
      store.set('sh.qSeen', [...new Set([...seen(), ...Q.items.map(q => q.id)])].slice(-500));
      paintButtons();
    };
    Q.open = draw; draw();
    modal('أسئلة المعتمرين', body, [{ label: 'تحديث', onClick: () => load() }, { label: 'إغلاق', value: 0, cls: 'ghost' }]).then(() => { Q.open = null; });
  }

  return { start, stop, button, load, openPanel };
}
