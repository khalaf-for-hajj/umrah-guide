// شاشة الشيخ: الدخول برقم الغرفة والرقم السري، بدء العرض وإنهاؤه، العرض خطوة بخطوة،
// البث أو التصفح الخاص، الإخفاء المؤقت، الوضع اليدوي، وحساب وقت الشرح لكل باب وقسم
import './core/blocks-builtin.js';
import { el, $, toast, paras } from './core/dom.js';
import { store } from './core/store.js';
import { loadPack, flatSlides, findChapter, stepCount, explainFor, bookTitle, navStops, snapStep, fullReveal } from './core/pack.js';
import { drawStage, fontsReady, onFontsChanged } from './core/stage.js';
import { rpc, relayConfigured, relayHeaders } from './core/relay.js';
import { registerSW } from './core/offline.js';
import { sheikhTitle, applyPrefs, modal, confirmBox, footer } from './core/ui.js';
import { toLatinDigits } from './core/arabic.js';
import config from '../config.js';
import { selfCreateAllowed, createRoomDialog } from './core/room-create.js';
import { applyCachedLive, refreshLive } from './core/live-settings.js';
import { createQuestions } from './sheikh-questions.js';
import { openPicker, openSearch } from './sheikh-nav.js';

const S = {
  pack: null,
  cred: store.get('sh.cred'),         // { code, pin }
  room: null,                         // { code, sheikh, bus, live, session }
  pos: store.get('sh.pos'),           // { ch, no, step }
  broadcast: store.get('sh.broadcast', true),
  hidden: false,
  lock: null,                         // منع المعتمرين من التصفح أثناء العرض
  manual: false,                      // عرض بلا مرحّل
  pubState: 'idle', pubTimer: null, pubRetry: 0, lastSent: null,
};
const app = $('#app');
const ctx = () => ({ viewer: 'sheikh', marja: 'other', marjas: S.pack.settings.marjas, resolveMedia: s => 'content/' + s, dataSaver: false });
const auth = () => ({ p_code: S.cred.code, p_pin: S.cred.pin });
const QS = createQuestions(auth);

// ---------- حساب وقت الشرح ----------
const T = {
  sid: null, data: null, last: Date.now(), lastInput: Date.now(), dirty: false, timer: null, sender: null,
  start(sid) {
    const saved = store.get('sh.stats');
    this.sid = sid;
    this.data = saved?.sid === sid ? saved.data : { v: 1, total: 0, ch: {} };
    this.last = Date.now();
    clearInterval(this.timer); clearInterval(this.sender);
    this.timer = setInterval(() => this.tick(), 5000);
    this.sender = setInterval(() => this.send(), 60000);
  },
  tick() {
    const now = Date.now(), dt = Math.min(10, (now - this.last) / 1000);
    this.last = now;
    // يُحسب الوقت والعرض ظاهر، وآخر استخدام خلال 20 دقيقة
    if (!this.data || !S.pos || document.hidden || now - this.lastInput > 20 * 60000 || !ui.stage?.isConnected) return;
    const ch = findChapter(S.pack, S.pos.ch); if (!ch) return;
    const x = flatSlides(ch)[S.pos.no - 1]; if (!x) return;
    const c = this.data.ch[ch.id] ??= { t: ch.title, m: ch.minutes || 0, s: 0, sec: {} };
    const sc = c.sec[x.section.id] ??= { t: x.section.title, m: x.section.minutes || 0, s: 0 };
    c.s += dt; sc.s += dt; this.data.total += dt;
    this.dirty = true;
    store.set('sh.stats', { sid: this.sid, data: this.data });
    timerView();
  },
  rounded() {
    const r = structuredClone(this.data);
    r.total = Math.round(r.total);
    for (const c of Object.values(r.ch)) { c.s = Math.round(c.s); for (const s of Object.values(c.sec)) s.s = Math.round(s.s); }
    return r;
  },
  async send(keepalive = false) {
    if (!this.dirty || !this.sid || !S.room?.live || S.manual) return;
    try {
      if (keepalive) {
        fetch(`${config.relayUrl.replace(/\/$/, '')}/rest/v1/rpc/um_stats`, {
          method: 'POST', keepalive: true,
          headers: relayHeaders(),
          body: JSON.stringify({ ...auth(), p_stats: this.rounded(), p_session: this.sid }),
        }).catch(() => {});
      } else await rpc('um_stats', { ...auth(), p_stats: this.rounded(), p_session: this.sid });
      this.dirty = false;
    } catch { /* يُعاد لاحقاً */ }
  },
  stop() { clearInterval(this.timer); clearInterval(this.sender); },
};
const touch = () => { T.lastInput = Date.now(); };
addEventListener('pointerdown', touch); addEventListener('keydown', touch);
addEventListener('pagehide', () => T.send(true));
document.addEventListener('visibilitychange', () => { if (document.hidden) T.send(true); else T.last = Date.now(); });

