/* Dispatch Scan Register – Google Sheet script (v23)
   Paste ALL of this into Extensions → Apps Script, Save, run "setup" once,
   then Deploy → Manage deployments → ✏️ → Version: New version → Deploy. */

const V = 23;
const NOBC = 'NO BARCODE';          // Meesho packet without a barcode (allowed on Meesho only)
const TZ = 'Asia/Kolkata';
const DISPATCH = 'Dispatch', CANCELLED = 'Cancelled', USERS = 'Users', SETTINGS = 'Settings',
      PRODUCTS = 'Products', MANIFESTS = 'Manifests', CHANGES = 'Changes Log';

const HEAD = ['Date', 'Time', 'Platform', 'AWB Number', 'Packet Barcode', 'Product', 'Scanned By', 'Timestamp',
  'Order ID', 'Order SKU', 'Check', 'Courier', 'Status', 'Cancelled At', 'Cancelled By', 'Cancel Reason'];
const XHEAD = ['Cancelled At', 'Cancelled By', 'Cancel Reason', 'Date', 'Time', 'Platform', 'AWB Number', 'Packet Barcode',
  'Product', 'Scanned By', 'Timestamp', 'Courier', 'Check', 'Original Row'];
const CHEAD = ['When', 'Type', 'AWB', 'Packet', 'By', 'Reason', 'Row'];
const MHEAD = ['Date', 'Time', 'Platform', 'Courier', 'Page', 'Uploaded By', 'Parcels Scanned', 'File', 'Link'];
const SETTING_DEFAULTS = [
  ['AWB formats', 'FMPC##########=Flipkart, FMPP##########=Flipkart, SF##########@@@=Meesho Shadowfax, ###############=Meesho Xpressbees, ################=Meesho Delhivery',
    'Only AWBs in one of these shapes are saved. # = digit, @ = capital letter, ? = letter or digit. "=Meesho Shadowfax" sets platform and delivery partner by itself. Empty = any.'],
  ['Packet formats', 'BWTSB#@#########, GPNSB#@#########, TJHIN@@########',
    'Only packet barcodes in one of these shapes are saved (stops misread codes). Same signs as above. Empty = any.'],
  ['Packet barcode used only once', 'YES', 'YES = a packet barcode can be scanned only once.'],
  ['Meesho delivery partners', 'Valmo, Delhivery, Shadowfax, Xpressbees, Ecom Express, DTDC', 'Comma separated.'],
  ['Flipkart delivery partners', 'Ekart, Delhivery, Shadowfax, Xpressbees', 'Comma separated.'],
  ['Manifest folder name', 'Dispatch Manifests', 'Google Drive folder for signed manifests.']
];

/* ================= one-time setup ================= */
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const d = ensureSheet(DISPATCH, HEAD);
  d.getRange('A:B').setNumberFormat('@'); d.getRange('C:G').setNumberFormat('@'); d.getRange('I:P').setNumberFormat('@');
  d.setFrozenRows(1);
  const x = ensureSheet(CANCELLED, XHEAD); x.getRange('A:M').setNumberFormat('@'); x.setFrozenRows(1);
  ensureSheet(CHANGES, CHEAD).setFrozenRows(1);
  ensureSheet(MANIFESTS, MHEAD).setFrozenRows(1);
  ensureSheet(PRODUCTS, ['Code', 'Name', 'SKU']).getRange('A:A').setNumberFormat('@');
  const u = ensureSheet(USERS, ['Name', 'PIN', 'Role', 'Active']);
  u.getRange('B:B').setNumberFormat('@');
  if (u.getLastRow() < 2) u.appendRow(['Admin', "'1234", 'admin', 'YES']);
  const s = ensureSheet(SETTINGS, ['Setting', 'Value', 'Note']);
  s.getRange('B:B').setNumberFormat('@');
  const have = s.getLastRow() > 1 ? s.getRange(2, 1, s.getLastRow() - 1, 1).getValues().map(r => String(r[0]).trim()) : [];
  SETTING_DEFAULTS.forEach(r => { if (!have.includes(r[0])) s.appendRow(r); });
  // the older "must start with" rows are replaced by the formats above
  for (let i = have.length - 1; i >= 0; i--) if (/must start with$/.test(have[i])) s.deleteRow(i + 2);
  // move rows still marked Cancelled inside Dispatch (very old versions) to the Cancelled tab
  const moved = moveOldCancelled();
  // old background jobs (Flipkart / stock link) are not used by this version
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  props().setProperty('GEN', String(Date.now()));
  Logger.log('Setup done (v' + V + '). Dispatch rows: ' + Math.max(0, d.getLastRow() - 1) + (moved ? '. Moved ' + moved + ' old cancelled rows.' : '') +
    '. Now: Deploy → Manage deployments → ✏️ → Version: New version → Deploy.');
}
// Left so old timers (if any) end quietly.
function syncFlipkart() {}
function retryStockAuto() {}

