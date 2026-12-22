(() => {
  const BASE = document.body.dataset.base || '';

  // Ucapan terjadwal: tampil hanya pada tanggalnya (WIB) dan bila belum ditutup pengunjung
  document.querySelectorAll('.ucapan').forEach((uc) => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: uc.dataset.tz || 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    let closed = false;
    try { closed = (localStorage.getItem('ucapan-tutup') || '').split('|').includes(uc.dataset.id); } catch {}
    if (closed || today < uc.dataset.mulai || today > uc.dataset.sampai) { uc.remove(); return; }
    uc.hidden = false; // ucapan "besok" yang disiapkan build sebelumnya kini sudah waktunya
    uc.querySelector('.ucapan-tutup')?.addEventListener('click', () => {
      try {
        const list = (localStorage.getItem('ucapan-tutup') || '').split('|').filter(Boolean).slice(-20);
        localStorage.setItem('ucapan-tutup', [...list, uc.dataset.id].join('|'));
      } catch {}
      uc.remove();
    });
  });

  // Tinggi header (termasuk ucapan yang menempel) untuk kolom samping dan lompatan ke tautan #
  const header = document.querySelector('.site-header');
  const setHeaderH = () => header && document.documentElement.style.setProperty('--header-h', `${header.offsetHeight}px`);
  setHeaderH();
  if (header && 'ResizeObserver' in window) new ResizeObserver(setHeaderH).observe(header);

  // Tulisan hari ini: tampilkan hanya yang bertanggal hari ini (WIB)
  document.querySelectorAll('.box-hari-ini').forEach((box) => {
    const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: box.dataset.tz || 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' });
    const today = fmt.format(new Date());
    box.querySelectorAll('li[data-date]').forEach((li) => { if (fmt.format(new Date(li.dataset.date)) !== today) li.remove(); });
    box.querySelector('.today-empty').hidden = !!box.querySelector('li');
  });

  // Tombol "Salin kode" (logo untuk blog anggota)
  document.querySelectorAll('.btn-salin').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const box = document.querySelector(btn.dataset.salin);
      if (!box) return;
      try { await navigator.clipboard.writeText(box.value); } catch { box.select(); document.execCommand('copy'); }
      const label = btn.textContent;
      btn.textContent = 'Tersalin ✓';
      setTimeout(() => { btn.textContent = label; }, 2000);
    });
  });

  // Menu ponsel
  // Tombol tema terang/gelap (pilihan disimpan di perangkat)
  const temaBtn = document.querySelector('.tema-toggle');
  const root = document.documentElement;
  const setTema = (gelap) => {
    if (gelap) root.dataset.tema = 'gelap'; else delete root.dataset.tema;
    temaBtn?.setAttribute('aria-pressed', String(gelap));
    try { localStorage.setItem('tema', gelap ? 'gelap' : 'terang'); } catch {}
  };
  temaBtn?.setAttribute('aria-pressed', String(root.dataset.tema === 'gelap'));
  temaBtn?.addEventListener('click', () => setTema(root.dataset.tema !== 'gelap'));

  const toggle = document.querySelector('.nav-toggle');
  const nav = document.getElementById('nav');
  toggle?.addEventListener('click', () => {
    const open = toggle.getAttribute('aria-expanded') !== 'true';
    toggle.setAttribute('aria-expanded', String(open));
    nav.classList.toggle('open', open);
  });

  // Waktu relatif ("3 jam lalu")
  const rtf = new Intl.RelativeTimeFormat('id', { numeric: 'auto' });
  const rel = (iso) => {
    const diff = (new Date(iso) - Date.now()) / 1000;
    const steps = [[60, 'second'], [3600, 'minute'], [86400, 'hour'], [604800, 'day'], [2629800, 'week'], [31557600, 'month'], [Infinity, 'year']];
    const div = { second: 1, minute: 60, hour: 3600, day: 86400, week: 604800, month: 2629800, year: 31557600 };
    for (const [lim, unit] of steps) if (Math.abs(diff) < lim) return rtf.format(Math.round(diff / div[unit]), unit);
    return '';
  };
  const refreshTimes = (root = document) => {
    root.querySelectorAll('time[datetime]').forEach((t) => {
      const age = Date.now() - new Date(t.dateTime);
      if (age < 7 * 864e5) t.textContent = rel(t.dateTime);
    });
    root.querySelectorAll('[data-rel]').forEach((el) => { el.textContent = rel(el.dataset.rel); });
  };
  refreshTimes();

  // Foto penulis yang gagal dimuat atau terlalu kecil (akan tampak pecah) diganti inisial
  const fixAvatar = (img) => {
    const need = img.width * (window.devicePixelRatio || 1);
    const bad = !img.naturalWidth || img.naturalWidth < Math.min(need, 96) * 0.75;
    if (!bad || !img.dataset.initials) return;
    const s = document.createElement('span');
    s.className = 'avatar avatar-i';
    s.textContent = img.dataset.initials;
    s.style.cssText = `--h:${img.dataset.h};width:${img.width}px;height:${img.height}px`;
    img.replaceWith(s);
  };
  const watchAvatars = (root = document) => root.querySelectorAll('img.avatar').forEach((img) => {
    if (img.complete) fixAvatar(img); else { img.addEventListener('load', () => fixAvatar(img)); img.addEventListener('error', () => fixAvatar(img)); }
  });
  watchAvatars();

  // Gambar lama yang belum tersedia disembunyikan
  document.querySelectorAll('.prose img').forEach((img) => {
    const hide = () => { img.style.display = 'none'; };
    if (img.complete && !img.naturalWidth) hide(); else img.addEventListener('error', hide);
  });

  const esc = (s = '') => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // "blogfam" huruf kecil, kecuali di awal kalimat ("Blogfam"); blogfam.com tetap huruf kecil
  // Nama blog untuk tulisan (anggota bisa punya beberapa blog; dicocokkan lewat domain)
  const blogNama = (p) => {
    const blogs = p.m?.blogs || [];
    let h = ''; try { h = new URL(p.link).host.replace(/^www\./, '').toLowerCase(); } catch {}
    return (blogs.find((b) => b.host && (h === b.host || h.endsWith(`.${b.host}`))) || blogs[0] || p.m || {}).blog || '';
  };
  const bf = (s) => s.replace(/\bblogfam\b/gi, (m, off, str) => {
    const kapital = /(^|[.!?…]["'”’)\]]*\s+)["'“‘(\[]*$/.test(str.slice(0, off).trimStart()) && !/^\.[a-z]/i.test(str.slice(off + m.length));
    return `<strong class="bf">${kapital ? 'Blogfam' : 'blogfam'}</strong>`;
  });
  const norm = (s = '') => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');

  // Cari anggota (halaman /anggota/)
  const qm = document.getElementById('qm');
  qm?.addEventListener('input', () => {
    const q = norm(qm.value.trim());
    document.querySelectorAll('.member').forEach((el) => { el.hidden = q && !el.dataset.search.includes(q); });
  });

  // Cari tulisan (beranda) — memakai posts.json
  const q = document.getElementById('q');
  if (!q) return;
  const results = document.getElementById('results');
  const listing = document.getElementById('listing');
  let data = null; let loading = null;
  const load = () => loading ||= fetch(`${BASE}/posts.json`).then((r) => r.json()).then((d) => {
    const members = new Map(d.members.map((m) => [m.slug, m]));
    data = d.posts.map((p) => ({ ...p, m: members.get(p.member), hay: norm(`${p.title} ${p.excerpt} ${(p.tags || []).join(' ')} ${members.get(p.member)?.nama || ''} ${(members.get(p.member)?.blogs || []).map((b) => b.blog).join(' ') || members.get(p.member)?.blog || ''}`) }));
  });
  const fmt = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });
  const hue = (s) => { let h = 0; for (const c of s) h = (h * 31 + c.codePointAt(0)) % 360; return h; };
  const ini = (n) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  const av = (m) => m.avatar
    ? `<img class="avatar" src="${esc(m.avatar)}" alt="" width="28" height="28" loading="lazy" referrerpolicy="no-referrer">`
    : `<span class="avatar avatar-i" style="--h:${hue(m.nama)};width:28px;height:28px">${esc(ini(m.nama))}</span>`;
  const avImg = (m) => m.avatar ? av(m).replace('<img ', `<img data-initials="${esc(ini(m.nama))}" data-h="${hue(m.nama)}" `) : av(m);
  const card = (p) => `<article class="card${p.image ? ' has-img' : ''}">
    ${p.image ? `<a class="thumb" href="${esc(p.link)}" target="_blank" rel="noopener" tabindex="-1" aria-hidden="true"><img src="${esc(p.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.closest('.thumb').remove()"></a>` : ''}
    <div class="card-body">
      ${p.m ? `<a class="byline" href="${BASE}/anggota/${p.m.slug}/">${avImg(p.m)}<span><strong>${esc(p.m.nama)}</strong><small>${esc(blogNama(p))}</small></span></a>` : ''}
      <h2 class="card-title"><a href="${esc(p.link)}" target="_blank" rel="noopener">${bf(esc(p.title))}</a></h2>
      ${p.excerpt ? `<p class="excerpt">${bf(esc(p.excerpt))}</p>` : ''}
      <div class="meta">${p.date ? `<time datetime="${p.date}">${fmt.format(new Date(p.date))}</time>` : ''}</div>
    </div></article>`;

  const run = () => {
    const terms = norm(q.value.trim()).split(/\s+/).filter(Boolean);
    if (!terms.length) { results.hidden = true; listing.hidden = false; return; }
    if (!data) { load().then(run); return; }
    const hits = data.filter((p) => terms.every((t) => p.hay.includes(t))).slice(0, 60);
    results.innerHTML = hits.length ? hits.map(card).join('') : `<div class="empty no-result"><p>Tidak ada tulisan yang cocok dengan “${esc(q.value)}”.</p></div>`;
    refreshTimes(results);
    watchAvatars(results);
    results.hidden = false; listing.hidden = true;
  };
  let t;
  q.addEventListener('focus', load, { once: true });
  q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(run, 120); });
})();