// ---------- الدخول ----------
function viewLogin(msg) {
  QS.stop();
  const code = el('input.code-input', { type: 'text', inputmode: 'numeric', maxlength: 4, placeholder: 'رقم الغرفة', 'aria-label': 'رقم الغرفة', value: S.cred?.code || '' });
  const pin = el('input.code-input', { type: 'password', inputmode: 'numeric', maxlength: 6, placeholder: 'الرقم السري', 'aria-label': 'الرقم السري', autocomplete: 'off' });
  const go = async () => {
    const c = toLatinDigits(code.value).replace(/\D/g, ''), p = toLatinDigits(pin.value).replace(/\D/g, '');
    if (c.length !== 4 || p.length !== 6) return toast('رقم الغرفة 4 أرقام والرقم السري 6 أرقام');
    try {
      const r = await rpc('um_sheikh_login', { p_code: c, p_pin: p });
      S.cred = { code: c, pin: p }; store.set('sh.cred', S.cred);
      S.room = r; store.set('sh.room', r); viewHome();
    } catch (e) { viewLogin(e.message); }
  };
  pin.addEventListener('keydown', e => {
  if (e.key === '/' && ui.stage?.isConnected && !e.target.closest('input, textarea') && !document.querySelector('dialog[open]')) { e.preventDefault(); doSearch(); }
});
addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
  // «إنشاء غرفة» يظهر فقط إذا سمح به المشرف
  const createSlot = el('div');
  selfCreateAllowed().then(ok => {
    if (!ok || !createSlot.isConnected) return;
    createSlot.replaceChildren(el('section.card.center', { style: { display: 'grid', gap: '8px' } },
      el('b', {}, 'ليس لديك رقم غرفة؟'),
      el('button.btn.big.teal.block', { type: 'button', onclick: async () => {
        const cred = await createRoomDialog(); if (!cred) return;
        S.cred = cred;
        try { S.room = await rpc('um_sheikh_login', { p_code: cred.code, p_pin: cred.pin }); viewHome(); } catch (e) { viewLogin(e.message); }
      } }, '+ إنشاء غرفة جديدة')));
  });
  app.replaceChildren(el('main', {},
    el('img.hero-logo', { src: 'assets/img/logo-full.png', alt: 'حملة الخلف للحج والعمرة', style: { width: '180px', height: '180px' } }),
    el('h1.page-title.center', {}, 'دخول الشيخ'),
    msg ? el('div.banner', {}, msg) : null,
    relayConfigured() ? el('section.card.join', { style: { display: 'grid', gap: '12px' } },
      el('label', {}, 'رقم الغرفة'), code, el('label', {}, 'الرقم السري'), pin,
      el('button.btn.huge.block', { type: 'button', onclick: go }, 'دخول'),
      el('p.small', {}, 'الرقم السري مطبوع في البطاقة التي سلّمها لك المشرف.'))
      : el('div.banner', {}, 'المتابعة التلقائية غير مضبوطة بعد. يمكنك العرض بالوضع اليدوي: تعلن رقم الشريحة والمعتمرون يذهبون إليها.'),
    createSlot,
    el('section.card', { style: { display: 'grid', gap: '10px' } }, el('button.btn.big.ghost.block', { type: 'button', onclick: startManual }, 'اعرض بالوضع اليدوي (بلا متابعة)'),
      S.pack.settings.bookForSheikh ? el('a.btn.ghost.block', { href: 'book.html', target: '_blank', rel: 'noopener' }, `📖 ${bookTitle(S.pack.settings)} (للقراءة والطباعة)`) : null),
    el('p.center', {}, el('a', { href: 'index.html' }, 'العودة لصفحة المعتمر')),
    footer(S.pack.settings)));
  setTimeout(() => (S.cred?.code ? pin : code).focus(), 50);
}

function viewHome(msg) {
  const r = S.room;
  if (S.cred) QS.start();
  app.replaceChildren(el('main', {},
    el('img.hero-logo', { src: 'assets/img/logo-full.png', alt: 'حملة الخلف للحج والعمرة', style: { width: '160px', height: '160px' } }),
    msg ? el('div.banner', {}, msg) : null,
    el('section.card.center', {},
      el('p.msg', { style: { fontSize: '1.2em', fontWeight: 800, color: 'var(--blue)' } }, `غرفة ${sheikhTitle(r.sheikh)}`),
      r.bus ? el('p.muted', {}, r.bus) : null,
      el('p', {}, 'أعلن هذا الرقم للمعتمرين'),
      el('div.bigcode', { 'aria-label': 'رقم الغرفة ' + r.code }, r.code),
      (() => { const v = el('b', { dir: 'ltr', style: { letterSpacing: '.15em' } }, '••••••'); let on = false;
        return el('p.small', {}, 'الرقم السري (لك وحدك): ', v, ' ', el('button.tool', { type: 'button', 'aria-label': 'إظهار الرقم السري', onclick: () => { on = !on; v.textContent = on ? S.cred?.pin || '' : '••••••'; } }, '👁')); })(),
      el('p', {}, r.live ? '🟢 العرض قائم الآن' : 'لم يبدأ العرض بعد')),
    el('section.card', { style: { display: 'grid', gap: '10px' } },
      el('button.btn.huge.block', { type: 'button', onclick: startSession }, r.live ? 'متابعة العرض' : 'ابدأ العرض'),
      QS.button('btn.big.ghost.block'),
      r.live ? el('button.btn.danger.block', { type: 'button', onclick: endSession }, 'إنهاء العرض') : null,
      S.pack.settings.bookForSheikh ? el('a.btn.ghost.block', { href: 'book.html', target: '_blank', rel: 'noopener' }, `📖 ${bookTitle(S.pack.settings)} (للقراءة والطباعة)`) : null,
      el('button.btn.ghost.block', { type: 'button', onclick: () => { store.del('sh.cred'); store.del('sh.room'); store.del('sh.presenting'); S.cred = null; S.room = null; viewLogin(); } }, 'تسجيل الخروج من هذا الجهاز')),
    footer(S.pack.settings)));
}

