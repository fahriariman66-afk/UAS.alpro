/* ===== config.js ===== */
// Konfigurasi Supabase. Pakai ANON key saja (jangan service_role). Kunci ini terlihat di browser,
// jadi keamanan data diatur lewat Row Level Security di Supabase (lihat README).
const CONFIG = {
  SUPABASE_URL: 'https://dhkifgdoisbjkhlxcuip.supabase.co',        // contoh: https://xxxx.supabase.co
  SUPABASE_ANON_KEY: 'sb_publishable_TCl1cceq-vOXGxCCJbzAng_fQimJWWN',
  TABLE: 'iot_logs',
  POLL_MS: 15000,
  LIMIT: 2000,
}


/* ===== lib.js ===== */
const EVENTS = ['SYSTEM_START', 'MODE_CHANGED', 'MOTION_DETECTED', 'ACCESS_DENIED']
const TS_COLUMNS = ['created_at', 'timestamp', 'inserted_at', 'time', 'date']
const S = { loading: true, rows: [], ts: null, error: null, at: null }
const db = CONFIG.SUPABASE_URL && CONFIG.SUPABASE_ANON_KEY ? window.supabase.createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY) : null

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const fmt = (d) => (d ? d.toLocaleString('id-ID') : '—')
const isRfid = (r) => Boolean(r.uid)
const resultOf = (r) => (r.event_type === 'ACCESS_DENIED' ? 'Denied' : 'Granted')
const inRange = (r, from, to) => {
  if (!from && !to) return true
  if (!r._t) return false
  const t = r._t.getTime()
  return (!from || t >= new Date(from + 'T00:00:00').getTime()) && (!to || t <= new Date(to + 'T23:59:59').getTime())
}
function bucket(rows, unit = 'hour') {
  const m = new Map()
  for (const r of rows) {
    if (!r._t) continue
    const d = new Date(r._t); d.setMinutes(0, 0, 0); if (unit === 'day') d.setHours(0)
    const k = d.getTime()
    const b = m.get(k) ?? { k, motion: 0, denied: 0, rfid: 0,
      label: d.toLocaleString('id-ID', unit === 'day' ? { day: '2-digit', month: 'short' } : { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) }
    if (r.event_type === 'MOTION_DETECTED') b.motion++
    if (r.event_type === 'ACCESS_DENIED') b.denied++
    if (isRfid(r)) b.rfid++
    m.set(k, b)
  }
  return [...m.values()].sort((a, b) => a.k - b.k)
}
const modeOf = (rows) => rows.find((r) => r.system_state)?.system_state ?? null
const modeTone = (s) => (!s ? 'gray' : /^armed/i.test(s) ? 'green' : /disarm/i.test(s) ? 'gray' : 'yellow')
const fresh = (r, sec) => Boolean(r?._t) && Date.now() - r._t.getTime() < sec * 1000
function pirState(rows) {
  if (!rows.length) return { tone: 'gray', label: 'Belum ada data' }
  return fresh(rows.find((x) => x.event_type === 'MOTION_DETECTED'), 30) ? { tone: 'red', label: 'Motion Detected' } : { tone: 'green', label: 'No Motion' }
}
function rfidState(rows) {
  if (!rows.length) return { tone: 'gray', label: 'Belum ada data' }
  const r = rows.find(isRfid)
  return fresh(r, 15) ? { tone: r.event_type === 'ACCESS_DENIED' ? 'red' : 'green', label: 'Card Detected' } : { tone: 'yellow', label: 'Waiting for Card' }
}
// Hanya status yang benar-benar bisa diturunkan dari iot_logs. WiFi/Blynk/koneksi ESP32 tidak dikirim ke database.
function deviceInfo() {
  const { rows, error, at, ts, loading } = S
  const card = rows.find(isRfid), motion = rows.find((r) => r.event_type === 'MOTION_DETECTED'), boot = rows.find((r) => r.event_type === 'SYSTEM_START')
  const na = [['Catatan', 'Status ini tidak dikirim ke tabel ' + CONFIG.TABLE]]
  return [
    { key: 'esp32', name: 'ESP32', tone: 'gray', label: rows.length ? 'Status tidak dikirim' : 'Belum ada data',
      info: [['Aktivitas terakhir', fmt(rows[0]?._t)], ['Boot terakhir (SYSTEM_START)', fmt(boot?._t)], ['Total event', rows.length]] },
    { key: 'rfid', name: 'RFID RC522', ...rfidState(rows), info: [['UID terakhir', card?.uid ?? '—'], ['Waktu', fmt(card?._t)], ['Total aktivitas', rows.filter(isRfid).length]] },
    { key: 'pir', name: 'PIR Sensor', ...pirState(rows), info: [['Gerakan terakhir', fmt(motion?._t)], ['Total gerakan', rows.filter((r) => r.event_type === 'MOTION_DETECTED').length]] },
    { key: 'wifi', name: 'WiFi', tone: 'gray', label: 'Tidak tersedia', info: na },
    { key: 'blynk', name: 'Blynk', tone: 'gray', label: 'Tidak tersedia', info: na },
    { key: 'supabase', name: 'Supabase', tone: error ? 'red' : loading ? 'gray' : 'green', label: error ? 'Error' : loading ? 'Menghubungkan' : 'Connected',
      info: [['Tabel', CONFIG.TABLE], ['Kolom waktu', ts ?? 'Belum terdeteksi'], ['Baris dimuat', rows.length], ['Pembaruan terakhir', fmt(at)]] },
  ]
}
async function load() {
  if (!db) { S.loading = false; S.error = 'ENV'; return render() }
  const probe = await db.from(CONFIG.TABLE).select('*').limit(1) // cek struktur kolom dulu
  if (probe.error) { S.loading = false; S.error = probe.error.message; return render() }
  const sample = probe.data[0]
  const ts = sample ? TS_COLUMNS.find((c) => c in sample) ?? null : null
  const order = ts ?? (sample && 'id' in sample ? 'id' : null)
  let q = db.from(CONFIG.TABLE).select('*').limit(CONFIG.LIMIT)
  if (order) q = q.order(order, { ascending: false })
  const { data, error } = await q
  Object.assign(S, { loading: false, ts, error: error?.message ?? null, at: new Date(),
    rows: (data ?? []).map((r) => ({ ...r, _t: ts && r[ts] ? new Date(r[ts]) : null })) })
  render()
}


/* ===== ui.js ===== */
const TONES = {
  green: 'bg-emerald-500/15 text-emerald-400 ring-emerald-500/30', red: 'bg-rose-500/15 text-rose-400 ring-rose-500/30',
  yellow: 'bg-amber-500/15 text-amber-400 ring-amber-500/30', gray: 'bg-slate-500/15 text-slate-400 ring-slate-500/30' }
const EV_TONE = { SYSTEM_START: 'gray', MODE_CHANGED: 'yellow', MOTION_DETECTED: 'red', ACCESS_DENIED: 'red' }
const INPUT = 'rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none focus:border-sky-500'
const Ico = (n, c = 'size-5') => `<i data-lucide="${n}" class="${c}"></i>`
const Badge = (tone, text) => `<span class="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium ring-1 ${TONES[tone]}"><i class="size-1.5 rounded-full bg-current"></i>${esc(text)}</span>`
const EventBadge = (t) => Badge(EV_TONE[t] ?? 'gray', t ?? 'UNKNOWN')
const Card = (title, body, { action = '', cls = '' } = {}) => `<section class="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 ${cls}">${title || action ? `<div class="mb-4 flex items-center justify-between gap-3"><h2 class="text-sm font-semibold text-slate-200">${title}</h2>${action}</div>` : ''}${body}</section>`
const StatCard = (icon, label, value, tone = 'gray', hint = '') => Card('', `<div class="flex items-start justify-between gap-3"><div><p class="text-sm text-slate-400">${label}</p><p class="mt-2 text-2xl font-semibold tracking-tight">${esc(value)}</p>${hint ? `<p class="mt-1 text-xs text-slate-500">${hint}</p>` : ''}</div><span class="rounded-xl p-2.5 ring-1 ${TONES[tone]}">${Ico(icon)}</span></div>`)
const Empty = (title = 'Belum ada data', text = 'Data akan muncul setelah perangkat mengirim log ke tabel iot_logs.') => `<div class="flex flex-col items-center gap-2 py-12 text-center">${Ico('inbox', 'size-8 text-slate-600')}<p class="font-medium text-slate-300">${title}</p><p class="max-w-sm text-sm text-slate-500">${text}</p></div>`
const Notice = (title, html) => `<div class="flex gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-200">${Ico('alert-triangle', 'mt-0.5 size-4 shrink-0')}<div><p class="font-medium">${title}</p><div class="mt-1 text-amber-200/80">${html}</div></div></div>`
const Field = (label, inner) => `<label class="flex flex-col gap-1 text-xs text-slate-400">${label}${inner}</label>`
const DateRange = (f) => Field('Dari tanggal', `<input id="from" type="date" data-f="from" class="${INPUT}" value="${esc(f.from)}">`) + Field('Sampai tanggal', `<input id="to" type="date" data-f="to" class="${INPUT}" value="${esc(f.to)}">`)
const Select = (label, key, value, options) => Field(label, `<select id="${key}" data-f="${key}" class="${INPUT}"><option value="">Semua</option>${options.map((o) => `<option ${o === value ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`)
function Pagination(total, per, page) {
  const pages = Math.max(1, Math.ceil(total / per)), b = 'rounded-lg border border-slate-700 p-2 hover:bg-slate-800 disabled:opacity-40'
  return `<div class="mt-4 flex items-center justify-between text-sm text-slate-400"><span>${total} data · halaman ${page} dari ${pages}</span><div class="flex gap-2">
    <button aria-label="Sebelumnya" class="${b}" data-f="page" data-v="${page - 1}" ${page <= 1 ? 'disabled' : ''}>${Ico('chevron-left', 'size-4')}</button>
    <button aria-label="Berikutnya" class="${b}" data-f="page" data-v="${page + 1}" ${page >= pages ? 'disabled' : ''}>${Ico('chevron-right', 'size-4')}</button></div></div>`
}
const RecentList = (rows) => !rows.length ? Empty() : `<ul class="divide-y divide-slate-800">${rows.map((r) => `<li class="flex flex-wrap items-center justify-between gap-2 py-3"><div class="flex items-center gap-3">${EventBadge(r.event_type)}${r.uid ? `<code class="text-xs text-slate-400">${esc(r.uid)}</code>` : ''}</div><time class="text-xs text-slate-500">${fmt(r._t)}</time></li>`).join('')}</ul>`
const Timeline = (rows) => !rows.length ? Empty() : `<ol class="relative ml-2 space-y-5 border-l border-slate-800 pl-6">${rows.map((r) => `<li class="relative"><span class="absolute -left-[31px] top-1.5 size-2.5 rounded-full bg-slate-600 ring-4 ring-slate-950"></span><div class="flex flex-wrap items-center gap-2">${EventBadge(r.event_type)}<time class="text-xs text-slate-500">${fmt(r._t)}</time></div><p class="mt-1 text-sm text-slate-400">${esc([r.uid && 'UID ' + r.uid, r.system_state && 'Mode ' + r.system_state].filter(Boolean).join(' · ') || 'Tanpa detail')}</p></li>`).join('')}</ol>`
// Grafik (Chart.js): kanvas dibuat di sini, digambar oleh app.js setelah HTML masuk ke halaman.
const pending = []
const SERIES = { motion: ['Motion', '#fbbf24'], denied: ['Access Denied', '#fb7185'], rfid: ['RFID Activity', '#38bdf8'] }
function ChartBox(id, data, series = Object.keys(SERIES)) {
  if (!data.length) return Empty('Belum ada data grafik', 'Grafik dibuat dari log yang memiliki kolom waktu.')
  pending.push({ id, data, series })
  return `<div class="relative h-72"><canvas id="${id}"></canvas></div>`
}


/* ===== pages.js ===== */
const F = { access: { q: '', from: '', to: '', state: '', res: '', page: 1 }, motion: { from: '', to: '' }, history: { ev: '', page: 1 } }
const PAGES = {}
const grid = (cls, items) => `<div class="grid gap-4 ${cls}">${items.join('')}</div>`
const count = (t) => S.rows.filter((r) => r.event_type === t).length

PAGES.overview = () => {
  const { rows } = S, mode = modeOf(rows), motion = count('MOTION_DETECTED'), denied = count('ACCESS_DENIED')
  const day = rows.filter((r) => r._t && Date.now() - r._t.getTime() < 864e5)
  const conn = deviceInfo().filter((d) => ['esp32', 'wifi', 'blynk', 'supabase'].includes(d.key))
  return grid('sm:grid-cols-2 xl:grid-cols-4', [
      StatCard('shield-check', 'Security Status', mode ?? 'Belum ada data', modeTone(mode), 'Dari system_state terbaru'),
      StatCard('activity', 'Total Motion Detected', motion, motion ? 'red' : 'gray'),
      StatCard('shield-alert', 'Total Access Denied', denied, denied ? 'red' : 'gray'),
      StatCard('credit-card', 'Total RFID Activity', rows.filter(isRfid).length, 'gray', 'Log yang memiliki UID')])
    + grid('sm:grid-cols-2 xl:grid-cols-4', conn.map((d) => Card('', `<p class="text-sm text-slate-400">${d.name}</p><div class="mt-2">${Badge(d.tone, d.label)}</div>`)))
    + `<div class="grid gap-6 xl:grid-cols-3">${Card(day.length ? 'Aktivitas 24 jam terakhir' : 'Aktivitas per hari', ChartBox('c-overview', day.length ? bucket(day, 'hour') : bucket(rows, 'day')), { cls: 'xl:col-span-2' })}${Card('Recent Activity', RecentList(rows.slice(0, 8)))}</div>`
}

PAGES.live = () => {
  const { rows } = S, mode = modeOf(rows)
  const items = [['PIR Sensor', pirState(rows), 'Motion Detected jika ada gerakan dalam 30 detik terakhir'], ['RFID Reader', rfidState(rows), 'Card Detected jika ada kartu dalam 15 detik terakhir'],
    ['Security Mode', { tone: modeTone(mode), label: mode ?? 'Belum ada data' }, 'Dari system_state terbaru'],
    ['Device Connection', { tone: 'gray', label: 'Tidak diketahui' }, 'Belum ada heartbeat di database. Aktivitas terakhir: ' + fmt(rows[0]?._t)]]
  return grid('sm:grid-cols-2 xl:grid-cols-4', items.map(([n, s, note]) => Card('', `<p class="text-sm text-slate-400">${n}</p><div class="mt-3">${Badge(s.tone, s.label)}</div><p class="mt-3 text-xs text-slate-500">${esc(note)}</p>`)))
    + Card('Aktivitas terbaru', RecentList(rows.slice(0, 12)))
}

PAGES.access = () => {
  const f = F.access, PER = 10, all = S.rows.filter(isRfid)
  const rows = all.filter((r) => (!f.q || String(r.uid).toLowerCase().includes(f.q.toLowerCase())) && inRange(r, f.from, f.to) && (!f.state || r.system_state === f.state) && (!f.res || resultOf(r) === f.res))
  const th = (h) => `<th class="px-3 py-2 text-left text-xs font-medium text-slate-400">${h}</th>`
  const table = `<div class="overflow-x-auto"><table class="w-full text-sm"><thead class="border-b border-slate-800"><tr>${['Timestamp', 'Card UID', 'Event Type', 'Security Status', 'Access Result'].map(th).join('')}</tr></thead><tbody class="divide-y divide-slate-800">${rows.slice((f.page - 1) * PER, f.page * PER).map((r) => `<tr><td class="whitespace-nowrap px-3 py-3 text-slate-300">${fmt(r._t)}</td><td class="px-3 py-3 font-mono text-xs">${esc(r.uid)}</td><td class="px-3 py-3">${EventBadge(r.event_type)}</td><td class="px-3 py-3 text-slate-300">${esc(r.system_state ?? '—')}</td><td class="px-3 py-3">${resultOf(r) === 'Denied' ? Badge('red', 'Denied · tidak dikenali') : Badge('green', 'Granted · dikenali')}</td></tr>`).join('')}</tbody></table></div>${Pagination(rows.length, PER, f.page)}`
  return Card('', `<div class="mb-4 flex flex-wrap items-end gap-3">${Field('Cari UID', `<input id="q" data-f="q" class="${INPUT}" placeholder="mis. A1B2C3D4" value="${esc(f.q)}">`)}${DateRange(f)}${Select('Security Status', 'state', f.state, [...new Set(all.map((r) => r.system_state).filter(Boolean))])}${Select('Access Result', 'res', f.res, ['Granted', 'Denied'])}</div>`
    + (rows.length ? table : Empty(all.length ? 'Tidak ada hasil' : 'Belum ada aktivitas RFID', all.length ? 'Ubah pencarian atau filter.' : 'Log dengan UID akan muncul di sini.')))
}

PAGES.motion = () => {
  const f = F.motion, rows = S.rows.filter((r) => r.event_type === 'MOTION_DETECTED' && inRange(r, f.from, f.to))
  const short = f.from && f.to && new Date(f.to) - new Date(f.from) <= 2 * 864e5, pir = pirState(S.rows)
  return `<div class="flex flex-wrap items-end gap-3">${DateRange(f)}</div>`
    + grid('sm:grid-cols-2', [StatCard('activity', 'Total gerakan terdeteksi', rows.length, rows.length ? 'red' : 'gray', f.from || f.to ? 'Sesuai filter tanggal' : 'Semua data'),
      Card('', `<p class="text-sm text-slate-400">Status sensor PIR</p><div class="mt-3">${Badge(pir.tone, pir.label)}</div>`)])
    + `<div class="grid gap-6 xl:grid-cols-3">${Card('Grafik deteksi gerakan', ChartBox('c-motion', bucket(rows, short ? 'hour' : 'day'), ['motion']), { cls: 'xl:col-span-2' })}`
    + Card('Riwayat waktu deteksi', rows.length ? `<ul class="max-h-72 divide-y divide-slate-800 overflow-y-auto">${rows.map((r) => `<li class="py-2.5 text-sm text-slate-300">${fmt(r._t)}</li>`).join('')}</ul>` : Empty('Tidak ada gerakan', 'Belum ada MOTION_DETECTED pada rentang ini.')) + '</div>'
}

PAGES.history = () => {
  const f = F.history, PER = 15, rows = S.rows.filter((r) => !f.ev || r.event_type === f.ev)
  const chip = (on) => `rounded-full border px-3 py-1.5 text-xs ${on ? 'border-sky-500 bg-sky-500/10 text-sky-300' : 'border-slate-700 text-slate-400 hover:bg-slate-800'}`
  return Card('', `<div class="mb-6 flex flex-wrap gap-2">${['', ...EVENTS].map((e) => `<button class="${chip(f.ev === e)}" data-f="ev" data-v="${e}">${e || 'Semua'}</button>`).join('')}</div>`
    + Timeline(rows.slice((f.page - 1) * PER, f.page * PER)) + (rows.length ? Pagination(rows.length, PER, f.page) : ''))
}

PAGES.devices = () =>
  Notice('Hanya data dari database yang ditampilkan', 'Status WiFi, Blynk, dan koneksi ESP32 belum dikirim ke iot_logs, jadi tidak ditebak. Tambahkan event heartbeat dari Arduino jika ingin status Online/Offline.')
  + grid('md:grid-cols-2 xl:grid-cols-3', deviceInfo().map((d) => Card(d.name, `<dl class="space-y-2 text-sm">${d.info.map(([k, v]) => `<div class="flex justify-between gap-4"><dt class="text-slate-500">${k}</dt><dd class="text-right text-slate-300">${esc(v)}</dd></div>`).join('')}</dl>`, { action: Badge(d.tone, d.label) })))

PAGES.settings = () => {
  const host = CONFIG.SUPABASE_URL ? new URL(CONFIG.SUPABASE_URL).host : null
  const rows = [['Supabase host', host ?? 'Belum diatur'], ['Anon key', host ? '•••••••• (ada di js/config.js, tidak ditampilkan)' : 'Belum diatur'], ['Tabel', CONFIG.TABLE],
    ['Kolom waktu terdeteksi', S.ts ?? 'Belum terdeteksi'], ['Pembaruan otomatis', `Realtime + polling ${CONFIG.POLL_MS / 1000} detik`], ['Batas data dimuat', CONFIG.LIMIT + ' log terbaru']]
  return Card('Konfigurasi (hanya baca)', `<dl class="divide-y divide-slate-800 text-sm">${rows.map(([k, v]) => `<div class="flex flex-wrap justify-between gap-2 py-3"><dt class="text-slate-500">${k}</dt><dd class="text-slate-300">${esc(v)}</dd></div>`).join('')}</dl><p class="mt-4 text-xs text-slate-500">Ubah konfigurasi di js/config.js. Dashboard ini tidak mengontrol perangkat.</p>`,
    { action: `<button data-act="reload" class="flex items-center gap-2 rounded-lg border border-slate-700 px-3 py-1.5 text-sm hover:bg-slate-800">${Ico('refresh-cw', 'size-4')}Muat ulang</button>` })
}


/* ===== app.js ===== */
const NAV = [['overview', 'Overview', 'layout-dashboard'], ['live', 'Live Monitoring', 'radio'], ['access', 'Access Logs', 'credit-card'],
  ['motion', 'Motion Detection', 'activity'], ['history', 'Security History', 'history'], ['devices', 'Device Status', 'cpu'], ['settings', 'Settings', 'settings']]
const $ = (s) => document.querySelector(s)
let cur = 'overview', charts = []

function drawChart({ id, data, series }) {
  const axis = { ticks: { color: '#64748b', precision: 0 }, grid: { color: '#1e293b' } }
  charts.push(new Chart(document.getElementById(id), {
    type: 'line',
    data: { labels: data.map((d) => d.label), datasets: series.map((k) => ({ label: SERIES[k][0], data: data.map((d) => d[k]), borderColor: SERIES[k][1], backgroundColor: SERIES[k][1] + '26', fill: true, tension: 0.35 })) },
    options: { maintainAspectRatio: false, plugins: { legend: { labels: { color: '#cbd5e1' } } }, scales: { x: { ...axis, ticks: { color: '#64748b' } }, y: { ...axis, beginAtZero: true } } },
  }))
}
function render() {
  const h = location.hash.replace('#/', ''); cur = PAGES[h] ? h : 'overview'
  const a = document.activeElement, keep = a && a.id ? { id: a.id, pos: a.selectionStart } : null // jaga fokus saat mengetik
  charts.forEach((c) => c.destroy()); charts = []; pending.length = 0
  $('#nav').innerHTML = NAV.map(([id, label, icon]) => `<a href="#/${id}" ${cur === id ? 'aria-current="page"' : ''} class="nav-link ${cur === id ? 'active' : ''}">${Ico(icon, 'size-4')}${label}</a>`).join('')
  $('#title').textContent = NAV.find((n) => n[0] === cur)[1]
  $('#updated').textContent = 'Updated ' + fmt(S.at)
  const notice = S.error === 'ENV' ? Notice('Supabase belum dikonfigurasi', 'Isi <code>SUPABASE_URL</code> dan <code>SUPABASE_ANON_KEY</code> di <code>js/config.js</code>, lalu muat ulang halaman.')
    : S.error ? Notice('Gagal membaca tabel ' + esc(CONFIG.TABLE), esc(S.error) + '. Pastikan tabel ada dan policy SELECT untuk role anon sudah dibuat (lihat README).') : ''
  $('#view').innerHTML = notice + (S.loading ? '<p class="text-slate-500">Memuat data…</p>' : PAGES[cur]())
  pending.forEach(drawChart)
  lucide.createIcons()
  if (keep) { const el = document.getElementById(keep.id); if (el) { el.focus(); try { el.setSelectionRange(keep.pos, keep.pos) } catch {} } }
}
function setF(k, v) { const f = F[cur]; f[k] = k === 'page' ? +v : v; if (k !== 'page' && 'page' in f) f.page = 1; render() }
const menu = (open) => { $('#sidebar').classList.toggle('open', open); $('#overlay').classList.toggle('hidden', !open) }

document.addEventListener('input', (e) => { if (e.target.dataset?.f && e.target.tagName !== 'BUTTON') setF(e.target.dataset.f, e.target.value) })
document.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-f]'); if (b) return setF(b.dataset.f, b.dataset.v)
  if (e.target.closest('[data-act="reload"]')) load()
  if (e.target.closest('#nav a')) menu(false)
})
$('#openMenu').onclick = () => menu(true)
$('#closeMenu').onclick = $('#overlay').onclick = () => menu(false)
addEventListener('hashchange', render)

render(); load()
setInterval(load, CONFIG.POLL_MS)
if (db) db.channel('iot_logs_live').on('postgres_changes', { event: '*', schema: 'public', table: CONFIG.TABLE }, load).subscribe()
