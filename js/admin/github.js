// النشر المباشر إلى GitHub من المحرر: يرفع content/pack.json والوسائط في تعديل (commit) واحد.
// المفتاح يُحفظ في هذا المتصفح فقط، ولا يُرسل إلا إلى api.github.com.
import { el, toast } from '../core/dom.js';
import { modal } from '../core/ui.js';
import { store } from '../core/store.js';

const API = 'https://api.github.com';

function guessRepo() {
  const m = location.hostname.match(/^([a-z0-9-]+)\.github\.io$/i);
  const seg = location.pathname.split('/').filter(Boolean)[0];
  return m ? `${m[1]}/${seg && !seg.includes('.') ? seg : m[1] + '.github.io'}` : '';
}
export function ghConfig() {
  const c = store.get('gh', {}) || {};
  return { repo: c.repo || guessRepo(), token: c.token || '', branch: c.branch || '', prefix: c.prefix ?? null, login: c.login || '' };
}
const saveCfg = c => store.set('gh', c);

class GhError extends Error { constructor(msg, { auth = false, status = 0 } = {}) { super(msg); this.auth = auth; this.status = status; } }

async function gh(cfg, method, path, body) {
  let r;
  try {
    r = await fetch(API + path, {
      method, headers: { Authorization: `Bearer ${cfg.token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined, cache: 'no-store',
    });
  } catch { throw new GhError('لا يوجد اتصال بـ GitHub. تحقق من الإنترنت.'); }
  const j = r.status === 204 ? {} : await r.json().catch(() => ({}));
  if (r.ok) return j;
  if (r.status === 401) throw new GhError('مفتاح GitHub غير صالح أو انتهت صلاحيته. أنشئ مفتاحاً جديداً.', { auth: true, status: 401 });
  if (r.status === 403 || r.status === 404) throw new GhError('المفتاح لا يملك صلاحية الكتابة على هذا المستودع، أو اسم المستودع غير صحيح. تأكد من اختيار المستودع وصلاحية Contents: Read and write.', { auth: true, status: r.status });
  throw new GhError(`رد GitHub: ${r.status} ${j.message || ''}`.trim(), { status: r.status });
}

/** يتحقق من المفتاح والمستودع، ويكتشف الفرع ومجلد الموقع */
export async function ghCheck(cfg) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(cfg.repo)) throw new GhError('اكتب المستودع بالشكل: الحساب/المستودع', { auth: true });
  const repo = await gh(cfg, 'GET', `/repos/${cfg.repo}`);
  if (repo.permissions && !repo.permissions.push) throw new GhError('المفتاح يقرأ المستودع لكنه لا يملك صلاحية الكتابة (Contents: Read and write).', { auth: true });
  const branch = cfg.branch || repo.default_branch || 'main';
  const ref = await gh(cfg, 'GET', `/repos/${cfg.repo}/git/ref/heads/${encodeURIComponent(branch)}`);
  const commit = await gh(cfg, 'GET', `/repos/${cfg.repo}/git/commits/${ref.object.sha}`);
  const tree = await gh(cfg, 'GET', `/repos/${cfg.repo}/git/trees/${commit.tree.sha}?recursive=1`);
  const paths = new Set(tree.tree.filter(x => x.type === 'blob').map(x => x.path));
  // مجلد الموقع: حيث يوجد index.html و sw.js (الجذر أو site/ أو docs/)
  const prefix = ['', 'site/', 'docs/'].find(p => paths.has(p + 'index.html') && paths.has(p + 'sw.js'));
  if (prefix == null) throw new GhError('لم أجد ملفات الموقع (index.html و sw.js) في هذا المستودع.');
  return { branch, prefix, refSha: ref.object.sha, treeSha: commit.tree.sha, tree: tree.tree };
}

async function gitSha(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const head = new TextEncoder().encode(`blob ${bytes.length}\0`);
  const all = new Uint8Array(head.length + bytes.length); all.set(head); all.set(bytes, head.length);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-1', all))].map(b => b.toString(16).padStart(2, '0')).join('');
}
const b64 = blob => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1] || ''); fr.onerror = rej; fr.readAsDataURL(blob); });

/** يرفع الملفات (مسار → Blob) في تعديل واحد. يعيد { uploaded, commitUrl } */
export async function ghPublish(cfg, files, message, onProgress = () => {}) {
  for (let attempt = 0; attempt < 2; attempt++) {
    onProgress('الاتصال بـ GitHub…');
    const info = await ghCheck(cfg);
    saveCfg({ ...store.get('gh', {}), repo: cfg.repo, token: cfg.token, branch: info.branch, prefix: info.prefix });
    const existing = new Map(info.tree.filter(x => x.type === 'blob').map(x => [x.path, x.sha]));
    const items = [];
    let i = 0;
    for (const [p, blob] of files) {
      i++;
      const path = info.prefix + p;
      const sha = await gitSha(blob);
      if (existing.get(path) === sha) continue;
      onProgress(`رفع ${i} من ${files.size}: ${p}`);
      const b = await gh(cfg, 'POST', `/repos/${cfg.repo}/git/blobs`, { content: await b64(blob), encoding: 'base64' });
      items.push({ path, mode: '100644', type: 'blob', sha: b.sha });
    }
    if (!items.length) return { uploaded: 0, commitUrl: `https://github.com/${cfg.repo}/commits/${info.branch}` };
    onProgress('حفظ التعديل…');
    const tree = await gh(cfg, 'POST', `/repos/${cfg.repo}/git/trees`, { base_tree: info.treeSha, tree: items });
    const commit = await gh(cfg, 'POST', `/repos/${cfg.repo}/git/commits`, { message, tree: tree.sha, parents: [info.refSha] });
    try {
      await gh(cfg, 'PATCH', `/repos/${cfg.repo}/git/refs/heads/${encodeURIComponent(info.branch)}`, { sha: commit.sha, force: false });
    } catch (e) {
      if (attempt === 0 && (e.status === 409 || e.status === 422)) continue; // تغيّر المستودع أثناء الرفع: يُعاد مرة
      throw e;
    }
    return { uploaded: items.filter(x => !x.path.endsWith('content/pack.json')).length, commitUrl: `https://github.com/${cfg.repo}/commit/${commit.sha}` };
  }
  throw new GhError('تغيّر المستودع أثناء الرفع. أعد المحاولة.');
}

/** نافذة الربط بـ GitHub (مرة واحدة) */
export async function ghSetup(onDone = () => {}, msg = '') {
  const c = ghConfig();
  const repo = el('input', { type: 'text', dir: 'ltr', value: c.repo, placeholder: 'khalaf-for-hajj/umrah-guide', 'aria-label': 'المستودع' });
  const token = el('input', { type: 'password', dir: 'ltr', value: c.token, placeholder: 'github_pat_...', autocomplete: 'off', 'aria-label': 'مفتاح GitHub' });
  const out = el('p.pending', {}, msg);
  const steps = el('ol.small', { style: { paddingInlineStart: '1.2em', lineHeight: 1.8 } },
    el('li', {}, 'ادخل حسابك في GitHub ثم افتح ', el('a', { href: 'https://github.com/settings/personal-access-tokens/new', target: '_blank', rel: 'noopener' }, 'إنشاء مفتاح جديد (Fine-grained token)'), '.'),
    el('li', {}, 'Token name: «نشر الدليل». Expiration: سنة (أو ما تريد).'),
    el('li', {}, 'Repository access: Only select repositories ← اختر مستودع الدليل.'),
    el('li', {}, 'Permissions ← Repository permissions ← Contents: Read and write.'),
    el('li', {}, 'اضغط Generate token وانسخ المفتاح والصقه هنا.'));
  await modal('ربط المحرر بـ GitHub', el('div', { style: { display: 'grid', gap: '8px' } },
    el('p.small', {}, 'مرة واحدة فقط: بعدها يرفع زر «انشر إلى الموقع الآن» الدرس مباشرة. المفتاح يُحفظ في هذا المتصفح فقط.'),
    steps, el('label', {}, 'المستودع (الحساب/المستودع)'), repo, el('label', {}, 'المفتاح'), token, out), [
    { label: 'تحقق واحفظ', onClick: async close => {
      const cfg = { repo: repo.value.trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$|\/$/g, ''), token: token.value.trim(), branch: '' };
      if (!cfg.token) { out.textContent = 'الصق المفتاح'; return; }
      out.textContent = 'جارٍ التحقق…';
      try {
        const info = await ghCheck(cfg);
        saveCfg({ repo: cfg.repo, token: cfg.token, branch: info.branch, prefix: info.prefix });
        toast('✓ رُبط المحرر بـ GitHub'); close(1); onDone();
      } catch (e) { out.textContent = e.message; }
    } },
    { label: 'إلغاء', value: 0, cls: 'ghost' },
  ]);
}

export function ghStatusLine(refresh) {
  const c = ghConfig();
  return el('p.small', {}, c.token ? `مربوط بـ GitHub: ${c.repo}${c.branch ? ` (${c.branch})` : ''}. ` : 'لم يُربط المحرر بـ GitHub بعد (مرة واحدة). ',
    el('button.tool', { type: 'button', onclick: () => ghSetup(refresh) }, c.token ? 'تغيير الربط' : 'ربط بـ GitHub'),
    c.token ? el('button.tool', { type: 'button', onclick: () => { store.del('gh'); toast('أُلغي الربط وحُذف المفتاح من هذا المتصفح'); refresh(); } }, 'إلغاء الربط') : null);
}