async function startSession() {
  try {
    const r = await rpc('um_start', auth());
    S.room = r; S.manual = false; store.set('sh.room', r);
    T.start(r.session);
    if (S.pos && findChapter(S.pack, S.pos.ch) && store.get('sh.posSession') === r.session) { presenter(); publishSoon(true); }
    else { store.set('sh.posSession', r.session); S.broadcast = true; store.set('sh.broadcast', true); chooseChapter(); }
  } catch (e) {
    if (e.network) { toast('لا يوجد اتصال — يمكنك العرض بالوضع اليدوي'); startManual(); }
    else viewLogin(e.message);
  }
}

async function endSession() {
  if (!(await confirmBox('إنهاء العرض؟ ستتوقف متابعة المعتمرين ويعودون للتصفح الحر، ويُحفظ وقت الشرح.', 'نعم، أنهِ العرض', 'تراجع'))) return;
  T.tick();
  try { await rpc('um_end', { ...auth(), p_stats: T.data ? T.rounded() : null }); } catch (e) { toast(e.message); }
  T.stop(); store.del('sh.stats'); store.del('sh.posSession'); store.del('sh.presenting'); store.del('sh.lock');
  S.room = { ...S.room, live: false };
  viewHome('انتهى العرض، وحُفظ وقت الشرح.');
}

function startManual() {
  S.manual = true; S.room = null;
  T.start('manual-' + new Date().toISOString().slice(0, 10));
  chooseChapter();
}

function chooseChapter() {
  const list = S.pack.chapters.filter(c => c.status !== 'soon' && flatSlides(c).length);
  modal('اختر الباب الذي ستشرحه', el('div', { style: { display: 'grid', gap: '10px' } },
    list.map(c => el('button.chapter-btn', { type: 'button', onclick: e => { const d = e.target.closest('dialog'); d.close(); d.remove(); openChapter(c.id); } },
      el('span', {}, c.title, el('span.n', {}, `${flatSlides(c).length} شريحة · ${c.minutes || '—'} دقيقة${c.status === 'hidden' ? ' · غير منشور للمعتمرين' : ''}`)), el('span.arrow', {}, '‹')))), []);
}

// الافتراضي البدء من أول الباب؛ وإذا كان للشيخ موضع سابق في الباب نفسه يُخيَّر
async function openChapter(chId) {
  const prev = S.pos?.ch === chId && (S.pos.no > 1 || S.pos.step > 0) ? S.pos : null;
  let from = 0;
  if (prev) from = await modal('من أين تبدأ؟', el('p', {}, `توقفت في هذا الباب سابقاً عند الشريحة ${prev.no}.`), [
    { label: 'من بداية الباب', value: 0 },
    { label: `من حيث توقفت (شريحة ${prev.no})`, value: 1, cls: 'ghost' },
  ]);
  S.pos = from === 1 ? prev : { ch: chId, no: 1, step: 0, anchor: 0 };
  S.ranges = null;
  presenter();
  publishSoon(true);
}

// القفز إلى شريحة (من البحث أو قائمة الشرائح)
function goTo(chId, no) {
  if (chId !== S.pos.ch) { S.pos = { ch: chId, no, step: 0, anchor: 0 }; S.ranges = null; presenter(); }
  else { S.pos.no = no; S.pos.step = 0; S.pos.anchor = 0; S.ranges = null; draw(); }
  publishSoon(true);
}
const sheikhChapters = () => S.pack.chapters.filter(c => c.status !== 'soon' && flatSlides(c).length);
const doSearch = () => openSearch(sheikhChapters(), goTo);
const doPicker = () => openPicker(findChapter(S.pack, S.pos.ch), S.pos.no, goTo);

