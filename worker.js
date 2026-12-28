/**
 * أداة البحث بالاسم — Cloudflare Worker (single file, zero dependencies)
 * ------------------------------------------------------------------
 * ما تعرضه: معلومات منشورة علنًا فقط، كما تفهرسها محركات البحث والمصادر العامة.
 * ما لا تفعله أبدًا: لا تعرّف هوية أحد من صورة، ولا تعمل مطابقة وجوه، ولا تبني ملفًا
 * شخصيًا (dossier) يتجاوز عرض ما هو منشور.
 *
 * الراوتات:
 *   GET  /                      → الصفحة (عربي RTL)
 *   GET  /api/stream?q=&city=   → نتايج متدفقة (SSE) — بتظهر مجموعة مجموعة
 *   GET  /api/search?q=&city=   → نفس النتايج JSON (احتياطي / للاختبار)
 *   GET  /api/health            → حالة المصادر (بدون أي مفاتيح)
 */

const VERSION = '1.3.0';
const TZ = 'Africa/Cairo';

/* ============================ 1) نصوص عربية ============================ */

const AR_TASHKEEL = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640\u06DF]/g;

function norm(s) {
  if (!s) return '';
  let x = String(s).normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  x = x.replace(AR_TASHKEEL, '');
  x = x
    .replace(/[\u0623\u0625\u0622\u0671]/g, '\u0627') // أ إ آ ٱ → ا
    .replace(/\u0649/g, '\u064A')                     // ى → ي
    .replace(/\u0629/g, '\u0647')                     // ة → ه
    .replace(/\u0624/g, '\u0648')                     // ؤ → و
    .replace(/\u0626/g, '\u064A')                     // ئ → ي
    .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, '')
    .toLowerCase();
  x = x.replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  return x;
}

/** نُقطّع الاسم لمقاطع للمقارنة (بدون "ال" التعريف في البداية). */
function tokens(s) {
  return norm(s).split(' ').filter((t) => t.length > 0);
}
function coreToken(t) {
  if (t.length > 3 && t.startsWith('ال')) return t.slice(2);
  return t;
}
function tokenSet(s) {
  const out = new Set();
  for (const t of tokens(s)) { out.add(t); out.add(coreToken(t)); }
  return out;
}

/** كلمات الحشو اللي بتتشال من الكلمات المفتاحية قبل البحث. */
const KW_STOP = new Set(['في','من','على','الي','الى','عن','مع','او','و','ثم','ان','انه','هو','هي','هما','هذا','هذه','ذلك','التي','الذي','الذين','كل','اي','ايه','علي','عند','عندي','عند','بين','حتي','قد','كان','كانت','يكون','بس','برضو','كمان','ال','يا','الى','إلى','أن','إن','فى','إلى','علي','هذة','دي','ده','ب','ل','ف','بعد','قبل','جدا','اكتر','أكتر','زي','زى','مثل','نوع','حاجه','حاجة']);

/** تقسيم الكلمات المفتاحية لكلمات مفيدة (بدون حشو)، بحد أقصى limit. */
function kwTokens(raw, limit) {
  const cap = limit || 4;
  const out = [];
  const seen = new Set();
  for (const t0 of tokens(raw)) {
    const t = coreToken(t0);
    if (!t || t.length < 3) continue;
    if (KW_STOP.has(t) || KW_STOP.has(t0)) continue;
    if (/^\d+$/.test(t)) continue;
    if (seen.has(t)) continue;
    seen.add(t);
    out.push(t);
    if (out.length >= cap) break;
  }
  return out;
}
/** هل كل مقاطع الاسم موجودة في النص؟ (مع تجاهل المسافات لمقارنة عبدالله/عبد الله) */
function containsAll(haystack, needles) {
  if (!needles.length) return true;
  const h = ' ' + haystack + ' ';
  const hSquashed = haystack.replace(/ /g, '');
  return needles.every((n) => h.includes(n) || hSquashed.includes(n.replace(/ /g, '')));
}

/* ============================ 2) تحويل الاسم للاتيني ============================ */

// أسماء مصرية شائعة → أشهر كتابة لاتينية (أدق من القواعد وحدها)
const LATIN_NAMES = {
  'هبه': ['heba', 'hiba'], 'سراج': ['serag', 'siraj', 'seraj'], 'هيكل': ['heikal', 'haikal', 'hekel'],
  'ايناس': ['inas', 'enas', 'inass'], 'محمد': ['mohamed', 'muhammad', 'mohammed'], 'احمد': ['ahmed', 'ahmad'],
  'محمود': ['mahmoud', 'mahmood'], 'مصطفي': ['mostafa', 'mustafa'], 'مصطفى': ['mostafa', 'mustafa'],
  'علي': ['ali'], 'حسن': ['hassan', 'hasan'], 'حسين': ['hussein', 'husain'], 'خالد': ['khaled', 'khalid'],
  'ابراهيم': ['ibrahim', 'ebrahim'], 'يوسف': ['youssef', 'yousef', 'yusuf'], 'عمر': ['omar', 'amr'],
  'عمرو': ['amr', 'omar'], 'طارق': ['tarek', 'tarik'], 'شريف': ['sherif', 'sharif'], 'اشرف': ['ashraf'],
  'مجدي': ['magdy', 'magdi'], 'هاني': ['hany', 'hani'], 'وليد': ['walid', 'waleed'], 'سامي': ['samy', 'sami'],
  'ياسر': ['yasser', 'yaser'], 'سيد': ['sayed', 'syed'], 'عبد': ['abd', 'abdel'], 'الله': ['allah', 'ullah'],
  'الرحمن': ['rahman', 'elrahman'], 'فتحي': ['fathy', 'fathi'], 'سعيد': ['saeed', 'said'], 'رمضان': ['ramadan'],
  'منصور': ['mansour', 'mansur'], 'سليمان': ['soliman', 'suleiman', 'sulaiman'], 'خليل': ['khalil'],
  'عادل': ['adel', 'adil'], 'نبيل': ['nabil'], 'هشام': ['hisham', 'hesham'], 'جمال': ['gamal', 'jamal'],
  'كمال': ['kamal'], 'انور': ['anwar'], 'فؤاد': ['fouad', 'fuad'], 'ثروت': ['tharwat'], 'رؤوف': ['raouf', 'raoof'],
  'فاطمه': ['fatma', 'fatima'], 'ساره': ['sara', 'sarah'], 'مريم': ['mariam', 'maryam'], 'نور': ['nour', 'noor'],
  'ياسمين': ['yasmin', 'yasmine'], 'رانيا': ['rania', 'ranya'], 'داليا': ['dalia'], 'هدى': ['hoda', 'huda'],
  'هدي': ['hoda', 'huda'], 'سلمى': ['salma'], 'سلمي': ['salma'], 'منى': ['mona', 'muna'], 'مني': ['mona'],
  'ايمان': ['eman', 'iman'], 'شيماء': ['shaimaa', 'shaima'], 'دعاء': ['doaa', 'duaa'], 'رحمه': ['rahma'],
  'ايه': ['aya'], 'ملك': ['malak'], 'جنى': ['gana', 'jana'], 'زياد': ['ziad', 'ziyad'], 'ادم': ['adam'],
  'مروان': ['marwan'], 'كريم': ['karim', 'kareem'], 'تامر': ['tamer'], 'ايمن': ['ayman'], 'اسلام': ['islam'],
  'مصطفي': ['mostafa'], 'شعبان': ['shaban'], 'صالح': ['saleh', 'salih'], 'سالم': ['salem'], 'عثمان': ['othman', 'osman'],
  'منوفيه': ['menoufia', 'menofia', 'monufia'], 'المنوفيه': ['menoufia', 'menofia'], 'شبين': ['shebin', 'shibin'],
  'الكوم': ['elkom', 'kom'], 'القاهره': ['cairo'], 'الجيزه': ['giza'], 'الاسكندريه': ['alexandria'],
  'طنطا': ['tanta'], 'المنصوره': ['mansoura'], 'الزقازيق': ['zagazig'], 'بنها': ['banha'], 'اسيوط': ['assiut'],
  'اسوان': ['aswan'], 'بورسعيد': ['portsaid'], 'السويس': ['suez'], 'الاسماعيليه': ['ismailia'], 'دمياط': ['damietta'],
  'الفيوم': ['fayoum'], 'بني': ['beni'], 'سويف': ['suef'], 'قنا': ['qena'], 'سوهاج': ['sohag'], 'الاقصر': ['luxor'],
  'مصر': ['egypt', 'masr'], 'الجيزة': ['giza'], 'الشرقيه': ['sharqia'], 'البحيره': ['beheira'], 'كفر': ['kafr'],
  'الشيخ': ['elsheikh'], 'الدقهليه': ['dakahlia'], 'الغربيه': ['gharbia'], 'المنوفية': ['menoufia']
};

const AR2LAT = {
  'ا': 'a', 'ب': 'b', 'ت': 't', 'ث': 'th', 'ج': 'g', 'ح': 'h', 'خ': 'kh', 'د': 'd', 'ذ': 'z',
  'ر': 'r', 'ز': 'z', 'س': 's', 'ش': 'sh', 'ص': 's', 'ض': 'd', 'ط': 't', 'ظ': 'z', 'ع': '', 'غ': 'gh',
  'ف': 'f', 'ق': 'k', 'ك': 'k', 'ل': 'l', 'م': 'm', 'ن': 'n', 'ه': 'h', 'و': 'o', 'ي': 'i', 'ء': ''
};
const VOWELS = 'aeiou';

