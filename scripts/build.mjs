// BlogFam — pembangun situs statis.
// Mengambil RSS/Atom tiap anggota, lalu menulis HTML ke folder _site/.
// Jalankan: node scripts/build.mjs   (butuh Node 20+)

import { XMLParser } from 'fast-xml-parser';
import { readFile, writeFile, mkdir, rm, cp, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, process.env.OUT_DIR || '_site');
const config = JSON.parse(await readFile(path.join(ROOT, 'config.json'), 'utf8'));
const membersRaw = JSON.parse(await readFile(path.join(ROOT, 'anggota.json'), 'utf8'));

// BASE_PATH: "" untuk domain sendiri, "/nama-repo" untuk username.github.io/nama-repo
const BASE = (process.env.BASE_PATH ?? '').replace(/\/+$/, '');
// GitHub Pages kadang masih melaporkan http:// walau HTTPS sudah dipaksa; jika domainnya sama dengan
// config.url yang https, pakai https agar tautan kanonik, RSS, dan sitemap tidak memakai http.
const SITE_URL = (() => {
  const env = (process.env.SITE_URL || '').replace(/\/+$/, '');
  const conf = String(config.url || '').replace(/\/+$/, '');
  if (!env) return conf;
  if (env.startsWith('http://') && conf.startsWith('https://') && env.slice(7) === conf.slice(8)) return conf;
  return env;
})();
const NOW = new Date();
const TZ = config.timezone || 'Asia/Jakarta';
const FETCH_TIMEOUT = 20000;
const CONCURRENCY = 8;
const UA = `BlogFamBot/2.0 (+${SITE_URL || 'https://github.com'})`;

// ---------- utilitas ----------
const esc = (s = '') => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', laquo: '«', raquo: '»', copy: '©', reg: '®', trade: '™', bull: '•', middot: '·' };
const decode = (s = '') => String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') {
    const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    try { return String.fromCodePoint(n); } catch { return m; }
  }
  return ENT[e.toLowerCase()] ?? m;
});

const stripHtml = (html = '') => decode(String(html)
  .replace(/<(script|style|noscript|iframe|figure|figcaption)[\s\S]*?<\/\1>/gi, ' ')
  .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/li>|<\/h\d>/gi, ' ')
  .replace(/<[^>]+>/g, ' '))
  .replace(/\s+/g, ' ').trim();

const truncate = (s, n) => {
  if (s.length <= n) return s;
  const cut = s.slice(0, n);
  const sp = cut.lastIndexOf(' ');
  return (sp > n * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,.;:–—-]+$/, '') + '…';
};

const safeUrl = (u, baseUrl) => {
  if (!u) return '';
  try {
    const url = new URL(String(u).trim(), baseUrl || undefined);
    return /^https?:$/.test(url.protocol) ? url.href : '';
  } catch { return ''; }
};

// Buang parameter pelacak (utm_…) dari tautan tulisan
const stripTracking = (u) => {
  if (!u) return u;
  try {
    const url = new URL(u);
    for (const k of [...url.searchParams.keys()]) if (/^utm_/i.test(k)) url.searchParams.delete(k);
    return url.href;
  } catch { return u; }
};

const slugify = (s) => String(s).normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'anggota';

const arr = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]);
const text = (x) => {
  if (x == null) return '';
  if (typeof x === 'string' || typeof x === 'number') return String(x);
  if (Array.isArray(x)) return text(x[0]);
  if (typeof x === 'object') return text(x['#text'] ?? '');
  return '';
};

const fmtDate = (d) => new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'long', year: 'numeric', timeZone: TZ }).format(d);
const fmtDateTime = (d) => new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: TZ, timeZoneName: 'short' }).format(d);

const hue = (s) => { let h = 0; for (const c of s) h = (h * 31 + c.codePointAt(0)) % 360; return h; };
const initials = (name) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

// ---------- pengambilan feed ----------
const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  // Feed Blogger/WordPress berisi ribuan entitas HTML (&lt; &amp; …), jadi batas bawaan 1000 dinaikkan.
  // Serangan "entity bomb" dicegah dengan membuang DOCTYPE sebelum parsing (lihat parseFeed).
  processEntities: { enabled: true, maxTotalExpansions: 5_000_000, maxExpandedLength: 50_000_000 },
  htmlEntities: true,
  trimValues: true,
  parseTagValue: false,
});

async function fetchText(url, attempt = 1) {
  try {
    return await fetchOnce(url, attempt > 1);
  } catch (err) {
    // Coba sekali lagi, kecuali feed memang tidak ada (404/410).
    // Percobaan kedua memakai header sederhana: beberapa firewall server menolak header Accept yang rinci (HTTP 415/406/403).
    if (attempt < 2 && !/^HTTP (404|410)/.test(err.message)) {
      await new Promise((r) => setTimeout(r, 3000));
      return fetchText(url, attempt + 1);
    }
    throw err;
  }
}