// ---------- شاشة العرض ----------
const ui = {};
function presenter() {
  const live = S.room?.live && !S.manual;
  ui.code = live ? el('button.codechip', { type: 'button', title: 'اعرض رقم الغرفة بخط ضخم', onclick: showCode }, '# ' + S.room.code) : el('span.stat.bad', {}, 'الوضع اليدوي');
  ui.stat = el('span.stat');
  ui.hide = el('button.btn.ghost', { type: 'button', onclick: toggleHidden });
  if (S.lock == null) {
    const saved = store.get('sh.lock');
    S.lock = saved && saved.session === S.room?.session ? Boolean(saved.v) : Boolean(S.pack.settings?.followLock);
    S.lockSeen = Boolean(S.pack.settings?.followLock);
  }
  ui.lock = el('button.btn.ghost', { type: 'button', onclick: toggleLock, title: 'منع المعتمرين من تصفح الشرائح وحدهم أثناء العرض أو السماح لهم' });
  ui.pos = el('div.sh-pos', { 'aria-live': 'polite' });
  ui.stage = el('div.sh-stage');
  ui.prev = el('button.btn.ghost', { type: 'button', onclick: () => move(-1) }, '▶ السابق');
  ui.next = el('button.btn', { type: 'button', onclick: () => move(1) }, 'التالي ◀');
  ui.pick = el('button.btn.ghost.sh-pick', { type: 'button', onclick: doPicker, title: 'قائمة الشرائح', 'aria-label': 'قائمة الشرائح' }, '📑');
  ui.viewers = el('span.stat.viewers', { title: 'عدد الجوالات المتابعة الآن' });
  ui.jump = el('select', { 'aria-label': 'القفز إلى قسم', onchange: e => { const n = Number(e.target.value); if (n) { S.pos.no = n; S.pos.step = 0; S.pos.anchor = 0; S.ranges = null; draw(); publishSoon(); } } });
  ui.go = el('input', { type: 'text', inputmode: 'numeric', placeholder: 'رقم', style: { width: '90px', minHeight: '48px', textAlign: 'center', border: '2px solid var(--gold)', borderRadius: '12px', fontSize: '1.1em' } });
  ui.notes = el('div.notes');
  ui.timer = el('div.timer');
  ui.banner = el('div');
  const ch = findChapter(S.pack, S.pos.ch);
  const exit = () => { T.stop(); store.del('sh.presenting'); S.room ? viewHome() : viewLogin(); };
  if (live) QS.start(); else QS.stop();
  app.replaceChildren(
    el('div.sh-top', {},
      el('img.mark', { src: 'assets/img/logo-mark.jpg', alt: '', style: { width: '40px', height: '40px', borderRadius: '8px', background: '#fff' } }),
      ui.code, live ? ui.viewers : null, ui.stat, el('span.grow'),
      el('button.btn.ghost.wide-only', { type: 'button', onclick: doSearch, title: 'بحث في الشرائح (/)', 'aria-label': 'بحث' }, '🔍 بحث'),
      live ? el('span.wide-only', {}, ui.hide) : null, live ? el('span.wide-only', {}, ui.lock) : null,
      el('button.btn.ghost.wide-only', { type: 'button', onclick: () => phoneMenu(live, exit) }, '⚙ الإعدادات'),
      el('button.btn.ghost.wide-only', { type: 'button', onclick: chooseChapter }, 'الأبواب'),
      live ? el('button.btn.danger.wide-only', { type: 'button', onclick: endSession }, 'إنهاء العرض')
        : el('button.btn.ghost.wide-only', { type: 'button', onclick: exit }, 'خروج'),
      live ? QS.button() : null,
      // الجوال: بقية الأزرار في قائمة واحدة
      el('button.btn.ghost.phone-only', { type: 'button', 'aria-label': 'القائمة', onclick: () => phoneMenu(live, exit) }, '☰')),
    ui.banner,
    el('div.sh-wrap', {},
      el('div', {}, ui.pos, el('div', { style: { height: '6px' } }), ui.stage, el('div.sh-controls', {}, ui.prev, ui.pick, ui.next)),
      ui.side = el('aside.sh-side', {},
        el('section.card', {}, el('h3', {}, 'الوقت'), ui.timer),
        el('section.card.jump', {}, el('h3', {}, ch.title), ui.jump,
          el('div.row', { style: { marginTop: '8px' } }, el('span', {}, 'اذهب إلى شريحة:'), ui.go,
            el('button.btn', { type: 'button', onclick: () => { const n = parseInt(toLatinDigits(ui.go.value), 10); if (n >= 1 && n <= flatSlides(ch).length) { S.pos.no = n; S.pos.step = 0; S.pos.anchor = 0; S.ranges = null; draw(); publishSoon(); } else toast('رقم غير موجود'); } }, 'اذهب'))),
        el('section.card', {}, el('h3', {}, 'ملاحظات للشيخ'), ui.notes))),
  );
  scrollTo(0, 0);
  fillJump();
  draw();
  if (live) viewersStart(); else viewersStop();
}