function ensureSheet(name, head) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getLastRow() === 0) { sh.appendRow(head); sh.getRange(1, 1, 1, head.length).setFontWeight('bold'); return sh; }
  const cur = sh.getRange(1, 1, 1, Math.max(1, sh.getLastColumn())).getValues()[0].map(h => String(h).trim());
  const missing = head.filter(h => !cur.includes(h));
  if (missing.length) sh.getRange(1, cur.filter(Boolean).length + 1, 1, missing.length).setValues([missing]).setFontWeight('bold');
  return sh;
}
function sheet(name) { return SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name) || ensureSheet(name, name === DISPATCH ? HEAD : name === CANCELLED ? XHEAD : name === CHANGES ? CHEAD : name === MANIFESTS ? MHEAD : ['A']); }
function props() { return PropertiesService.getScriptProperties(); }
const _cols = {};
function cols(sh) {                      // header name -> column number (1-based)
  const k = sh.getName();
  if (_cols[k]) return _cols[k];
  const m = {};
  sh.getRange(1, 1, 1, Math.max(1, sh.getLastColumn())).getValues()[0].forEach((h, i) => { h = String(h).trim(); if (h && !m[h]) m[h] = i + 1; });
  return (_cols[k] = m);
}

/* ================= web app ================= */
function out(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

function doGet(e) {
  const q = (e && e.parameter) || {};
  try {
    if (q.action === 'ping') return out({ ok: true, app: 'dispatch-scanner', v: V });
    const me = auth(q.token);
    if (!me) return out({ ok: false, auth: true, error: 'Please log in again.' });
    switch (q.action) {
      case 'me': return out({ ok: true, user: me, v: V });
      case 'settings': return out({ ok: true, settings: settings(), v: V });
      case 'used': return out(usedCodes(Number(q.row) || 0, String(q.gen || '')));
      case 'check': return out(checkCodes(q.awb, q.packet));
      case 'list': return out({ ok: true, rows: dispatchRows(r => r.date === q.date) });
      case 'range': return out({ ok: true, rows: dispatchRows(r => r.date >= q.from && r.date <= q.to) });
      case 'cancelled': return out({ ok: true, rows: cancelledRows(r => (r.cancelledAt || '').slice(0, 10) === q.date) });
      case 'cancelledRange': return out({ ok: true, rows: cancelledRows(r => { const d = (r.cancelledAt || '').slice(0, 10); return d >= q.from && d <= q.to; }) });
      case 'search': return out({ ok: true, rows: search(q.q) });
      case 'products': return out({ ok: true, products: productList() });
      case 'orders': return out({ ok: true, orders: [], sync: { flipkart: false } });
      case 'manifests': return out({ ok: true, manifests: manifestList(q.date) });
    }
    return out({ ok: false, error: 'Unknown action: ' + q.action });
  } catch (err) { return out({ ok: false, error: String(err && err.message || err) }); }
}

function doPost(e) {
  let body = {};
  try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (x) { return out({ ok: false, error: 'Bad request' }); }
  try {
    if (body.action === 'login') return out(login(body.name, body.pin));
    const me = auth(body.token);
    if (!me) return out({ ok: false, auth: true, error: 'Please log in again.' });
    if (body.action === 'manifest') return out(saveManifest(body, me));
    if (body.action === 'syncNow') return out({ ok: false, error: 'Flipkart connection is not in this version.' });
    const admin = ['delete', 'deleteMany', 'uncancel', 'product', 'deleteProduct'];
    if (admin.includes(body.action) && me.role !== 'admin') return out({ ok: false, error: 'Only an admin can do this.' });
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(25000)) return out({ ok: false, busy: true, error: 'Sheet is busy, trying again…' });
    try {
      switch (body.action) {
        case 'add': return out(addScans([body.rec || {}], me)[0]);
        case 'addMany': return out({ ok: true, results: addScans(body.recs || [], me) });
        case 'delete': return out(deleteScan(body.awb, Number(body.ts) || 0, me));
        case 'deleteMany': return out(deleteMany(body.items || [], me));
        case 'cancel': return out(cancelScan(body.awb, body.reason, me));
        case 'uncancel': return out(uncancelScan(body.awb, Number(body.ts) || 0, me));
        case 'product': return out(saveProduct(body.code, body.name, body.sku));
        case 'deleteProduct': return out(deleteProduct(body.code));
      }
      return out({ ok: false, error: 'Unknown action: ' + body.action });
    } finally { SpreadsheetApp.flush(); lock.releaseLock(); }
  } catch (err) { return out({ ok: false, error: String(err && err.message || err) }); }
}

