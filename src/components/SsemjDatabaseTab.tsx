// ============================================================
// DATABASE SSEMJ — Bank RPH + RPT + Pautan Drive (DSKP / DK / RPT / Buku Teks)
// Guru (Ketua Panitia) boleh muat naik; hanya Admin boleh padam / timpa data guru lain.
// ============================================================
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Database, Download, Upload, Link2, Loader2, CheckCircle2, XCircle, AlertTriangle, Trash2, Eye, X, Save, ExternalLink, Plus, FolderOpen } from 'lucide-react';
import type { BankRphDocument, DskpDocument, MasterData, RptDocument, SsemjDocLink, TeacherTimetable, UserProfile } from '../types';
import { deleteBank, deleteDocLink, downloadTemplate, importGoogleSheet, importWorkbookFile, loadDocLinks, saveBank, saveDailyBank, saveDocLink, WorkbookImport } from '../services/bankService';
import { importRphDocx } from '../services/rphDocxImport';
import { saveRpt } from '../services/rptService';
import { findBankDoc } from '../services/dbEngine';
import { findDskpDoc, findRptDoc, isManagement, subjectKey, normForm } from '../services/autoRphCore';
import { useActiveYear, getImportYear, pickDocsForYear } from '../services/yearService';

interface Props {
  user: UserProfile;
  isAdmin?: boolean;
  masterData: MasterData;
  dskpDocs: DskpDocument[];
  rptDocs: (RptDocument & { legacy?: boolean })[];      // semua dokumen RPT (ditapis di sini ikut tahun import)
  bankDocs: (BankRphDocument & { legacy?: boolean })[];
  timetable: TeacherTimetable;
  onBankUpdated: () => void;
  onRptUpdated: () => void;
}

const card = 'bg-white rounded-3xl border border-slate-200 p-4 md:p-6';
const input = 'w-full px-3 py-2 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-400 bg-white';
const label = 'block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1';
const DOC_TYPES: { id: SsemjDocLink['type']; label: string }[] = [
  { id: 'RPH', label: 'RPH / Bank RPH' }, { id: 'RPT', label: 'RPT' }, { id: 'DSKP', label: 'DSKP' },
  { id: 'DK', label: 'DK (Dokumen Kurikulum)' }, { id: 'BUKU_TEKS', label: 'Buku Teks' }, { id: 'LAIN', label: 'Lain-lain' },
];