// عدد الحاضرين في الغرفة (الجوالات التي تابعت خلال آخر دقيقة)
let vTimer = null;
async function viewersLoad() {
  if (!ui.viewers?.isConnected || !S.room?.live || S.manual) return;
  try { const r = await rpc('um_viewers', auth(), { timeout: 8000 }); ui.viewers.textContent = `👥 ${r.count}`; ui.viewers.setAttribute('aria-label', `${r.count} متابع الآن`); }
  catch { /* تجاهل */ }
}
function viewersStart() { viewersStop(); viewersLoad(); vTimer = setInterval(() => { if (!document.hidden) viewersLoad(); }, 20000); }
function viewersStop() { clearInterval(vTimer); vTimer = null; }

function phoneMenu(live, exit) {
  const item = (label, fn, cls = 'ghost') => el('button.btn.block.' + cls, { type: 'button', onclick: e => { const d = e.target.closest('dialog'); d.close(); d.remove(); fn(); } }, label);
  modal('القائمة', el('div', { style: { display: 'grid', gap: '10px' } },
    item('📝 شرح الشيخ والملاحظات', showNotes, 'teal'),
    item('🔍 بحث في الشرائح', doSearch),
    item('📑 قائمة الشرائح', doPicker),
    item('الأبواب', chooseChapter),
    live ? item(S.hidden ? 'إظهار الشاشة للمعتمرين' : 'إخفاء الشاشة مؤقتاً', toggleHidden) : null,
    live ? item(S.lock ? '🔓 اسمح للمعتمرين بالتصفح' : '⛔ امنع المعتمرين من التصفح', toggleLock) : null,
    live ? item(S.broadcast ? '🔒 إيقاف البث مؤقتاً (تصفح خاص)' : '📡 تشغيل البث للمعتمرين', askBroadcast, S.broadcast ? 'ghost' : 'teal') : null,
    live ? item('رقم الغرفة بخط كبير', showCode) : null,
    item('الوقت والقفز إلى قسم', () => ui.side.scrollIntoView({ behavior: 'smooth' })),
    live ? item('إنهاء العرض', endSession, 'danger') : item('خروج', exit, 'danger')), [{ label: 'إغلاق', value: 0, cls: 'ghost' }]);
}

function showNotes() {
  const box = el('div.notes');
  box.append(...ui.notes.cloneNode(true).childNodes);
  modal('شرح الشيخ والملاحظات', box, [{ label: 'إغلاق', value: 0 }]);
}

function showCode() {
  const d = el('div.cover', { role: 'dialog', 'aria-label': 'رقم الغرفة' },
    el('div', {},
      el('img', { src: 'assets/img/logo-full.png', alt: 'حملة الخلف للحج والعمرة' }),
      el('p.msg', {}, `غرفة ${sheikhTitle(S.room.sheikh)}${S.room.bus ? ' — ' + S.room.bus : ''}`),
      el('p.muted', {}, 'أعلن هذا الرقم للمعتمرين'),
      el('div.bigcode', {}, S.room.code),
      el('button.btn.huge', { type: 'button', onclick: () => d.remove() }, 'متابعة العرض')));
  document.body.append(d);
}

function fillJump() {
  const ch = findChapter(S.pack, S.pos.ch);
  const list = flatSlides(ch);
  ui.jump.replaceChildren(el('option', { value: '' }, 'القفز إلى قسم…'),
    ...ch.sections.map(sec => {
      const first = list.find(x => x.section === sec);
      return first ? el('option', { value: first.no }, `${sec.title} (من ${first.no})${sec.minutes ? ' — ' + sec.minutes + ' د' : ''}`) : null;
    }));
}

function draw(animateFrom = null) {
  const ch = findChapter(S.pack, S.pos.ch);
  const list = flatSlides(ch);
  S.pos.no = Math.min(Math.max(1, S.pos.no), list.length);
  const cur = list[S.pos.no - 1];
  const total = stepCount(cur.slide);
  S.pos.step = Math.min(Math.max(0, S.pos.step), total);
  store.set('sh.pos', S.pos);
  if (S.room?.live && !S.manual) store.set('sh.presenting', { at: Date.now(), code: S.room.code });
  sizeStage();
  const opt = () => ({ step: S.pos.step, animateFrom, fallbackTitle: cur.section.title, onRelayout: () => draw() });
  let r = drawStage(ui.stage, cur.slide, ctx(), opt());
  S.ranges = r?.ranges || null;
  // عرض الشريحة كاملة: الموضع يكون نهاية صفحة (أول صفحة عند الدخول للشريحة)
  // الموضع يُحسب من «بداية الصفحة» (anchor) لا من نهايتها: إذا تغيّر التقسيم بعد تحميل الصور لا تُتخطّى الصفحة الأولى
  const stops = navStops(cur.slide, S.pack.settings, S.ranges), snapped = snapStep(stops, S.pos.anchor ?? S.pos.step);
  if (snapped !== S.pos.step) { S.pos.step = snapped; store.set('sh.pos', S.pos); r = drawStage(ui.stage, cur.slide, ctx(), opt()); }
  if (S.hidden) ui.stage.prepend(el('div.slide-hidden-note', {}, 'الشاشة مخفية عند المعتمرين'));
  posLine();
  const si = stops.indexOf(S.pos.step), more = si < stops.length - 1;
  ui.prev.disabled = S.pos.no === 1 && si <= 0;
  ui.next.disabled = S.pos.no === list.length && !more;
  ui.next.textContent = more ? (fullReveal(S.pack.settings, cur.slide) ? 'الصفحة التالية ◀' : 'التالي: اكشف ◀') : 'الشريحة التالية ◀';
  const exAll = explainFor(S.pack, cur.slide) === 'all';
  const notes = [cur.slide.explain?.trim() ? el('div', {}, el('b', {}, exAll ? 'شرح الشيخ (يراه المعتمر أيضاً بزر «شرح الشيخ»):' : 'شرح الشيخ (لك فقط — لا يراه المعتمر):'), paras(cur.slide.explain)) : null,
    cur.slide.notes?.trim() ? el('div', { style: { marginTop: '8px' } }, el('b', {}, 'ملاحظات:'), paras(cur.slide.notes)) : null].filter(Boolean);
  ui.notes.replaceChildren(...(notes.length ? notes : [el('span.muted', {}, 'لا توجد ملاحظات لهذه الشريحة.')]));
  status(); timerView();
}

