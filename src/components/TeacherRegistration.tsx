// ============================================================
// ADMIN: Pendaftaran Guru Baharu
//  • Firebase (teachers/{login}) — guru terus muncul di Portal Guru
//  • Google Sheet "Senarai Guru" 2027 (nama guru sahaja) — melalui SKRIP_SENARAI_GURU_2027.gs
//    (Google Sheet lama "copy admin cloud" tidak dikemas kini lagi)
//  • Cadangan Login ID ikut turutan: seni63 → seni64 (Firebase + senarai log masuk + Sheet)
// ============================================================
import React, { useEffect, useMemo, useState } from 'react';
import { UserPlus, Loader2, Trash2, Save, Search, Wand2, Pencil, UserMinus, RotateCcw, X, FileSpreadsheet, CheckCircle2, AlertTriangle, RefreshCw, Settings2 } from 'lucide-react';
import { NewTeacher, isMoved, SheetRegistryInfo, TEACHER_SHEET_URL, fetchSheetRegistry, loadRegistryScriptUrl, pushTeacherToSheet, pushTeachersBulk, saveRegistryScriptUrl, suggestNextLogin } from '../services/teacherService';

interface Props {
  fsTeachers: NewTeacher[];
  existingTeachers: any[];   // senarai penuh (Google Sheet + Firebase) — semak pendua & turutan login
  onSave: (t: NewTeacher) => Promise<NewTeacher>;
  onDelete: (t: NewTeacher, permanent?: boolean) => Promise<void>;   // permanent=false → tanda BERPINDAH
  adminName?: string;
}

const input = 'w-full px-3 py-2.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-400 bg-white';
const label = 'block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1';
const blank: NewTeacher = { login: '', name: '', designation: 'Guru Akademik', department: '', grade: 'DG9', email: '', phone: '', photo: '' };
const loginOf = (t: any) => String(t?.LOGIN ?? t?.login ?? t?.Login ?? t?.id ?? '').trim();
const nameOf = (t: any) => String(t?.['NAMA GURU'] ?? t?.namaguru ?? t?.name ?? '').trim();