const SsemjDatabaseTab: React.FC<Props> = ({ user, isAdmin, masterData, dskpDocs, rptDocs: rptAll, bankDocs: bankAll, timetable, onBankUpdated, onRptUpdated }) => {
  useActiveYear();
  // Tahun sasaran: tahun aktif, atau tahun hadapan (Nov–Dis) jika Admin belum aktifkan — data tahun semasa tidak ditimpa
  const activeYear = getImportYear();
  const rptDocs = useMemo(() => pickDocsForYear(rptAll, activeYear), [rptAll, activeYear]);
  const bankDocs = useMemo(() => pickDocsForYear(bankAll, activeYear), [bankAll, activeYear]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [sheetUrl, setSheetUrl] = useState('');
  const [defSubject, setDefSubject] = useState('');
  const [defForm, setDefForm] = useState('');
  const [draft, setDraft] = useState<(WorkbookImport & { source: string }) | null>(null);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [viewing, setViewing] = useState<BankRphDocument | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const docxRef = useRef<HTMLInputElement>(null);
  // RPH lengkap harian (.docx) — Database RPH2027
  const [docxDraft, setDocxDraft] = useState<{ file: string; subject: string; form: string; rows: BankRphDocument['rows']; on: boolean }[]>([]);

  const subjects = useMemo(() => Array.from(new Set([...(masterData.subjects || []), ...timetable.slots.map(s => s.subject)])).filter(s => s && !isManagement(s)).sort(), [masterData.subjects, timetable.slots]);
  const forms = useMemo(() => Array.from(new Set([...Object.keys(masterData.classes || {}), ...timetable.slots.map(s => s.className)])).filter(Boolean).sort(), [masterData.classes, timetable.slots]);

  // Kesediaan bagi setiap subjek + tingkatan dalam jadual guru
  const readiness = useMemo(() => {
    const m = new Map<string, { subject: string; form: string }>();
    timetable.slots.filter(s => s.subject && !isManagement(s.subject)).forEach(s => m.set(`${s.subject}|${s.className}`, { subject: s.subject, form: s.className }));
    return Array.from(m.values()).map(x => ({
      ...x,
      rpt: findRptDoc(rptDocs, x.subject, x.form) as (RptDocument & { legacy?: boolean }) | null,
      bank: findBankDoc(bankDocs, x.subject, x.form) as (BankRphDocument & { legacy?: boolean }) | null,
      dskp: !!findDskpDoc(dskpDocs, x.subject, x.form),
    }));
  }, [timetable.slots, rptDocs, bankDocs, dskpDocs]);

  const openDraft = (w: WorkbookImport, source: string) => {
    if (!w.bank.length && !w.rpt.length) throw new Error('Tiada data dikenali. Guna templat: helaian BANK_RPH (lajur SK, SP, OBJEKTIF, AKTIVITI…) dan RPT (MINGGU, SK, SP…). Jika tiada lajur SUBJEK/TINGKATAN, pilih di atas dahulu.');
    const p: Record<string, boolean> = {};
    w.bank.forEach((b, i) => { p[`b${i}`] = true; });
    w.rpt.forEach((r, i) => { p[`r${i}`] = true; });
    setPicked(p);
    setDraft({ ...w, source });
  };

  const onFile = async (f?: File) => {
    if (!f) return;
    setError(''); setMsg('');
    try {
      setBusy('Membaca fail...');
      openDraft(await importWorkbookFile(f, { subject: defSubject, form: defForm }), f.name);
    } catch (e: any) { setError(e.message); } finally { setBusy(''); if (fileRef.current) fileRef.current.value = ''; }
  };
  /** Padankan nama subjek dalam fail dengan senarai subjek sekolah (cth "SENI VISUAL (SSEM)" → "Seni Visual (SSeM)"). */
  const SUBJ_ALIAS: Record<string, string> = { 'BAHASA INGGERIS': 'ENGLISH', 'PENDIDIKAN SENI VISUAL': 'SENI VISUAL' };
  const bestSubject = (raw0: string) => { const raw = SUBJ_ALIAS[raw0.trim().toUpperCase()] || raw0; return subjects.find(x => subjectKey(x) === subjectKey(raw))
    || subjects.find(x => subjectKey(x).includes(subjectKey(raw)) || subjectKey(raw).includes(subjectKey(x))) || raw; };
  const bestForm = (raw: string) => forms.find(x => normForm(x) === normForm(raw)) || raw;
  const onDocx = async (files?: FileList | null) => {
    if (!files?.length) return;
    setError(''); setMsg('');
    const out: typeof docxDraft = [];
    try {
      for (const f of Array.from(files)) {
        setBusy(`Membaca ${f.name}...`);
        const r = await importRphDocx(f);
        out.push({ file: f.name, subject: defSubject || bestSubject(r.subject), form: defForm || bestForm(r.form), rows: r.rows, on: true });
      }
      setDocxDraft(out);
    } catch (e: any) { setError(e.message); } finally { setBusy(''); if (docxRef.current) docxRef.current.value = ''; }
  };
  const saveDocx = async () => {
    setError('');
    const blocked: string[] = [];
    let n = 0, total = 0;
    try {
      for (const d of docxDraft.filter(x => x.on)) {
        if (!d.subject || !d.form) { blocked.push(`${d.file} (pilih Subjek & Tingkatan)`); continue; }
        const existing = findBankDoc(bankDocs, d.subject, d.form) as any;
        const by = blockedBy(existing);
        if (by) { blocked.push(`${d.subject} ${d.form} (oleh ${by})`); continue; }
        setBusy(`Menyimpan Database RPH2027 ${d.subject} ${d.form}...`);
        await saveDailyBank({ subject: d.subject, form: d.form, rows: d.rows, sourceFile: d.file, updatedBy: user.name, year: activeYear }, existing && !existing.legacy ? existing : null);
        n++; total += d.rows.length;
      }
      setDocxDraft([]);
      setMsg(`✅ Database RPH2027: ${total} RPH harian disimpan (${n} subjek/tingkatan). Guru yang memilih Option B akan mendapat RPH ini secara automatik mengikut tarikh kelas.` + (blocked.length ? ` Tidak disimpan: ${blocked.join('; ')}.` : ''));
      if (n) onBankUpdated();
    } catch (e: any) { setError(e.message); } finally { setBusy(''); }
  };

  const onSheet = async () => {
    setError(''); setMsg('');
    try {
      setBusy('Membaca Google Sheet...');
      openDraft(await importGoogleSheet(sheetUrl, { subject: defSubject, form: defForm }), 'Google Sheet');
    } catch (e: any) { setError(e.message); } finally { setBusy(''); }
  };

  /** Bukan Admin tidak boleh menimpa data tahun ini yang dimuat naik guru lain. */
  const blockedBy = (existing?: { year?: string; updatedBy?: string; legacy?: boolean } | null) =>
    !isAdmin && existing && !existing.legacy && String(existing.year || '') === activeYear && existing.updatedBy && existing.updatedBy !== user.name ? existing.updatedBy : '';

  const saveDraft = async () => {
    if (!draft) return;
    setError('');
    const bank = draft.bank.filter((_, i) => picked[`b${i}`]);
    const rpt = draft.rpt.filter((_, i) => picked[`r${i}`]);
    const blocked: string[] = [];
    try {
      let nb = 0, nr = 0;
      for (const b of bank) {
        const by = blockedBy(findBankDoc(bankDocs, b.subject, b.form) as any);
        if (by) { blocked.push(`Bank RPH ${b.subject} ${b.form} (oleh ${by})`); continue; }
        setBusy(`Menyimpan Bank RPH ${b.subject} ${b.form}...`);
        await saveBank({ ...b, sourceFile: draft.source, updatedBy: user.name, year: activeYear }); nb++;
      }
      for (const r of rpt) {
        const by = blockedBy(findRptDoc(rptDocs, r.subject, r.form) as any);
        if (by) { blocked.push(`RPT ${r.subject} ${r.form} (oleh ${by})`); continue; }
        setBusy(`Menyimpan RPT ${r.subject} ${r.form}...`);
        await saveRpt({ subject: r.subject, form: r.form, rows: r.rows, sourceFile: draft.source, updatedBy: user.name }, activeYear); nr++;
      }
      setDraft(null);
      setMsg(`✅ Disimpan ke Database SSEMJ ${activeYear}: ${nb} Bank RPH, ${nr} RPT.` + (blocked.length ? ` Tidak disimpan (telah dimuat naik guru lain — hubungi Admin): ${blocked.join('; ')}.` : ''));
      if (nb) onBankUpdated();
      if (nr) onRptUpdated();
    } catch (e: any) { setError(e.message); } finally { setBusy(''); }
  };

  const removeBank = async (d: BankRphDocument) => {
    if (!confirm(`Padam Bank RPH ${d.subject} ${d.form}${d.year ? ` (${d.year})` : ''}? Tindakan ini tidak boleh dibatalkan.`)) return;
    try { await deleteBank(d.id); onBankUpdated(); } catch (e: any) { setError(e.message); }
  };

  return (
    <div className="space-y-6">
      {/* Kesediaan */}
      <div className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
          <h2 className="font-extrabold text-slate-900 flex items-center gap-2"><Database size={18} className="text-indigo-600" />Database RPH{activeYear} (SSEMJ)</h2>
          <span className="text-[11px] font-bold px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-700">Mod Database: tanpa AI</span>
        </div>
        <p className="text-xs text-slate-500 mb-4">SK, SP &amp; Objektif diambil dari <b>RPT</b> minggu semasa. Aktiviti, BBM &amp; Refleksi diambil dari <b>Bank RPH</b> (padanan SP). Jika tiada padanan → templat ayat tetap (ditanda “perlu semak”).</p>
        {readiness.length === 0 ? <p className="text-sm text-slate-500">Rekod Jadual Waktu dahulu (tab 1) untuk melihat kesediaan setiap subjek.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead><tr className="text-left text-slate-500 border-b border-slate-100"><th className="py-2 pr-3">Subjek</th><th className="pr-3">Tingkatan</th><th className="pr-3">RPT {activeYear}</th><th className="pr-3">Bank RPH</th><th>DSKP</th></tr></thead>
              <tbody>
                {readiness.map(r => (
                  <tr key={r.subject + r.form} className="border-b border-slate-50">
                    <td className="py-2 pr-3 font-bold text-slate-800">{r.subject}</td>
                    <td className="pr-3">{r.form}</td>
                    <td className="pr-3"><Status ok={!!r.rpt} warn={!!r.rpt?.legacy} text={r.rpt ? (r.rpt.legacy ? `RPT lama${r.rpt.year ? ` (${r.rpt.year})` : ''}` : `${r.rpt.rows.length} minggu`) : 'Tiada'} /></td>
                    <td className="pr-3"><Status ok={!!r.bank} warn={!!r.bank?.legacy} text={r.bank ? `${bankCount(r.bank)}${r.bank.legacy ? ' (lama)' : ''}` : 'Tiada → templat'} /></td>
                    <td><Status ok={r.dskp} text={r.dskp ? 'Ada' : 'Tiada'} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Import */}
      <div className={card}>
        <h2 className="font-extrabold text-slate-900 mb-1">Muat naik / Import</h2>
        <p className="text-xs text-slate-500 mb-4">Satu fail boleh mengandungi banyak subjek &amp; tingkatan (lajur SUBJEK, TINGKATAN). Helaian <b>BANK_RPH</b> → Bank RPH, helaian <b>RPT</b> → RPT {activeYear}.</p>
        <div className="grid md:grid-cols-2 gap-3 mb-4">
          <div><span className={label}>Subjek lalai (jika fail tiada lajur SUBJEK)</span>
            <select className={input} value={defSubject} onChange={e => setDefSubject(e.target.value)}><option value="">— ikut fail —</option>{subjects.map(s => <option key={s}>{s}</option>)}</select></div>
          <div><span className={label}>Tingkatan lalai</span>
            <select className={input} value={defForm} onChange={e => setDefForm(e.target.value)}><option value="">— ikut fail —</option>{forms.map(s => <option key={s}>{s}</option>)}</select></div>
        </div>
        <div className="flex flex-wrap gap-2 mb-4">
          <button onClick={() => downloadTemplate({ subject: defSubject, form: defForm })} className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-200 text-sm font-bold text-slate-700 hover:border-slate-400"><Download size={15} />Templat Excel</button>
          <button onClick={() => fileRef.current?.click()} disabled={!!busy} className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 text-white text-sm font-bold disabled:opacity-50"><Upload size={15} />Muat naik Excel / CSV</button>
          <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={e => onFile(e.target.files?.[0])} />
          <button onClick={() => docxRef.current?.click()} disabled={!!busy} className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-bold disabled:opacity-50"><Upload size={15} />Muat naik RPH Lengkap (.docx)</button>
          <input ref={docxRef} type="file" multiple accept=".docx" className="hidden" onChange={e => onDocx(e.target.files)} />
        </div>
        <p className="text-[11px] text-slate-500 -mt-2 mb-4"><b>RPH Lengkap (.docx)</b> = fail dari folder Drive “RPH lengkap SSEMJ 2027” (cth <i>RPH Harian 2027 07 Seni Visual (SSeM) T1.docx</i>): satu RPH sehari mengikut minggu (M1, M2…) &amp; tarikh. Muat turun dari Drive, kemudian muat naik di sini — boleh pilih banyak fail sekali gus.</p>
        <span className={label}>Atau import dari Google Drive (Google Sheet)</span>
        <div className="flex flex-col sm:flex-row gap-2">
          <input className={input} placeholder="https://docs.google.com/spreadsheets/d/…" value={sheetUrl} onChange={e => setSheetUrl(e.target.value)} />
          <button onClick={onSheet} disabled={!sheetUrl.trim() || !!busy} className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-indigo-200 text-indigo-700 text-sm font-bold whitespace-nowrap disabled:opacity-50"><Link2 size={15} />Import Sheet</button>
        </div>
        <p className="text-[11px] text-slate-500 mt-2">Sheet mesti dikongsi “Sesiapa yang mempunyai pautan – Pemapar” dengan helaian bernama BANK_RPH dan/atau RPT.</p>
        {busy && <p className="mt-3 text-xs font-semibold text-indigo-700 flex items-center gap-2"><Loader2 size={14} className="animate-spin" />{busy}</p>}
        {error && <p className="mt-3 text-xs font-semibold text-rose-600 flex gap-2"><AlertTriangle size={14} className="shrink-0" />{error}</p>}
        {msg && <p className="mt-3 text-xs font-semibold text-emerald-700">{msg}</p>}
      </div>

      {/* Pratonton RPH Lengkap (.docx) */}
      {docxDraft.length > 0 && (
        <div className={card + ' border-emerald-300'}>
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-extrabold text-slate-900">Pratonton Database RPH2027 ({docxDraft.reduce((a, d) => a + d.rows.length, 0)} RPH harian)</h2>
            <button onClick={() => setDocxDraft([])} className="p-1.5 rounded-lg text-slate-400 hover:text-rose-500"><X size={16} /></button>
          </div>
          <div className="space-y-2">
            {docxDraft.map((d, i) => {
              const dates = d.rows.map(r => r.date).filter(Boolean).sort() as string[];
              const weeks = Array.from(new Set(d.rows.map(r => r.week).filter(Boolean)));
              const upd = (patch: Partial<typeof d>) => setDocxDraft(list => list.map((x, j) => j === i ? { ...x, ...patch } : x));
              return (
                <div key={i} className="p-3 rounded-xl border border-slate-200 text-xs space-y-2">
                  <label className="flex items-start gap-3">
                    <input type="checkbox" className="mt-0.5 accent-emerald-600" checked={d.on} onChange={e => upd({ on: e.target.checked })} />
                    <span className="min-w-0"><b className="text-slate-900">{d.file}</b><br />
                      <span className="text-slate-500">{d.rows.length} RPH • {weeks.length} minggu (M{weeks[0]}–M{weeks[weeks.length - 1]}) • {dates[0]} → {dates[dates.length - 1]}</span></span>
                  </label>
                  <div className="grid sm:grid-cols-2 gap-2 pl-6">
                    <div><span className={label}>Subjek (ikut Jadual Waktu)</span>
                      <select className={input} value={d.subject} onChange={e => upd({ subject: e.target.value })}>
                        {!subjects.includes(d.subject) && <option value={d.subject}>{d.subject || '— pilih —'}</option>}
                        {subjects.map(x => <option key={x}>{x}</option>)}
                      </select></div>
                    <div><span className={label}>Tingkatan</span>
                      <select className={input} value={d.form} onChange={e => upd({ form: e.target.value })}>
                        {!forms.includes(d.form) && <option value={d.form}>{d.form || '— pilih —'}</option>}
                        {forms.map(x => <option key={x}>{x}</option>)}
                      </select></div>
                  </div>
                  <p className="pl-6 text-slate-500 truncate">{d.rows.slice(0, 2).map(r => `${r.day} ${r.date}: ${r.sp}`).join(' | ')}</p>
                </div>
              );
            })}
          </div>
          <button onClick={saveDocx} disabled={!!busy || !docxDraft.some(d => d.on)} className="mt-4 inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-bold disabled:opacity-50"><Save size={15} />Simpan ke Database RPH2027</button>
        </div>
      )}

      {/* Pratonton import */}
      {draft && (
        <div className={card + ' border-indigo-300'}>
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-extrabold text-slate-900">Pratonton: {draft.source}</h2>
            <button onClick={() => setDraft(null)} className="p-1.5 rounded-lg text-slate-400 hover:text-rose-500"><X size={16} /></button>
          </div>
          <div className="space-y-2">
            {draft.bank.map((b, i) => {
              const by = blockedBy(findBankDoc(bankDocs, b.subject, b.form) as any);
              return (
                <label key={'b' + i} className="flex items-start gap-3 p-3 rounded-xl border border-slate-200">
                  <input type="checkbox" className="mt-1 accent-indigo-600" checked={!!picked[`b${i}`]} disabled={!!by} onChange={e => setPicked(p => ({ ...p, [`b${i}`]: e.target.checked }))} />
                  <div className="min-w-0 text-xs">
                    <p className="font-bold text-slate-900">Bank RPH • {b.subject} • {b.form} <span className="font-normal text-slate-500">({b.rows.length} SP)</span></p>
                    <p className="text-slate-500 truncate">{b.rows.slice(0, 3).map(r => r.sp || r.sk).join(' | ')}</p>
                    {by && <p className="text-rose-600 font-semibold">Telah dimuat naik oleh {by} — hanya Admin boleh menimpa.</p>}
                  </div>
                </label>
              );
            })}
            {draft.rpt.map((r, i) => {
              const by = blockedBy(findRptDoc(rptDocs, r.subject, r.form) as any);
              return (
                <label key={'r' + i} className="flex items-start gap-3 p-3 rounded-xl border border-slate-200">
                  <input type="checkbox" className="mt-1 accent-indigo-600" checked={!!picked[`r${i}`]} disabled={!!by} onChange={e => setPicked(p => ({ ...p, [`r${i}`]: e.target.checked }))} />
                  <div className="min-w-0 text-xs">
                    <p className="font-bold text-slate-900">RPT {activeYear} • {r.subject} • {r.form} <span className="font-normal text-slate-500">({r.rows.length} baris, M{r.rows[0]?.week}–M{r.rows[r.rows.length - 1]?.weekEnd || r.rows[r.rows.length - 1]?.week})</span></p>
                    <p className="text-slate-500 truncate">{r.rows.slice(0, 3).map(x => `M${x.week}: ${x.sp || x.sk}`).join(' | ')}</p>
                    {by && <p className="text-rose-600 font-semibold">Telah dimuat naik oleh {by} — hanya Admin boleh menimpa.</p>}
                  </div>
                </label>
              );
            })}
          </div>
          <button onClick={saveDraft} disabled={!!busy || !Object.values(picked).some(Boolean)} className="mt-4 inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-bold disabled:opacity-50"><Save size={15} />Simpan ke Database SSEMJ</button>
        </div>
      )}

      {/* Senarai Bank RPH */}
      <div className={card}>
        <h2 className="font-extrabold text-slate-900 mb-3">Bank RPH dalam Database</h2>
        {bankDocs.length === 0 ? <p className="text-sm text-slate-500">Belum ada Bank RPH. Muat turun templat, isi, dan muat naik.</p> : (
          <div className="divide-y divide-slate-100">
            {bankDocs.map(d => (
              <div key={d.id} className="py-2.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-bold text-slate-900">{d.subject} <span className="font-normal text-slate-500">• {d.form}</span>
                    {d.legacy ? <span className="ml-2 text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-50 text-amber-700">{d.year || 'lama'}</span> : d.year && <span className="ml-2 text-[10px] font-bold px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700">{d.year}</span>}</p>
                  <p className="text-[11px] text-slate-500">{bankCount(d)} • {d.updatedBy || '—'} • {d.sourceFile || ''}</p>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button onClick={() => setViewing(d)} className="p-2 rounded-lg text-slate-500 hover:bg-slate-100" title="Lihat"><Eye size={15} /></button>
                  {isAdmin && <button onClick={() => removeBank(d)} className="p-2 rounded-lg text-rose-500 hover:bg-rose-50" title="Padam (Admin)"><Trash2 size={15} /></button>}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <DriveLinks user={user} isAdmin={isAdmin} subjects={subjects} forms={forms} />

      {viewing && (
        <div className="fixed inset-0 z-[200] bg-slate-900/50 flex items-center justify-center p-4" onClick={() => setViewing(null)}>
          <div className="bg-white rounded-3xl w-full max-w-5xl max-h-[85vh] overflow-auto p-5" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-extrabold text-slate-900">Bank RPH • {viewing.subject} • {viewing.form}</h3>
              <button onClick={() => setViewing(null)} className="p-2 rounded-xl text-slate-400 hover:text-rose-500"><X size={18} /></button>
            </div>
            <table className="w-full text-[11px] align-top">
              <thead><tr className="text-left text-slate-500 border-b"><th className="p-1.5">M</th><th className="p-1.5">Tarikh</th><th className="p-1.5">SP</th><th className="p-1.5">Objektif</th><th className="p-1.5">Aktiviti</th><th className="p-1.5">BBM</th><th className="p-1.5">Refleksi</th></tr></thead>
              <tbody>{viewing.rows.map((r, i) => (
                <tr key={i} className="border-b border-slate-50 align-top">
                  <td className="p-1.5">{r.week || ''}</td><td className="p-1.5 whitespace-nowrap">{r.date ? `${r.day || ''} ${r.date}` : ''}</td><td className="p-1.5 font-semibold">{r.sp || r.sk}</td>
                  <td className="p-1.5 whitespace-pre-line">{r.objective}</td><td className="p-1.5 whitespace-pre-line">{r.activities}</td>
                  <td className="p-1.5">{r.bbm}</td><td className="p-1.5">{r.reflection}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};

/** "152 RPH harian + 20 SP" */
const bankCount = (d: BankRphDocument) => {
  const daily = d.rows.filter(r => r.date).length, sp = d.rows.length - daily;
  return [daily && `${daily} RPH harian`, sp && `${sp} SP`].filter(Boolean).join(' + ') || '0';
};

const Status: React.FC<{ ok: boolean; warn?: boolean; text: string }> = ({ ok, warn, text }) => (
  <span className={`inline-flex items-center gap-1 font-semibold ${!ok ? 'text-rose-600' : warn ? 'text-amber-600' : 'text-emerald-700'}`}>
    {!ok ? <XCircle size={13} /> : warn ? <AlertTriangle size={13} /> : <CheckCircle2 size={13} />}{text}
  </span>
);

// ---------------- Pautan Google Drive ----------------
const DriveLinks: React.FC<{ user: UserProfile; isAdmin?: boolean; subjects: string[]; forms: string[] }> = ({ user, isAdmin, subjects, forms }) => {
  const [links, setLinks] = useState<SsemjDocLink[]>([]);
  const [d, setD] = useState({ type: 'DK' as SsemjDocLink['type'], subject: '', form: '', title: '', url: '' });
  const [err, setErr] = useState('');
  const reload = () => loadDocLinks().then(setLinks).catch(e => setErr(e.message));
  useEffect(() => { reload(); }, []);
  const add = async () => {
    setErr('');
    if (!d.subject || !d.url.trim()) { setErr('Isi Subjek dan pautan.'); return; }
    if (!/^https:\/\/(drive|docs)\.google\.com\//.test(d.url.trim())) { setErr('Hanya pautan Google Drive / Docs diterima.'); return; }
    try {
      await saveDocLink({ ...d, url: d.url.trim(), title: d.title.trim() || `${d.type} ${d.subject} ${d.form}`.trim(), addedBy: user.name });
      setD(x => ({ ...x, title: '', url: '' })); reload();
    } catch (e: any) { setErr(e.message); }
  };
  const remove = async (l: SsemjDocLink) => {
    if (!confirm(`Padam pautan "${l.title}"?`)) return;
    try { await deleteDocLink(l.id); reload(); } catch (e: any) { setErr(e.message); }
  };
  const typeLabel = (t: string) => DOC_TYPES.find(x => x.id === t)?.label || t;
  return (
    <div className={card}>
      <h2 className="font-extrabold text-slate-900 mb-1 flex items-center gap-2"><FolderOpen size={18} className="text-amber-600" />Pautan Google Drive (RPH, DSKP, DK, RPT, Buku Teks)</h2>
      <p className="text-xs text-slate-500 mb-4">Simpan pautan folder/fail Drive bagi setiap subjek supaya semua guru boleh merujuk dokumen rasmi.</p>
      <div className="grid md:grid-cols-6 gap-2">
        <select className={input} value={d.type} onChange={e => setD({ ...d, type: e.target.value as any })}>{DOC_TYPES.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}</select>
        <select className={input} value={d.subject} onChange={e => setD({ ...d, subject: e.target.value })}><option value="">Subjek</option>{subjects.map(s => <option key={s}>{s}</option>)}</select>
        <select className={input} value={d.form} onChange={e => setD({ ...d, form: e.target.value })}><option value="">Semua tingkatan</option>{forms.map(s => <option key={s}>{s}</option>)}</select>
        <input className={input} placeholder="Tajuk (pilihan)" value={d.title} onChange={e => setD({ ...d, title: e.target.value })} />
        <input className={input + ' md:col-span-2'} placeholder="https://drive.google.com/…" value={d.url} onChange={e => setD({ ...d, url: e.target.value })} />
      </div>
      <button onClick={add} className="mt-3 inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-900 text-white text-sm font-bold"><Plus size={15} />Tambah pautan</button>
      {err && <p className="mt-2 text-xs font-semibold text-rose-600">{err}</p>}
      {links.length > 0 && (
        <div className="mt-4 divide-y divide-slate-100">
          {links.map(l => (
            <div key={l.id} className="py-2 flex items-center justify-between gap-3 text-sm">
              <a href={l.url} target="_blank" rel="noopener noreferrer" className="min-w-0 flex items-center gap-2 text-slate-800 hover:text-indigo-700">
                <span className="shrink-0 text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">{typeLabel(l.type)}</span>
                <span className="truncate font-semibold">{l.title}</span>
                <span className="shrink-0 text-[11px] text-slate-400">{l.subject}{l.form ? ` • ${l.form}` : ''}{l.year ? ` • ${l.year}` : ''}</span>
                <ExternalLink size={13} className="shrink-0" />
              </a>
              {(isAdmin || l.addedBy === user.name) && <button onClick={() => remove(l)} className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-50 shrink-0"><Trash2 size={14} /></button>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default SsemjDatabaseTab;