/* ================= login ================= */
function secret() {
  let s = props().getProperty('TOKEN_SECRET');
  if (!s) { s = Utilities.getUuid() + Utilities.getUuid(); props().setProperty('TOKEN_SECRET', s); }
  return s;
}
function sign(t) { return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(t, secret())); }
function users() {
  const c = CacheService.getScriptCache(), hit = c.get('users');
  if (hit) return JSON.parse(hit);
  const sh = sheet(USERS), n = sh.getLastRow();
  const list = n < 2 ? [] : sh.getRange(2, 1, n - 1, 4).getDisplayValues().map(r => ({
    name: String(r[0]).trim(), pin: String(r[1]).trim(), role: String(r[2]).trim().toLowerCase() === 'admin' ? 'admin' : 'packer',
    active: String(r[3]).trim().toUpperCase() !== 'NO' })).filter(u => u.name);
  c.put('users', JSON.stringify(list), 60);
  return list;
}
function login(name, pin) {
  name = String(name || '').trim(); pin = String(pin || '').trim();
  const c = CacheService.getScriptCache(), key = 'bad_' + name.toLowerCase();
  const bad = Number(c.get(key) || 0);
  if (bad >= 5) return { ok: false, error: 'Too many wrong PINs. Wait 10 minutes.' };
  const u = users().find(x => x.name.toLowerCase() === name.toLowerCase() && x.pin === pin);
  if (!u) { c.put(key, String(bad + 1), 600); return { ok: false, error: 'Name or PIN is wrong.' }; }
  if (!u.active) return { ok: false, error: 'This login is switched off. Ask the admin.' };
  const exp = Date.now() + 30 * 864e5;
  const t = Utilities.base64EncodeWebSafe(Utilities.newBlob(u.name + '|' + exp).getBytes());
  return { ok: true, token: t + '.' + sign(t), user: { name: u.name, role: u.role } };
}
function auth(token) {
  token = String(token || '');
  const i = token.lastIndexOf('.');
  if (i < 1) return null;
  const t = token.slice(0, i);
  if (sign(t) !== token.slice(i + 1)) return null;
  let raw; try { raw = Utilities.newBlob(Utilities.base64DecodeWebSafe(t)).getDataAsString(); } catch (x) { return null; }
  const j = raw.lastIndexOf('|'), name = raw.slice(0, j), exp = Number(raw.slice(j + 1));
  if (!(exp > Date.now())) return null;
  const u = users().find(x => x.name.toLowerCase() === name.toLowerCase() && x.active);
  return u ? { name: u.name, role: u.role } : null;
}

/* ================= settings ================= */
function settings() {
  const c = CacheService.getScriptCache(), hit = c.get('settings');
  if (hit) return JSON.parse(hit);
  const sh = sheet(SETTINGS), n = sh.getLastRow(), m = {};
  SETTING_DEFAULTS.forEach(r => { m[r[0]] = r[1]; });
  if (n > 1) sh.getRange(2, 1, n - 1, 2).getDisplayValues().forEach(r => { if (String(r[0]).trim()) m[String(r[0]).trim()] = String(r[1]).trim(); });
  const list = v => String(v || '').split(/[,\n]/).map(x => x.trim()).filter(Boolean);
  const s = {
    awbFormats: formats(m['AWB formats']),
    packetFormats: formats(m['Packet formats']),
    uniquePacket: String(m['Packet barcode used only once']).toUpperCase() !== 'NO',
    meeshoCouriers: list(m['Meesho delivery partners']),
    flipkartCouriers: list(m['Flipkart delivery partners']),
    folderName: m['Manifest folder name'] || 'Dispatch Manifests'
  };
  c.put('settings', JSON.stringify(s), 60);
  return s;
}
// "FMPC##########=Flipkart, SF##########@@@=Meesho Shadowfax" -> [{mask, platform, courier}]
function formats(text) {
  return String(text || '').split(/[,\n]/).map(x => x.trim()).filter(Boolean).map(x => {
    const i = x.indexOf('='), mask = (i < 0 ? x : x.slice(0, i)).trim().toUpperCase(), label = i < 0 ? '' : x.slice(i + 1).trim();
    const w = label.split(/\s+/), platform = /^meesho$/i.test(w[0]) ? 'Meesho' : /^flipkart$/i.test(w[0]) ? 'Flipkart' : '';
    return { mask, platform, courier: platform ? w.slice(1).join(' ') : '' };
  }).filter(f => f.mask);
}
function maskRe(mask) { return new RegExp('^' + mask.split('').map(ch => ch === '#' ? '\\d' : ch === '@' ? '[A-Z]' : ch === '?' ? '[A-Z0-9]' : ch.replace(/[.*+^${}()|[\]\\\/-]/g, '\\$&')).join('') + '$'); }
function matchFormat(code, list) { if (!list.length) return { mask: '*' }; return list.find(f => maskRe(f.mask).test(code)) || null; }