function ruleLatin(word) {
  let out = '';
  for (const ch of word) {
    if (AR2LAT[ch] !== undefined) out += AR2LAT[ch];
    else if (/[a-z0-9]/.test(ch)) out += ch;
  }
  // إدخال حروف متحركة بين الحروف الساكنة (نمط مصري: e، ونمط فصيح: a)
  const eStyle = [], aStyle = [];
  let prevCons = false;
  for (const ch of out) {
    const isV = VOWELS.includes(ch);
    if (prevCons && !isV && eStyle.length > 0) { eStyle.push('e'); aStyle.push('a'); }
    eStyle.push(ch); aStyle.push(ch);
    prevCons = !isV;
  }
  const tidy = (s) => s.replace(/(.)\1+/g, '$1').replace(/^[aeiou]+/, '').slice(0, 24);
  return [tidy(eStyle.join('')), tidy(aStyle.join(''))].filter((s) => s.length >= 2);
}

/** يولّد 1–2 كتابة لاتينية محتملة لكل كلمة عربية (أو [] لو مش عربي). */
function latinVariantsFor(word) {
  const w = norm(word);
  if (!w) return [];
  if (/^[a-z0-9]+$/.test(w)) return [w];      // أصلاً لاتيني
  if (LATIN_NAMES[w]) return LATIN_NAMES[w].slice(0, 2);
  const alt = w.startsWith('ال') && LATIN_NAMES[w.slice(2)] ? LATIN_NAMES[w.slice(2)] : null;
  if (alt) return alt.slice(0, 2);
  return ruleLatin(w).slice(0, 2);
}

/** الاسم كامل بالاتيني: نجرّب تركيب أفضل بديل لكل كلمة، ونرجّع شكلين. */
function latinNameVariants(fullName) {
  const parts = tokens(fullName);
  if (!parts.length) return [];
  if (/^[a-z0-9 ]+$/.test(norm(fullName))) return [norm(fullName)];
  const perWord = parts.map(latinVariantsFor);
  if (perWord.some((v) => !v.length)) return [];
  const a = perWord.map((v) => v[0]).join(' ');
  const b = perWord.map((v) => v[1] || v[0]).join(' ');
  return [...new Set([a, b])].filter((s) => s.replace(/ /g, '').length >= 4);
}

/* ============================ 3) أدوات HTTP ============================ */

function withTimeout(ms) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  return { signal: ctl.signal, clear: () => clearTimeout(t) };
}

const UA_MOBILE = 'Mozilla/5.0 (Linux; Android 10; SM-A105F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Mobile Safari/537.36';

async function fetchText(url, opts = {}, ms = 2600) {
  const t = withTimeout(ms);
  try {
    const res = await fetch(url, {
      ...opts,
      signal: t.signal,
      headers: { 'user-agent': UA_MOBILE, 'accept-language': 'ar,en;q=0.8', ...(opts.headers || {}) }
    });
    const body = await res.text();
    return { ok: res.ok, status: res.status, body, headers: res.headers };
  } finally { t.clear(); }
}
async function fetchJson(url, opts = {}, ms = 2600) {
  const r = await fetchText(url, { ...opts, headers: { accept: 'application/json', ...(opts.headers || {}) } }, ms);
  let data = null;
  try { data = JSON.parse(r.body); } catch { /* مش JSON */ }
  return { ...r, data };
}

function arError(e) {
  const raw = String((e && e.message) || e || '');
  if (/abort|timeout|timed out|aborted/i.test(raw)) return 'مردّش في الوقت';
  if (/fetch failed|network|ENOTFOUND|ECONNRESET|EAI_AGAIN/i.test(raw)) return 'مش قادر أوصل للمصدر';
  if (/[\u0600-\u06FF]/.test(raw)) return raw.slice(0, 90);
  if (/HTTP \d{3}/.test(raw)) return raw.slice(0, 60);
  return 'خطأ غير متوقع';
}

function decodeEntities(s) {
  return String(s || '')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\s+/g, ' ').trim();
}
function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; }
}
function oneLine(s, max = 180) {
  const t = decodeEntities(s);
  return t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t;
}

/* ============================ 4) المصادر ============================ */

const SOURCES = [
  { id: 'web', label: 'بحث الويب' },
  { id: 'phone', label: 'رقم التليفون' },
  { id: 'social', label: 'سوشيال (13 منصة)' },
  { id: 'news', label: 'أخبار' },
  { id: 'wiki', label: 'موسوعات' },
  { id: 'biz', label: 'أعمال وأدلة' }
];

const DIRECTORIES = [
  { site: 'bizmideast.com', tier: 1 }, { site: 'ekshef.com', tier: 1 },
  { site: 'altibbi.com', tier: 1 }, { site: 'yellowpages.com.eg', tier: 1 },
  { site: 'dalil140.com', tier: 2 }, { site: 'doctormap-eg.com', tier: 2 },
  { site: 'vezeeta.com', tier: 2 }, { site: 'dawaagate.com', tier: 2 }
];

/* --- 4.1 محرك بحث (السلسلة: مفتاح موجود → استخدمه، وإلا DuckDuckGo) --- */

/* ===== حماية: الأصول المسموح لها + حدود الحصة ===== */
const ALLOWED_ORIGINS = ['https://wolfnix67.github.io', 'https://name-search.bazon-113.workers.dev'];

/** هل الطلب جاي من صفحة الأداة؟ (المتصفح مش بيقدر يزوّر Origin) */
function originAllowed(request) {
  const origin = request.headers.get('origin');
  if (origin) return ALLOWED_ORIGINS.indexOf(origin) !== -1;
  const ref = request.headers.get('referer') || '';
  if (ref) return ALLOWED_ORIGINS.some((o) => ref === o || ref.indexOf(o + '/') === 0);
  return false;
}

/* حدود شهرية للمزودين المدفوعين (٨٠٪ من الحصة المجانية) */
const PROVIDER_CAP = { tavily: 800, serpapi: 200, serper: 800, brave: 0 };
const QUOTA = new Map();
function monthStamp() { const d = new Date(); return d.getUTCFullYear() + '-' + (d.getUTCMonth() + 1); }
function quotaState(id) {
  const cap = Number(PROVIDER_CAP[id] || 0);
  const rec = QUOTA.get(id);
  const m = monthStamp();
  if (!rec || rec.m !== m) return { used: 0, cap, ok: cap > 0, month: m };
  return { used: rec.n, cap, ok: cap > 0 && rec.n < cap, month: m };
}
function quotaBump(id) {
  const m = monthStamp();
  const rec = QUOTA.get(id);
  if (!rec || rec.m !== m) QUOTA.set(id, { m, n: 1 });
  else rec.n++;
}

function providerOf(env) {
  const order = [];
  if (env.TAVILY_KEY) order.push('tavily');
  if (env.SERPAPI_KEY) order.push('serpapi');
  if (env.SERPER_KEY) order.push('serper');
  if (env.BRAVE_KEY) order.push('brave');
  for (const id of order) { if (quotaState(id).ok) return id; }
  if (env.NO_SEARX !== '1') return 'searxng';
  return order.length ? 'quota' : 'ddg';
}

// نسخ SearXNG عامة (ميتاسيرش JSON، بدون مفتاح). لو الأولى وقعت، بنجرّب اللي بعدها.
const SEARX_INSTANCES = ['https://searxng.world', 'https://search.inetol.net', 'https://searx.be'];

