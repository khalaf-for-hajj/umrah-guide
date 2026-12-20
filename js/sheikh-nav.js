// تنقّل الشيخ السريع: البحث في كل الأبواب، وقائمة الشرائح بعناوينها للقفز بلمسة.
import { el } from './core/dom.js';
import { modal } from './core/ui.js';
import { flatSlides } from './core/pack.js';
import { normalizeSearch } from './core/arabic.js';
import { blockSearchText } from './core/render.js';

const AR = '٠١٢٣٤٥٦٧٨٩';
const arNum = n => String(n).replace(/\d/g, d => AR[d]);

export function slideLabel(s, sectionTitle = '') {
  const first = s.steps.flatMap(st => st.blocks).find(b => b.type !== 'image' && !b.internal && (b.text || b.q || b.shared));
  const extra = first ? String(first.text || first.q || first.shared || '').split('\n')[0].slice(0, 60) : '';
  if (s.title?.trim()) return extra && extra !== s.title ? `${s.title} — ${extra}` : s.title;
  return extra || sectionTitle || 'شريحة';
}

const close = e => { const d = e.target.closest('dialog'); d?.close(); d?.remove(); };

/** قائمة شرائح الباب الحالي مجمّعة بالأقسام */
export function openPicker(ch, currentNo, onGo) {
  const list = flatSlides(ch);
  const body = el('div.sp-list', {},
    ...ch.sections.map(sec => {
      const items = list.filter(x => x.section === sec);
      if (!items.length) return null;
      return el('div.sp-sec', {}, el('div.sp-h', {}, sec.title),
        ...items.map(x => el('button.sp-item' + (x.no === currentNo ? '.cur' : ''), { type: 'button', onclick: e => { close(e); onGo(ch.id, x.no); } },
          el('span.sp-no', {}, arNum(x.no)), el('span.sp-t', {}, slideLabel(x.slide, sec.title)))));
    }));
  modal(`شرائح «${ch.title}»`, body, [{ label: 'إغلاق', value: 0, cls: 'ghost' }]);
  requestAnimationFrame(() => body.querySelector('.sp-item.cur')?.scrollIntoView({ block: 'center' }));
}

/** البحث في كل الأبواب: نص الشرائح وشرح الشيخ وملاحظاته */
export function openSearch(chapters, onGo) {
  const index = [];
  for (const ch of chapters) for (const x of flatSlides(ch)) {
    const where = normalizeSearch(`${x.slide.title || ''} ${x.section.title}`);
    for (const st of x.slide.steps) for (const b of st.blocks) {
      const t = blockSearchText(b);
      if (t?.trim()) index.push({ ch, x, text: t, norm: normalizeSearch(t) + ' ' + where });
    }
    for (const [k, label] of [['explain', 'شرح الشيخ: '], ['notes', 'ملاحظات: ']]) {
      const t = x.slide[k];
      if (t?.trim()) index.push({ ch, x, text: label + t, norm: normalizeSearch(t) + ' ' + where });
    }
    if (x.slide.title?.trim()) index.push({ ch, x, text: x.slide.title, norm: where });
  }
  const results = el('div.sp-list', { 'aria-live': 'polite' });
  const inp = el('input.search-input', { type: 'search', placeholder: 'ابحث: التقصير، الشك في الأشواط، الحائض…', 'aria-label': 'ابحث في الشرائح' });
  const run = () => {
    const q = normalizeSearch(inp.value);
    if (q.length < 2) { results.replaceChildren(el('p.muted', {}, 'اكتب كلمة أو كلمتين.')); return; }
    const toks = q.split(' ').filter(Boolean);
    const seen = new Set(), hits = [];
    for (const e of index) {
      if (!toks.every(t => e.norm.includes(t))) continue;
      const key = e.ch.id + '|' + e.x.no;
      if (seen.has(key)) continue;
      seen.add(key); hits.push(e);
    }
    results.replaceChildren(el('p.small', {}, hits.length ? `${arNum(hits.length)} شريحة` : 'لا توجد نتائج.'),
      ...hits.slice(0, 80).map(e => el('button.sp-item', { type: 'button', onclick: ev => { close(ev); onGo(e.ch.id, e.x.no); } },
        el('span.sp-no', {}, arNum(e.x.no)),
        el('span.sp-t', {}, el('b.small', {}, `${e.ch.title} — ${e.x.section.title}`), el('br'), e.text.replace(/\n/g, ' ').slice(0, 160)))));
  };
  inp.addEventListener('input', run);
  modal('بحث في الشرائح', el('div', { style: { display: 'grid', gap: '10px' } }, inp, results), [{ label: 'إغلاق', value: 0, cls: 'ghost' }]);
  run();
  setTimeout(() => inp.focus(), 60);
}