/* ================= reading rows ================= */
function txt(v, kind) {
  if (v instanceof Date) return Utilities.formatDate(v, TZ, kind === 'time' ? 'HH:mm:ss' : kind === 'dt' ? 'yyyy-MM-dd HH:mm' : 'yyyy-MM-dd');
  if (typeof v === 'number' && kind === 'code') return v.toFixed(0);
  return String(v == null ? '' : v).trim();
}
function readSheet(sh) {
  const n = sh.getLastRow(), w = sh.getLastColumn();
  if (n < 2) return [];
  return sh.getRange(2, 1, n - 1, w).getValues();
}
function dispObj(v, c, rowNo) {
  const g = (h, k) => c[h] ? txt(v[c[h] - 1], k) : '';
  return { rowNo, date: g('Date'), time: g('Time', 'time'), platform: g('Platform') || 'Flipkart', awb: g('AWB Number', 'code'), packet: g('Packet Barcode', 'code'),
    product: g('Product'), by: g('Scanned By'), ts: Number(c['Timestamp'] ? v[c['Timestamp'] - 1] : 0) || 0, orderId: g('Order ID'), orderSku: g('Order SKU'),
    check: g('Check'), courier: g('Courier'), status: g('Status') === 'Cancelled' ? 'Cancelled' : '' };
}
function dispatchRows(keep) {
  const sh = sheet(DISPATCH), c = cols(sh);
  return readSheet(sh).map((v, i) => dispObj(v, c, i + 2)).filter(r => r.awb && keep(r)).map(clean);
}
function clean(r) { const o = Object.assign({}, r); delete o.rowNo; return o; }
function cxObj(v, c, rowNo) {
  const g = (h, k) => c[h] ? txt(v[c[h] - 1], k) : '';
  let base = null;
  try { const a = JSON.parse(g('Original Row') || 'null'); if (Array.isArray(a)) base = dispObj(a, HEAD.reduce((m, h, i) => (m[h] = i + 1, m), {}), 0); } catch (x) {}
  const r = base || {};
  ['date', 'time', 'platform', 'awb', 'packet', 'product', 'by', 'courier', 'check'].forEach(k => {
    const h = { date: 'Date', time: 'Time', platform: 'Platform', awb: 'AWB Number', packet: 'Packet Barcode', product: 'Product', by: 'Scanned By', courier: 'Courier', check: 'Check' }[k];
    const val = g(h, k === 'time' ? 'time' : k === 'awb' || k === 'packet' ? 'code' : '');
    if (val || r[k] == null) r[k] = val || r[k] || '';
  });
  r.ts = Number(c['Timestamp'] ? v[c['Timestamp'] - 1] : 0) || Number(c['Scan Timestamp'] ? v[c['Scan Timestamp'] - 1] : 0) || r.ts || 0;
  if (!r.date) r.date = g('Scanned On'); if (!r.time) r.time = g('Scanned Time', 'time');
  r.platform = r.platform || 'Flipkart';
  r.status = 'Cancelled'; r.cancelledAt = g('Cancelled At', 'dt') || (g('Cancelled On') ? (g('Cancelled On') + ' ' + g('Cancelled Time', 'time')).trim().slice(0, 16) : ''); r.cancelledBy = g('Cancelled By'); r.cancelReason = g('Cancel Reason') || g('Reason');
  r.rowNo = rowNo;
  return r;
}
function cancelledRows(keep) {
  const sh = sheet(CANCELLED), c = cols(sh);
  return readSheet(sh).map((v, i) => cxObj(v, c, i + 2)).filter(r => r.awb && keep(r)).map(clean);
}