async function fetchOnce(url, simple = false) {
  const res = await fetch(url, {
    headers: simple
      ? { 'User-Agent': `Mozilla/5.0 (compatible; ${UA})`, Accept: '*/*' }
      : { 'User-Agent': UA, Accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5' },
    redirect: 'follow',
    signal: AbortSignal.timeout(FETCH_TIMEOUT),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const head = buf.subarray(0, 200).toString('latin1');
  const ctype = res.headers.get('content-type') || '';
  const enc = (head.match(/encoding=["']([\w-]+)["']/i)?.[1] || ctype.match(/charset=([\w-]+)/i)?.[1] || 'utf-8').toLowerCase();
  try { return new TextDecoder(enc).decode(buf); } catch { return buf.toString('utf8'); }
}

function firstImg(html, base) {
  const m = String(html || '').match(/<img[^>]+src=["']([^"']+)["']/i);
  return m ? safeUrl(decode(m[1]), base) : '';
}

function betterThumb(u) {
  // Thumbnail Blogger kecil (s72-c) -> ukuran lebih besar
  return u.replace(/\/s72(-c)?\//, '/w480-h300-c/').replace(/=s72(-c)?$/, '=w480-h300-c');
}

function pickImage(it, html, base) {
  const cands = [];
  for (const m of arr(it['media:thumbnail'])) cands.push(m?.['@_url']);
  for (const m of arr(it['media:content'])) {
    if (!m) continue;
    if (!m['@_medium'] || m['@_medium'] === 'image' || /^image\//.test(m['@_type'] || '')) cands.push(m['@_url']);
    for (const t of arr(m['media:thumbnail'])) cands.push(t?.['@_url']);
  }
  for (const m of arr(it['media:group'])) for (const c of arr(m?.['media:content'])) cands.push(c?.['@_url']);
  for (const e of arr(it.enclosure)) if (/^image\//.test(e?.['@_type'] || '')) cands.push(e['@_url']);
  for (const l of arr(it.link)) if (l?.['@_rel'] === 'enclosure' && /^image\//.test(l['@_type'] || '')) cands.push(l['@_href']);
  for (const c of cands) { const u = safeUrl(c, base); if (u) return betterThumb(u); }
  const fromHtml = firstImg(html, base);
  return fromHtml ? betterThumb(fromHtml) : '';
}

function atomLink(links) {
  const ls = arr(links);
  const alt = ls.find((l) => typeof l === 'object' && (!l['@_rel'] || l['@_rel'] === 'alternate') && (!l['@_type'] || /html/.test(l['@_type'])));
  if (alt) return alt['@_href'];
  const any = ls.find((l) => typeof l === 'string' || l?.['@_href']);
  return typeof any === 'string' ? any : any?.['@_href'];
}

// Tulisan dari HTML halaman Blogger (dipakai bila feed blog dimatikan pemiliknya)
function parseBloggerHtml(html) {
  return html.split(/<div class=['"]post-outer['"]>/).slice(1).map((b) => {
    const a = b.match(/<h3[^>]*post-title[^>]*>\s*<a href=['"]([^'"]+)['"][^>]*>([\s\S]*?)<\/a>/i);
    const link = a?.[1] || b.match(/class=['"]timestamp-link['"][^>]*href=['"]([^'"]+)/)?.[1] || '';
    const i = b.search(/class=['"]post-body/);
    const j = b.search(/<div class=['"]post-footer/);
    const body = i >= 0 ? b.slice(b.indexOf('>', i) + 1, j > i ? j : undefined) : '';
    return {
      title: decode(a?.[2] || ''),
      link: decode(link),
      date: b.match(/class=['"]published['"][^>]*title=['"]([^'"]+)/)?.[1] || '',
      html: body, summary: '',
      categories: [...b.matchAll(/rel=['"]tag['"][^>]*>([^<]+)</g)].map((m) => decode(m[1])),
      image: firstImg(body),
    };
  });
}

function parseFeed(xml, member) {
  const doc = parser.parse(xml.replace(/<!DOCTYPE[^>[]*(\[[\s\S]*?\])?\s*>/gi, ''));
  let items = []; let channelImage = ''; let base = member.url;
  if (doc.rss?.channel) {
    const ch = arr(doc.rss.channel)[0];
    base = safeUrl(text(ch.link), member.url) || member.url;
    channelImage = safeUrl(text(ch.image?.url), base);
    items = arr(ch.item).map((it) => {
      const html = text(it['content:encoded']) || text(it.description);
      return {
        title: text(it.title),
        link: text(it.link) || (it.guid?.['@_isPermaLink'] !== 'false' ? text(it.guid) : ''),
        date: text(it.pubDate) || text(it['dc:date']) || text(it.published) || text(it.updated),
        html, summary: text(it.description),
        categories: arr(it.category).map(text),
        image: pickImage(it, html, base),
      };
    });
  } else if (doc.feed) {
    const f = doc.feed;
    base = safeUrl(atomLink(f.link), member.url) || member.url;
    // Blogger: foto profil penulis (gd:image) lebih cocok daripada logo feed
    const gd = arr(f.author)[0]?.['gd:image']?.['@_src'];
    channelImage = safeUrl(gd, base) || safeUrl(text(f.logo) || text(f.icon), base);
    items = arr(f.entry).map((it) => {
      const html = text(it.content) || text(it.summary);
      return {
        title: text(it.title),
        link: atomLink(it.link),
        date: text(it.published) || text(it.updated) || text(it.issued),
        html, summary: text(it.summary),
        categories: arr(it.category).map((c) => c?.['@_term'] || text(c)),
        image: pickImage(it, html, base),
      };
    });
  } else if (doc['rdf:RDF']) {
    const r = doc['rdf:RDF'];
    items = arr(r.item).map((it) => ({
      title: text(it.title), link: text(it.link), date: text(it['dc:date']),
      html: text(it['content:encoded']) || text(it.description), summary: text(it.description),
      categories: arr(it['dc:subject']).map(text), image: firstImg(text(it['content:encoded']) || text(it.description), base),
    }));
  } else if (/class=['"]post hentry/.test(xml)) {
    // Halaman Blogger yang feed-nya dimatikan: ambil tulisan langsung dari HTML halaman depan
    items = parseBloggerHtml(xml);
  } else {
    const t = xml.match(/<title[^>]*>([^<]{1,80})/i)?.[1]?.trim();
    throw new Error(`Format feed tidak dikenali (bukan RSS/Atom)${t ? `, server mengirim halaman "${t}"` : ''}`);
  }

  const maxAge = Number(config.maxPostAgeDays) || 0;
  const posts = [];
  for (const it of items) {
    const link = stripTracking(safeUrl(it.link, base));
    if (!link) continue;
    let d = it.date ? new Date(it.date) : null;
    if (!d || isNaN(d)) d = null;
    if (d && d > NOW) d = NOW; // tanggal di masa depan dipangkas ke sekarang
    if (d && maxAge && (NOW - d) / 864e5 > maxAge) continue;
    const plain = stripHtml(it.summary || it.html);
    posts.push({
      id: link,
      title: stripHtml(it.title) || '(Tanpa judul)',
      link,
      date: d ? d.toISOString() : null,
      excerpt: truncate(plain, 240),
      image: it.image || '',
      tags: [...new Set(it.categories.map((c) => stripHtml(c)).filter(Boolean))].slice(0, 4),
      member: member.slug,
    });
  }
  posts.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return { posts: posts.slice(0, config.maxPostsPerMember || 30), channelImage: avatarUrl(channelImage) };
}

async function loadPrevious() {
  // Data dari build sebelumnya (situs yang sedang tayang) dipakai jika feed anggota sedang gagal.
  if (!SITE_URL || process.env.NO_FALLBACK) return null;
  try {
    const res = await fetch(`${SITE_URL}${BASE}/posts.json`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(FETCH_TIMEOUT) });
    if (!res.ok) return null;
    return await res.json();
  } catch { return null; }
}

async function pool(list, n, fn) {
  const out = new Array(list.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => {
    while (i < list.length) { const k = i++; out[k] = await fn(list[k], k); }
  }));
  return out;
}

// ---------- data anggota ----------
const seen = new Set();
// Satu anggota boleh punya beberapa blog: isi "blogs": [{ "blog", "url", "feed" }, …].
// Bentuk lama (blog/url/feed langsung di anggota) tetap didukung sebagai satu blog.
const hostOf = (url) => { try { return new URL(url).host.replace(/^www\./, '').toLowerCase(); } catch { return ''; } };
const members = membersRaw.filter((m) => m && (m.feed || arr(m.blogs).some((b) => b?.feed))).map((m) => {
  const nama = String(m.nama || m.name || 'Anggota').trim();
  let slug = slugify(m.slug || nama); let k = 2;
  while (seen.has(slug)) slug = `${slugify(m.slug || nama)}-${k++}`;
  seen.add(slug);
  const blogs = (arr(m.blogs).length ? arr(m.blogs) : [m]).map((b) => ({
    blog: String(b?.blog || '').trim() || nama,
    url: safeUrl(b?.url) || safeUrl(b?.feed),
    feed: safeUrl(b?.feed),
  })).filter((b) => b.feed).map((b) => ({ ...b, host: hostOf(b.url) }));
  return {
    slug, nama, blogs,
    // Blog pertama dianggap blog utama
    blog: blogs[0]?.blog || nama,
    url: blogs[0]?.url || '',
    feed: blogs[0]?.feed || '',
    // Foto bisa berupa URL lengkap atau berkas di situs ini, mis. "/assets/anggota/nama.jpg"
    avatar: /^\/[^/]/.test(m.avatar || '') ? `${BASE}${m.avatar}` : safeUrl(m.avatar),
    bio: String(m.bio || '').trim(),
    // Slug lama yang dialihkan ke profil ini (mis. setelah dua blog digabung)
    alias: arr(m.alias).map((x) => slugify(x)).filter(Boolean),
  };
}).filter((m) => m.blogs.length);

// Slug lama (alias) menunjuk ke anggota barunya, mis. "bluepacker" -> "salmanbiroe"
const aliasOf = new Map(members.flatMap((m) => m.alias.map((a) => [a, m.slug])));
const memberOfSlug = (slug) => aliasOf.get(slug) || slug;
// Blog mana di antara blog anggota yang memuat tulisan ini (dicocokkan lewat domain)
function blogOf(m, p) {
  if (!m) return null;
  const h = hostOf(p?.link);
  return m.blogs.find((b) => b.host && (h === b.host || h.endsWith(`.${b.host}`))) || m.blogs[0];
}

const feedTasks = members.flatMap((m) => m.blogs.map((b) => ({ m, b })));
console.log(`Mengambil ${feedTasks.length} feed dari ${members.length} anggota…`);
const previous = await loadPrevious();
const prevBySlug = new Map();
if (previous?.posts) for (const p of previous.posts) {
  const slug = memberOfSlug(p.member);
  if (!prevBySlug.has(slug)) prevBySlug.set(slug, []);
  prevBySlug.get(slug).push({ ...p, member: slug });
}

const status = await pool(feedTasks, CONCURRENCY, async ({ m, b }) => {
  const t0 = Date.now();
  const label = m.blogs.length > 1 ? `${m.nama} (${b.blog})` : m.nama;
  m.posts ||= [];
  try {
    let xml;
    try { xml = await fetchText(b.feed); } catch (err) {
      // Feed tidak ada (mis. feed Blogger dimatikan): coba baca halaman depan blog
      if (!/^HTTP (404|410)/.test(err.message) || !b.url) throw err;
      xml = await fetchText(b.url);
      if (!/class=['"]post hentry/.test(xml)) throw err;
      console.log(`    feed ${err.message}, tulisan diambil dari halaman ${b.url}`);
    }
    const { posts, channelImage } = parseFeed(xml, { ...m, url: b.url });
    if (!m.avatar && channelImage && b === m.blogs[0]) m.avatar = channelImage;
    if (m.avatar && b === m.blogs[0]) console.log(`    foto: ${m.avatar}`);
    m.posts.push(...posts);
    console.log(`  ✓ ${label}: ${posts.length} tulisan (${Date.now() - t0} ms)`);
    return { slug: m.slug, blog: b.blog, ok: true, count: posts.length };
  } catch (err) {
    const old = (prevBySlug.get(m.slug) || []).filter((p) => blogOf(m, p) === b);
    m.posts.push(...old);
    const cause = err?.cause?.code || err?.cause?.message;
    const msg = err?.name === 'TimeoutError' ? 'waktu habis' : `${err?.message || err}${cause ? ` (${cause})` : ''}`;
    console.warn(`  ✗ ${label}: ${msg}${old.length ? ` — memakai ${old.length} tulisan dari data sebelumnya` : ''}`);
    return { slug: m.slug, blog: b.blog, ok: false, error: msg, count: old.length };
  }
});

// ---------- ucapan terjadwal (data/ucapan.json) ----------
// "tanggal": "MM-DD" (setiap tahun) atau "YYYY-MM-DD" (sekali), opsional "sampai" untuk beberapa hari.
const ymd = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const TODAY = process.env.TODAY || ymd(NOW); // TODAY=2026-12-22 untuk mencoba
const ucapanFile = path.join(ROOT, 'data', 'ucapan.json');
const ucapanList = existsSync(ucapanFile) ? JSON.parse(await readFile(ucapanFile, 'utf8')) : [];
function ucapanRange(x, year) {
  const full = (t) => (/^\d{2}-\d{2}$/.test(t) ? `${year}-${t}` : t);
  const mulai = full(String(x.tanggal || ''));
  let sampai = full(String(x.sampai || x.tanggal || ''));
  if (sampai < mulai) sampai = `${Number(year) + 1}${sampai.slice(4)}`; // mis. 12-31 s.d. 01-01
  return { mulai, sampai };
}
// Ucapan yang berlaku hari ini dan besok (bisa lebih dari satu, mis. Natal dan Saraswati).
// Ucapan besok ikut ditulis tetapi tersembunyi; app.js memunculkannya tepat pukul 00.00 WIB,
// jadi tidak perlu menunggu build per jam berikutnya.
const BESOK = new Date(Date.parse(`${TODAY}T12:00:00Z`) + 864e5).toISOString().slice(0, 10);
const ucapanHariIni = (() => {
  const year = Number(TODAY.slice(0, 4));
  const found = [];
  for (const x of ucapanList) {
    if (!x?.tanggal || !x?.judul) continue;
    // Rentang yang melewati tahun baru: cek juga rentang tahun lalu dan tahun depan
    for (const y of [year, year - 1, year + 1]) {
      const r = ucapanRange(x, String(y));
      if (/^\d{4}-\d{2}-\d{2}$/.test(r.mulai) && r.mulai <= BESOK && r.sampai >= TODAY) {
        found.push({ ...x, ...r, aktif: TODAY >= r.mulai && TODAY <= r.sampai });
        break;
      }
    }
  }
  return found;
})();
for (const x of ucapanHariIni) console.log(`Ucapan ${x.aktif ? `hari ini (${TODAY})` : `besok (${BESOK}, disiapkan)`}: ${x.judul}`);

// Gabungkan dengan arsip lama (data/arsip.json, hasil impor dari WordPress)
const arsipFile = path.join(ROOT, 'data', 'arsip.json');
const arsip = existsSync(arsipFile) ? JSON.parse(await readFile(arsipFile, 'utf8')) : [];
const linkKey = (l) => String(l).replace(/^https?:\/\/(www\.)?/i, '').replace(/[?#].*$/, '').replace(/\/+$/, '').toLowerCase();
const byId = new Map();
// Tulisan yang sama bisa punya alamat berbeda (mis. blog pindah domain), jadi cek juga penulis + judul
const titleKey = (p) => `${p.member}|${String(p.title).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '')}`;
const seenTitles = new Set();
for (const m of members) for (const p of m.posts) { const k = linkKey(p.link); if (!byId.has(k)) { byId.set(k, p); seenTitles.add(titleKey(p)); } }
const memberSlugs = new Set(members.map((m) => m.slug));
for (const a of arsip) {
  const p = { ...a, member: memberOfSlug(a.member) };
  const k = linkKey(p.link);
  if (byId.has(k) || !memberSlugs.has(p.member) || seenTitles.has(titleKey(p))) continue;
  byId.set(k, p);
}
let allPosts = [...byId.values()].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
if (Number(config.maxPostsTotal) > 0) allPosts = allPosts.slice(0, Number(config.maxPostsTotal));
const memberBySlug = new Map(members.map((m) => [m.slug, m]));
for (const m of members) {
  m.posts = allPosts.filter((p) => p.member === m.slug);
  m.lastDate = m.posts[0]?.date || null;
}

// ---------- template ----------
const u = (p = '/') => `${BASE}${p}`;
const abs = (p = '/') => `${SITE_URL}${BASE}${p}`;
const ASSET_V = NOW.getTime().toString(36);

// Ikon feed sering kecil (WordPress 32×32, Blogger s113). Minta versi besar,
// dan buang gambar bawaan Blogger yang kosong.
function avatarUrl(url) {
  if (!url) return '';
  if (/blogblog\.com\/img\/|\/blank\.gif|b16-rounded|\/icon18_/i.test(url)) return '';
  return url
    .replace(/-(32|50|64|100|150)x\1(\.\w+)(\?.*)?$/i, '-192x192$2$3')          // ikon situs WordPress
    .replace(/\/s\d{2,3}(-c)?\//, '/s240-c/').replace(/=s\d{2,3}(-c)?$/, '=s240-c') // Blogger
    .replace(/([?&])(s|w|size)=\d{2,3}\b/, '$1$2=240');                            // Gravatar dll.
}

function avatar(m, size = 40) {
  if (m.avatar) {
    // Jika gambar gagal dimuat atau ternyata terlalu kecil (pecah), app.js menggantinya dengan inisial
    return `<img class="avatar" src="${esc(m.avatar)}" alt="" width="${size}" height="${size}" loading="lazy" referrerpolicy="no-referrer" data-initials="${esc(initials(m.nama))}" data-h="${hue(m.nama)}">`;
  }
  return `<span class="avatar avatar-i" style="--h:${hue(m.nama)};width:${size}px;height:${size}px" aria-hidden="true">${esc(initials(m.nama))}</span>`;
}

function timeTag(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return `<time datetime="${esc(iso)}" title="${esc(fmtDateTime(d))}">${esc(fmtDate(d))}</time>`;
}

function card(p, { showAuthor = true } = {}) {
  const m = memberBySlug.get(p.member);
  return `<article class="card${p.image ? ' has-img' : ''}">
  ${p.image ? `<a class="thumb" href="${esc(p.link)}" target="_blank" rel="noopener" tabindex="-1" aria-hidden="true"><img src="${esc(p.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.closest('.thumb').remove()"></a>` : ''}
  <div class="card-body">
    ${showAuthor && m ? `<a class="byline" href="${u(`/anggota/${m.slug}/`)}">${avatar(m, 28)}<span><strong>${esc(m.nama)}</strong><small>${esc(blogOf(m, p)?.blog || m.blog)}</small></span></a>` : ''}
    ${!showAuthor && m?.blogs.length > 1 ? `<p class="card-blog">${esc(blogOf(m, p)?.blog || '')}</p>` : ''}
    <h2 class="card-title"><a href="${esc(p.link)}" target="_blank" rel="noopener">${esc(p.title)}</a></h2>
    ${p.excerpt ? `<p class="excerpt">${esc(p.excerpt)}</p>` : ''}
    <div class="meta">${timeTag(p.date)}${p.tags?.length ? `<span class="tags">${p.tags.slice(0, 2).map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</span>` : ''}</div>
  </div>
</article>`;
}

function pager(page, pages, prefix) {
  if (pages <= 1) return '';
  const href = (n) => (n === 1 ? u(prefix) : u(`${prefix}halaman/${n}/`));
  const nums = [];
  for (let n = 1; n <= pages; n++) {
    if (n === 1 || n === pages || Math.abs(n - page) <= 2) nums.push(n);
    else if (nums[nums.length - 1] !== '…') nums.push('…');
  }
  return `<nav class="pager" aria-label="Halaman">
    ${page > 1 ? `<a href="${href(page - 1)}" rel="prev">← Sebelumnya</a>` : '<span class="disabled">← Sebelumnya</span>'}
    <span class="nums">${nums.map((n) => (n === '…' ? '<span class="gap">…</span>' : n === page ? `<span aria-current="page">${n}</span>` : `<a href="${href(n)}">${n}</a>`)).join('')}</span>
    ${page < pages ? `<a href="${href(page + 1)}" rel="next">Berikutnya →</a>` : '<span class="disabled">Berikutnya →</span>'}
  </nav>`;
}

const activeMembers = [...members].filter((m) => m.lastDate).sort((a, b) => b.lastDate.localeCompare(a.lastDate));

// Kandidat "Tulisan hari ini": tulisan 2 hari terakhir. app.js menyaring yang bertanggal hari ini (WIB)
// di browser, sehingga daftar tetap tepat walau halaman dibangun sebelum tengah malam.
const tulisanTerkini = allPosts.filter((p) => p.date && NOW - new Date(p.date) < 2 * 864e5).slice(0, 30);

// Kode logo untuk dipasang di blog anggota. Memakai alamat resmi (config.url, https) agar tidak diblokir
// sebagai konten campuran di blog yang memakai https.
const SITUS = String(config.url || `${SITE_URL}${BASE}`).replace(/\/+$/, '');
const LENCANA = `<a href="${SITUS}/" title="${config.title}: ${config.tagline}"><img src="${SITUS}/assets/logo-144.png" alt="${config.title}" width="120" height="120" style="border:0"></a>`;

function sidebar() {
  return `<aside class="sidebar">
  <section class="box box-hari-ini" data-tz="${esc(TZ)}">
    <h3>Tulisan hari ini</h3>
    <ul class="today-list">
      ${tulisanTerkini.map((p) => {
        const m = memberBySlug.get(p.member);
        return `<li data-date="${esc(p.date)}"><a href="${esc(p.link)}" target="_blank" rel="noopener"><strong>${esc(p.title)}</strong></a><small>${m ? `<a href="${u(`/anggota/${m.slug}/`)}">${esc(m.nama)}</a> · ` : ''}<span data-rel="${esc(p.date)}">${esc(fmtDateTime(new Date(p.date)))}</span></small></li>`;
      }).join('')}
    </ul>
    <p class="muted today-empty"${tulisanTerkini.length ? ' hidden' : ''}>Belum ada tulisan hari ini.</p>
  </section>
  <section class="box box-join">
    <h3>Punya blog?</h3>
    <p>Bergabunglah dengan keluarga ${esc(config.title)}. Tulisan terbaru Anda akan tampil otomatis di sini.</p>
    <a class="btn" href="${u('/gabung/')}">Gabung sekarang</a>
  </section>
  <section class="box">
    <h3>Baru menulis</h3>
    <ul class="mini-list">
      ${activeMembers.slice(0, 10).map((m) => `<li><a href="${u(`/anggota/${m.slug}/`)}">${avatar(m, 32)}<span><strong>${esc(m.nama)}</strong><small>${timeTag(m.lastDate)}</small></span></a></li>`).join('') || '<li class="muted">Belum ada.</li>'}
    </ul>
    <a class="more" href="${u('/anggota/')}">Semua anggota →</a>
  </section>
  <section class="box">
    <h3>Ikuti</h3>
    <p class="muted">Langganan semua tulisan anggota lewat satu feed:</p>
    <a class="rss" href="${u('/feed.xml')}"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M6.2 19.8a2.2 2.2 0 1 1 0-4.4 2.2 2.2 0 0 1 0 4.4ZM4 10.1v2.9a7 7 0 0 1 7 7h2.9A9.9 9.9 0 0 0 4 10.1Zm0-5.8v2.9A12.8 12.8 0 0 1 16.8 20h2.9A15.7 15.7 0 0 0 4 4.3Z"/></svg>feed.xml</a>
  </section>
  <section class="box box-lencana">
    <h3>Pasang logo di blog Anda</h3>
    <a href="${esc(SITUS)}/" class="lencana-preview"><img src="${u('/assets/logo-144.png')}" alt="${esc(config.title)}" width="100" height="100"></a>
    <p class="muted">Salin kode ini ke widget HTML di sidebar blog Anda:</p>
    <textarea class="lencana-kode" readonly rows="4" aria-label="Kode logo ${esc(config.title)}">${esc(LENCANA)}</textarea>
    <button type="button" class="btn btn-salin" data-salin=".lencana-kode">Salin kode</button>
  </section>
</aside>`;
}

// Setiap kata "blogfam" di teks halaman ditebalkan dan diberi warna oranye tua (kelas .bf).
// Ditulis huruf kecil, kecuali di awal kalimat: "Blogfam". Alamat seperti blogfam.com tetap huruf kecil.
// Hanya teks yang tampil yang diubah: atribut, <head>, <script>, dan <style> dibiarkan.
const BLOCK_TAG = /^<\/?(p|h[1-6]|li|ul|ol|dd|dt|td|th|tr|div|section|article|aside|header|footer|main|nav|blockquote|figcaption|br|hr)\b/i;
const awalKalimat = (sebelum) => /(^|[.!?…]["'”’)\]]*\s+)["'“‘(\[]*$/.test(sebelum);
function brandify(html) {
  let skip = 0;
  let prev = ''; // teks sebelumnya di blok yang sama, untuk mengenali awal kalimat
  return html.split(/(<[^>]*>)/).map((part) => {
    if (part.startsWith('<')) {
      if (/^<(script|style|title|textarea)\b/i.test(part)) skip++;
      else if (/^<\/(script|style|title|textarea)>/i.test(part)) skip = Math.max(0, skip - 1);
      if (BLOCK_TAG.test(part)) prev = '';
      return part;
    }
    if (skip) return part;
    const out = part.replace(/\bblogfam\b/gi, (m, off, str) => {
      const kapital = awalKalimat((prev + str.slice(0, off)).trimStart()) && !/^\.[a-z]/i.test(str.slice(off + m.length));
      return `<strong class="bf">${kapital ? 'Blogfam' : 'blogfam'}</strong>`;
    });
    prev = (prev + decode(part)).slice(-40);
    return out;
  }).join('');
}

// Kolom kanan (sidebar) tampil di setiap halaman, kecuali yang memakai sidebar: false (mis. Gabung).
// Bagian hero tetap selebar halaman; isi di bawahnya dipindah ke kolom kiri.
function withSidebar(body) {
  if (body.includes('class="sidebar"')) return body; // beranda sudah menyusun kolomnya sendiri
  const m = body.match(/^\s*<section class="hero[\s\S]*?<\/section>/);
  const hero = m ? m[0] : '';
  const rest = body.slice(hero.length).trim().replace(/^<div class="wrap( |")/, '<div class="$1');
  return `${hero}
<div class="wrap layout layout-halaman">
  <div class="main-col">${rest}</div>
  ${sidebar()}
</div>`;
}

function layout(opts) {
  if (opts.sidebar !== false) opts = { ...opts, body: withSidebar(opts.body) };
  // Nama komunitas ditulis huruf kecil "blogfam" (BlogFam ikut diseragamkan); awal kalimat diatur brandify()
  const html = layoutRaw(opts).replace(/\bblogfam\b/gi, 'blogfam');
  const i = html.indexOf('<body');
  return html.slice(0, i) + brandify(html.slice(i));
}

function layoutRaw({ title, description, pathName, body, active = '', noindex = false }) {
  const fullTitle = title ? `${title} — ${config.title}` : `${config.title} — ${config.tagline}`;
  const desc = description || config.description;
  const nav = [['/', 'Rumah', 'home'], ['/anggota/', 'Anggota', 'anggota'], ['/ngoblog/', 'Ngoblog', 'ngoblog'], ['/buku/', 'Buku', 'buku'], ['/arsip/', 'Arsip', 'arsip'], ['/gabung/', 'Gabung', 'gabung']];
  return `<!DOCTYPE html>
<html lang="${esc(config.language || 'id')}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(fullTitle)}</title>
<meta name="description" content="${esc(desc)}">
${noindex ? '<meta name="robots" content="noindex">' : `<link rel="canonical" href="${esc(abs(pathName))}">`}
<meta property="og:type" content="website">
<meta property="og:site_name" content="${esc(config.title)}">
<meta property="og:title" content="${esc(fullTitle)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(abs(pathName))}">
<meta property="og:image" content="${esc(abs('/assets/og.png'))}">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#f79434">
<link rel="icon" href="${u('/assets/favicon.png')}" type="image/png">
<link rel="apple-touch-icon" href="${u('/assets/apple-touch-icon.png')}">
<link rel="alternate" type="application/rss+xml" title="${esc(config.title)}" href="${u('/feed.xml')}">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,600;9..144,700&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap">
<script>try{if(localStorage.getItem('tema')==='gelap')document.documentElement.dataset.tema='gelap'}catch(e){}</script>
<link rel="stylesheet" href="${u('/assets/style.css')}?v=${ASSET_V}">
</head>
<body data-base="${esc(BASE)}">
<a class="skip" href="#isi">Lewati ke isi</a>
<header class="site-header">
  <div class="wrap header-inner">
    <a class="logo" href="${u('/')}" aria-label="${esc(config.title)} — beranda">
      <img src="${u('/assets/logo-144.png')}" alt="" width="48" height="48">
      <span class="logo-text">blog<em>fam</em></span>
    </a>
    <nav id="nav" class="nav">
      ${nav.map(([href, label, key]) => `<a href="${u(href)}"${key === active ? ' aria-current="page"' : ''}>${label}</a>`).join('')}
    </nav>
    <div class="header-tools">
      <button type="button" class="tema-toggle" aria-pressed="false" aria-label="Tema gelap" title="Ganti tema tampilan">
        <svg class="ikon-gelap" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>
        <svg class="ikon-terang" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4.5"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>
      </button>
      <button class="nav-toggle" aria-expanded="false" aria-controls="nav" aria-label="Menu"><span></span><span></span><span></span></button>
    </div>
  </div>
${/* ucapan ada di dalam header yang menempel di atas, jadi tetap terlihat saat halaman digulir */ ''}${ucapanHariIni.map((ucapan) => `<aside class="ucapan"${ucapan.aktif ? '' : ' hidden'} data-mulai="${esc(ucapan.mulai)}" data-sampai="${esc(ucapan.sampai)}" data-tz="${esc(TZ)}" data-id="${esc(`${ucapan.mulai}-${ucapan.judul}`)}" aria-label="Ucapan">
  <div class="wrap ucapan-inner">
    ${ucapan.ikon ? `<span class="ucapan-ikon" aria-hidden="true">${/\.(svg|png|jpe?g|gif|webp)$/i.test(ucapan.ikon) ? `<img src="${esc(/^\/[^/]/.test(ucapan.ikon) ? u(ucapan.ikon) : ucapan.ikon)}" alt="">` : esc(ucapan.ikon)}</span>` : ''}
    <p><strong class="ucapan-judul">${esc(ucapan.judul)}</strong>${ucapan.pesan ? ` <span>${esc(ucapan.pesan)}</span>` : ''}${ucapan.tautan ? ` <a href="${esc(/^\/[^/]/.test(ucapan.tautan) ? u(ucapan.tautan) : ucapan.tautan)}">Baca selengkapnya</a>` : ''}</p>
    <button type="button" class="ucapan-tutup" aria-label="Tutup ucapan">×</button>
  </div>
</aside>`).join('\n')}
</header>
<main id="isi">
${body}
</main>
<footer class="site-footer">
  <div class="wrap footer-inner">
    <div>
      <a class="logo logo-sm" href="${u('/')}"><img src="${u('/assets/logo-144.png')}" alt="" width="36" height="36"><span class="logo-text">blog<em>fam</em></span></a>
      <p><em>${esc(config.tagline)}.</em> Komunitas blogger Indonesia. Setiap tulisan adalah milik penulisnya dan tautannya mengarah ke blog asli.</p>
    </div>
    <div class="footer-meta">
      <p>Diperbarui <time datetime="${NOW.toISOString()}" data-updated>${esc(fmtDateTime(NOW))}</time></p>
      <p><a href="${u('/tentang/')}">Tentang</a> · <a href="${u('/rekor/')}">Rekor MURI</a> · <a href="${u('/anggota/')}">${members.length} anggota</a> · <a href="${u('/feed.xml')}">RSS</a></p>
      <p class="muted">© ${NOW.getFullYear()} ${esc(config.title)}</p>
    </div>
  </div>
</footer>
<script src="${u('/assets/app.js')}?v=${ASSET_V}" defer></script>
</body>
</html>`;
}

// ---------- penulisan berkas ----------
async function writePage(rel, html) {
  const file = path.join(OUT, rel);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, html);
}

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });
await cp(path.join(ROOT, 'assets'), path.join(OUT, 'assets'), { recursive: true });
// Berkas apa adanya (mis. gambar lama wp-content/uploads/...) disalin ke akar situs
if (existsSync(path.join(ROOT, 'static'))) await cp(path.join(ROOT, 'static'), OUT, { recursive: true });
await writeFile(path.join(OUT, '.nojekyll'), '');
if (config.domain && !BASE && !process.env.NO_CNAME) await writeFile(path.join(OUT, 'CNAME'), `${config.domain}\n`);

const perPage = config.postsPerPage || 24;

// Beranda + halaman berikutnya
const pages = Math.max(1, Math.ceil(allPosts.length / perPage));
for (let page = 1; page <= pages; page++) {
  const slice = allPosts.slice((page - 1) * perPage, page * perPage);
  const pathName = page === 1 ? '/' : `/halaman/${page}/`;
  const hero = page === 1 ? `<section class="hero">
  <div class="wrap">
    <p class="eyebrow">${esc(config.tagline)}</p>
    <h1>Tulisan terbaru dari <span>keluarga besar</span> ${esc(config.title)}</h1>
    <p class="lead">${esc(config.description)}</p>
    <ul class="stats">
      <li><strong>${members.length}</strong> anggota</li>
      <li><strong>${allPosts.length}</strong> tulisan</li>
      <li>diperbarui <strong data-rel="${NOW.toISOString()}">${esc(fmtDateTime(NOW))}</strong></li>
    </ul>
  </div>
</section>` : `<section class="hero hero-sm"><div class="wrap"><h1>Tulisan terbaru <span>· halaman ${page}</span></h1></div></section>`;
  const body = `${hero}
<div class="wrap layout">
  <div class="main-col">
    <div class="toolbar">
      <label class="search"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M10 3a7 7 0 0 1 5.6 11.2l4.6 4.6-1.4 1.4-4.6-4.6A7 7 0 1 1 10 3Zm0 2a5 5 0 1 0 0 10 5 5 0 0 0 0-10Z"/></svg><input type="search" id="q" placeholder="Cari judul, penulis, atau topik…" autocomplete="off" aria-label="Cari tulisan"></label>
    </div>
    <div id="results" class="grid" hidden></div>
    <div id="listing">
      ${slice.length ? `<div class="grid">${slice.map((p) => card(p)).join('\n')}</div>` : `<div class="empty"><h2>Belum ada tulisan</h2><p>Feed anggota belum berhasil diambil. Periksa daftar di <code>anggota.json</code>.</p></div>`}
      ${pager(page, pages, '/')}
    </div>
  </div>
  ${sidebar()}
</div>`;
  await writePage(page === 1 ? 'index.html' : `halaman/${page}/index.html`, layout({ pathName, body, active: page === 1 ? 'home' : '', title: page === 1 ? '' : `Halaman ${page}` }));
}

// Direktori anggota
const sortedMembers = [...members].sort((a, b) => (b.lastDate || '').localeCompare(a.lastDate || '') || a.nama.localeCompare(b.nama, 'id'));
await writePage('anggota/index.html', layout({
  title: 'Anggota', pathName: '/anggota/', active: 'anggota',
  description: `Daftar ${members.length} blogger anggota ${config.title}.`,
  body: `<section class="hero hero-sm"><div class="wrap"><h1>Anggota <span>· ${members.length} blogger</span></h1><p class="lead">Kenali para penulis di balik ${esc(config.title)}. Diurutkan dari yang terakhir menulis.</p></div></section>
<div class="wrap">
  <div class="toolbar"><label class="search"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M10 3a7 7 0 0 1 5.6 11.2l4.6 4.6-1.4 1.4-4.6-4.6A7 7 0 1 1 10 3Zm0 2a5 5 0 1 0 0 10 5 5 0 0 0 0-10Z"/></svg><input type="search" id="qm" placeholder="Cari nama anggota atau blog…" autocomplete="off" aria-label="Cari anggota"></label></div>
  <div class="members">
  ${sortedMembers.map((m) => `<a class="member" href="${u(`/anggota/${m.slug}/`)}" data-search="${esc(`${m.nama} ${m.blogs.map((b) => `${b.blog} ${b.url}`).join(' ')}`.toLowerCase())}">
    ${avatar(m, 56)}
    <span class="member-info"><strong>${esc(m.nama)}</strong><span>${esc(m.blogs.map((b) => b.blog).join(' · '))}</span>
    <small>${m.posts.length} tulisan${m.lastDate ? ` · terakhir ${timeTag(m.lastDate)}` : ''}</small></span>
  </a>`).join('\n')}
  </div>
</div>`,
}));

// Halaman tiap anggota (dengan halaman berikutnya bila tulisannya banyak)
for (const m of members) {
  const gagal = status.filter((s) => s.slug === m.slug && !s.ok);
  const mPages = Math.max(1, Math.ceil(m.posts.length / perPage));
  for (let page = 1; page <= mPages; page++) {
  const prefix = `/anggota/${m.slug}/`;
  const pathName = page === 1 ? prefix : `${prefix}halaman/${page}/`;
  const slice = m.posts.slice((page - 1) * perPage, page * perPage);
  await writePage(`${pathName.slice(1)}index.html`, layout({
    title: page === 1 ? m.nama : `${m.nama} — halaman ${page}`, pathName, active: 'anggota',
    description: m.bio || `Tulisan terbaru ${m.nama} di ${m.blogs.map((b) => b.blog).join(' dan ')}.`,
    body: `<section class="hero hero-sm profile"><div class="wrap profile-inner">
  ${avatar(m, 96)}
  <div>
    <p class="eyebrow"><a href="${u('/anggota/')}">← Semua anggota</a></p>
    <h1>${esc(m.nama)}</h1>
    ${m.blogs.length === 1 ? `<p class="lead"><a href="${esc(m.url)}" target="_blank" rel="noopener">${esc(m.blog)}</a>${m.blogs[0].host ? ` <span class="muted">· ${esc(m.blogs[0].host)}</span>` : ''}</p>` : ''}
    ${m.bio ? `<p>${esc(m.bio)}</p>` : ''}
    ${m.blogs.length === 1
      ? `<p class="profile-links"><a class="btn" href="${esc(m.url)}" target="_blank" rel="noopener">Kunjungi blog</a> <a class="btn btn-ghost" href="${esc(m.feed)}" target="_blank" rel="noopener">Feed</a></p>`
      : `<ul class="blog-list">${m.blogs.map((b) => `<li><a class="blog-nama" href="${esc(b.url)}" target="_blank" rel="noopener">${esc(b.blog)}</a>${b.host ? ` <span class="muted">· ${esc(b.host)}</span>` : ''} <a class="blog-feed" href="${esc(b.feed)}" target="_blank" rel="noopener">Feed</a></li>`).join('')}</ul>`}
    ${gagal.map((st) => `<p class="notice">Feed ${m.blogs.length > 1 ? `${esc(st.blog)} ` : 'blog ini '}sedang tidak bisa diambil: ${esc(st.error)}.${st.count ? ' Menampilkan data terakhir yang tersimpan.' : ''}</p>`).join('')}
  </div>
</div></section>
<div class="wrap">
  ${m.posts.length ? `<p class="count">${m.posts.length} tulisan${mPages > 1 ? ` · halaman ${page} dari ${mPages}` : ''}</p><div class="grid">${slice.map((p) => card(p, { showAuthor: false })).join('\n')}</div>${pager(page, mPages, prefix)}` : '<div class="empty"><p>Belum ada tulisan yang bisa ditampilkan.</p></div>'}
</div>`,
  }));
  }
}

// Profil lama -> profil baru
for (const m of members) for (const old of m.alias) {
  if (memberBySlug.has(old)) continue;
  const to = u(`/anggota/${m.slug}/`);
  await writePage(`anggota/${old}/index.html`, `<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><title>Dialihkan…</title><link rel="canonical" href="${esc(abs(`/anggota/${m.slug}/`))}"><meta name="robots" content="noindex"><meta http-equiv="refresh" content="0; url=${esc(to)}"></head><body><p>Profil ini pindah ke <a href="${esc(to)}">${esc(m.nama)}</a>.</p></body></html>`);
}

// Halaman konten statis: content/a/b.html -> /a/b/
// Baris pertama boleh berisi <!-- title: Judul Halaman -->
const contentRoot = path.join(ROOT, 'content');
const contentPages = [];
async function walk(dir) {
  for (const ent of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) await walk(full);
    else if (ent.name.endsWith('.html')) contentPages.push(path.relative(contentRoot, full).replace(/\\/g, '/').replace(/\.html$/, ''));
  }
}
if (existsSync(contentRoot)) await walk(contentRoot);
const contentTitles = new Map();
for (const rel of contentPages) {
  const raw = await readFile(path.join(contentRoot, `${rel}.html`), 'utf8');
  contentTitles.set(rel, raw.match(/<!--\s*title:\s*(.*?)\s*-->/)?.[1] || rel.split('/').pop());
}
for (const rel of contentPages.sort()) {
  let html = await readFile(path.join(contentRoot, `${rel}.html`), 'utf8');
  html = html.replace(/<!--\s*title:.*?-->\s*/, '')
    .replaceAll('{{title}}', esc(config.title)).replaceAll('{{base}}', BASE)
    .replaceAll('{{joinUrl}}', esc(config.joinUrl || '#')).replaceAll('{{members}}', String(members.length))
    .replaceAll('{{posts}}', allPosts.length.toLocaleString('id-ID'));
  const title = contentTitles.get(rel);
  const parts = rel.split('/');
  const crumbs = parts.slice(0, -1).map((_, i) => {
    const r = parts.slice(0, i + 1).join('/');
    return `<a href="${u(`/${r}/`)}">${esc(contentTitles.get(r) || parts[i])}</a>`;
  });
  // Halaman anak (mis. /buku/... di bawah /buku/)
  const children = contentPages.filter((r) => r.startsWith(`${rel}/`) && r.split('/').length === parts.length + 1);
  await writePage(`${rel}/index.html`, layout({
    title, pathName: `/${rel}/`, active: parts[0] === 'rekor' ? 'arsip' : parts[0],
    sidebar: rel !== 'gabung',
    body: `<section class="hero hero-sm"><div class="wrap">${crumbs.length ? `<p class="eyebrow crumbs">${crumbs.join(' / ')}</p>` : ''}<h1>${esc(title)}</h1></div></section>
<div class="wrap prose">${html}${children.length && !children.some((r) => html.includes(`/${r}/`)) ? `<ul class="child-list">${children.map((r) => `<li><a href="${u(`/${r}/`)}">${esc(contentTitles.get(r))}</a></li>`).join('')}</ul>` : ''}</div>`,
  }));
}

// Alamat tulisan lama blogfam.com/<slug>/ -> tulisan asli di blog anggota
const alihkanFile = path.join(ROOT, 'data', 'alihkan.json');
let redirects = 0;
if (existsSync(alihkanFile)) {
  const map = JSON.parse(await readFile(alihkanFile, 'utf8'));
  for (const [slug, target] of Object.entries(map)) {
    const to = safeUrl(target);
    if (!to || !/^[a-z0-9%_-]+$/i.test(slug) || existsSync(path.join(OUT, slug))) continue;
    await writePage(`${slug}/index.html`, `<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><title>Dialihkan…</title><link rel="canonical" href="${esc(to)}"><meta name="robots" content="noindex"><meta http-equiv="refresh" content="0; url=${esc(to)}"></head><body><p>Tulisan ini sekarang ada di <a href="${esc(to)}">${esc(to)}</a>.</p></body></html>`);
    redirects++;
  }
}

// 404
await writePage('404.html', layout({
  title: 'Halaman tidak ditemukan', pathName: '/404.html', noindex: true,
  body: `<section class="hero"><div class="wrap"><p class="eyebrow">404</p><h1>Halaman ini <span>tidak ditemukan</span></h1><p class="lead">Mungkin tautannya sudah berubah. Kembali ke <a href="${u('/')}">beranda</a> untuk membaca tulisan terbaru.</p></div></section>`,
}));

// Feed gabungan
const rssItems = allPosts.slice(0, 50).map((p) => {
  const m = memberBySlug.get(p.member);
  return `<item>
<title>${esc(p.title)}</title>
<link>${esc(p.link)}</link>
<guid isPermaLink="true">${esc(p.link)}</guid>
${p.date ? `<pubDate>${new Date(p.date).toUTCString()}</pubDate>` : ''}
<dc:creator>${esc(m?.nama || '')}</dc:creator>
<description>${esc(p.excerpt)}</description>
${(p.tags || []).map((t) => `<category>${esc(t)}</category>`).join('')}
</item>`;
}).join('\n');
await writeFile(path.join(OUT, 'feed.xml'), (`<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:atom="http://www.w3.org/2005/Atom">
<channel>
<title>${esc(config.title)}</title>
<link>${esc(abs('/'))}</link>
<atom:link href="${esc(abs('/feed.xml'))}" rel="self" type="application/rss+xml"/>
<description>${esc(config.description)}</description>
<language>${esc(config.language || 'id')}</language>
<lastBuildDate>${NOW.toUTCString()}</lastBuildDate>
${rssItems}
</channel>
</rss>
`).replace(/\bblogfam\b/gi, 'blogfam'));

// Data JSON (pencarian & cadangan untuk build berikutnya)
await writeFile(path.join(OUT, 'posts.json'), JSON.stringify({
  updated: NOW.toISOString(),
  members: members.map(({ slug, nama, blog, url, avatar: av, blogs }) => ({ slug, nama, blog, url, avatar: av, blogs: blogs.map(({ blog: bl, url: bu, host }) => ({ blog: bl, url: bu, host })) })),
  posts: allPosts,
  status,
}));

// Sitemap
const urls = ['/', '/anggota/', ...contentPages.map((r) => `/${r}/`), ...members.map((m) => `/anggota/${m.slug}/`)];
for (let n = 2; n <= pages; n++) urls.push(`/halaman/${n}/`);
await writeFile(path.join(OUT, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((p) => `<url><loc>${esc(abs(p))}</loc><lastmod>${NOW.toISOString()}</lastmod></url>`).join('\n')}
</urlset>
`);
await writeFile(path.join(OUT, 'robots.txt'), `User-agent: *\nAllow: /\nSitemap: ${abs('/sitemap.xml')}\n`);

const failed = status.filter((s) => !s.ok).length;
console.log(`Selesai: ${allPosts.length} tulisan dari ${members.length} anggota, ${pages} halaman beranda, ${contentPages.length} halaman statis, ${redirects} alamat lama dialihkan, ${failed} feed gagal → ${path.relative(ROOT, OUT)}/`);
