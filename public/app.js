const $ = id => document.getElementById(id), fmt = n => Number(n).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const SYM = {SAR:'ر.س', USD:'$'}, FQ = {monthly:'شهري', yearly:'سنوي'}, ST = {paid:'مدفوع', due:'مستحق اليوم', upcoming:'قادم'};
const badge = r => r.frequency ? `<span class="rec-badge">🔁 ${FQ[r.frequency]}${r.auto ? ' · تلقائي' : ''}</span>` : '';
const stBadge = r => `<span class="st st-${r.status}">${ST[r.status]}${r.status_override ? ' ✎' : ''}</span>`;
const api = async (u, o) => { const r = await fetch(u, o && {...o, headers:{'Content-Type':'application/json'}, body:JSON.stringify(o.body)}); const d = await r.json(); if (!r.ok) throw new Error(d.error); return d; };
const toast = m => { $('toast').textContent = m; $('toast').classList.add('on'); setTimeout(() => $('toast').classList.remove('on'), 2200); };
const esc = s => String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
let rows = [], recs = [], editingRec = null, CFG = {types:{}};
const TL = k => (CFG.types[k] || {}).label || k;
const opts = a => a.map(x => `<option>${esc(x)}</option>`).join('');
const mk = o => new URLSearchParams(Object.entries(o).filter(e => e[1])).toString();
const chartQs = extra => mk({from:$('fFrom').value,to:$('fTo').value,transport:$('fType').value,category:$('fCat').value,...extra}); // فلاتر الرسوم
const logQs = () => mk({transport:$('lType').value,category:$('lCat').value,status:$('lStatus').value});                              // فلاتر السجل
const FILTERS = {fFrom:'', fTo:'', fType:'', fCat:'', dispCur:'SAR', lType:'', lCat:'', lStatus:''};
const mark = () => { for (const [id, def] of Object.entries(FILTERS)) $(id).classList.toggle('act', $(id).value !== def); }; // تمييز الفلتر المختار
const bars = (list, label, max, cur) => list.length ? list.map(r => `<div class="bar"><span>${label(r)}</span><i style="width:${r.total/max*100}%"></i><span>${fmt(r.total)} ${SYM[cur]}</span></div>`).join('') : '<div class="empty">لا توجد بيانات مدفوعة</div>';
// الثلج (عام): المبلغ = الكيلوات × سعر الكيلو
const iceMode = () => !editingRec && $('transport').value === 'general' && $('category').value === 'ثلج';
function calc() { const k = parseFloat($('kg').value), p = parseFloat($('ppk').value), ok = iceMode() && k >= 0 && p >= 0;
  if (ok) $('amount').value = (k * p).toFixed(2); $('amount').readOnly = ok; }