/* ================= used codes (so every phone blocks repeats) ================= */
function gen() { return props().getProperty('GEN') || '1'; }
function bumpGen() { props().setProperty('GEN', String(Date.now())); }
function usedCodes(fromRow, phoneGen) {
  const sh = sheet(DISPATCH), c = cols(sh), n = sh.getLastRow(), g = gen();
  const full = !fromRow || phoneGen !== g || fromRow > n;
  const start = full ? 2 : fromRow + 1;
  const awbs = {}, packets = {};
  if (n >= start) {
    const ca = c['AWB Number'], cp = c['Packet Barcode'], cd = c['Date'];
    const lo = Math.min(ca, cp, cd), hi = Math.max(ca, cp, cd);
    sh.getRange(start, lo, n - start + 1, hi - lo + 1).getValues().forEach(v => {
      const a = txt(v[ca - lo], 'code').toUpperCase(), p = txt(v[cp - lo], 'code').toUpperCase(), d = txt(v[cd - lo]);
      if (a) awbs[a] = d; if (p && p !== NOBC) packets[p] = d;
    });
  }
  const res = { ok: true, v: V, full, row: Math.max(1, n), gen: g, awbs, packets };
  if (full) {                       // cancelled AWBs (not dispatched again) so the phone can offer "dispatch again"
    res.cancelled = {}; res.reasons = {};
    const since = Utilities.formatDate(new Date(Date.now() - 60 * 864e5), TZ, 'yyyy-MM-dd');
    cancelledRows(r => (r.cancelledAt || '').slice(0, 10) >= since).forEach(r => {
      const k = r.awb.toUpperCase(); if (awbs[k]) return;
      res.cancelled[k] = (r.cancelledAt || '').slice(0, 10); res.reasons[k] = r.cancelReason || 'Cancelled';
    });
  }
  return res;
}
function findIn(sh, colName, code) {
  const c = cols(sh)[colName]; if (!c || !code || sh.getLastRow() < 2) return [];
  return sh.getRange(2, c, sh.getLastRow() - 1, 1).createTextFinder(code).matchEntireCell(true).matchCase(false).findAll().map(r => r.getRow());
}
function rowAt(sh, r) { return sh.getRange(r, 1, 1, sh.getLastColumn()).getValues()[0]; }
// Quick check while the packer scans the packet (no lock needed).
function checkCodes(awb, packet) {
  awb = String(awb || '').trim(); packet = String(packet || '').trim();
  const sh = sheet(DISPATCH), c = cols(sh), res = { ok: true };
  if (awb) {
    const r = findIn(sh, 'AWB Number', awb)[0] || findIn(sh, 'Packet Barcode', awb)[0];
    if (r) { const o = dispObj(rowAt(sh, r), c, r); res.awb = { used: true, asPacket: o.awb.toUpperCase() !== awb.toUpperCase(), date: o.date, time: o.time, by: o.by, ts: o.ts }; }
  }
  if (packet && settings().uniquePacket) {
    const r = findIn(sh, 'Packet Barcode', packet)[0] || findIn(sh, 'AWB Number', packet)[0];
    if (r) { const o = dispObj(rowAt(sh, r), c, r); res.packet = { used: true, date: o.date, time: o.time, by: o.by, awb: o.awb }; }
  }
  return res;
}