async function searchSearxng(env, q) {
  const list = env.SEARXNG_URL ? [env.SEARXNG_URL] : SEARX_INSTANCES;
  let lastErr = null;
  for (const base of list) {
    try {
      const u = base.replace(/\/$/, '') + '/search?q=' + encodeURIComponent(q) + '&format=json&language=ar&safesearch=0';
      const r = await fetchJson(u, {}, 3600);
      if (!r.ok) { lastErr = new Error(quotaMessage(r.status, r.body)); continue; }
      if (!r.data || !Array.isArray(r.data.results)) { lastErr = new Error('رد غير مفهوم من المصدر'); continue; }
      const items = r.data.results.map((x) => ({ title: x.title, url: x.url, snippet: x.content || x.snippet || '' }));
      return { items, meta: { instance: base } };
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('المصدر مش متاح');
}

function quotaMessage(status, body) {
  const b = String(body || '').toLowerCase();
  if (status === 401 || status === 403) return 'المفتاح مرفوض أو مش مفعّل';
  if (status === 429 || b.includes('quota') || b.includes('exceed') || b.includes('limit')) return 'الحد المجاني خلص';
  if (status === 402) return 'الرصيد خلص';
  return 'المصدر رفض الطلب (HTTP ' + status + ')';
}

async function searchTavily(env, q) {
  if (!quotaState('tavily').ok) throw new Error('الحد الشهري خلص');
  quotaBump('tavily');
  const r = await fetchJson('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + env.TAVILY_KEY },
    body: JSON.stringify({ query: q, max_results: 12, search_depth: 'basic', include_answer: false, topic: 'general' })
  }, 3200);
  if (!r.ok || !r.data) throw new Error(quotaMessage(r.status, r.body));
  const items = (r.data.results || []).map((x) => ({ title: x.title, url: x.url, snippet: x.content }));
  return { items, meta: {} };
}

async function searchSerpApi(env, q) {
  if (!quotaState('serpapi').ok) throw new Error('الحد الشهري خلص');
  quotaBump('serpapi');
  const u = 'https://serpapi.com/search.json?engine=google&hl=ar&gl=eg&num=20&q=' + encodeURIComponent(q) + '&api_key=' + encodeURIComponent(env.SERPAPI_KEY);
  const r = await fetchJson(u, {}, 3400);
  if (r.data && r.data.error) throw new Error(/run out|plan|credit|limit/i.test(r.data.error) ? 'الحد المجاني خلص' : 'المصدر رفض الطلب');
  if (!r.ok || !r.data) throw new Error(quotaMessage(r.status, r.body));
  const items = [
    ...(r.data.organic_results || []).map((x) => ({ title: x.title, url: x.link, snippet: x.snippet })),
    ...(r.data.news_results || []).map((x) => ({ title: x.title, url: x.link, snippet: x.snippet || x.date }))
  ];
  return { items, meta: {} };
}

async function searchSerper(env, q) {
  if (!quotaState('serper').ok) throw new Error('الحد الشهري خلص');
  quotaBump('serper');
  const r = await fetchJson('https://google.serper.dev/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-API-KEY': env.SERPER_KEY },
    body: JSON.stringify({ q, gl: 'eg', hl: 'ar', num: 20 })
  }, 3200);
  if (!r.ok || !r.data) throw new Error(quotaMessage(r.status, r.body));
  const items = (r.data.organic || []).map((x) => ({ title: x.title, url: x.link, snippet: x.snippet }));
  return { items, meta: {} };
}

async function searchBrave(env, q) {
  if (!quotaState('brave').ok) throw new Error('الحد الشهري خلص');
  quotaBump('brave');
  const u = 'https://api.search.brave.com/res/v1/web/search?q=' + encodeURIComponent(q) + '&count=20&country=EG&search_lang=ar&safesearch=moderate';
  const r = await fetchJson(u, { headers: { 'X-Subscription-Token': env.BRAVE_KEY, accept: 'application/json' } }, 3200);
  if (!r.ok || !r.data) throw new Error(quotaMessage(r.status, r.body));
  const items = ((r.data.web && r.data.web.results) || []).map((x) => ({ title: x.title, url: x.url, snippet: x.description }));
  return { items, meta: {} };
}

/** احتياطي بدون أي مفتاح: صفحة DuckDuckGo Lite. (كشط — مش API رسمي) */
async function searchDDG(q) {
  const body = 'q=' + encodeURIComponent(q) + '&kl=eg-ar';
  const r = await fetchText('https://lite.duckduckgo.com/lite/', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', referer: 'https://lite.duckduckgo.com/' },
    body
  }, 3400);
  if (r.status === 202 || r.status === 403 || r.status === 429) throw new Error('المصدر رفض الطلب (احتمال حجب — ' + r.status + ')');
  if (!r.ok) throw new Error('المصدر رفض الطلب (HTTP ' + r.status + ')');
  const html = r.body;
  const rows = [...html.matchAll(/<a[^>]+href="([^"]+)"[^>]*class='result-link'[^>]*>([\s\S]*?)<\/a>/g)];
  if (!rows.length && /challenge|captcha|anomaly/i.test(html)) throw new Error('المصدر طلب تحقق بشري');
  const snippets = [...html.matchAll(/<td class='result-snippet'>([\s\S]*?)<\/td>/g)].map((m) => decodeEntities(m[1]));
  const items = rows.map((m, i) => ({
    title: decodeEntities(m[2]),
    url: unwrapDDG(m[1]),
    snippet: snippets[i] || ''
  })).filter((x) => x.url && x.title);
  return { items, meta: { scraped: true } };
}

function unwrapDDG(href) {
  let h = decodeEntities(href);
  if (h.startsWith('//')) h = 'https:' + h;
  try {
    const u = new URL(h);
    const uddg = u.searchParams.get('uddg');
    if (uddg) return decodeURIComponent(uddg);
    return u.toString();
  } catch { return ''; }
}

async function webSearch(env, q) {
  const p = providerOf(env);
  const fn = { tavily: searchTavily, serpapi: searchSerpApi, serper: searchSerper, brave: searchBrave, searxng: searchSearxng, ddg: searchDDG }[p];
  const out = p === 'ddg' ? await searchDDG(q) : await fn(env, q);
  return { ...out, provider: p };
}