// الجوال: المنصة تملأ ما بين الشريط العلوي وأزرار التنقل (عمودياً أو بالعرض)
const isPhone = () => innerWidth < 760 || innerHeight < 520;
function sizeStage() {
  const phone = isPhone();
  document.body.classList.toggle('sh-phone', phone);
  if (!phone) { ui.stage.style.height = ''; return; }
  const top = ui.stage.getBoundingClientRect().top + scrollY;
  const ctrl = ui.prev.parentElement.getBoundingClientRect().height;
  ui.stage.style.height = Math.max(180, Math.floor(innerHeight - top - ctrl - 4)) + 'px';
}

// سطر الموضع: ضخم في الوضع اليدوي ليعلنه الشيخ بصوته
function posLine() {
  const list = flatSlides(findChapter(S.pack, S.pos.ch));
  const cur = list[S.pos.no - 1];
  const total = stepCount(cur.slide);
  const manual = S.manual || !S.room?.live || S.pubState === 'fail';
  ui.pos.className = 'sh-pos' + (manual ? ' huge' : '');
  const full = fullReveal(S.pack.settings, cur.slide), pages = S.ranges?.length || 1;
  const sub = full ? (pages > 1 ? `صفحة ${S.ranges.findIndex(x => S.pos.step >= x[0] && S.pos.step <= x[1]) + 1} من ${pages}` : 'الشريحة كاملة')
    : (total ? `خطوة ${S.pos.step} من ${total}` : 'بلا خطوات');
  ui.pos.replaceChildren(`شريحة ${S.pos.no} من ${list.length}`, manual ? el('br') : ' · ', sub,
    manual ? el('div', { style: { fontSize: '.4em' } }, 'أعلن هذا الرقم للمعتمرين') : el('span.small', {}, ' — ' + (cur.slide.title || cur.section.title)));
}

function move(dir) {
  const list = flatSlides(findChapter(S.pack, S.pos.ch));
  const slide = list[S.pos.no - 1].slide;
  const stops = navStops(slide, S.pack.settings, S.ranges);
  const si = Math.max(0, stops.indexOf(snapStep(stops, S.pos.step)));
  let anim = null;
  if (dir > 0) {
    if (si < stops.length - 1) { anim = fullReveal(S.pack.settings, slide) ? null : S.pos.step; S.pos.anchor = stops[si] + 1; S.pos.step = stops[si + 1]; }
    else if (S.pos.no < list.length) { S.pos.no++; S.pos.step = 0; S.pos.anchor = 0; S.ranges = null; }
    else return;
  } else {
    if (si > 0) { S.pos.anchor = si > 1 ? stops[si - 2] + 1 : 0; S.pos.step = stops[si - 1]; }
    else if (S.pos.no > 1) { S.pos.no--; S.pos.step = stepCount(list[S.pos.no - 1].slide); S.pos.anchor = S.pos.step; S.ranges = null; }
    else return;
  }
  draw(anim);
  publishSoon();
}

// إيقاف البث يحتاج تأكيداً (حتى لا يوقفه الشيخ بلمسة خطأ)، وتشغيله مباشر
async function askBroadcast() {
  if (S.broadcast && !(await confirmBox('إيقاف البث؟ لن تتحرك شاشات المعتمرين معك حتى تعيد تشغيله. استعمله فقط إذا أردت التنقل بين الشرائح دون أن يراك المعتمرون.', 'نعم، أوقف البث', 'تراجع'))) return;
  toggleBroadcast();
}
function toggleBroadcast() {
  S.broadcast = !S.broadcast;
  store.set('sh.broadcast', S.broadcast);
  toast(S.broadcast ? 'البث مفعّل: شاشات المعتمرين تتبعك' : 'تصفح خاص: شاشات المعتمرين لن تتحرك');
  status();
  if (S.broadcast) publishSoon(true);
}