/* ================= saving scans ================= */
function addScans(recs, me) {
  const sh = sheet(DISPATCH), c = cols(sh), set = settings();
  // index of every code already in Dispatch (read once for the whole batch)
  const idx = { a: {}, p: {} };
  const n = sh.getLastRow();
  if (n > 1) {
    const ca = c['AWB Number'], cp = c['Packet Barcode'], ct = c['Timestamp'];
    const lo = Math.min(ca, cp, ct), hi = Math.max(ca, cp, ct);
    sh.getRange(2, lo, n - 1, hi - lo + 1).getValues().forEach((v, i) => {
      const a = txt(v[ca - lo], 'code').toUpperCase(), p = txt(v[cp - lo], 'code').toUpperCase();
      if (a) idx.a[a] = { row: i + 2, ts: Number(v[ct - lo]) || 0 };
      if (p && p !== NOBC) idx.p[p] = { row: i + 2 };
    });
  }
  const info = e => { if (e.o) return e.o; const o = dispObj(rowAt(sh, e.row), c, e.row); return { date: o.date, time: o.time, by: o.by, awb: o.awb, packet: o.packet }; };
  const results = [], newRows = [];
  recs.forEach(rec => {
    const awb = String(rec.awb || '').trim(), packet = String(rec.packet || '').trim(), ts = Number(rec.ts) || Date.now();
    const A = awb.toUpperCase(), P = packet.toUpperCase();
    const base = { awb, ts };
    if (!awb || !packet) return results.push(Object.assign(base, { ok: false, error: 'AWB or packet barcode missing.' }));
    const af = matchFormat(awb, set.awbFormats);
    if (!af) return results.push(Object.assign(base, { ok: false, bad: 'format', error: 'AWB ' + awb + ' is not a valid AWB (misread?). Not saved.' }));
    const noBc = packet.toUpperCase() === NOBC;
    if (noBc && (af.platform || rec.platform) !== 'Meesho') return results.push(Object.assign(base, { ok: false, bad: 'format', error: 'Only Meesho parcels can be saved without a packet barcode. Not saved.' }));
    if (!noBc && !matchFormat(packet, set.packetFormats)) return results.push(Object.assign(base, { ok: false, bad: 'format', error: 'Packet barcode ' + packet + ' is not a valid packet barcode (misread?). Not saved.' }));
    if (af.platform) rec.platform = af.platform;
    if (af.platform === 'Meesho' && af.courier) rec.courier = af.courier;
    const same = idx.a[A];
    if (same && same.ts === ts && same.row > 0) return results.push(Object.assign(base, { ok: true, row: clean(dispObj(rowAt(sh, same.row), c, same.row)), again: true })); // phone sent it twice
    if (same) return results.push(Object.assign(base, { ok: false, dup: true, kind: 'awb', existing: info(same) }));
    if (idx.p[A]) return results.push(Object.assign(base, { ok: false, dup: true, kind: 'awb-as-packet', existing: info(idx.p[A]) }));
    if (!noBc && idx.a[P]) return results.push(Object.assign(base, { ok: false, dup: true, kind: 'packet-as-awb', existing: info(idx.a[P]) }));
    if (!noBc && set.uniquePacket && idx.p[P]) return results.push(Object.assign(base, { ok: false, dup: true, kind: 'packet', existing: info(idx.p[P]) }));
    const now = new Date();
    const date = /^\d{4}-\d{2}-\d{2}$/.test(rec.date || '') ? rec.date : Utilities.formatDate(now, TZ, 'yyyy-MM-dd');
    const time = /^\d{2}:\d{2}/.test(rec.time || '') ? rec.time : Utilities.formatDate(now, TZ, 'HH:mm:ss');
    const wasCx = findIn(sheet(CANCELLED), 'AWB Number', awb).length > 0;
    const o = { 'Date': date, 'Time': time, 'Platform': rec.platform === 'Meesho' ? 'Meesho' : 'Flipkart', 'AWB Number': awb, 'Packet Barcode': packet,
      'Product': rec.product || '', 'Scanned By': me.name, 'Timestamp': ts, 'Order ID': rec.orderId || '', 'Order SKU': rec.orderSku || '',
      'Check': wasCx ? 'DISPATCHED AGAIN' : (rec.check || ''), 'Courier': rec.courier || '', 'Status': '' };
    newRows.push(o);
    const just = { date, time, by: me.name, awb, packet };
    idx.a[A] = { row: -1, ts, o: just }; if (!noBc) idx.p[P] = { row: -1, o: just };
    results.push(Object.assign(base, { ok: true, row: { date, time, platform: o.Platform, awb, packet, product: o.Product, by: me.name, ts, orderId: o['Order ID'], orderSku: o['Order SKU'], check: o.Check, courier: o.Courier, status: '' } }));
  });
  if (newRows.length) appendObjs(sh, newRows);
  return results;
}
function appendObjs(sh, objs) {
  const c = cols(sh), w = sh.getLastColumn();
  const rows = objs.map(o => { const r = new Array(w).fill(''); Object.keys(o).forEach(h => { if (c[h]) r[c[h] - 1] = o[h]; }); return r; });
  const start = sh.getLastRow() + 1;
  const rg = sh.getRange(start, 1, rows.length, w);
  rg.setNumberFormat('@');                                    // keep long numbers and dates as plain text
  const tsCol = c['Timestamp']; if (tsCol) sh.getRange(start, tsCol, rows.length, 1).setNumberFormat('0');
  rg.setValues(rows);
}
function logChange(type, r, me, reason) {
  sheet(CHANGES).appendRow([Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss'), type, "'" + (r.awb || ''), "'" + (r.packet || ''), me.name, reason || '', JSON.stringify(r)]);
}

/* ================= delete / cancel / undo ================= */
function pickRow(sh, awb, ts) {
  const c = cols(sh), rows = findIn(sh, 'AWB Number', awb);
  if (!rows.length) return 0;
  if (ts && c['Timestamp']) { const hit = rows.find(r => Number(sh.getRange(r, c['Timestamp']).getValue()) === ts); if (hit) return hit; }
  return rows[rows.length - 1];
}
function deleteScan(awb, ts, me) {
  awb = String(awb || '').trim();
  const sh = sheet(DISPATCH), r = pickRow(sh, awb, ts);
  if (!r) return { ok: false, error: 'AWB ' + awb + ' not found.' };
  const o = dispObj(rowAt(sh, r), cols(sh), r);
  sh.deleteRow(r); bumpGen();
  logChange('Deleted', clean(o), me);
  const cx = findIn(sheet(CANCELLED), 'AWB Number', awb).length > 0;
  return { ok: true, removed: clean(o), event: { type: 'deleted', awb: o.awb, packet: o.packet, after: { s: cx ? 'cancelled' : 'none' } } };
}
function deleteMany(items, me) {
  const done = [], failed = [], events = [];
  items.forEach(it => {
    const r = deleteScan(it.awb, Number(it.ts) || 0, me);
    if (r.ok) { done.push({ awb: it.awb, ts: it.ts }); events.push(r.event); } else failed.push({ awb: it.awb, error: r.error });
  });
  return { ok: true, done, failed, events };
}
function cancelScan(code, reason, me) {
  code = String(code || '').trim(); reason = String(reason || 'Cancelled').trim();
  const sh = sheet(DISPATCH);
  let r = pickRow(sh, code, 0);
  if (!r) { const p = findIn(sh, 'Packet Barcode', code); r = p[p.length - 1] || 0; }   // packet barcode scanned instead of AWB
  if (!r) {
    const cx = findIn(sheet(CANCELLED), 'AWB Number', code).length;
    return { ok: false, error: cx ? 'AWB ' + code + ' is already cancelled.' : 'AWB ' + code + ' is not in the dispatch list.' };
  }
  const v = rowAt(sh, r), o = dispObj(v, cols(sh), r);
  const at = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm');
  const orig = HEAD.map(h => { const c = cols(sh)[h]; return c ? v[c - 1] : ''; });
  appendObjs(sheet(CANCELLED), [{ 'Cancelled At': at, 'Cancelled By': me.name, 'Cancel Reason': reason, 'Date': o.date, 'Time': o.time, 'Platform': o.platform,
    'AWB Number': o.awb, 'Packet Barcode': o.packet, 'Product': o.product, 'Scanned By': o.by, 'Timestamp': o.ts, 'Courier': o.courier, 'Check': o.check, 'Original Row': JSON.stringify(orig) }]);
  sh.deleteRow(r); bumpGen();
  logChange('Cancelled', clean(o), me, reason);
  const row = Object.assign(clean(o), { status: 'Cancelled', cancelledAt: at, cancelledBy: me.name, cancelReason: reason });
  return { ok: true, row, event: { type: 'cancelled', awb: o.awb, packet: o.packet, after: { s: 'cancelled', at: at.slice(0, 10), r: reason } } };
}
function uncancelScan(awb, ts, me) {
  awb = String(awb || '').trim();
  const x = sheet(CANCELLED), r = pickRow(x, awb, ts);
  if (!r) return { ok: false, error: 'AWB ' + awb + ' is not in the Cancelled tab.' };
  const o = cxObj(rowAt(x, r), cols(x), r);
  const sh = sheet(DISPATCH);
  if (findIn(sh, 'AWB Number', awb).length) return { ok: false, error: 'AWB ' + awb + ' was already dispatched again. Delete that entry first.' };
  if (settings().uniquePacket && o.packet && o.packet.toUpperCase() !== NOBC && findIn(sh, 'Packet Barcode', o.packet).length) return { ok: false, error: 'Packet ' + o.packet + ' is already used on another parcel.' };
  appendObjs(sh, [{ 'Date': o.date, 'Time': o.time, 'Platform': o.platform, 'AWB Number': o.awb, 'Packet Barcode': o.packet, 'Product': o.product || '',
    'Scanned By': o.by, 'Timestamp': o.ts, 'Order ID': o.orderId || '', 'Order SKU': o.orderSku || '', 'Check': o.check || '', 'Courier': o.courier || '', 'Status': '' }]);
  x.deleteRow(r); bumpGen();
  logChange('Cancel undone', clean(o), me);
  const row = Object.assign(clean(o), { status: '', cancelledAt: '', cancelledBy: '', cancelReason: '' });
  return { ok: true, row, event: { type: 'uncancelled', awb: o.awb, packet: o.packet, date: o.date, after: { s: 'active', d: o.date, p: o.packet } } };
}
function moveOldCancelled() {
  const sh = sheet(DISPATCH), c = cols(sh);
  if (!c['Status']) return 0;
  const all = readSheet(sh), list = [];
  all.forEach((v, i) => { if (txt(v[c['Status'] - 1]) === 'Cancelled') list.push(i + 2); });
  if (!list.length) return 0;
  const objs = list.map(r => {
    const v = all[r - 2], o = dispObj(v, c, r), g = h => c[h] ? txt(v[c[h] - 1], 'dt') : '';
    return { 'Cancelled At': g('Cancelled At'), 'Cancelled By': g('Cancelled By'), 'Cancel Reason': g('Cancel Reason'), 'Date': o.date, 'Time': o.time, 'Platform': o.platform,
      'AWB Number': o.awb, 'Packet Barcode': o.packet, 'Product': o.product, 'Scanned By': o.by, 'Timestamp': o.ts, 'Courier': o.courier, 'Check': o.check,
      'Original Row': JSON.stringify(HEAD.map(h => c[h] ? v[c[h] - 1] : '')) };
  });
  appendObjs(sheet(CANCELLED), objs);
  list.reverse().forEach(r => sh.deleteRow(r));
  return list.length;
}

/* ================= search ================= */
function search(q) {
  q = String(q || '').trim();
  if (q.length < 3) return [];
  const out = [];
  [[DISPATCH, dispObj], [CANCELLED, cxObj]].forEach(([name, fn]) => {
    const sh = sheet(name), c = cols(sh);
    if (sh.getLastRow() < 2) return;
    const seen = {};
    ['AWB Number', 'Packet Barcode'].forEach(h => {
      if (!c[h]) return;
      sh.getRange(2, c[h], sh.getLastRow() - 1, 1).createTextFinder(q).matchCase(false).findAll().forEach(cell => {
        const r = cell.getRow(); if (seen[r] || out.length >= 50) return; seen[r] = 1;
        out.push(clean(fn(rowAt(sh, r), c, r)));
      });
    });
  });
  return out.sort((a, b) => (b.ts || 0) - (a.ts || 0));
}

/* ================= products (packet names) ================= */
function productList() {
  const sh = sheet(PRODUCTS), n = sh.getLastRow();
  return n < 2 ? [] : sh.getRange(2, 1, n - 1, 3).getDisplayValues().filter(r => r[0]).map(r => ({ code: r[0], name: r[1], sku: r[2] }));
}
function saveProduct(code, name, sku) {
  code = String(code || '').trim(); if (!code) return { ok: false, error: 'Code missing.' };
  const sh = sheet(PRODUCTS), r = findIn(sh, 'Code', code)[0];
  if (r) sh.getRange(r, 2, 1, 2).setValues([[name || '', sku || '']]); else sh.appendRow(["'" + code, name || '', sku || '']);
  return { ok: true };
}
function deleteProduct(code) {
  const sh = sheet(PRODUCTS), r = findIn(sh, 'Code', String(code || '').trim())[0];
  if (r) sh.deleteRow(r);
  return { ok: true };
}

/* ================= signed manifests → Google Drive ================= */
function manifestRoot() {
  const name = settings().folderName, it = DriveApp.getFoldersByName(name);
  return it.hasNext() ? it.next() : DriveApp.createFolder(name);
}
function saveManifest(b, me) {
  if (!b.data) return { ok: false, error: 'No file.' };
  const now = new Date(), day = Utilities.formatDate(now, TZ, 'yyyy-MM-dd'), time = Utilities.formatDate(now, TZ, 'HH:mm:ss');
  const root = manifestRoot(), it = root.getFoldersByName(day), folder = it.hasNext() ? it.next() : root.createFolder(day);
  const type = String(b.type || 'image/jpeg'), ext = type === 'application/pdf' ? 'pdf' : type === 'image/png' ? 'png' : 'jpg';
  const fname = [day, b.platform, b.courier, 'page ' + (b.page || 1), time.replace(/:/g, '')].join(' ') + '.' + ext;
  const file = folder.createFile(Utilities.newBlob(Utilities.base64Decode(b.data), type, fname));
  const parcels = dispatchRows(r => r.date === day && r.platform === b.platform && (!b.courier || b.courier === 'Other' || !r.courier || r.courier.toLowerCase().indexOf(String(b.courier).toLowerCase()) === 0)).length;
  sheet(MANIFESTS).appendRow([day, time, b.platform || '', b.courier || '', Number(b.page) || 1, me.name, parcels, fname, file.getUrl()]);
  return { ok: true, url: file.getUrl(), parcels };
}
function manifestList(date) {
  const sh = sheet(MANIFESTS);
  return readSheet(sh).map(v => ({ date: txt(v[0]), time: txt(v[1], 'time'), platform: txt(v[2]), courier: txt(v[3]), page: Number(v[4]) || 1, by: txt(v[5]), parcels: Number(v[6]) || 0, url: txt(v[8]) }))
    .filter(m => m.date === date);
}