/* --- 4.2 أخبار: Google News RSS (بدون مفتاح) --- */
async function newsSearch(q) {
  const u = 'https://news.google.com/rss/search?q=' + encodeURIComponent(q) + '&hl=ar&gl=EG&ceid=EG:ar';
  const r = await fetchText(u, {}, 2500);
  if (!r.ok) throw new Error('المصدر رفض الطلب (HTTP ' + r.status + ')');
  const items = [...r.body.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 12).map((m) => {
    const t = (m[1].match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '';
    const l = (m[1].match(/<link>([\s\S]*?)<\/link>/) || [])[1] || '';
    const d = (m[1].match(/<pubDate>([\s\S]*?)<\/pubDate>/) || [])[1] || '';
    return { title: decodeEntities(t.replace(/<!\[CDATA\[|\]\]>/g, '')), url: decodeEntities(l), snippet: d ? new Date(d).toISOString().slice(0, 10) : '' };
  }).filter((x) => x.url && x.title);
  return { items, meta: {} };
}

/* --- 4.3 موسوعات: ويكيبيديا (عربي + إنجليزي) --- */
async function wikiSearch(queries) {
  const langs = [['ar', queries.wikiAr], ['en', queries.wikiEn]].filter(([, q]) => q);
  const results = await Promise.all(langs.map(async ([lang, q]) => {
    const u = `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=` +
      encodeURIComponent(q) + '&srlimit=5&format=json&utf8=1&origin=*';
    try {
      const r = await fetchJson(u, {}, 3200);
      if (!r.data || !r.data.query) return [];
      return (r.data.query.search || []).map((x) => ({
        title: x.title,
        url: `https://${lang}.wikipedia.org/wiki/` + encodeURIComponent(x.title.replace(/ /g, '_')),
        snippet: decodeEntities(x.snippet || '')
      }));
    } catch { return []; }
  }));
  return { items: results.flat(), meta: {} };
}

/* ============================ 5) التصنيف والتنقية ============================ */

const G = { social: 'سوشيال ومهني', news: 'أخبار', business: 'أعمال وأدلة', forums: 'منتديات', pages: 'صفحات' };
const GROUP_ORDER = ['pages', 'social', 'news', 'business', 'forums'];

// المنصات اللي بنغطيها. الترتيب = أولوية الاستعلام لما الميزانية محدودة.
// tier 1 = بتترجع نتايج فعلية دايمًا تقريبًا؛ tier 2 = بتتسأل بس لو النتايج قليلة
const PLATFORMS = [
  { id: 'facebook', label: 'فيسبوك', host: ['facebook.com', 'fb.com', 'fb.me'], site: 'facebook.com', tier: 1 },
  { id: 'tiktok', label: 'تيك توك', host: ['tiktok.com'], site: 'tiktok.com', tier: 1 },
  { id: 'instagram', label: 'إنستجرام', host: ['instagram.com'], site: 'instagram.com', tier: 1 },
  { id: 'youtube', label: 'يوتيوب', host: ['youtube.com', 'youtu.be'], site: 'youtube.com', tier: 1 },
  { id: 'telegram', label: 'تيليجرام', host: ['t.me', 'telegram.me', 'telegram.dog'], site: 't.me', tier: 1 },
  { id: 'pinterest', label: 'بينتريست', host: ['pinterest.com', 'pin.it'], site: 'pinterest.com', tier: 1 },
  { id: 'linkedin', label: 'لينكدإن', host: ['linkedin.com'], site: 'linkedin.com', tier: 1 },
  { id: 'soundcloud', label: 'ساوند كلاود', host: ['soundcloud.com'], site: 'soundcloud.com', tier: 1 },
  { id: 'x', label: 'إكس', host: ['x.com', 'twitter.com'], site: 'x.com', tier: 2 },
  { id: 'threads', label: 'ثريدز', host: ['threads.net'], site: 'threads.net', tier: 2 },
  { id: 'reddit', label: 'ريديت', host: ['reddit.com'], site: 'reddit.com', tier: 2 },
  { id: 'github', label: 'جيت هاب', host: ['github.com'], site: 'github.com', tier: 2 },
  { id: 'behance', label: 'بيهانس', host: ['behance.net'], site: 'behance.net', tier: 2 }
];

const SOCIAL_HOSTS = [...PLATFORMS.flatMap((p) => p.host),
  'snapchat.com', 'bayt.com', 'wuzzuf.net', 'about.me', 'linktr.ee', 'xing.com'];

function platformOf(url) {
  const host = hostOf(url);
  for (const p of PLATFORMS) if (hostMatch(host, p.host)) return { id: p.id, label: p.label };
  return null;
}
const NEWS_HOSTS = ['youm7.com', 'elwatannews.com', 'mobtada.com', 'elbalad.news', 'akhbarelyom.com', 'ahram.org.eg',
  'gate.ahram.org.eg', 'almasryalyoum.com', 'masrawy.com', 'egyptindependent.com', 'aljazeera.net', 'bbc.com', 'bbc.co.uk',
  'reuters.com', 'cnn.com', 'skynewsarabia.com', 'alarabiya.net', 'shorouknews.com', 'dostor.org', 'vetogate.com',
  'sadaelbalad.news', 'elfagr.org', 'news.google.com', 'albawabhnews.com', 'elnabaa.net', 'alwafd.news', 'tahrirnews.com',
  'nmisr.com', 'soutalomma.com', 'arabnews.com', 'middleeasteye.net', 'theguardian.com', 'nytimes.com'];
const BIZ_HOSTS = ['bizmideast.com', 'dalil140.com', 'ekshef.com', 'altibbi.com', 'doctormap-eg.com', 'dawaagate.com',
  'yellowpages.com.eg', 'yellowpages.com', 'tripadvisor.com', 'yelp.com', 'booking.com', 'opencorporates.com',
  'crunchbase.com', 'olx.com.eg', 'dubizzle.com', 'opensooq.com', 'contactcars.com', 'forasna.com', 'vezeeta.com',
  'healthgrades.com', 'zocdoc.com', 'indeed.com', 'glassdoor.com', 'mubawab.com', 'aqarmap.com', 'propertyfinder',
  'manhom.com', 'famousbirthdays.com', 'wikidata.org'];
const FORUM_HOSTS = ['reddit.com', 'quora.com', 'stackexchange.com', 'stackoverflow.com', 'nairaland.com', 'mawhopon.net',
  'vb.eqla3.com', 'arabform.com', 'yoo7.com', 'mam9.com', 'eqla3.com', 'ahlamontada.net', 'montada.com', 'vb.3dlat.com'];

const hostMatch = (host, list) => list.some((d) => host === d || host.endsWith('.' + d));

function classify(url, title) {
  const host = hostOf(url);
  let path = '';
  try { path = new URL(url).pathname.toLowerCase(); } catch { path = ''; }
  if (hostMatch(host, FORUM_HOSTS) || host.includes('forum') || /\/forum|\/thread|\/topic|\/t\d+-/.test(path) || /منتدى|منتديات/.test(title || '')) return 'forums';
  if (hostMatch(host, SOCIAL_HOSTS)) return 'social';
  if (hostMatch(host, NEWS_HOSTS) || /\/news|\/article|\/story/.test(path) || host.includes('news')) return 'news';
  if (hostMatch(host, BIZ_HOSTS) || /\/(company|business|place|profile|directory|listing|clinic|doctor)/.test(path)) return 'business';
  return 'pages';
}

const COUNTRY_WORDS = new Set(['مصر', 'egypt', 'masr', 'السعوديه', 'saudi', 'الامارات', 'uae', 'الكويت', 'kuwait',
  'قطر', 'qatar', 'الاردن', 'jordan', 'لبنان', 'lebanon', 'العراق', 'iraq', 'سوريا', 'syria', 'المغرب', 'morocco',
  'تونس', 'tunisia', 'الجزاير', 'algeria', 'السودان', 'sudan', 'ليبيا', 'libya', 'فلسطين', 'palestine', 'اليمن', 'yemen']);

function canonicalUrl(u) {
  try {
    const x = new URL(u);
    x.hash = '';
    const drop = [];
    x.searchParams.forEach((_, k) => { if (/^(utm_|fbclid|gclid|yclid|ref|ref_src|spm|_ga|mc_)/i.test(k)) drop.push(k); });
    drop.forEach((k) => x.searchParams.delete(k));
    return x.toString().replace(/\/$/, '').toLowerCase();
  } catch { return String(u || '').toLowerCase(); }
}

function phoneVariants(raw) {
  const d = String(raw || '').replace(/\D/g, '');
  if (d.length < 7) return [];
  const out = new Set([d]);
  if (d.startsWith('0020')) { out.add(d.slice(4)); out.add('0' + d.slice(4)); }
  if (d.startsWith('20') && d.length >= 11) { out.add('0' + d.slice(2)); }
  if (d.startsWith('0') && d.length >= 10) { out.add('20' + d.slice(1)); out.add('0020' + d.slice(1)); }
  return [...out].filter((x) => x.length >= 8);
}

function planQueries(name, city, kw, phone) {
  const cleanName = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const cleanCity = String(city || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const cleanKw = String(kw || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const phones = phoneVariants(phone);
  const scope = cleanCity || 'مصر';
  const kwT = kwTokens(cleanKw, 3);
  const ar = cleanName
    ? '"' + cleanName + '"' + (kwT.length ? ' ' + kwT.join(' ') : '') + (scope ? ' ' + scope : '')
    : (phones.length ? '"' + phones[0] + '" مصر' : '');
  const latins = latinNameVariants(cleanName);
  const latinCity = cleanCity ? (latinVariantsFor(cleanCity)[0] || '') : '';
  const en = latins.length ? '"' + latins[0] + '"' + (latinCity ? ' ' + latinCity : '') : '';
  return {
    name: cleanName, city: cleanCity, ar, en,
    arPhrase: norm(cleanName),
    latPhrase: latins.length ? norm(latins[0]) : '',
    wikiAr: cleanName, wikiEn: latins.length ? latins[0] : '',
    arTokens: [...new Set(tokens(cleanName).map(coreToken))].filter((t) => t.length >= 2),
    latTokens: latins.length ? [...new Set(tokens(latins[0]))].filter((t) => t.length >= 2) : [],
    kw: cleanKw,
    kwTokens: kwTokens(cleanKw, 4),
    phones,
    hasName: !!cleanName,
    cityTokens: [...new Set(tokens(cleanCity).map(coreToken))].filter((t) => t.length >= 2),
    cityIsCountry: COUNTRY_WORDS.has(norm(cleanCity)),
    pro: '"' + cleanName + '" site:linkedin.com'
  };
}

function prettyTitle(rawTitle, url) {
  let t = decodeEntities(rawTitle || '');
  const generic = !t || t.length < 3 || /^(link to|no title|untitled)/i.test(t) || /^(facebook|instagram|tiktok|youtube)\.com$/i.test(t);
  if (!generic) return t;
  try {
    const u = new URL(url);
    let seg = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || u.hostname);
    seg = seg.replace(/\.[a-z]{2,5}$/i, '').replace(/[-_+]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (seg.length >= 3) return seg;
  } catch { /* سيبها */ }
  return t || url;
}

function makeFilter(plan) {
  const phrases = [plan.arPhrase, plan.latPhrase].filter((p) => p && p.length >= 3);
  // لو الاسم ٣ مقاطع أو أكتر، نقبل كمان (أول مقطع + آخر مقطع) لأن الاسم الأوسط بيتشال كتير
  const arParts = plan.arPhrase.split(' ').filter(Boolean);
  if (arParts.length >= 3) phrases.push(arParts[0] + ' ' + arParts[arParts.length - 1]);
  const cityNeed = plan.cityTokens;
  const hardCity = cityNeed.length > 0 && !plan.cityIsCountry;

  return function accept(raw, sourceId) {
    if (!raw || !raw.url || !raw.title) return null;
    const url = String(raw.url);
    if (!/^https?:\/\//i.test(url)) return null;
    const host = hostOf(url);
    if (!host) return null;

    let pathDecoded = url;
    try { pathDecoded = decodeURIComponent(url); } catch { /* سيبها */ }
    const hay = norm(raw.title + ' ' + (raw.snippet || '') + ' ' + pathDecoded);
    const haySquashed = hay.replace(/ /g, '');

    const phraseOk = phrases.some((ph) => hay.includes(ph) || haySquashed.includes(ph.replace(/ /g, '')));
    const digitRuns = hay.match(/\d{8,}/g) || [];
    const phoneOk = (plan.phones || []).some((ph) => digitRuns.some((r) => r.indexOf(ph) !== -1));
    if (!phraseOk && !phoneOk) return null;

    const cityMatch = cityNeed.length === 0 ? true : cityNeed.some((t) => t.length >= 4 && hay.includes(t));
    const kwNeed = plan.kwTokens || [];
    const kwMatch = kwNeed.length ? kwNeed.some((t) => hay.includes(t)) : false;
    return {
      title: oneLine(prettyTitle(raw.title, url), 150),
      snippet: oneLine(raw.snippet || '', 220),
      url, host,
      group: classify(url, raw.title),
      platform: (platformOf(url) || {}).label || '',
      source: sourceId,
      cityMatch, hardCity, kwMatch
    };
  };
}

/* ============================ 6) التجميع + البث ============================ */

async function mapLimit(arr, limit, fn) {
  const out = new Array(arr.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, arr.length) }, async () => {
    while (i < arr.length) { const idx = i++; out[idx] = await fn(arr[idx]); }
  });
  await Promise.all(workers);
  return out;
}

function emptyCounts() { const c = {}; for (const k of GROUP_ORDER) c[k] = 0; return c; }

async function runSearch(env, params, emit) {
  const plan = planQueries(params.q, params.city, params.kw, params.phone);
  const filter = makeFilter(plan);
  const seen = new Set();
  const seenTitle = new Set();
  const items = [];
  const counts = emptyCounts();
  const errors = [];
  const sourceStatus = {};
  const started = Date.now();
  const budget = Math.max(1, Math.min(4, Number(env.QUERY_BUDGET || 3)));
  let provider = providerOf(env);
  let queriesUsed = 0;

  const store = (sourceId, raws) => {
    const fresh = [];
    for (const raw of (raws || [])) {
      const it = filter(raw, sourceId);
      if (!it) continue;
      const cu = canonicalUrl(it.url);
      const tk = norm(it.title).slice(0, 60);
      if (seen.has(cu) || (tk && seenTitle.has(tk))) continue;
      seen.add(cu); if (tk) seenTitle.add(tk);
      counts[it.group]++; items.push(it); fresh.push(it);
    }
    return fresh;
  };

  const jobs = [];
  const push = (id, fn) => jobs.push({ id, fn });

  let webDone;
  const webReady = new Promise((res) => { webDone = res; });
  const socialCap = Math.max(0, Math.min(6, Number(env.SOCIAL_QUERIES === undefined ? 3 : env.SOCIAL_QUERIES)));

  push('web', async () => {
    try {
      const r = await webSearch(env, plan.ar);
      provider = r.provider; queriesUsed++;
      let out = store('web', r.items);
      if (out.length < 4 && plan.en) {
        const r2 = await webSearch(env, plan.en);
        queriesUsed++;
        out = out.concat(store('web', r2.items));
      }
      return { count: out.length, fresh: out, note: r.meta && r.meta.scraped ? 'وضع احتياطي (كشط)' : '' };
    } finally {
      webDone(new Set(items.map((i) => platformOf(i.url)).filter(Boolean).map((p) => p.id)));
    }
  });

  // سوشيال: استعلام site: لكل منصة + فلترة صارمة إن النتيجة من نفس المنصة
  if (plan.hasName) push('social', async () => {
    const seenIds = await webReady;
    const run = async (list) => {
      const outs = await mapLimit(list, 4, async (pf) => {
        try {
          const r = await webSearch(env, '"' + plan.name + '" site:' + pf.site);
          queriesUsed++;
          return r.items.filter((it) => hostMatch(hostOf(it.url), pf.host));
        } catch (e) { return []; }
      });
      return outs.flat();
    };
    const t1 = PLATFORMS.filter((p) => p.tier === 1 && !seenIds.has(p.id));
    let fresh = store('social', await run(t1));
    if (items.length < 6) {
      const t2 = PLATFORMS.filter((p) => p.tier === 2 && !seenIds.has(p.id));
      if (t2.length) fresh = fresh.concat(store('social', await run(t2)));
    }
    return { count: fresh.length, fresh, note: '' };
  });

  // أدلة وأعمال: استعلام لكل موقع + فلترة على الدومين
  if (plan.hasName || plan.phones.length) push('biz', async () => {
    const run = async (list) => {
      const outs = await mapLimit(list, 3, async (d) => {
        try {
          const r = await webSearch(env, '"' + plan.name + '" site:' + d.site);
          queriesUsed++;
          return r.items.filter((it) => hostMatch(hostOf(it.url), [d.site]));
        } catch (e) { return []; }
      });
      return outs.flat();
    };
    let fresh = store('biz', await run(DIRECTORIES.filter((d) => d.tier === 1)));
    if (items.length < 6) {
      const t2 = DIRECTORIES.filter((d) => d.tier === 2);
      if (t2.length) fresh = fresh.concat(store('biz', await run(t2)));
    }
    return { count: fresh.length, fresh, note: '' };
  });

  if (plan.hasName && plan.phones.length) push('phone', async () => {
    const outs = await mapLimit(plan.phones.slice(0, 3), 3, async (v) => {
      try {
        const r = await webSearch(env, '"' + v + '"');
        queriesUsed++;
        return r.items;
      } catch (e) { return []; }
    });
    const f = store('phone', outs.flat());
    return { count: f.length, fresh: f, note: '' };
  });

  push('news', async () => {
    const r = await newsSearch(plan.ar);
    const f = store('news', r.items);
    return { count: f.length, fresh: f, note: '' };
  });

  push('wiki', async () => {
    const r = await wikiSearch(plan);
    const f = store('wiki', r.items);
    return { count: f.length, fresh: f, note: '' };
  });

  const liveSources = SOURCES.filter((s) => jobs.some((j) => j.id === s.id));
  emit('meta', { version: VERSION, provider, sources: liveSources, cityFiltered: plan.cityTokens.length > 0 && !plan.cityIsCountry, plan: { name: plan.name, city: plan.city, latin: plan.en || '' } });

  await Promise.all(jobs.map(async (job) => {
    const t0 = Date.now();
    sourceStatus[job.id] = { id: job.id, status: 'running' };
    emit('source', { id: job.id, status: 'running' });
    try {
      const res = await job.fn();
      sourceStatus[job.id] = { id: job.id, status: 'ok', count: res.count, ms: Date.now() - t0, note: res.note || '' };
      emit('source', sourceStatus[job.id]);
      if (res.fresh && res.fresh.length) emit('batch', { source: job.id, counts, total: items.length, items: res.fresh });
    } catch (e) {
      const msg = arError(e);
      const bestEffort = job.id === 'news';
      const kind = (bestEffort || msg === 'مردّش في الوقت' || msg === 'مش قادر أوصل للمصدر') ? 'net' : 'refused';
      sourceStatus[job.id] = { id: job.id, status: 'error', kind, msg, ms: Date.now() - t0 };
      if (kind === 'refused') errors.push({ source: job.id, msg, kind });
      emit('source', sourceStatus[job.id]);
    }
  }));

  const ordered = [];
  for (const g of GROUP_ORDER) {
    const inGroup = items.filter((i) => i.group === g);
    inGroup.sort((a, b) => (Number(b.kwMatch) - Number(a.kwMatch)) || (Number(b.cityMatch) - Number(a.cityMatch)));
    ordered.push(...inGroup);
  }
  const payload = {
    ok: true, version: VERSION, provider, queriesUsed,
    query: { name: plan.name, city: plan.city, kw: plan.kw, phone: (plan.phones[0] || ''), latin: plan.en || '' },
    total: ordered.length, counts,
    groups: GROUP_ORDER.map((g) => ({ id: g, label: G[g], count: counts[g], items: ordered.filter((i) => i.group === g) })),
    platforms: {
      checked: PLATFORMS.length,
      hit: PLATFORMS.map((p) => ({ id: p.id, label: p.label, count: items.filter((i) => i.platform === p.label).length })).filter((x) => x.count > 0),
      queried: []
    },
    cityFiltered: plan.cityTokens.length > 0 && !plan.cityIsCountry,
    cityMatches: ordered.filter((i) => i.cityMatch).length,
    kwMatches: ordered.filter((i) => i.kwMatch).length,
    kwTokens: plan.kwTokens || [],
    errors, sources: sourceStatus, ms: Date.now() - started
  };
  emit('done', payload);
  return payload;
}

/* ============================ 7) كاش + حدود ============================ */

const RL = new Map();
function rateLimited(ip, env) {
  const max = Number(env.RATE_LIMIT_MAX || 20);
  const win = Number(env.RATE_LIMIT_WINDOW_MIN || 60) * 60000;
  const now = Date.now();
  const rec = RL.get(ip) || { n: 0, reset: now + win };
  if (now > rec.reset) { rec.n = 0; rec.reset = now + win; }
  rec.n++;
  RL.set(ip, rec);
  if (RL.size > 5000) RL.clear();
  return rec.n > max ? Math.ceil((rec.reset - now) / 60000) : 0;
}

function cacheStore() { try { return typeof caches !== 'undefined' && caches.default ? caches.default : null; } catch { return null; } }
async function cacheGet(key) {
  const c = cacheStore(); if (!c) return null;
  try { const r = await c.match(new Request(key)); return r ? await r.json() : null; } catch { return null; }
}
async function cachePut(key, data) {
  const c = cacheStore(); if (!c) return;
  try {
    await c.put(new Request(key), new Response(JSON.stringify(data), {
      headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=1800' }
    }));
  } catch { /* الكاش مش متاح */ }
}

/* ============================ 8) الراوتر ============================ */

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*', ...extra }
  });
}

