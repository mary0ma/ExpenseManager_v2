// Zero-dependency server: Node >= 22.5 (built-in node:sqlite)
const http = require('node:http'), fs = require('node:fs'), path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const PORT = process.env.PORT || 3000;
const db = new DatabaseSync(path.join(__dirname, 'expenses.db'));

// Backup policy: create a snapshot after every successful data change; keep 90 days.
const BACKUP_RETENTION_DAYS = 90;
const LOCAL_BACKUP_DIR = path.join(__dirname, 'backups');
const BACKUP_SETTINGS_FILE = path.join(__dirname, 'backup-settings.json');
function readBackupSettings() { try { return JSON.parse(fs.readFileSync(BACKUP_SETTINGS_FILE, 'utf8')); } catch { return {}; } }
function getOneDriveDir() {
  const saved = readBackupSettings().oneDrivePath;
  if (saved) return path.resolve(saved);
  const configured = process.env.ONEDRIVE_BACKUP_DIR;
  if (configured) return path.resolve(configured);
  const root = process.env.OneDrive || process.env.OneDriveCommercial || process.env.OneDriveConsumer;
  return root ? path.join(root, 'ExpenseAppBackups') : null;
}
function backupFileName(kind) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return `expenses-${kind}-${stamp}.db`;
}
function pruneBackups(dir) {
  if (!fs.existsSync(dir)) return;
  const cutoff = Date.now() - BACKUP_RETENTION_DAYS * 86400000;
  for (const name of fs.readdirSync(dir)) {
    if (!/^expenses-(daily|change|manual)-.*\.db$/.test(name)) continue;
    const file = path.join(dir, name);
    try { if (fs.statSync(file).mtimeMs < cutoff) fs.unlinkSync(file); } catch {}
  }
}
function createBackup(kind = 'change') {
  const result = { local: false, onedrive: false, onedrivePath: null, errors: [] };
  try {
    fs.mkdirSync(LOCAL_BACKUP_DIR, { recursive: true });
    // Ensure any SQLite journal content is committed before copying the database.
    try { db.exec('PRAGMA wal_checkpoint(FULL)'); } catch {}
    const name = backupFileName(kind);
    fs.copyFileSync(path.join(__dirname, 'expenses.db'), path.join(LOCAL_BACKUP_DIR, name));
    result.local = true;
    pruneBackups(LOCAL_BACKUP_DIR);
    const cloudDir = getOneDriveDir();
    if (cloudDir) {
      try {
        fs.mkdirSync(cloudDir, { recursive: true });
        fs.copyFileSync(path.join(LOCAL_BACKUP_DIR, name), path.join(cloudDir, name));
        pruneBackups(cloudDir);
        result.onedrive = true;
        result.onedrivePath = cloudDir;
      } catch (e) { result.errors.push(`OneDrive: ${e.message}`); }
    } else {
      result.errors.push('لم يتم العثور على مجلد OneDrive المتزامن. سجّلي الدخول إلى OneDrive أو عيّني ONEDRIVE_BACKUP_DIR.');
    }
  } catch (e) { result.errors.push(`Local: ${e.message}`); }
  lastBackupResult = { ...result, kind, at: new Date().toISOString() };
  return lastBackupResult;
}
let lastBackupResult = null;
function backupAfterChange() {
  try { createBackup('change'); } catch (e) { console.error('Backup failed:', e.message); }
}
db.exec(`CREATE TABLE IF NOT EXISTS expenses(
  id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL, transport TEXT NOT NULL DEFAULT 'general', category TEXT NOT NULL,
  amount REAL NOT NULL CHECK(amount>=0), currency TEXT NOT NULL DEFAULT 'SAR', notes TEXT DEFAULT '',
  qty_kg REAL, unit_price REAL, status_override TEXT, recurring_id INTEGER, frequency TEXT, auto INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP);
  CREATE INDEX IF NOT EXISTS ix_date ON expenses(date);
  CREATE TABLE IF NOT EXISTS recurring(
  id INTEGER PRIMARY KEY AUTOINCREMENT, start_date TEXT NOT NULL, transport TEXT NOT NULL, category TEXT NOT NULL,
  amount REAL NOT NULL, currency TEXT NOT NULL, notes TEXT DEFAULT '', frequency TEXT NOT NULL,
  generated INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1);`);