const TeacherRegistration: React.FC<Props> = ({ fsTeachers, existingTeachers, onSave, onDelete, adminName = '' }) => {
  const [f, setF] = useState<NewTeacher>(blank);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [q, setQ] = useState('');
  const [scriptUrl, setScriptUrl] = useState('');
  const [urlDraft, setUrlDraft] = useState('');
  const [showSetup, setShowSetup] = useState(false);
  const [sheet, setSheet] = useState<SheetRegistryInfo | null>(null);
  const [checking, setChecking] = useState(false);
  const set = (k: keyof NewTeacher, v: string) => setF(p => ({ ...p, [k]: v }));
  const [editing, setEditing] = useState<string | null>(null);   // login guru yang sedang disunting
  const moved = useMemo(() => fsTeachers.filter(isMoved).sort((a, b) => String(b.movedAt).localeCompare(String(a.movedAt))), [fsTeachers]);

  const refreshSheet = async (url = scriptUrl) => {
    if (!url) { setSheet(null); return; }
    setChecking(true);
    setSheet(await fetchSheetRegistry(url));
    setChecking(false);
  };
  useEffect(() => { loadRegistryScriptUrl().then(u => { setScriptUrl(u); setUrlDraft(u); setShowSetup(!u); refreshSheet(u); }); /* eslint-disable-next-line */ }, []);

  // Semua login yang diketahui: Sheet (langsung) + senarai log masuk + Firebase
  const allLogins = useMemo(() => Array.from(new Set([
    ...(sheet?.maxSeni ? [`seni${sheet.maxSeni}`] : []), ...existingTeachers.map(loginOf), ...fsTeachers.map(t => t.login),   // termasuk guru berpindah (login tidak diguna semula)
  ].filter(Boolean))), [sheet, existingTeachers, fsTeachers]);
  const nextLogin = useMemo(() => suggestNextLogin(allLogins), [allLogins]);
  const bidangOptions = useMemo(() => Array.from(new Set([
    ...(sheet?.bidang || []), ...existingTeachers.map(t => String(t?.BIDANG ?? t?.bidang ?? t?.department ?? '').trim().toUpperCase()),
  ].filter(Boolean))).sort(), [sheet, existingTeachers]);

  // Borang kosong → isi cadangan login automatik
  useEffect(() => { setF(p => (p.login ? p : { ...p, login: nextLogin })); }, [nextLogin]);

  const saveUrl = async () => {
    try { await saveRegistryScriptUrl(urlDraft, adminName); setScriptUrl(urlDraft.trim()); setShowSetup(false); refreshSheet(urlDraft.trim()); }
    catch (e: any) { alert('Gagal simpan URL: ' + e.message); }
  };

  const save = async () => {
    setMsg(null);
    const login = f.login.trim();
    if (!f.name.trim() || !login) { setMsg({ ok: false, text: 'Nama penuh dan Login ID wajib diisi.' }); return; }
    const isEditingOwn = !!editing && editing.toLowerCase() === login.toLowerCase();
    const dup = existingTeachers.find(t => loginOf(t).toLowerCase() === login.toLowerCase());
    if (dup && !isEditingOwn) { setMsg({ ok: false, text: `Login ID ini sudah digunakan oleh ${nameOf(dup)}. Cadangan: ${nextLogin}` }); return; }
    const old = moved.find(t => t.login.toLowerCase() === login.toLowerCase());
    if (old && !isEditingOwn) { setMsg({ ok: false, text: `Login ID ini milik ${old.name} (guru berpindah). Guna butang Pulihkan jika guru ini kembali, atau guna ${nextLogin}.` }); return; }
    const sameName = existingTeachers.find(t => nameOf(t).toUpperCase() === f.name.trim().toUpperCase() && loginOf(t).toLowerCase() !== login.toLowerCase());
    if (sameName && !confirm(`${nameOf(sameName)} sudah berdaftar dengan Login ${loginOf(sameName)}. Teruskan daftar dengan Login baharu ${login}?`)) return;
    setBusy(true);
    try {
      const saved = await onSave({ ...f, login });
      let sheetNote = '';
      if (scriptUrl) {
        const r = await pushTeacherToSheet(scriptUrl, saved);
        sheetNote = r.ok ? ` • Google Sheet: ${r.created ? `baris ${r.row} ditambah` : `baris ${r.row} dikemas kini`}` : ` • ⚠ Google Sheet gagal: ${r.error}`;
        refreshSheet();
      } else sheetNote = ' • ⚠ Belum disalin ke Google Sheet (tetapkan URL Skrip Pendaftaran)';
      setMsg({ ok: true, text: `✅ ${saved.name} ${editing ? 'dikemas kini' : 'didaftarkan'}. Login / kata laluan: ${saved.login}${sheetNote}` });
      setF({ ...blank, login: '' }); setEditing(null);
    } catch (e: any) { setMsg({ ok: false, text: 'Gagal simpan: ' + e.message }); }
    finally { setBusy(false); }
  };

  const startEdit = (t: NewTeacher) => { setF({ ...blank, ...t }); setEditing(t.login); setMsg(null); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  const cancelEdit = () => { setF({ ...blank, login: '' }); setEditing(null); };

  /** Guru berpindah: tidak boleh log masuk lagi, nama dipadam dari Sheet. Rekod RPH lama kekal. */
  const remove = async (t: NewTeacher) => {
    if (!confirm(`Padam ${t.name} (${t.login}) — guru telah berpindah?\n\n• Tidak boleh log masuk lagi & hilang dari senarai guru\n• Nama dipadam dari Google Sheet\n• Rekod RPH lama TIDAK dipadam\n\nBoleh dipulihkan kemudian.`)) return;
    setBusy(true); setMsg(null);
    try {
      await onDelete(t, false);
      let note = '';
      if (scriptUrl) { const r = await pushTeacherToSheet(scriptUrl, t, 'delete'); note = r.ok ? ' • dipadam dari Google Sheet' : ` • ⚠ Sheet: ${r.error}`; refreshSheet(); }
      setMsg({ ok: true, text: `✅ ${t.name} ditanda BERPINDAH${note}.` });
      if (editing === t.login) cancelEdit();
    } catch (e: any) { setMsg({ ok: false, text: 'Gagal padam: ' + e.message }); }
    finally { setBusy(false); }
  };
  const restore = async (t: NewTeacher) => {
    if (!confirm(`Pulihkan ${t.name} (${t.login})? Guru boleh log masuk semula dan nama dimasukkan semula ke Google Sheet.`)) return;
    setBusy(true);
    try {
      const saved = await onSave({ ...t, status: 'AKTIF', movedAt: undefined, movedBy: undefined });
      if (scriptUrl) { await pushTeacherToSheet(scriptUrl, saved); refreshSheet(); }
      setMsg({ ok: true, text: `✅ ${saved.name} dipulihkan.` });
    } catch (e: any) { setMsg({ ok: false, text: 'Gagal pulihkan: ' + e.message }); }
    finally { setBusy(false); }
  };

  // Guru (Firebase / senarai log masuk) yang belum ada dalam Sheet Senarai Guru
  const allKnown: NewTeacher[] = useMemo(() => {
    const m = new Map<string, NewTeacher>();
    existingTeachers.forEach(t => { const l = loginOf(t); if (l && nameOf(t)) m.set(l.toLowerCase(), { login: l, name: nameOf(t), designation: t?.designation || 'Guru', department: String(t?.department ?? t?.bidang ?? '').toUpperCase(), grade: String(t?.grade ?? t?.gred ?? '').toUpperCase(), email: t?.email || '', phone: t?.phone || '', photo: t?.photoUrl || t?.gambar || '', ...(t?.password ? { password: String(t.password) } : {}) }); });
    fsTeachers.filter(t => !isMoved(t)).forEach(t => m.set(t.login.toLowerCase(), { ...m.get(t.login.toLowerCase()), ...t }));
    return Array.from(m.values()).filter(t => !/^admin/i.test(t.login));
  }, [existingTeachers, fsTeachers]);
  const sheetNames = useMemo(() => new Set((sheet?.names || []).map(n => n.trim().toUpperCase())), [sheet]);
  const missing = useMemo(() => !sheet?.ok ? [] : allKnown.filter(t => !sheetNames.has(t.name.trim().toUpperCase())), [sheet, allKnown, sheetNames]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const syncAll = async () => {
    if (!confirm(`Salin ${missing.length} guru ke Google Sheet Senarai Guru?`)) return;
    setBulkBusy(true);
    const r = await pushTeachersBulk(scriptUrl, missing.sort((a, b) => a.login.localeCompare(b.login, undefined, { numeric: true })));
    setMsg(r.ok ? { ok: true, text: `✅ Sheet Senarai Guru: ${r.created} ditambah, ${r.updated} dikemas kini${r.failed ? `, ${r.failed} gagal` : ''}.` } : { ok: false, text: 'Gagal salin ke Sheet: ' + r.error });
    setBulkBusy(false); refreshSheet();
  };

  const list = allKnown.filter(t => (t.name + ' ' + t.login + ' ' + (t.department || '')).toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => a.login.localeCompare(b.login, undefined, { numeric: true }));

  return (
    <div className="bg-white rounded-[2rem] border border-slate-100 premium-shadow p-5 md:p-8 space-y-6 text-left">
      <div className="flex items-center gap-3">
        <div className="p-3 rounded-2xl bg-teal-600 text-white"><UserPlus size={22} /></div>
        <div>
          <h2 className="text-lg font-black text-slate-900">Pendaftaran &amp; Senarai Guru</h2>
          <p className="text-xs text-slate-500">Disimpan di <b>Firebase</b> (log masuk Portal Guru guna <b>Login ID</b>) dan disalin ke <b>Google Sheet Senarai Guru</b>.</p>
        </div>
      </div>

      {/* Status sambungan Google Sheet */}
      <div className={`rounded-2xl border p-4 text-xs ${sheet?.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-amber-200 bg-amber-50 text-amber-900'}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-2 font-semibold">
            {checking ? <Loader2 size={14} className="animate-spin" /> : sheet?.ok ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
            {sheet?.ok
              ? <>Sheet Senarai Guru disambung — helaian <b>{sheet.sheet}</b>, {sheet.count} guru.</>
              : scriptUrl ? <>Google Sheet tidak dapat dihubungi: {sheet?.error || '...'}</> : <>Google Sheet belum disambung — guru baharu hanya disimpan di Firebase.</>}
          </span>
          <span className="flex items-center gap-2">
            <a href={TEACHER_SHEET_URL} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline"><FileSpreadsheet size={13} />Buka Sheet</a>
            {scriptUrl && <button onClick={() => refreshSheet()} className="p-1 rounded hover:bg-white/60" title="Semak semula"><RefreshCw size={13} /></button>}
            <button onClick={() => setShowSetup(s => !s)} className="inline-flex items-center gap-1 underline"><Settings2 size={13} />URL Skrip</button>
          </span>
        </div>
        {sheet?.ok && missing.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white/70 border border-amber-200 p-2.5 text-amber-900">
            <span><b>{missing.length}</b> guru belum ada dalam Sheet Senarai Guru.</span>
            <button onClick={syncAll} disabled={bulkBusy} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-amber-600 text-white font-bold disabled:opacity-50">
              {bulkBusy ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}Salin semua ke Sheet</button>
          </div>
        )}
        {showSetup && (
          <div className="mt-3 space-y-2">
            <p>Sekali sahaja: buka Sheet Senarai Guru → <b>Extensions → Apps Script</b> → tampal kod <b>SKRIP_SENARAI_GURU_2027.gs</b> → <b>Deploy → New deployment → Web app</b> (Execute as: Me, Who has access: Anyone) → salin URL <code>…/exec</code> dan tampal di bawah.</p>
            <div className="flex flex-col sm:flex-row gap-2">
              <input className={input} placeholder="https://script.google.com/macros/s/…/exec" value={urlDraft} onChange={e => setUrlDraft(e.target.value)} />
              <button onClick={saveUrl} disabled={!/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec/.test(urlDraft.trim())} className="px-4 py-2 rounded-xl bg-slate-900 text-white font-bold whitespace-nowrap disabled:opacity-40">Simpan URL</button>
            </div>
          </div>
        )}
      </div>

      <div className="grid md:grid-cols-3 gap-3">
        <div className="md:col-span-2"><span className={label}>Nama penuh *</span><input className={input} value={f.name} onChange={e => set('name', e.target.value)} placeholder="cth: AHMAD BIN ALI" /></div>
        <div>
          <span className={label}>Login ID / Kata laluan *</span>
          <div className="flex gap-2">
            <input className={`${input} ${editing ? 'bg-slate-100 text-slate-500' : ''}`} value={f.login} readOnly={!!editing} onChange={e => set('login', e.target.value.trim())} placeholder={nextLogin} />
            {!editing && <button type="button" onClick={() => set('login', nextLogin)} title="Guna cadangan ikut turutan Sheet" className="shrink-0 inline-flex items-center gap-1 px-3 rounded-xl border border-teal-200 bg-teal-50 text-teal-700 text-xs font-bold"><Wand2 size={13} />{nextLogin}</button>}
          </div>
          <p className="text-[10px] text-slate-500 mt-1">{editing ? 'Login tidak boleh diubah semasa menyunting.' : 'Kata laluan sementara — ikut turutan seniNN.'}</p>
        </div>
        <div>
          <span className={label}>Bidang</span>
          <input className={input} list="bidang-list" value={f.department} onChange={e => set('department', e.target.value.toUpperCase())} placeholder="cth: BIDANG SENI MUZIK" />
          <datalist id="bidang-list">{bidangOptions.map(b => <option key={b} value={b} />)}</datalist>
        </div>
        <div><span className={label}>Gred</span><input className={input} value={f.grade} onChange={e => set('grade', e.target.value.toUpperCase())} placeholder="cth: DG 9" /></div>
        <div><span className={label}>Jawatan</span><input className={input} value={f.designation} onChange={e => set('designation', e.target.value)} /></div>
        <div><span className={label}>Emel</span><input type="email" className={input} value={f.email} onChange={e => set('email', e.target.value)} placeholder="g-xxxxxxxx@moe-dl.edu.my" /></div>
        <div><span className={label}>No. Telefon</span><input className={input} value={f.phone} onChange={e => set('phone', e.target.value)} /></div>
        {editing && <div><span className={label}>Kata laluan (jika ditukar)</span><input className={input} value={f.password || ''} onChange={e => set('password', e.target.value.trim())} placeholder={`kosong = guna Login ID (${editing})`} /></div>}
        <div><span className={label}>URL Gambar (pilihan)</span><input className={input} value={f.photo} onChange={e => set('photo', e.target.value)} placeholder="Pautan Google Drive / imej" /></div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button onClick={save} disabled={busy} className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-teal-600 text-white text-sm font-bold hover:bg-teal-700 disabled:opacity-50">
          {busy ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}{editing ? 'Simpan Perubahan' : 'Daftar Guru'}
        </button>
        {editing && <button onClick={cancelEdit} className="inline-flex items-center gap-1 px-4 py-2.5 rounded-xl border border-slate-200 text-sm font-bold text-slate-600"><X size={14} />Batal</button>}
        {editing && <span className="text-xs text-amber-700">Menyunting <b>{editing}</b> — Firebase &amp; Google Sheet akan dikemas kini.</span>}
      </div>
      {msg && <p className={`text-sm font-semibold ${msg.ok ? 'text-emerald-700' : 'text-rose-600'}`}>{msg.text}</p>}

      <div className="pt-4 border-t border-slate-100">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
          <h3 className="font-black text-slate-900">Senarai Guru ({allKnown.length})</h3>
          <div className="relative"><Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="Cari nama / login / bidang..." className="pl-8 pr-3 py-2 rounded-xl border border-slate-200 text-xs outline-none w-56" /></div>
        </div>
        {list.length === 0 ? <p className="text-sm text-slate-400">Tiada guru.</p> : (
          <div className="divide-y divide-slate-100 max-h-[32rem] overflow-y-auto pr-1">
            {list.map(t => {
              const inSheet = sheetNames.has(t.name.trim().toUpperCase());
              return (
                <div key={t.login} className={`py-2.5 flex items-center justify-between gap-3 ${editing === t.login ? 'bg-amber-50 rounded-xl px-2' : ''}`}>
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-slate-900 truncate">{t.name}</p>
                    <p className="text-[11px] text-slate-500">Login: <b>{t.login}</b>{t.password && <> • Kata laluan baharu: <b className="text-indigo-700">{t.password}</b></>} • {t.department || '-'} • {t.grade || '-'}
                      {sheet?.ok && <span className={`ml-2 font-bold ${inSheet ? 'text-emerald-600' : 'text-amber-600'}`}>{inSheet ? '✓ Sheet' : '⚠ belum dalam Sheet'}</span>}
                    </p>
                  </div>
                  <div className="shrink-0 flex gap-1.5">
                    <button onClick={() => startEdit(t)} title="Sunting maklumat" className="p-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50"><Pencil size={13} /></button>
                    <button onClick={() => remove(t)} disabled={busy} title="Padam — guru berpindah" className="inline-flex items-center gap-1 px-2.5 py-2 rounded-lg border border-rose-200 text-rose-600 text-[11px] font-bold hover:bg-rose-50 disabled:opacity-40"><UserMinus size={13} />Berpindah</button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {moved.length > 0 && (
        <div className="pt-4 border-t border-slate-100">
          <h3 className="font-black text-slate-500 mb-2">Guru telah berpindah ({moved.length})</h3>
          <p className="text-[11px] text-slate-400 mb-2">Tidak boleh log masuk &amp; tiada dalam Sheet. Rekod RPH lama masih disimpan.</p>
          <div className="divide-y divide-slate-100">
            {moved.map(t => (
              <div key={t.login} className="py-2 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-500 line-through truncate">{t.name}</p>
                  <p className="text-[11px] text-slate-400">Login: {t.login} • {t.department || '-'} • berpindah {t.movedAt ? new Date(t.movedAt).toLocaleDateString('ms-MY') : ''}{t.movedBy ? ` (${t.movedBy})` : ''}</p>
                </div>
                <div className="shrink-0 flex gap-1.5">
                  <button onClick={() => restore(t)} disabled={busy} className="inline-flex items-center gap-1 px-2.5 py-2 rounded-lg border border-emerald-200 text-emerald-700 text-[11px] font-bold hover:bg-emerald-50"><RotateCcw size={13} />Pulihkan</button>
                  <button onClick={async () => { if (confirm(`Padam terus rekod ${t.name} dari Firebase? (Tidak boleh dipulihkan. Jika nama masih ada dalam Google Sheet lama, guru mungkin muncul semula.)`)) await onDelete(t, true); }} title="Padam kekal" className="p-2 rounded-lg border border-slate-200 text-slate-400 hover:text-rose-600"><Trash2 size={13} /></button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export default TeacherRegistration;