function syncIce() { const on = iceMode(); $('iceWrap').hidden = !on; if (!on) { $('kg').value = ''; $('ppk').value = ''; } calc(); }
function fillCategories(sel) { $('category').innerHTML = opts(CFG.types[$('transport').value].categories); if (sel) $('category').value = sel; syncIce(); }
async function loadCharts() {
  const cur = $('dispCur').value, s = await api('/api/summary?'+chartQs({cur}));
  const cats = [...s.byCat].sort((a,b) => b.total-a.total), top = cats[0], max = Math.max(1, ...cats.map(r => r.total));
  $('kpis').innerHTML = `<div class="kpi"><small>المدفوع بالريال</small><b>${fmt(s.totals.sar)} ر.س</b></div><div class="kpi"><small>المدفوع بالدولار</small><b>${fmt(s.totals.usd)} $</b></div><div class="kpi"><small>عدد القيود المدفوعة</small><b>${s.totals.n}</b></div><div class="kpi"><small>أعلى بند</small><b>${top ? esc(top.category) : '—'}</b></div>`;
  $('bars').innerHTML = bars(cats, r => esc(r.category) + (r.transport !== 'general' ? ` <small>(${TL(r.transport)})</small>` : ''), max, cur);
  const ty = [...s.byType].sort((a,b) => b.total-a.total);
  $('types').innerHTML = bars(ty, r => TL(r.transport), Math.max(1, ...ty.map(r => r.total)), cur);
  const mm = Math.max(1, ...s.byMonth.map(r => r.total));
  $('months').innerHTML = s.byMonth.length ? s.byMonth.map(r => `<div class="mcol"><i style="height:${r.total/mm*120}px"></i>${r.month}<br>${Math.round(r.total).toLocaleString('en-US')}</div>`).join('') : '<div class="empty" style="width:100%">لا توجد بيانات مدفوعة</div>';
}
async function loadLog() {
  rows = await api('/api/expenses?'+logQs());
  $('rows').innerHTML = rows.length ? rows.map(r => `<tr><td>${r.date}${badge(r)}</td><td>${TL(r.transport)}</td><td>${esc(r.category)}${r.qty_kg != null ? `<small>${r.qty_kg} كجم × ${r.unit_price}</small>` : ''}</td><td class="amt">${fmt(r.amount)}<span class="cur">${r.currency}</span></td><td class="num">${fmt(r.sar)}</td><td class="num">${fmt(r.usd)}</td><td>${stBadge(r)}</td><td>${esc(r.notes)}</td><td class="np">${r.status !== 'paid' ? `<button class="pay" onclick="markPaid(${r.id})">تم الدفع</button>` : ''}<button onclick="edit(${r.id})">تعديل</button><button class="del" onclick="del(${r.id})">حذف</button></td></tr>`).join('') : '<tr><td colspan="9" class="empty">لا توجد مصروفات</td></tr>';
}
const load = () => Promise.all([loadCharts(), loadLog(), loadRec()]); // بعد أي إضافة/تعديل/حذف
function reset() { $('form').reset(); $('id').value = ''; $('date').value = new Date().toLocaleDateString('sv-SE'); $('formTitle').textContent = 'إضافة مصروف'; $('cancel').hidden = true; $('recWrap').hidden = false; $('freqWrap').hidden = true; $('applyWrap').hidden = true; $('date').disabled = false; $('recur').disabled = false; $('status').disabled = false; editingRec = null; fillCategories(); }
window.edit = id => { const r = rows.find(x => x.id === id); $('id').value = id; $('date').value = r.date; $('transport').value = r.transport; fillCategories(r.category); $('currency').value = r.currency; $('amount').value = r.amount;
  if (r.qty_kg != null) { $('kg').value = r.qty_kg; $('ppk').value = r.unit_price; calc(); }
  $('status').value = r.status_override || 'auto'; $('notes').value = r.notes; $('formTitle').textContent = 'تعديل مصروف'; $('cancel').hidden = false; $('recWrap').hidden = true; $('entry').scrollIntoView({behavior:'smooth',block:'start'}); };
