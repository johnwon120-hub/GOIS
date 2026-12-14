/**
 * GOIS News — Cloudflare Pages Function
 * GET /api/news            → /data/news.json 의 기사 URL 목록을 읽어 메타데이터(썸네일·제목·날짜·작성자·언론사)를 자동 추출해 반환
 * GET /api/news?refresh=1  → 캐시를 무시하고 다시 추출 (기사 정보가 바뀌었을 때)
 *
 * news.json 에 URL만 넣으면 나머지는 기사 페이지의 og:/article: 메타태그와 JSON-LD 에서 가져옵니다.
 * 자동 추출이 틀리면 news.json 항목에 author / date / title / image / publisher 를 직접 적어 덮어쓸 수 있습니다.
 */

const ARTICLE_TTL = 60 * 60 * 24 * 7; // 기사별 메타데이터 캐시: 7일
const FAIL_TTL = 60 * 60;             // 추출 실패 시 재시도 간격: 1시간
const LIST_TTL = 60 * 30;             // 완성된 목록 캐시: 30분 (news.json 이 바뀌면 즉시 무효화)
const FRESH_FETCH_BUDGET = 35;        // 한 번의 요청에서 새로 긁어올 최대 기사 수 (Workers 서브요청 한도 보호)
const FETCH_TIMEOUT_MS = 8000;
const MAX_HTML_BYTES = 700_000;

export async function onRequestGet(context) {
  const { request, env } = context;
  const waitUntil = context.waitUntil ? context.waitUntil.bind(context) : () => {};
  const reqUrl = new URL(request.url);
  const refresh = reqUrl.searchParams.has('refresh');

  // 1) 기사 목록 읽기
  const listRes = await env.ASSETS.fetch(new URL('/data/news.json', reqUrl.origin));
  if (!listRes.ok) return json({ error: 'data/news.json 파일을 찾을 수 없습니다.' }, 500);
  const raw = await listRes.text();
  let parsed;
  try { parsed = JSON.parse(raw); }
  catch (e) { return json({ error: 'news.json 형식 오류: ' + e.message }, 500); }

  const entries = (Array.isArray(parsed) ? parsed : parsed.articles || [])
    .map((e, i) => (typeof e === 'string' ? { url: e } : { ...e }))
    .map((e, i) => ({ ...e, _order: i }))
    .filter((e) => e && typeof e.url === 'string' && /^https?:\/\//i.test(e.url.trim()) && !e.hidden);

  // 중복 URL 제거 (마지막 항목 우선)
  const byUrl = new Map();
  for (const e of entries) byUrl.set(e.url.trim(), { ...e, url: e.url.trim() });
  const list = [...byUrl.values()];

  // 2) 완성 목록 캐시 확인 (news.json 내용 해시를 키로 사용 → 파일이 바뀌면 자동 무효화)
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const version = await sha1(raw);
  const listKey = new Request(`${reqUrl.origin}/__gois_cache/news-list/${version}`);
  if (cache && !refresh) {
    const hit = await cache.match(listKey);
    if (hit) return withClientCache(hit);
  }

  // 3) 기사별 메타데이터 (캐시 → 없으면 원문 페이지에서 추출)
  const budget = { left: FRESH_FETCH_BUDGET };
  const items = await mapLimit(list, 6, (e) => resolveEntry(e, { cache, refresh, budget, origin: reqUrl.origin, waitUntil }));

  items.sort((a, b) => {
    if (a.date && b.date && a.date !== b.date) return a.date < b.date ? 1 : -1;
    if (a.date && !b.date) return -1;
    if (!a.date && b.date) return 1;
    return b._order - a._order; // 날짜가 같거나 없으면 나중에 추가한 기사가 위로
  });
  const articles = items.map(({ _order, ...rest }) => rest);
  const incomplete = articles.some((a) => a.status !== 'ok');

  const body = { updatedAt: new Date().toISOString(), count: articles.length, articles };
  // 일부 기사가 아직 추출 전/실패면 목록 캐시를 짧게 유지해서 다음 방문 때 채워지도록 함
  const stored = json(body, 200, { 'Cache-Control': `public, max-age=${incomplete ? 120 : LIST_TTL}` });
  if (cache) waitUntil(cache.put(listKey, stored.clone()));
  return withClientCache(stored);
}

/* ---------- 기사 1건 처리 ---------- */

async function resolveEntry(entry, { cache, refresh, budget, origin, waitUntil }) {
  const key = new Request(`${origin}/__gois_cache/og/${await sha1(entry.url)}`);
  let meta = null;

  if (cache && !refresh) {
    const hit = await cache.match(key);
    if (hit) meta = await hit.json();
  }
  if (!meta) {
    if (budget.left <= 0) {
      meta = { status: 'pending' }; // 이번 요청에서는 건너뜀 → 다음 요청에서 채움
    } else {
      budget.left--;
      meta = await fetchMeta(entry.url);
      if (cache) {
        const ttl = meta.status === 'ok' ? ARTICLE_TTL : FAIL_TTL;
        waitUntil(cache.put(key, json(meta, 200, { 'Cache-Control': `public, max-age=${ttl}` })));
      }
    }
  }

  const host = hostOf(entry.url);
  // 직접 입력한 키워드(기사당 5개 권장) → 주제 필터 + 검색에 사용
  const topics = toList(entry.keywords ?? entry.topics ?? entry.topic);
  const author = pick(entry.author, meta.author);
  const en = entry.en && typeof entry.en === 'object' ? entry.en : {};
  return {
    url: entry.url,
    title: pick(entry.title, meta.title, entry.url),
    description: pick(entry.description, meta.description, ''),
    image: pick(entry.image, meta.image, ''),
    date: normalizeDate(pick(entry.date, meta.date, '')),
    author: author || '',
    authors: toList(author),
    publisher: pick(entry.publisher, meta.publisher, host),
    topics,
    keywords: meta.keywords || [],   // 언론사가 넣은 자동 키워드 (검색 전용)
    en: {
      title: en.title || '',
      description: en.description || '',
      author: en.author || '',
      publisher: en.publisher || '',
      keywords: toList(en.keywords),
      url: en.url || '',               // 공식 영문 기사가 있으면 그 주소, 없으면 페이지가 구글 번역본으로 연결
    },
    host,
    // 수동으로 제목을 넣었다면 추출 실패여도 정상 표시
    status: entry.title ? 'ok' : meta.status || 'error',
    _order: entry._order,
  };
}

async function fetchMeta(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: ctrl.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'ko-KR,ko;q=0.9,en;q=0.8',
      },
    });
    if (!res.ok) return { status: 'error', error: `HTTP ${res.status}` };
    const buf = await res.arrayBuffer();
    const html = decodeHtml(buf.slice(0, MAX_HTML_BYTES), res.headers.get('content-type'));
    return { status: 'ok', ...extractMeta(html, res.url || url) };
  } catch (err) {
    return { status: 'error', error: String((err && err.message) || err) };
  } finally {
    clearTimeout(timer);
  }
}