function sseHeaders() {
  return {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no'
  };
}

function cacheKey(q, city, kw, phone) {
  return 'https://name-search.internal/v' + VERSION + '?q=' + encodeURIComponent(norm(q)) + '&c=' + encodeURIComponent(norm(city)) +
    '&k=' + encodeURIComponent(norm(kw)) + '&p=' + encodeURIComponent(String(phone || '').replace(/\D/g, ''));
}

/* بحث مع توسيع تلقائي: الأصل → بدون مدينة → بدون كلمات مفتاحية → الاسم بس */
async function runSearchRelaxed(env, params, emit) {
  const attempts = [{ p: params, why: null }];
  if (params.city) attempts.push({ p: Object.assign({}, params, { city: '' }), why: 'city' });
  if (params.kw) attempts.push({ p: Object.assign({}, params, { city: '', kw: '' }), why: 'kw' });
  let last = null;
  for (let i = 0; i < attempts.length; i++) {
    const payload = await runSearch(env, attempts[i].p, i === 0 ? emit : () => {});
    payload.relaxed = attempts[i].why;
    if (attempts[i].why) payload.relaxedFrom = { city: params.city || '', kw: params.kw || '' };
    last = payload;
    if (payload.total > 0) return payload;
  }
  return last;
}

async function handleStream(url, env) {
  const q = (url.searchParams.get('q') || '').trim();
  const city = (url.searchParams.get('city') || '').trim();
  const kw = (url.searchParams.get('kw') || '').trim();
  const phone = (url.searchParams.get('phone') || '').trim();
  if (!q && !phone) return json({ ok: false, error: 'اكتب اسم أو رقم تليفون' }, 400);

  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const enc = new TextEncoder();
  let closed = false;
  const emit = (event, data) => {
    if (closed) return;
    try { writer.write(enc.encode('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n')); } catch { closed = true; }
  };

  (async () => {
    try {
      const key = cacheKey(q, city, kw, phone);
      const cached = await cacheGet(key);
      if (cached) {
        emit('meta', { version: VERSION, provider: cached.provider, sources: SOURCES.filter((s) => cached.sources && cached.sources[s.id]), cached: true, plan: { name: cached.query.name, city: cached.query.city, latin: cached.query.latin } });
        for (const g of cached.groups) if (g.count) emit('batch', { source: 'cache', counts: cached.counts, total: cached.total, items: g.items });
        emit('done', Object.assign({}, cached, { cached: true }));
      } else {
        const payload = await runSearchRelaxed(env, { q, city, kw, phone }, () => {});
        emit('meta', { version: VERSION, provider: payload.provider, sources: SOURCES, cityFiltered: payload.cityFiltered, plan: { name: payload.query.name, city: payload.query.city, latin: payload.query.latin }, relaxed: payload.relaxed || null });
        for (const g of payload.groups) if (g.count) emit('batch', { source: 'all', counts: payload.counts, total: payload.total, items: g.items });
        emit('done', payload);
        await cachePut(key, payload);
      }
    } catch (e) {
      emit('fatal', { msg: arError(e) });
    } finally {
      closed = true;
      try { await writer.close(); } catch { /* خلاص */ }
    }
  })();

  return new Response(readable, { headers: sseHeaders() });
}