function toggleHidden() { S.hidden = !S.hidden; draw(); publishSoon(true); }
function saveLock() { store.set('sh.lock', { v: S.lock, session: S.room?.session }); }
function toggleLock() { S.lock = !S.lock; saveLock(); status(); publishSoon(true); toast(S.lock ? 'مُنع المعتمرون من التصفح: يبقون على شريحتك' : 'سُمح للمعتمرين بالتصفح أثناء العرض'); }

function status() {
  if (!ui.stat) return;
  ui.hide.textContent = S.hidden ? 'إظهار الشاشة' : 'إخفاء الشاشة مؤقتاً';
  if (ui.lock) { ui.lock.textContent = S.lock ? '⛔ التصفح ممنوع' : '👆 التصفح مسموح'; ui.lock.className = 'btn' + (S.lock ? ' danger' : ' ghost'); }
  let cls = 'stat', txt;
  if (S.manual || !S.room?.live) { cls += ' bad'; txt = 'الوضع اليدوي'; }
  else if (!S.broadcast) { cls += ' priv'; txt = 'المعتمرون ثابتون'; }
  else if (S.pubState === 'fail') { cls += ' bad'; txt = 'لم يصل — يعاد الإرسال'; }
  else if (S.pubState === 'sending') txt = 'يُرسل…';
  else txt = 'وصل للمعتمرين ✓';
  ui.stat.className = cls; ui.stat.textContent = txt;
  const live = S.room?.live && !S.manual;
  ui.banner.replaceChildren(
    live && !S.broadcast ? el('div.banner.bc-off', {}, '🔒 البث متوقف: شاشات المعتمرين لا تتحرك معك. ',
      el('button.btn.teal', { type: 'button', onclick: toggleBroadcast }, '📡 تشغيل البث')) : '',
    live && S.pubState === 'fail' ? el('div.banner', {}, 'المتابعة التلقائية غير متاحة الآن (ضعف الشبكة). أعلن رقم الشريحة بصوتك، وسيُعاد الإرسال تلقائياً.') : '');
}

// عرض الوقت: الباب والقسم الحاليان مقارنةً بالوقت المحدد
const mmss = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
function timerView() {
  if (!ui.timer || !T.data || !S.pos) return;
  const ch = findChapter(S.pack, S.pos.ch); const x = flatSlides(ch)[S.pos.no - 1];
  const c = T.data.ch[ch.id] || { s: 0, sec: {} }; const sc = c.sec?.[x.section.id] || { s: 0 };
  const line = (label, s, m) => el('div.trow' + (m && s > m * 60 ? '.over' : ''), {}, el('span', {}, label), el('b', { dir: 'ltr' }, mmss(s) + (m ? ` / ${m}:00` : '')));
  ui.timer.replaceChildren(
    line('الباب: ' + ch.title, c.s, ch.minutes),
    line('القسم: ' + x.section.title, sc.s, x.section.minutes),
    line('مجموع هذا العرض', T.data.total, 0),
    (ch.minutes && c.s > ch.minutes * 60) ? el('p.pending', {}, 'تجاوزت الوقت المحدد للباب') : null);
}

// ---------- البث ----------
function currentState() {
  const list = flatSlides(findChapter(S.pack, S.pos.ch));
  const cur = list[S.pos.no - 1];
  const k = fullReveal(S.pack.settings, cur.slide) ? (S.pos.anchor ?? 0) : S.pos.step;
  return { pv: S.pack.version, ch: S.pos.ch, s: cur.slide.id, n: S.pos.no, k, m: S.hidden ? (S.lock ? 'hidelock' : 'hide') : (S.lock ? 'lock' : 'show') };
}

function publishSoon(now = false) {
  if (S.manual || !S.room?.live || !S.broadcast) return;
  clearTimeout(S.pubTimer);
  S.pubTimer = setTimeout(publish, now ? 0 : 350);
}

async function publish() {
  if (S.manual || !S.room?.live || !S.broadcast) return;
  const st = currentState();
  const sig = JSON.stringify(st);
  if (sig === S.lastSent && S.pubState === 'ok') return;
  S.pubState = 'sending'; status();
  try {
    await rpc('um_publish', { ...auth(), p_state: st });
    S.lastSent = sig; S.pubRetry = 0; S.pubState = 'ok';
    if (sig !== JSON.stringify(currentState())) publishSoon(true);
  } catch (e) {
    if (e.code === 'UM_NOT_LIVE') {
      // انتهى العرض تلقائياً (خمول طويل) أو أنهاه المشرف: يُستأنف بجلسة جديدة
      try { const r = await rpc('um_start', auth()); S.room = r; T.start(r.session); return publish(); } catch { /* يُعاد */ }
    }
    if (e.code === 'UM_BAD_PIN') { T.stop(); store.del('sh.cred'); S.cred = null; viewLogin('تغيّر الرقم السري أو أُلغيت الغرفة. ادخل من جديد.'); return; }
    S.pubState = 'fail';
    S.pubRetry = Math.min(S.pubRetry + 1, 5);
    clearTimeout(S.pubTimer);
    S.pubTimer = setTimeout(publish, 1500 * 2 ** S.pubRetry);
  }
  posLine(); status();
}
addEventListener('online', () => publishSoon(true));