window.del = async id => { if (!confirm('حذف هذا المصروف؟')) return; await api('/api/expenses/'+id, {method:'DELETE', body:{}}); toast('تم الحذف'); load(); };
window.markPaid = async id => { await api(`/api/expenses/${id}/status`, {method:'POST', body:{status:'paid'}}); toast('تم تسجيل الدفع'); load(); };
async function loadRec() { const L = recs = await api('/api/recurring');
  $('recList').innerHTML = L.length ? `<div class="tw"><table><thead><tr><th>التكرار</th><th>البند</th><th>المبلغ</th><th>القيد القادم</th><th class="np"></th></tr></thead><tbody>${L.map(r => `<tr><td>🔁 ${FQ[r.frequency]}</td><td>${TL(r.transport)} - ${esc(r.category)}</td><td class="amt">${fmt(r.amount)}<span class="cur">${r.currency}</span></td><td>${r.next_date}</td><td class="np"><button onclick="editRec(${r.id})">تعديل</button><button class="del" onclick="stopRec(${r.id})">إيقاف</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">لا توجد مصروفات متكررة</div>'; }
window.stopRec = async id => { if (!confirm('إيقاف هذا التكرار؟ المصروفات التي أُضيفت سابقاً تبقى كما هي.')) return; await api('/api/recurring/'+id, {method:'DELETE', body:{}}); toast('تم إيقاف التكرار'); load(); };
window.editRec = id => { const r = recs.find(x => x.id === id); editingRec = id; $('id').value = '';
  $('transport').value = r.transport; fillCategories(r.category); $('currency').value = r.currency; $('amount').value = r.amount; $('notes').value = r.notes;
  $('date').value = r.start_date; $('date').disabled = true; $('status').value = 'auto'; $('status').disabled = true; $('recur').checked = true; $('recur').disabled = true; $('recWrap').hidden = false; $('freqWrap').hidden = false; $('freq').value = r.frequency; $('applyWrap').hidden = false; $('applyAll').checked = false;
  $('formTitle').textContent = 'تعديل مصروف متكرر (يُحدّث القيود غير المدفوعة والقادمة)'; $('cancel').hidden = false; $('entry').scrollIntoView({behavior:'smooth',block:'start'}); };
$('recur').onchange = () => { $('freqWrap').hidden = !$('recur').checked; };
$('cancel').onclick = reset;
$('transport').onchange = () => fillCategories();
$('category').onchange = syncIce; $('kg').oninput = calc; $('ppk').oninput = calc;
$('form').onsubmit = async e => { e.preventDefault(); const id = $('id').value, body = {date:$('date').value, transport:$('transport').value, category:$('category').value, currency:$('currency').value, amount:$('amount').value, status:$('status').value, notes:$('notes').value};
  if (iceMode()) { body.qty_kg = $('kg').value; body.unit_price = $('ppk').value; }
  if (!id && $('recur').checked) { body.recurring = true; body.frequency = $('freq').value; }
  let res; try { if (editingRec) { body.frequency = $('freq').value; body.apply_all = $('applyAll').checked; res = await api('/api/recurring/'+editingRec, {method:'PUT', body}); } else res = await api(id ? '/api/expenses/'+id : '/api/expenses', {method:id ? 'PUT' : 'POST', body}); toast(res && res.updated !== undefined ? (res.updated ? `تم الحفظ وتحديث ${res.updated} قيد في السجل` : 'تم الحفظ. القيود المدفوعة سابقاً لم تتغير') : 'تم الحفظ'); reset(); await load(); if (res && res.id && !rows.some(r => r.id === res.id)) toast('تم الحفظ، لكنه مخفي حالياً بسبب فلاتر السجل'); } catch (er) { toast(er.message); } };
['fFrom','fTo','fType','fCat','dispCur'].forEach(i => $(i).onchange = () => { loadCharts(); mark(); });
['lType','lCat','lStatus'].forEach(i => $(i).onchange = () => { loadLog(); mark(); });
$('fReset').onclick = () => { ['fFrom','fTo','fType','fCat'].forEach(i => $(i).value = ''); $('dispCur').value = 'SAR'; loadCharts(); mark(); };
$('lReset').onclick = () => { ['lType','lCat','lStatus'].forEach(i => $(i).value = ''); loadLog(); mark(); };
$('csv').onclick = async () => { const L = await api('/api/expenses?'+logQs());
  if (!L.length) return toast('لا توجد بيانات للتصدير بهذا الخيار');
  const q = v => '"' + String(v).replace(/"/g, '""') + '"';
  const l = [['التاريخ','نوع النقل','البند','المبلغ المدخل','العملة','بالريال','بالدولار','الحالة','الكيلوات','سعر الكيلو','التكرار','ملاحظات'].join(';'), ...L.map(r => [r.date, TL(r.transport), q(r.category), r.amount, r.currency, r.sar.toFixed(2), r.usd.toFixed(2), ST[r.status], r.qty_kg ?? '', r.unit_price ?? '', r.frequency ? FQ[r.frequency] : '', q(r.notes)].join(';'))];
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + l.join('\r\n')], {type:'text/csv;charset=utf-8'})); a.download = 'expenses.csv'; a.click(); };
(async () => { CFG = await api('/api/config'); const keys = Object.keys(CFG.types);
  $('transport').innerHTML = keys.map(k => `<option value="${k}">${CFG.types[k].label}</option>`).join('');
  $('fType').innerHTML += keys.map(k => `<option value="${k}">${CFG.types[k].label}</option>`).join('');
  const allCats = opts([...new Set(keys.flatMap(k => CFG.types[k].categories))]), typeOpts = keys.map(k => `<option value="${k}">${CFG.types[k].label}</option>`).join('');
  $('fCat').innerHTML += allCats; $('lCat').innerHTML += allCats; $('lType').innerHTML += typeOpts;
  $('rateNote').textContent = `سعر الصرف المعتمد: 1 دولار = ${CFG.rate} ريال`; reset(); mark(); load(); })();