async function handleJson(url, env) {
  const q = (url.searchParams.get('q') || '').trim();
  const city = (url.searchParams.get('city') || '').trim();
  const kw = (url.searchParams.get('kw') || '').trim();
  const phone = (url.searchParams.get('phone') || '').trim();
  if (!q && !phone) return json({ ok: false, error: 'اكتب اسم أو رقم تليفون' }, 400);
  const key = cacheKey(q, city, kw, phone);
  const cached = await cacheGet(key);
  if (cached) return json(Object.assign({}, cached, { cached: true }));
  const payload = await runSearchRelaxed(env, { q, city, kw, phone }, () => {});
  await cachePut(key, payload);
  return json(payload);
}

const handler = {
  async fetch(request, env = {}) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { 'access-control-allow-origin': '*' } });

    if (path.indexOf('/api/') === 0 && path !== '/api/ping' && !originAllowed(request)) {
      return json({ ok: false, error: 'الطلب ده مش مسموح. الأداة شغالة من صفحتها الرسمية بس: https://wolfnix67.github.io/bazon-name-search/' }, 403);
    }

    if (path === '/' || path === '/index.html') {
      return new Response(PAGE, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
    }

    if (path === '/ping') {
      return new Response('OK ' + VERSION, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
    }

    if (path === '/plain') {
      const plain = '<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">'
        + '<meta name="viewport" content="width=device-width, initial-scale=1">'
        + '<title>دوّر على اسم - نسخة بسيطة</title></head>'
        + '<body style="background:#ffffff;color:#111111;font-family:Tahoma,Arial,sans-serif;font-size:18px;line-height:1.7;margin:0;padding:16px">'
        + '<h1 style="font-size:22px;margin:0 0 8px">دوّر على اسم</h1>'
        + '<p style="margin:0 0 14px;color:#444">دي النسخة البسيطة اللي بتشتغل على أي متصفح قديم. اكتب الاسم واضغط دوّر.</p>'
        + '<form method="get" action="/">'
        + '<label for="q">الاسم</label><br>'
        + '<input id="q" name="q" placeholder="مثال : اي اسم راجل" required style="width:100%;height:48px;font-size:18px;padding:6px;border:2px solid #333;border-radius:8px;box-sizing:border-box"><br><br>'
        + '<label for="city">المدينة (اختياري)</label><br>'
        + '<input id="city" name="city" placeholder="مثال: المنوفية" style="width:100%;height:48px;font-size:18px;padding:6px;border:2px solid #333;border-radius:8px;box-sizing:border-box"><br><br>'
        + '<label for="kw">كلمات مفتاحية (اختياري)</label><br>'
        + '<input id="kw" name="kw" placeholder="مثال : مدرس" style="width:100%;height:48px;font-size:18px;padding:6px;border:2px solid #333;border-radius:8px;box-sizing:border-box"><br><br>'
        + '<label for="phone">رقم تليفون (اختياري)</label><br>'
        + '<input id="phone" name="phone" inputmode="tel" placeholder="مثال : 01012345678" style="width:100%;height:48px;font-size:18px;padding:6px;border:2px solid #333;border-radius:8px;box-sizing:border-box"><br><br>'
        + '<button type="submit" style="width:100%;height:56px;font-size:20px;font-weight:bold;color:#fff;background:#2563eb;border:0;border-radius:10px">دوّر</button>'
        + '</form>'
        + '<p style="margin:18px 0 0;color:#666;font-size:14px">Made_with : Ebrahim"H"</p>'
        + '</body></html>';
      return new Response(plain, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
    }

    if (path === '/api/health') {
      return json({
        ok: true, version: VERSION, provider: providerOf(env),
        keys: { tavily: !!env.TAVILY_KEY, serpapi: !!env.SERPAPI_KEY, serper: !!env.SERPER_KEY, brave: !!env.BRAVE_KEY },
        quota: { tavily: quotaState('tavily'), serpapi: quotaState('serpapi'), serper: quotaState('serper'), brave: quotaState('brave') },
        sources: SOURCES, time: new Date().toISOString()
      });
    }

    if (path === '/api/stream' || path === '/api/search') {
      if (!originAllowed(request)) {
        return json({ ok: false, error: 'الطلب ده مش مسموح. الأداة شغالة من صفحتها الرسمية بس: https://wolfnix67.github.io/bazon-name-search/' }, 403);
      }
      const ip = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'local';
      const wait = rateLimited(ip, env);
      if (wait) return json({ ok: false, error: 'وصلت للحد: ' + Number(env.RATE_LIMIT_MAX || 20) + ' بحث في الساعة. استنى ' + wait + ' دقيقة وجرّب تاني.', kind: 'rate' }, 429);
      const prov = providerOf(env);
      if (prov === 'quota') {
        return json({ ok: false, error: 'حصة البحث الشهرية خلصت. جرّب تاني الشهر الجاي.', kind: 'quota' }, 429);
      }
      return path === '/api/stream' ? handleStream(url, env) : handleJson(url, env);
    }

    return json({ ok: false, error: 'مش موجود' }, 404);
  }
};

/* ============================ 9) الصفحة ============================ */

const PAGE = [
'<!doctype html>',
'<html lang="ar" dir="rtl"><head>',
'<meta charset="utf-8">',
'<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
'<meta name="theme-color" content="#0d1220">',
'<title>دوّر على اسم</title>',
'<style>',
':root{--bg:#0d1220;--card:#161d2e;--card2:#1c2438;--line:#26304a;--txt:#e8eefc;--mut:#9aa8c4;--acc:#3b82f6;--ok:#22c55e;--warn:#f59e0b;--bad:#ef4444}',
'*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}',
'html,body{margin:0;padding:0;background:#0d1220;color:#e8eefc;font-family:"Segoe UI","Noto Naskh Arabic",Tahoma,Arial,sans-serif;font-size:17px;line-height:1.6;-webkit-text-size-adjust:100%}',
'header{position:sticky;top:0;z-index:9;background:#0d1220;border-bottom:1px solid #26304a;padding:12px 14px 10px}',
'h1{margin:0 0 2px;font-size:20px}',
'.sub{margin:0 0 10px;color:#9aa8c4;font-size:13.5px;line-height:1.5}',
'label{display:block;font-size:13.5px;color:#9aa8c4;margin:8px 0 5px}',
'input{width:100%;height:56px;padding:0 14px;font-size:18px;font-family:inherit;color:#e8eefc;background:#1c2438;border:1.5px solid #26304a;border-radius:14px;outline:none}',
'input:focus{border-color:#3b82f6}',
'button{width:100%;height:60px;margin-top:12px;font-size:19px;font-weight:700;font-family:inherit;color:#fff;background:#3b82f6;border:0;border-radius:16px;cursor:pointer}',
'button:active{transform:scale(.99)}',
'button[disabled]{opacity:.55}',
'.chips{display:flex;flex-wrap:wrap;gap:7px;margin-top:11px;min-height:0}',
'.chip{display:inline-flex;align-items:center;margin:0 0 7px 7px;font-size:12.5px;color:#9aa8c4;background:#161d2e;border:1px solid #26304a;border-radius:999px;padding:5px 10px}',
'.dot{width:8px;height:8px;border-radius:50%;background:#9aa8c4}',
'.chip.run .dot{background:#f59e0b;animation:p 1s infinite}',
'.chip.ok .dot{background:#22c55e}',
'.chip.err .dot{background:#ef4444}',
'@keyframes p{50%{opacity:.25}}',
'main{padding:14px 14px 40px}',
'#notice:empty{display:none}',
'.note{background:#161d2e;border:1px solid #26304a;border-right:4px solid #f59e0b;border-radius:12px;padding:11px 13px;font-size:14px;margin-bottom:12px;color:#ffd9a1}',
'.note.bad{border-right-color:#ef4444;color:#ffc9c9}',
'.empty{background:#161d2e;border:1px solid #26304a;border-radius:16px;padding:26px 18px;text-align:center}',
'.empty h2{margin:0 0 8px;font-size:19px}',
'.empty p{margin:6px 0;color:#9aa8c4;font-size:14.5px}',
'.grp{margin-bottom:16px}',
'.grp h3{display:flex;align-items:center;gap:8px;margin:0 0 8px;font-size:15px;color:#9aa8c4;font-weight:600}',
'.cnt{background:#1c2438;border:1px solid #26304a;border-radius:999px;padding:1px 9px;font-size:12.5px;color:#e8eefc}',
'.it{display:block;background:#161d2e;border:1px solid #26304a;border-radius:14px;padding:12px 14px;margin-bottom:9px;text-decoration:none;color:inherit}',
'.it:active{background:#1c2438}',
'.it .t{font-size:16.5px;font-weight:700;line-height:1.45;margin-bottom:4px;color:#eaf1ff}',
'.it .s{font-size:14px;color:#9aa8c4;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}',
'.it .m{display:flex;align-items:center;gap:8px;margin-top:8px;font-size:12px;color:#7f8dab;flex-wrap:wrap}',
'.tag{border:1px solid #26304a;border-radius:999px;padding:1px 8px;font-size:11.5px;color:#9aa8c4}',
'.tag.off{color:#ffb4b4;border-color:#5a2b2b}',
'.tag.on{color:#a7f3c9;border-color:#2b5a3d}',
'details{margin-top:6px}',
'summary{cursor:pointer;padding:13px 14px;background:#1c2438;border:1px solid #26304a;border-radius:14px;font-size:14.5px;color:#9aa8c4;list-style:none}',
'summary::-webkit-details-marker{display:none}',
'footer{color:#6d7b98;font-size:12.5px;text-align:center;padding:0 18px 18px;line-height:1.7}',
'.credit{text-align:center;font-size:11.5px;color:#4d5872;letter-spacing:.3px;padding:0 0 10px}',
'.hint{font-size:13px;color:#7f8dab;margin:6px 4px 0}',
'</style></head><body>',
'<noscript><div style="background:#3b1d1d;color:#ffd9d9;padding:12px 14px;font-size:15px;line-height:1.6;text-align:center">المتصفح عندك قافل الجافاسكريبت فالبحث مش هيشتغل. فعّله من الإعدادات، أو جرّب النسخة البسيطة: <a href="/plain" style="color:#9ec1ff">name-search.bazon-113.workers.dev/plain</a></div></noscript>',
'<header>',
'<h1>دوّر على اسم</h1>',
'<p class="sub">بحث في الويب والأخبار والموسوعات والحسابات العامة في صفحة واحدة. بيعرض اللي منشور علنًا بس.</p>',
'<form id="f" autocomplete="off">',
'<label for="q">الاسم</label>',
'<input id="q" name="q" placeholder="مثال : اي اسم راجل" enterkeyhint="search" required>',
'<div class="hint">محمود الشريف</div>',
'<label for="city">المدينة أو البلد (اختياري)</label>',
'<input id="city" name="city" placeholder="مثال: المنوفية" enterkeyhint="search">',
'<label for="kw">كلمات مفتاحية (اختياري)</label>',
'<input id="kw" name="kw" placeholder="مثال : عمل، مدرس، هواية، الرسم" enterkeyhint="search">',
'<label for="phone">رقم تليفون (اختياري)</label>',
'<input id="phone" name="phone" inputmode="tel" placeholder="مثال : 01012345678">',
'<button id="go" type="submit">دوّر</button>',
'</form>',
'<div id="chips" class="chips"></div>',
'</header>',
'<main><div id="notice"></div><section id="main"></section>',
'<details id="offwrap" hidden><summary id="offsum"></summary><div id="off"></div></details>',
'<div id="empty" hidden></div></main>',
'<div class="credit">Made_with : Ebrahim"H"</div>',
'<footer>المعلومات دي منشورة علنًا على النت ومجمّعة من محركات البحث والمصادر العامة. الأداة ما بتعرّفش هوية حد من صورة، وما بتبنيش ملف شخصي. لو صاحب الاسم عايز حاجة تتشال، ده بيتظبط من المصدر نفسه.</footer>',
'<script>',
"(function(){",
"var GL={pages:\"صفحات\",social:\"سوشيال ومهني\",news:\"أخبار\",business:\"أعمال وأدلة\",forums:\"منتديات\"};",
"var ORDER=[\"pages\",\"social\",\"news\",\"business\",\"forums\"];",
"var OFF_CAP=10;",
"var $=function(id){return document.getElementById(id)};",
"var f=$(\"f\"),qi=$(\"q\"),ci=$(\"city\"),kwi=$(\"kw\"),phi=$(\"phone\"),go=$(\"go\"),chips=$(\"chips\"),notice=$(\"notice\"),mainEl=$(\"main\"),offwrap=$(\"offwrap\"),offsum=$(\"offsum\"),offEl=$(\"off\"),emptyEl=$(\"empty\");",
"var es=null,state=null;",
"function esc(s){return String(s==null?\"\":s).replace(/[&<>\"']/g,function(c){return {\"&\":\"&amp;\",\"<\":\"&lt;\",\">\":\"&gt;\",'\"':\"&quot;\",\"'\":\"&#39;\"}[c]})}",
"function reset(){ if(es){es.close();es=null} state={groups:{},offgroups:{},n:0,offn:0,cityFiltered:false,city:(ci.value||\"\").trim(),done:false,errors:[],seen:{}}; mainEl.innerHTML=\"\";offEl.innerHTML=\"\";notice.innerHTML=\"\";chips.innerHTML=\"\";emptyEl.hidden=true;offwrap.hidden=true;offwrap.open=false;}",
"function chip(id,label,cls,note){var el=document.getElementById(\"c_\"+id); if(!el){el=document.createElement(\"div\");el.id=\"c_\"+id;chips.appendChild(el);} el.className=\"chip \"+(cls||\"\"); el.innerHTML='<span class=\"dot\"></span>'+esc(label)+(note?' <span style=\"opacity:.75\">'+esc(note)+'</span>':\"\");}",
"function itemHTML(it){var badge=\"\";var plat=it.platform?'<span class=\"tag\">'+esc(it.platform)+'</span>':\"\";if(state.cityFiltered){badge=it.cityMatch?'<span class=\"tag on\">مطابق</span>':'<span class=\"tag off\">الاسم بس</span>'}return '<a class=\"it\" href=\"'+esc(it.url)+'\" target=\"_blank\" rel=\"noopener noreferrer nofollow\"><div class=\"t\">'+esc(it.title)+'</div>'+(it.snippet?'<div class=\"s\">'+esc(it.snippet)+'</div>':\"\")+'<div class=\"m\"><span>'+esc(it.host)+'</span>'+plat+badge+'</div></a>'}",
"function addItem(it){if(!it||!it.url)return;if(state.seen[it.url])return;state.seen[it.url]=1;var off=state.cityFiltered&&!it.cityMatch;if(off){state.offn++;if(state.offn>OFF_CAP)return}else{state.n++}var box=off?offEl:mainEl;var store=off?state.offgroups:state.groups;var g=it.group;if(!GL[g])g=\"pages\";if(!store[g]){var sec=document.createElement(\"section\");sec.className=\"grp\";sec.dataset.g=g;sec.innerHTML='<h3>'+GL[g]+' <span class=\"cnt\">0</span></h3><div class=\"items\"></div>';box.appendChild(sec);store[g]={el:sec,n:0}}store[g].n++;store[g].el.querySelector(\".cnt\").textContent=store[g].n;store[g].el.querySelector(\".items\").insertAdjacentHTML(\"beforeend\",itemHTML(it));}",
"function orderGroups(box,store){ORDER.forEach(function(g){if(store[g])box.appendChild(store[g].el)})}",
"function showEmpty(allFail){var h='<div class=\"empty\"><h2>'+(allFail?\"مش قادر أدور دلوقتي\":\"مفيش نتايج\")+'</h2>';if(allFail){h+='<p>المصادر رفضت الطلب. جرّب تاني بعد شوية.</p>'}else if(state.cityFiltered){h+='<p>مفيش حاجة منشورة عن الاسم ده في «'+esc(state.city)+'».</p><p>جرّب من غير المدينة، أو اكتب الاسم بشكل تاني (ة/ه — ي/ى).</p>'}else{h+='<p>مفيش حاجة ظاهرة بالاسم ده في المصادر اللي بحثت فيها.</p><p>جرّب الاسم كامل، أو زوّد المدينة.</p>'}if(state.errors.length){h+='<p style=\"color:#ffb4b4;font-size:13px\">مصادر رفضت: '+state.errors.map(function(e){return esc(e.source)+\" (\"+esc(e.msg)+\")\"}).join(\" · \")+'</p>'}h+='</div>';emptyEl.innerHTML=h;emptyEl.hidden=false;}",
"function start(){var q=qi.value.trim();if(!q&&!phi.value.trim()){qi.focus();return}reset();go.disabled=true;go.textContent=\"بيدور…\";var url=\"/api/stream?q=\"+encodeURIComponent(q)+\"&city=\"+encodeURIComponent(state.city)+\"&kw=\"+encodeURIComponent(kwi.value.trim())+\"&phone=\"+encodeURIComponent(phi.value.trim());try{es=new EventSource(url)}catch(e){fallback(q);return}",
"es.addEventListener(\"meta\",function(ev){var d=JSON.parse(ev.data);state.cityFiltered=!!d.cityFiltered;(d.sources||[]).forEach(function(s){chip(s.id,s.label,\"\",\"\")});if(d.cached){notice.innerHTML='<div class=\"note\">نتايج محفوظة من بحث قبل كده.</div>'}});",
"es.addEventListener(\"source\",function(ev){var d=JSON.parse(ev.data);var lab=(LAB[d.id]||d.id);if(d.status===\"running\")chip(d.id,lab,\"run\",\"\");else if(d.status===\"ok\")chip(d.id,lab,\"ok\",\"(\"+d.count+\")\");else if(d.kind===\"net\")chip(d.id,lab,\"off\",\"مش متاح\");else chip(d.id,lab,\"err\",\"رفض\")});",
"es.addEventListener(\"batch\",function(ev){var d=JSON.parse(ev.data);(d.items||[]).forEach(addItem)});",
"es.addEventListener(\"probe\",function(ev){var d=JSON.parse(ev.data)||{};var st=d.states||{};var LABS={gone:\"اللينك مش موجود\",blocked:\"بيمنع الفتح\",empty:\"صفحة فاضية\",error:\"اللينك بيعطل\"};var all=document.querySelectorAll(\"a.it\");for(var k in st){if(!Object.prototype.hasOwnProperty.call(st,k))continue;for(var i=0;i<all.length;i++){if(all[i].getAttribute(\"href\")===k){var m=all[i].querySelector(\".m\");if(m){var s=document.createElement(\"span\");s.className=\"tag off\";s.textContent=LABS[st[k]]||\"اللينك مش بيفتح\";m.appendChild(s);}}}}});",
"es.addEventListener(\"done\",function(ev){finish(JSON.parse(ev.data))});",
"es.addEventListener(\"fatal\",function(ev){var d=JSON.parse(ev.data);notice.innerHTML='<div class=\"note bad\">حصل خطأ: '+esc(d.msg||\"\")+'</div>';finish({total:0,errors:[],ms:0})});",
"es.onerror=function(){if(!state.done){fallback(q)}}}",
"var LAB={web:\"بحث الويب\",phone:\"رقم التليفون\",social:\"سوشيال\",news:\"أخبار\",wiki:\"موسوعات\",pro:\"لينكدإن\",biz:\"أعمال وأدلة\",cache:\"محفوظ\"};",
"function fallback(q){if(es){es.close();es=null}if(state.done)return;fetch(\"/api/search?q=\"+encodeURIComponent(q)+\"&city=\"+encodeURIComponent(state.city)+\"&kw=\"+encodeURIComponent(kwi.value.trim())+\"&phone=\"+encodeURIComponent(phi.value.trim())).then(function(r){return r.json()}).then(function(d){if(!d.ok){notice.innerHTML='<div class=\"note bad\">'+esc(d.error||\"خطأ\")+'</div>';return finish({total:0,errors:[],ms:0})}(d.groups||[]).forEach(function(g){(g.items||[]).forEach(addItem)});finish(d)}).catch(function(){notice.innerHTML='<div class=\"note bad\">مش قادر أوصل للسيرفر. اتأكد من النت وجرّب تاني.</div>';finish({total:0,errors:[],ms:0})})}",
"function rebuildChips(d){var MAP={pages:\"web\",social:\"social\",news:\"news\",business:\"biz\",forums:\"web\"};var LBL={pages:\"صفحات\",social:\"سوشيال ومهني\",news:\"أخبار\",business:\"أعمال وأدلة\",forums:\"منتديات\"};var PH=document.getElementById(\"c_phone\");var phTxt=PH?PH.innerHTML:null;var phCls=PH?PH.className:\"\";var keep={};for(var g0 in MAP){var e0=document.getElementById(\"c_\"+MAP[g0]);if(e0)keep[MAP[g0]]=e0.className.replace(\"chip\",\"\").trim()}chips.innerHTML=\"\";[\"pages\",\"social\",\"news\",\"business\",\"forums\"].forEach(function(g){var n=(d.counts&&d.counts[g])||0;if(n<=0)return;chip(MAP[g],LBL[g],keep[MAP[g]]||\"ok\",\"(\"+n+\")\")});if(phTxt){var e2=document.createElement(\"div\");e2.id=\"c_phone\";e2.className=phCls;e2.innerHTML=phTxt;chips.appendChild(e2)}}",
"function finish(d){state.done=true;if(es){es.close();es=null}go.disabled=false;go.textContent=\"دوّر\";state.errors=d.errors||[];orderGroups(mainEl,state.groups);orderGroups(offEl,state.offgroups);if(state.n+state.offn===0){showEmpty(state.errors.length>=2);return}if(state.cityFiltered&&state.n===0){notice.innerHTML='<div class=\"note\">مفيش ولا نتيجة بتذكر «'+esc(state.city)+'». اللي تحت فيها الاسم بس — مش مضمون إنها لنفس الشخص.</div>';offwrap.hidden=false;offwrap.open=true;offsum.textContent=\"نتايج فيها الاسم بس من غير «\"+esc(state.city)+\"» (\"+state.offn+\")\"}else{var m=document.createElement(\"div\");m.className=\"note\";m.style.borderRightColor=\"#22c55e\";m.style.color=\"#bfe9d0\";m.textContent=(state.cityFiltered?state.n+\" نتيجة بتذكر «\"+state.city+\"»\":\"إجمالي \"+state.n+\" نتيجة\")+\" في \"+Object.keys(state.groups).length+\" مجموعة\"+(d.ms?\" — \"+(Math.round(d.ms/100)/10)+\" ثانية\":\"\");notice.appendChild(m);if(state.offn>0){offwrap.hidden=false;offsum.textContent=\"نتايج تانية فيها الاسم بس (\"+state.offn+\")\"}}if(d.platforms){var pl=document.createElement(\"div\");pl.className=\"note\";pl.style.borderRightColor=\"#26304a\";pl.style.color=\"#9aa8c4\";var hits=d.platforms.hit||[];pl.textContent=\"سوشيال: اتفحصت \"+d.platforms.checked+\" منصة، ظهر منها \"+hits.length+(hits.length?\" (\"+hits.map(function(x){return x.label}).join(\"، \")+\")\":\"\");notice.appendChild(pl)}if(d.linkIssues){var li=document.createElement(\"div\");li.className=\"note\";li.style.borderRightColor=\"#5a2b2b\";li.style.color=\"#ffb4b4\";li.textContent=\"فيه \"+d.linkIssues+\" لينك شكله مش بيفتح (متعلّم تحت) — ممكن يكون الموقع حاجب أو الصفحة اتشالت.\";notice.appendChild(li)}if(d.errors&&d.errors.length){var e=document.createElement(\"div\");e.className=\"note bad\";e.textContent=\"مصادر رفضت الطلب: \"+d.errors.map(function(x){return x.source+\" (\"+x.msg+\")\"}).join(\" · \");notice.appendChild(e)}rebuildChips(d)}",
"f.addEventListener(\"submit\",function(ev){ev.preventDefault();try{history.replaceState(null,\"\",\"?q=\"+encodeURIComponent(qi.value.trim())+(ci.value.trim()?\"&city=\"+encodeURIComponent(ci.value.trim()):\"\")+(kwi.value.trim()?\"&kw=\"+encodeURIComponent(kwi.value.trim()):\"\")+(phi.value.trim()?\"&phone=\"+encodeURIComponent(phi.value.trim()):\"\"))}catch(e){}start()});",
"try{var P=new URLSearchParams(location.search);if(P.get(\"q\")||P.get(\"phone\")){if(P.get(\"q\"))qi.value=P.get(\"q\");if(P.get(\"city\"))ci.value=P.get(\"city\");if(P.get(\"kw\"))kwi.value=P.get(\"kw\");if(P.get(\"phone\"))phi.value=P.get(\"phone\");setTimeout(start,80)}}catch(e){}",
"})();",
'</script></body></html>'
].join('\n');

export default handler;