// ترحيل قواعد البيانات القديمة (يضيف الأعمدة الناقصة)
const hasCol = n => db.prepare('PRAGMA table_info(expenses)').all().some(c => c.name === n);
const addCol = (n, ddl) => { if (!hasCol(n)) db.exec(`ALTER TABLE expenses ADD COLUMN ${n} ${ddl}`); };
addCol('currency', "TEXT NOT NULL DEFAULT 'SAR'"); addCol('transport', "TEXT NOT NULL DEFAULT 'general'");
addCol('recurring_id', 'INTEGER'); addCol('frequency', 'TEXT'); addCol('auto', 'INTEGER NOT NULL DEFAULT 0');
addCol('qty_kg', 'REAL'); addCol('unit_price', 'REAL'); addCol('status_override', 'TEXT');
// "إيجار سيارات" و"رسوم شحن" لم تعد ضمن "عام": ننقل القيود القديمة إلى الداخلي/الخارجي
for (const t of ['expenses', 'recurring']) {
  db.exec(`UPDATE ${t} SET transport='internal', category='إيجار السيارة' WHERE transport='general' AND category='إيجار سيارات'`);
  db.exec(`UPDATE ${t} SET transport='external' WHERE transport='general' AND category='رسوم شحن'`);
}
const TYPES = { // نوع النقل → البنود المسموحة. للتعديل غيّر القوائم هنا
  general:  { label: 'عام',   categories: ['رواتب','ثلج','فلين','كرتون','Ice Bag','ديزل','صيانة','نثريات'] },
  internal: { label: 'داخلي', categories: ['إيجار السيارة','البترول','راتب السائق','مكافأة السائق','غيار زيت','الإرسال بالمطار','بوليصة شحن','تخليص جمركي','رسوم مناولة'] },
  external: { label: 'خارجي', categories: ['مبلغ مقطوع','رسوم شحن'] }
};
const RATE = Number(process.env.USD_RATE) || 3.75; // 1 دولار = 3.75 ريال. لتغييره: USD_RATE=3.8 node server.js
const SAR = `CASE currency WHEN 'SAR' THEN amount ELSE amount*${RATE} END`;
const USD = `CASE currency WHEN 'USD' THEN amount ELSE amount/${RATE} END`;
const E = q => q.get('cur') === 'USD' ? USD : SAR;
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
// حالة الدفع: اليدوي (إن وُجد) وإلا حسب التاريخ: قبل اليوم = مدفوع، اليوم = مستحق، بعده = قادم
const STATUS = () => `CASE WHEN status_override IS NOT NULL THEN status_override WHEN date < '${today()}' THEN 'paid' WHEN date = '${today()}' THEN 'due' ELSE 'upcoming' END`;
const STATUSES = ['paid', 'due', 'upcoming'];
// تاريخ الدورة رقم n بعد تاريخ البداية بنفس اليوم (لو الشهر أقصر يُستخدم آخر يوم فيه، مثل 31 ← 30)
function addPeriod(start, n, freq) {
  const [y, m, d] = start.split('-').map(Number), tot = (m - 1) + (freq === 'yearly' ? 12 * n : n);
  const ny = y + Math.floor(tot / 12), nm = tot % 12, last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return `${ny}-${String(nm + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}
// يضيف تلقائياً كل المصروفات المتكررة المستحقة حتى اليوم (يعمل عند التشغيل وعند كل طلب وكل ساعة)
function generateDue() {
  const ins = db.prepare('INSERT INTO expenses(date,transport,category,amount,currency,notes,recurring_id,frequency,auto) VALUES(?,?,?,?,?,?,?,?,1)');
  db.exec('BEGIN');
  let changed = false;
  try {
    for (const t of db.prepare('SELECT * FROM recurring WHERE active=1').all()) {
      let g = t.generated, next;
      while (g < 1200 && (next = addPeriod(t.start_date, g + 1, t.frequency)) <= today()) {
        ins.run(next, t.transport, t.category, t.amount, t.currency, t.notes, t.id, t.frequency); g++; changed = true;
      }
      if (g !== t.generated) db.prepare('UPDATE recurring SET generated=? WHERE id=?').run(g, t.id);
    }
    db.exec('COMMIT');
    if (changed) backupAfterChange();
  } catch (e) { db.exec('ROLLBACK'); console.error(e); }
}
generateDue(); setInterval(generateDue, 3600 * 1000);

const MIME = {'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript'};
const send = (res, code, data) => { res.writeHead(code, {'Content-Type':'application/json; charset=utf-8'}); res.end(JSON.stringify(data)); };
const body = req => new Promise((ok, bad) => { let b=''; req.on('data', c => { b+=c; if (b.length>1e6) req.destroy(); }); req.on('end', () => { try { ok(JSON.parse(b||'{}')); } catch { bad(new Error('JSON غير صالح')); } }); });
const blank = v => v === undefined || v === null || String(v).trim() === '';
function validate(d) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date||'')) throw new Error('التاريخ مطلوب');
  if (!TYPES[d.transport]) throw new Error('نوع النقل غير صحيح');
  if (!TYPES[d.transport].categories.includes(d.category)) throw new Error('البند لا يناسب نوع النقل');
  if (!['SAR','USD'].includes(d.currency)) throw new Error('العملة غير صحيحة');
  let amount = Number(d.amount), qty = null, price = null;
  if (d.transport === 'general' && d.category === 'ثلج' && !blank(d.qty_kg) && !blank(d.unit_price)) { // الثلج: المبلغ = الكيلوات × سعر الكيلو
    qty = Number(d.qty_kg); price = Number(d.unit_price);
    if (!(qty >= 0) || !(price >= 0)) throw new Error('عدد الكيلوات أو سعر الكيلو غير صحيح');
    amount = Math.round(qty * price * 100) / 100;
  } else if (blank(d.amount)) throw new Error('المبلغ مطلوب');
  if (!Number.isFinite(amount) || amount < 0) throw new Error('المبلغ غير صحيح');
  const st = blank(d.status) || d.status === 'auto' ? null : d.status;
  if (st && !STATUSES.includes(st)) throw new Error('حالة الدفع غير صحيحة');
  return { date: d.date, transport: d.transport, category: d.category, amount, currency: d.currency, notes: String(d.notes||'').slice(0,500), qty, price, st };
}
function where(q, forceStatus) {
  const c = [], p = [], st = forceStatus || q.get('status');
  if (q.get('from')) { c.push('date>=?'); p.push(q.get('from')); }
  if (q.get('to')) { c.push('date<=?'); p.push(q.get('to')); }
  if (q.get('transport')) { c.push('transport=?'); p.push(q.get('transport')); }
  if (q.get('category')) { c.push('category=?'); p.push(q.get('category')); }
  if (STATUSES.includes(st)) { c.push(`(${STATUS()})=?`); p.push(st); }
  return [c.length ? 'WHERE '+c.join(' AND ') : '', p];
}
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'), q = url.searchParams, p = url.pathname;
  try {
    if (p === '/api/backup-settings' && req.method === 'GET') {
      return send(res, 200, { oneDrivePath: getOneDriveDir() || '' });
    }
    if (p === '/api/backup-settings' && req.method === 'POST') {
      const data = await body(req), value = String(data.oneDrivePath || '').trim();
      if (!value) return send(res, 400, { error: 'أدخلي مسار مجلد OneDrive' });
      const resolved = path.resolve(value);
      fs.mkdirSync(resolved, { recursive: true });
      fs.writeFileSync(BACKUP_SETTINGS_FILE, JSON.stringify({ oneDrivePath: resolved }, null, 2));
      const test = createBackup('manual');
      return send(res, 200, { ok: true, oneDrivePath: resolved, onedrive: test.onedrive, errors: test.errors });
    }
    if (p === '/api/backups/config' && req.method === 'POST') {
      const data = await body(req);
      const folder = String(data.oneDrivePath || '').trim();
      const config = folder ? { oneDrivePath: path.resolve(folder) } : {};
      fs.writeFileSync(BACKUP_SETTINGS_FILE, JSON.stringify(config, null, 2));
      return send(res, 200, { ok: true, oneDrivePath: config.oneDrivePath || null });
    }
    if (p === '/api/backups' && req.method === 'GET') {
      const files = fs.existsSync(LOCAL_BACKUP_DIR) ? fs.readdirSync(LOCAL_BACKUP_DIR)
        .filter(n => /^expenses-(daily|change|manual)-.*\.db$/.test(n))
        .map(name => ({ name, size: fs.statSync(path.join(LOCAL_BACKUP_DIR, name)).size, modified: fs.statSync(path.join(LOCAL_BACKUP_DIR, name)).mtime.toISOString() }))
        .sort((a,b) => b.modified.localeCompare(a.modified)) : [];
      const cloudDir = getOneDriveDir();
      return send(res, 200, { retentionDays: BACKUP_RETENTION_DAYS, localDir: LOCAL_BACKUP_DIR,
        oneDriveConfigured: !!cloudDir, oneDrivePath: cloudDir,
        oneDriveAvailable: !!cloudDir && fs.existsSync(cloudDir), last: lastBackupResult, files });
    }
    if (p === '/api/backups' && req.method === 'POST') {
      const result = createBackup('manual');
      return send(res, result.local ? 200 : 500, result);
    }
    const backupRestore = p.match(/^\/api\/backups\/([A-Za-z0-9_.-]+)\/restore$/);
    if (backupRestore && req.method === 'POST') {
      const name = backupRestore[1];
      if (!/^expenses-(daily|change|manual)-.*\.db$/.test(name)) return send(res, 400, { error: 'اسم النسخة غير صالح' });
      const file = path.join(LOCAL_BACKUP_DIR, name);
      if (!fs.existsSync(file)) return send(res, 404, { error: 'النسخة غير موجودة' });
      // Keep a safety snapshot of the current database before restoring anything.
      const safety = createBackup('manual');
      if (!safety.local) throw new Error('تعذر إنشاء نسخة أمان قبل الاستعادة؛ لم يتم تغيير قاعدة البيانات');
      const escaped = file.replace(/'/g, "''");
      db.exec(`ATTACH DATABASE '${escaped}' AS restoredb`);
      try {
        db.exec('BEGIN');
        db.exec('DELETE FROM expenses; DELETE FROM recurring;');
        db.exec('INSERT INTO expenses SELECT * FROM restoredb.expenses;');
        db.exec('INSERT INTO recurring SELECT * FROM restoredb.recurring;');
        db.exec("DELETE FROM sqlite_sequence WHERE name IN ('expenses','recurring');");
        db.exec("INSERT INTO sqlite_sequence(name,seq) SELECT name,seq FROM restoredb.sqlite_sequence WHERE name IN ('expenses','recurring');");
        db.exec('COMMIT');
      } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
      finally { try { db.exec('DETACH DATABASE restoredb'); } catch {} }
      backupAfterChange();
      return send(res, 200, { ok: true, safetyBackup: safety });
    }
    const backupDownload = p.match(/^\/api\/backups\/([A-Za-z0-9_.-]+)$/);
    if (backupDownload && req.method === 'GET') {
      const name = backupDownload[1];
      if (!/^expenses-(daily|change|manual)-.*\.db$/.test(name)) return send(res, 400, { error: 'اسم النسخة غير صالح' });
      const file = path.join(LOCAL_BACKUP_DIR, name);
      if (!fs.existsSync(file)) return send(res, 404, { error: 'النسخة غير موجودة' });
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${name}"` });
      return fs.createReadStream(file).pipe(res);
    }
    if (p === '/api/config') return send(res, 200, { rate: RATE, types: TYPES });
    if (p === '/api/expenses' && req.method === 'GET') {
      generateDue();
      const [w, a] = where(q);
      return send(res, 200, db.prepare(`SELECT *, ${SAR} AS sar, ${USD} AS usd, ${STATUS()} AS status FROM expenses ${w} ORDER BY date DESC, id DESC`).all(...a));
    }
    if (p === '/api/expenses' && req.method === 'POST') {
      const d = await body(req), v = validate(d); let rid = null;
      if (d.recurring) {
        if (!['monthly','yearly'].includes(d.frequency)) throw new Error('نوع التكرار غير صحيح');
        rid = Number(db.prepare('INSERT INTO recurring(start_date,transport,category,amount,currency,notes,frequency) VALUES(?,?,?,?,?,?,?)').run(v.date, v.transport, v.category, v.amount, v.currency, v.notes, d.frequency).lastInsertRowid);
      }
      const r = db.prepare('INSERT INTO expenses(date,transport,category,amount,currency,notes,qty_kg,unit_price,status_override,recurring_id,frequency) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
        .run(v.date, v.transport, v.category, v.amount, v.currency, v.notes, v.qty, v.price, v.st, rid, rid ? d.frequency : null);
      if (rid) generateDue();
      backupAfterChange();
      return send(res, 201, { id: Number(r.lastInsertRowid) });
    }
    const m = p.match(/^\/api\/expenses\/(\d+)$/);
    if (m && req.method === 'PUT') {
      const v = validate(await body(req));
      db.prepare('UPDATE expenses SET date=?,transport=?,category=?,amount=?,currency=?,notes=?,qty_kg=?,unit_price=?,status_override=? WHERE id=?')
        .run(v.date, v.transport, v.category, v.amount, v.currency, v.notes, v.qty, v.price, v.st, +m[1]);
      backupAfterChange();
      return send(res, 200, { ok: true });
    }
    if (m && req.method === 'DELETE') { db.prepare('DELETE FROM expenses WHERE id=?').run(+m[1]); backupAfterChange(); return send(res, 200, { ok: true }); }
    const ms = p.match(/^\/api\/expenses\/(\d+)\/status$/); // تغيير حالة الدفع يدوياً: auto | paid | due | upcoming
    if (ms && req.method === 'POST') {
      const s = (await body(req)).status;
      if (s !== 'auto' && !STATUSES.includes(s)) throw new Error('حالة الدفع غير صحيحة');
      db.prepare('UPDATE expenses SET status_override=? WHERE id=?').run(s === 'auto' ? null : s, +ms[1]);
      backupAfterChange();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/summary') { // الإجماليات والرسوم: المدفوع فقط
      generateDue();
      const [w, a] = where(q, 'paid');
      const byCat = db.prepare(`SELECT transport, category, SUM(${E(q)}) total, COUNT(*) n FROM expenses ${w} GROUP BY transport, category`).all(...a);
      const byType = db.prepare(`SELECT transport, SUM(${E(q)}) total FROM expenses ${w} GROUP BY transport`).all(...a);
      const byMonth = db.prepare(`SELECT substr(date,1,7) month, SUM(${E(q)}) total FROM expenses ${w} GROUP BY month ORDER BY month`).all(...a);
      const totals = db.prepare(`SELECT COALESCE(SUM(${SAR}),0) sar, COALESCE(SUM(${USD}),0) usd, COUNT(*) n FROM expenses ${w}`).get(...a);
      return send(res, 200, { total: byCat.reduce((s, r) => s + r.total, 0), totals, byCat, byType, byMonth });
    }
    if (p === '/api/recurring' && req.method === 'GET')
      return send(res, 200, db.prepare('SELECT * FROM recurring WHERE active=1 ORDER BY id DESC').all().map(t => ({ ...t, next_date: addPeriod(t.start_date, t.generated + 1, t.frequency) })));
    const rm = p.match(/^\/api\/recurring\/(\d+)$/);
    if (rm && req.method === 'PUT') { // تعديل تكرار: يُطبَّق على القيود القادمة فقط
      const t = db.prepare('SELECT * FROM recurring WHERE id=? AND active=1').get(+rm[1]); if (!t) throw new Error('التكرار غير موجود');
      const d = await body(req), v = validate({ ...d, date: t.start_date });
      if (!['monthly','yearly'].includes(d.frequency)) throw new Error('نوع التكرار غير صحيح');
      let start = t.start_date, gen = t.generated;
      if (d.frequency !== t.frequency) { start = addPeriod(t.start_date, t.generated, t.frequency); gen = 0; }
      db.prepare('UPDATE recurring SET start_date=?,transport=?,category=?,amount=?,currency=?,notes=?,frequency=?,generated=? WHERE id=?').run(start, v.transport, v.category, v.amount, v.currency, v.notes, d.frequency, gen, t.id);
      // نحدّث القيود الموجودة في السجل: غير المدفوعة (قادمة/مستحقة) دائماً، والمدفوعة فقط إذا طلب المستخدم ذلك
      const unpaidOnly = d.apply_all ? '' : ` AND (${STATUS()}) != 'paid'`;
      const updated = db.prepare(`UPDATE expenses SET transport=?,category=?,amount=?,currency=?,notes=?,frequency=?,qty_kg=NULL,unit_price=NULL WHERE recurring_id=?${unpaidOnly}`)
        .run(v.transport, v.category, v.amount, v.currency, v.notes, d.frequency, t.id).changes;
      generateDue(); backupAfterChange(); return send(res, 200, { ok: true, updated: Number(updated) });
    }
    if (rm && req.method === 'DELETE') { db.prepare('UPDATE recurring SET active=0 WHERE id=?').run(+rm[1]); backupAfterChange(); return send(res, 200, { ok: true }); }
    if (p.startsWith('/api/')) return send(res, 404, { error: 'غير موجود' });
    const f = path.join(__dirname, 'public', p === '/' ? 'index.html' : p);
    if (!f.startsWith(path.join(__dirname, 'public')) || !fs.existsSync(f)) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
  } catch (e) { send(res, 400, { error: e.message }); }
}).listen(PORT, () => console.log(`http://localhost:${PORT}`));