// OneDrive folder configuration (Microsoft sign-in happens in the OneDrive desktop app)
$('saveOneDrivePath').onclick = async () => {
  const btn = $('saveOneDrivePath'); btn.disabled = true; btn.textContent = 'جارٍ الحفظ...';
  try {
    const r = await api('/api/backup-settings', {method:'POST', body:{oneDrivePath:$('oneDrivePathInput').value}});
    $('oneDriveSetupHint').textContent = r.onedrive ? 'تم حفظ المسار وإنشاء نسخة اختبار داخل المجلد.' : 'تم حفظ المسار، لكن تعذرت الكتابة إلى OneDrive: ' + (r.errors || []).join('، ');
    toast(r.onedrive ? 'تم ربط مجلد النسخ بنجاح' : 'حُفظ المسار لكن النسخ السحابي لم يكتمل'); await loadBackups();
  } catch (e) { toast(e.message); }
  finally { btn.disabled = false; btn.textContent = 'حفظ مسار المجلد'; }
};
// Backup dashboard
async function loadBackups() {
  try {
    const b = await api('/api/backups');
    const settings = await api('/api/backup-settings');
    if (document.activeElement !== $('oneDrivePathInput')) $('oneDrivePathInput').value = settings.oneDrivePath || '';
    $('localBackupState').textContent = 'مفعّل';
    $('cloudBackupState').textContent = b.oneDriveAvailable ? 'مجلد OneDrive متاح' : (b.oneDriveConfigured ? 'المجلد غير متاح' : 'غير مُعدّ');
    $('cloudBackupState').className = b.oneDriveAvailable ? 'good' : 'warn';
    $('lastBackupAt').textContent = b.last?.at ? new Date(b.last.at).toLocaleString('ar-SA') : 'لم تُنشأ بعد';
    $('backupNote').textContent = b.oneDriveAvailable
      ? `النسخ المحلية محفوظة في مجلد backups، والنسخ السحابية في ${b.oneDrivePath}. يتم حذف النسخ الأقدم من 90 يومًا.`
      : 'النسخ المحلية تعمل. لتفعيل النسخ إلى OneDrive، سجّلي الدخول إلى تطبيق OneDrive في Windows ثم أدخلي مسار مجلده المتزامن واحفظيه. لن تُعد نسخة OneDrive ناجحة حتى تظهر الحالة متصلة.';
    $('backupList').innerHTML = b.files.length ? b.files.slice(0,12).map(f => `<div class="backup-row"><span>${new Date(f.modified).toLocaleString('ar-SA')} <small>${f.name}</small></span><span class="backup-actions"><a href="/api/backups/${encodeURIComponent(f.name)}" download>تنزيل</a><button type="button" onclick="restoreBackup('${f.name}')">استعادة</button></span></div>`).join('') : '<div class="empty">لا توجد نسخ احتياطية حتى الآن</div>';
  } catch (e) { $('backupNote').textContent = 'تعذر تحميل حالة النسخ الاحتياطي: ' + e.message; }
}
$('backupNow').onclick = async () => {
  $('backupNow').disabled = true; $('backupNow').textContent = 'جارٍ إنشاء النسخة...';
  try { const r = await api('/api/backups', {method:'POST', body:{}});
    toast(r.onedrive ? 'تم إنشاء النسخة المحلية ونسخة OneDrive' : 'تم إنشاء النسخة المحلية؛ OneDrive غير متصل');
    await loadBackups();
  } catch (e) { toast('تعذر إنشاء النسخة: ' + e.message); }
  finally { $('backupNow').disabled = false; $('backupNow').textContent = 'إنشاء نسخة الآن'; }
};
loadBackups();
setInterval(loadBackups, 60000);

window.restoreBackup = async name => {
  if (!confirm(`استعادة النسخة ${name}؟ سيتم استبدال بيانات قاعدة البيانات الحالية. سيُنشئ النظام نسخة أمان من البيانات الحالية أولاً.`)) return;
  try { await api(`/api/backups/${encodeURIComponent(name)}/restore`, {method:'POST', body:{}}); toast('تمت استعادة النسخة. حدّثي الصفحة لعرض البيانات.'); await load(); await loadBackups(); }
  catch (e) { toast('تعذرت الاستعادة: ' + e.message); }
};