/* ---------- HTML → 메타데이터 ---------- */

export function extractMeta(html, baseUrl) {
  const headEnd = html.search(/<\/head>/i);
  const head = headEnd > 0 ? html.slice(0, headEnd) : html.slice(0, 300_000);

  const metas = {};
  for (const tag of head.match(/<meta\b[^>]*>/gi) || []) {
    const key = (attr(tag, 'property') || attr(tag, 'name') || attr(tag, 'itemprop') || '').toLowerCase().trim();
    const content = attr(tag, 'content');
    if (key && content != null && !(key in metas)) metas[key] = decodeEntities(content).trim();
  }
  const ld = parseJsonLd(html);
  const titleTag = (head.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1];

  const publisher = first(metas['og:site_name'], ld.publisher, metas['application-name']);

  let title = first(metas['og:title'], metas['twitter:title'], ld.headline, titleTag && decodeEntities(titleTag.trim()));
  if (title && publisher) {
    const esc = publisher.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    title = title.replace(new RegExp(`\\s*[-|:｜–—<>]\\s*${esc}\\s*$`), '').trim();
  }

  let image = first(metas['og:image'], metas['og:image:url'], metas['og:image:secure_url'], metas['twitter:image'], metas['twitter:image:src'], ld.image);
  if (image) { try { image = new URL(image, baseUrl).href; } catch { image = ''; } }

  const date = first(
    metas['article:published_time'], metas['og:article:published_time'], metas['article:published'],
    ld.datePublished, metas['og:regdate'], metas['dable:published_time'], metas['pubdate'], metas['publishdate'],
    metas['publish-date'], metas['date'], metas['dc.date.issued'], metas['dc.date'], metas['parsely-pub-date'],
    metas['sailthru.date'], metas['article:modified_time'], ld.dateModified,
  );

  let author = first(metas['dable:author'], metas['author'], metas['article:author'], metas['byl'], metas['twitter:creator'], ld.author);
  if (author && /^https?:\/\//i.test(author)) author = ld.author || '';
  if (author) author = author.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '').replace(/^by\s+/i, '').replace(/\s{2,}/g, ' ').replace(/[,\s]+$/, '').trim();

  const keywords = toList(first(metas['news_keywords'], metas['keywords'], metas['article:tag'], metas['article:section'], ''))
    .slice(0, 12);

  return {
    title: title || '',
    description: first(metas['og:description'], metas['twitter:description'], metas['description'], ld.description) || '',
    image: image || '',
    date: normalizeDate(date || ''),
    author: author || '',
    publisher: publisher || '',
    keywords,
  };
}

