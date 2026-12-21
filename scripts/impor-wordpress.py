#!/usr/bin/env python3
"""Impor satu kali dari dump SQL WordPress blogfam.com (FeedWordPress).

Menghasilkan:
  data/arsip.json      tulisan lama anggota (judul, tautan asli, tanggal, cuplikan, gambar, label)
  data/alihkan.json    alamat lama blogfam.com/<slug>/ -> tautan tulisan asli
  content/...          halaman statis lama (Ngoblog, Buku, Rekor, Lomba)

Tidak membaca tabel pengguna, email, atau kata sandi.
Pemakaian:  python3 scripts/impor-wordpress.py dump.sql
"""
import collections, html, json, os, re, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TABLES = {'wp_posts', 'wp_postmeta', 'wp_terms', 'wp_term_taxonomy', 'wp_term_relationships'}

# feed_id FeedWordPress (wp_links.link_id) -> slug anggota di anggota.json
FEED_TO_MEMBER = {
    '1': 'suarane', '17': 'suarane', '2': 'salmanbiroe', '3': 'bluepacker', '5': 'daengbattala',
    '6': 'bisotisme', '7': 'ngecuprus', '8': 'serambirumahkita', '9': 'tuteh', '11': 'i-rara',
    '12': 'nunikutami', '13': 'iwok', '15': 'michael', '16': 'journeysofjoys',
}
# Tulisan tanpa feed_id: pakai penulis WordPress-nya
AUTHOR_TO_MEMBER = {'18': 'michael', '15': 'bisotisme'}


def parse_values(s, i):
    rows, n = [], len(s)
    while i < n:
        while s[i] in ' \n\r\t,':
            i += 1
        if s[i] == ';':
            return rows
        i += 1
        row = []
        while True:
            while s[i] in ' \n\r\t':
                i += 1
            if s[i] == "'":
                i += 1
                buf = []
                while True:
                    c = s[i]
                    if c == '\\':
                        nx = s[i + 1]
                        buf.append({'n': '\n', 'r': '\r', 't': '\t', '0': '\0', 'Z': '\x1a'}.get(nx, nx))
                        i += 2
                    elif c == "'":
                        if s[i + 1] == "'":
                            buf.append("'")
                            i += 2
                        else:
                            i += 1
                            break
                    else:
                        buf.append(c)
                        i += 1
                row.append(''.join(buf))
            else:
                j = i
                while s[j] not in ',)':
                    j += 1
                tok = s[i:j].strip()
                row.append(None if tok == 'NULL' else tok)
                i = j
            while s[i] in ' \n\r\t':
                i += 1
            if s[i] == ',':
                i += 1
                continue
            i += 1
            break
        rows.append(row)
    return rows


def load(path):
    txt = open(path, encoding='utf-8', errors='replace').read()
    data = {}
    for m in re.finditer(r"^INSERT INTO `([^`]+)` \(([^)]*)\) VALUES\s*", txt, re.M):
        t = m.group(1)
        if t not in TABLES:
            continue
        cols = [c.strip(' `') for c in m.group(2).split(',')]
        for r in parse_values(txt, m.end()):
            data.setdefault(t, []).append(dict(zip(cols, r)))
    return data


def strip_html(s):
    s = re.sub(r'<(script|style|audio|video|iframe|figure|noscript)[\s\S]*?</\1>', ' ', s or '', flags=re.I)
    s = re.sub(r'<!--[\s\S]*?-->', ' ', s)
    s = re.sub(r'<[^>]+>', ' ', s)
    s = html.unescape(s)
    s = re.sub(r'\[(…|&hellip;|\.\.\.)\]', '', s)
    return re.sub(r'\s+', ' ', s).strip()


def truncate(s, n=240):
    if len(s) <= n:
        return s
    cut = s[:n]
    sp = cut.rfind(' ')
    return (cut[:sp] if sp > n * 0.6 else cut).rstrip(' ,.;:–—-') + '…'


IMG_EXT = re.compile(r'\.(jpe?g|png|gif|webp|avif)(\?|$)', re.I)


def first_image(content, enclosure):
    if enclosure and IMG_EXT.search(enclosure.split('\n')[0]):
        u = enclosure.split('\n')[0].strip()
        if u.startswith('http'):
            return u
    for m in re.finditer(r'<img[^>]+src=["\']([^"\']+)["\']', content or '', re.I):
        u = html.unescape(m.group(1))
        if u.startswith('http') and not re.search(r'feeds\.(feedburner|wordpress)|stats\.wordpress|pixel|gravatar|emoji|blank\.gif|tracker', u):
            return re.sub(r'/s72(-c)?/', '/w480-h300-c/', u)
    return ''