addEventListener('keydown', e => {
  if (!ui.stage?.isConnected || e.target.closest('input, textarea, select') || $('dialog[open]') || $('.cover')) return;
  if (['ArrowLeft', 'PageDown', ' ', 'Enter'].includes(e.key)) { e.preventDefault(); move(1); }
  else if (['ArrowRight', 'PageUp', 'Backspace'].includes(e.key)) { e.preventDefault(); move(-1); }
  else if (e.key === 'b' || e.key === 'B' || e.key === '.') toggleHidden();
});
let rz;
addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { if (ui.stage?.isConnected) draw(); }, 150); });

// ---------- الإقلاع ----------
// الدخول التلقائي إلى الغرفة عند فتح الصفحة (أو عودتها بعد الخروج إلى واتساب مثلاً):
// يعيد المحاولة عند ضعف الشبكة، ولا يُخرج الشيخ إلا إذا تغيّر الرقم السري أو حُذفت الغرفة،
// ويستأنف العرض من الشريحة التي كان عليها.
const sleep = ms => new Promise(r => setTimeout(r, ms));
const recentlyPresenting = () => { const p = store.get('sh.presenting'); return p && p.code === S.cred?.code && Date.now() - p.at < 4 * 3600e3; };
async function loginWithRetry() {
  for (let i = 0; ; i++) {
    try { return await rpc('um_sheikh_login', auth(), { timeout: 8000 }); }
    catch (e) {
      if (!e.network || i >= 2) throw e;
      app.replaceChildren(el('main.center', {}, el('div.spinner'), el('p', {}, 'جارٍ إعادة الاتصال بغرفتك…')));
      await sleep(1500 * (i + 1));
    }
  }
}
async function resumeIntoPresenter() {
  if (!S.room.live) { const r = await rpc('um_start', auth()); S.room = r; store.set('sh.room', r); store.set('sh.posSession', r.session); }
  T.start(S.room.session); presenter(); publishSoon(true);
}

async function boot() {
  applyPrefs();
  registerSW();
  try { S.pack = await loadPack(); applyCachedLive(S.pack); }
  catch (e) { app.replaceChildren(el('main', {}, el('div.banner', {}, 'تعذّر تحميل الدرس: ' + e.message))); return; }
  await Promise.all([fontsReady, refreshLive(S.pack, { timeout: 3000 })]);
  onFontsChanged(() => { if (ui.stage?.isConnected) draw(); });
  if (!relayConfigured() || !S.cred) return viewLogin();
  const canResume = () => S.pos && findChapter(S.pack, S.pos.ch);
  try {
    S.room = await loginWithRetry();
    store.set('sh.room', S.room);
    if (canResume() && (S.room.live || recentlyPresenting())) return await resumeIntoPresenter();
    viewHome();
  } catch (e) {
    if (e.code === 'UM_BAD_PIN') { store.del('sh.cred'); store.del('sh.room'); S.cred = null; viewLogin('تغيّر الرقم السري أو أُلغيت الغرفة. ادخل من جديد.'); return; }
    // ضعف الشبكة أو خطأ مؤقت: يبقى في غرفته ولا يُطلب منه الدخول من جديد
    const cached = store.get('sh.room');
    if (cached && cached.code === S.cred.code) {
      S.room = { ...cached, live: true };
      if (canResume() && recentlyPresenting()) { T.start(cached.session); presenter(); publishSoon(true); toast('الاتصال ضعيف — يُعاد الإرسال للمعتمرين تلقائياً', 4000); return; }
      S.room = cached;
      viewHome('تعذّر الاتصال الآن. ما زلت مسجلاً في غرفتك؛ اضغط «متابعة العرض» عند عودة الاتصال.');
      return;
    }
    viewLogin(e.network ? 'لا يوجد اتصال الآن. حاول بعد قليل، أو اعرض بالوضع اليدوي.' : e.message);
  }
}

// عند العودة إلى الصفحة أثناء العرض: يُعاد إرسال الموضع، ويُقرأ إعداد المشرف لمنع التصفح
async function adminLockCheck() {
  if (!ui.stage?.isConnected || S.manual || !S.room?.live) return;
  await refreshLive(S.pack, { timeout: 5000 });
  const v = Boolean(S.pack.settings?.followLock);
  if (S.lockSeen !== v) {
    S.lockSeen = v;
    if (S.lock !== v) { S.lock = v; saveLock(); status(); publishSoon(true); toast(v ? 'المشرف منع المعتمرين من التصفح' : 'المشرف سمح للمعتمرين بالتصفح', 4000); }
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !ui.stage?.isConnected) return;
  S.lastSent = null; publishSoon(true); adminLockCheck();
});
setInterval(() => { if (!document.hidden) adminLockCheck(); }, 30000);
boot();