function parseJsonLd(html) {
  const out = {};
  const blocks = html.match(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi) || [];
  for (const b of blocks) {
    const body = b.replace(/^<script[^>]*>/i, '').replace(/<\/script>$/i, '');
    let data;
    try { data = JSON.parse(body.trim()); } catch { continue; }
    const nodes = [].concat(data).flatMap((n) => (n && n['@graph'] ? n['@graph'] : [n]));
    for (const n of nodes) {
      if (!n || typeof n !== 'object') continue;
      const type = [].concat(n['@type'] || []).join(' ');
      if (!/Article|Posting|Report|WebPage/i.test(type)) continue;
      out.headline ??= n.headline;
      out.description ??= n.description;
      out.datePublished ??= n.datePublished;
      out.dateModified ??= n.dateModified;
      const img = [].concat(n.image || [])[0];
      out.image ??= typeof img === 'string' ? img : img && img.url;
      const au = [].concat(n.author || []).map((a) => (typeof a === 'string' ? a : a && a.name)).filter(Boolean);
      if (au.length) out.author ??= au.join(', ');
      const pub = n.publisher && (typeof n.publisher === 'string' ? n.publisher : n.publisher.name);
      out.publisher ??= pub;
    }
  }
  return out;
}

/* ---------- 유틸 ---------- */

export function normalizeDate(s) {
  if (!s) return '';
  s = String(s).trim();
  let m = s.match(/^(\d{4})(\d{2})(\d{2})(\d{0,6})$/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  const t = Date.parse(s);
  if (!isNaN(t)) return new Date(t + 9 * 3600 * 1000).toISOString().slice(0, 10); // KST 기준 날짜
  return '';
}

function decodeHtml(buf, contentType) {
  const headAscii = new TextDecoder('utf-8').decode(buf.slice(0, 4096));
  const cs = ((contentType || '').match(/charset=([\w-]+)/i) || headAscii.match(/<meta[^>]+charset=["']?([\w-]+)/i) || [])[1];
  const charset = (cs || 'utf-8').toLowerCase();
  try { return new TextDecoder(charset).decode(buf); }
  catch { return new TextDecoder('utf-8').decode(buf); }
}

function attr(tag, name) {
  const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return m ? (m[2] ?? m[3] ?? m[4]) : null;
}

function decodeEntities(s) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—' };
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&([a-z]+);/gi, (m, n) => named[n.toLowerCase()] ?? m);
}

function toList(v) {
  if (!v) return [];
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  return String(v).split(/\s*[,;·/&]\s*|\s+및\s+/).map((x) => x.trim()).filter(Boolean);
}

const first = (...vals) => vals.find((v) => typeof v === 'string' && v.trim()) || '';
const pick = (...vals) => vals.find((v) => v !== undefined && v !== null && String(v).trim() !== '');
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };

async function sha1(text) {
  const d = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function mapLimit(arr, limit, fn) {
  const out = new Array(arr.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, arr.length) }, async () => {
    while (i < arr.length) { const k = i++; out[k] = await fn(arr[k]); }
  }));
  return out;
}

function json(obj, status = 200, headers = {}) {
  return new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers } });
}

function withClientCache(res) {
  const r = new Response(res.body, res);
  r.headers.set('Cache-Control', 'public, max-age=60'); // 브라우저는 1분만 캐시 → 업데이트가 빨리 보이도록
  return r;
}