# ---------- halaman statis ----------
def autop(s):
    s = s.replace('\r', '')
    s = re.sub(r'</?div[^>]*>', '\n', s)
    s = re.sub(r'<center>([\s\S]*?)</center>', r'\n<p class="center">\1</p>\n', s)
    s = re.sub(r'(&nbsp;\s*)+', '\n', s)
    # URL YouTube sendirian di satu baris -> video tertanam
    def yt(m):
        vid = m.group(1)
        return f'\n<div class="video"><iframe src="https://www.youtube-nocookie.com/embed/{vid}" title="Video YouTube" loading="lazy" allow="accelerometer; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe></div>\n'
    s = re.sub(r'^\s*https?://(?:www\.)?(?:youtube\.com/watch\?v=|youtu\.be/)([\w-]{6,})\S*\s*$', yt, s, flags=re.M)
    out = []
    for block in re.split(r'\n\s*\n+', s):
        b = block.strip()
        if not b:
            continue
        if re.match(r'^<(p|h\d|ul|ol|div|blockquote|table|figure)\b', b, re.I):
            out.append(b)
        else:
            lines = [ln.strip() for ln in b.split('\n') if ln.strip()]
            out.append('<p>' + '<br>\n'.join(lines) + '</p>')
    return '\n\n'.join(out)


def localize(s):
    # Tautan & gambar blogfam.com -> alamat relatif di situs baru
    s = re.sub(r'https?://(?:www\.)?blogfam\.com(/[^"\'\s<>]*)?', lambda m: '{{base}}' + (m.group(1) or '/'), s)
    s = re.sub(r'\s(width|height|border)="[^"]*"', '', s)
    s = re.sub(r'\sclass="(alignnone|aligncenter|alignleft|alignright|size-\w+|wp-image-\d+|\s)+"', '', s)
    s = s.replace('<img ', '<img loading="lazy" ')
    return s


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    db = load(sys.argv[1])
    posts = db['wp_posts']
    meta = collections.defaultdict(dict)
    for m in db['wp_postmeta']:
        meta[m['post_id']].setdefault(m['meta_key'], m['meta_value'])

    terms = {t['term_id']: html.unescape(t['name']) for t in db['wp_terms']}
    tax = {t['term_taxonomy_id']: t for t in db['wp_term_taxonomy']}
    tags = collections.defaultdict(list)
    for r in db['wp_term_relationships']:
        t = tax.get(r['term_taxonomy_id'])
        if t and t['taxonomy'] == 'post_tag':
            tags[r['object_id']].append(terms.get(t['term_id'], ''))

    arsip, alihkan, seen = [], {}, set()
    for p in posts:
        if p['post_type'] != 'post' or p['post_status'] != 'publish':
            continue
        m = meta[p['ID']]
        member = FEED_TO_MEMBER.get(m.get('syndication_feed_id') or '') or AUTHOR_TO_MEMBER.get(p['post_author'])
        link = (m.get('syndication_permalink') or '').strip()
        if not member or not link.startswith('http'):
            continue
        key = re.sub(r'^https?://(www\.)?', '', link).rstrip('/')
        if key in seen:
            continue
        seen.add(key)
        date = p['post_date_gmt']
        iso = None if not date or date.startswith('0000') else date.replace(' ', 'T') + '.000Z'
        excerpt = strip_html(p['post_excerpt']) or strip_html(p['post_content'])
        arsip.append({
            'id': link,
            'title': strip_html(p['post_title']) or '(Tanpa judul)',
            'link': link,
            'date': iso,
            'excerpt': truncate(excerpt),
            'image': first_image(p['post_content'], m.get('enclosure')),
            'tags': [t for t in tags[p['ID']] if t][:4],
            'member': member,
        })
        if p['post_name']:
            alihkan[p['post_name']] = link
    arsip.sort(key=lambda x: x['date'] or '', reverse=True)

    os.makedirs(os.path.join(ROOT, 'data'), exist_ok=True)
    with open(os.path.join(ROOT, 'data', 'arsip.json'), 'w', encoding='utf-8') as f:
        json.dump(arsip, f, ensure_ascii=False, separators=(',', ':'))
    with open(os.path.join(ROOT, 'data', 'alihkan.json'), 'w', encoding='utf-8') as f:
        json.dump(dict(sorted(alihkan.items())), f, ensure_ascii=False, indent=0)

    # Halaman: susun jalur dari post_parent
    pages = {p['ID']: p for p in posts if p['post_type'] == 'page' and p['post_status'] == 'publish'}

    def page_path(p):
        parts = [p['post_name']]
        while p['post_parent'] != '0' and p['post_parent'] in pages:
            p = pages[p['post_parent']]
            parts.insert(0, p['post_name'])
        return '/'.join(parts)

    n = 0
    for p in pages.values():
        body = (p['post_content'] or '').strip()
        if not body:
            continue
        rel = page_path(p)
        title = html.unescape(p['post_title']).strip()
        if title.isupper():
            title = title.title()
        file = os.path.join(ROOT, 'content', rel + '.html')
        os.makedirs(os.path.dirname(file), exist_ok=True)
        with open(file, 'w', encoding='utf-8') as f:
            f.write(f'<!-- title: {title} -->\n' + localize(autop(body)) + '\n')
        n += 1

    by_member = collections.Counter(a['member'] for a in arsip)
    print(f'{len(arsip)} tulisan arsip, {len(alihkan)} alamat lama, {n} halaman')
    for k, v in by_member.most_common():
        print(f'  {k}: {v}')


if __name__ == '__main__':
    main()
