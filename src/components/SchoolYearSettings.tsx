// ============================================================
// TAHUN PERSEKOLAHAN — Admin pilih tahun SEKALI (cth 2027) dan ia kekal.
// ============================================================
import React, { useState } from 'react';
import { CalendarRange, Loader2, Lock, CheckCircle2, AlertTriangle } from 'lucide-react';
import { startSchoolYear, useActiveYear, TAKWIM_SSEMJ_2027 } from '../services/yearService';
import { saveCalendar } from '../services/calendarService';
import { migrateSheetToFirebase, FIREBASE_ONLY_FROM } from '../services/cloudService';
import type { AcademicCalendar, MasterData } from '../types';

interface Props {
  userName: string;
  calendar: AcademicCalendar | null;
  onChanged?: () => void;        // muat semula kalendar dsb.
  onOpenCalendar?: () => void;
  /** Untuk pindahan sekali ke Firebase apabila tahun ≥ 2027 diaktifkan */
  teachers?: { id: string; name: string; department?: string; grade?: string; email?: string; phone?: string; photoUrl?: string; designation?: string }[];
  masterData?: MasterData;
}

const SchoolYearSettings: React.FC<Props> = ({ userName, calendar, onChanged, onOpenCalendar, teachers = [], masterData }) => {
  const { activeYear, setting } = useActiveYear();
  const now = new Date().getFullYear();
  const base = Number(activeYear || calendar?.year || now);
  const options = [base + 1, base + 2].map(String).concat(activeYear ? [] : [String(base)]).sort();
  const [year, setYear] = useState(options.includes(String(now + 1)) ? String(now + 1) : options[0]);
  const [confirmText, setConfirmText] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const [calMsg, setCalMsg] = useState('');
  const applyTakwim = async () => {
    if (!confirm('Tetapkan Kalendar Akademik 2027 mengikut Takwim SSeMJ 2027?\n\n• Minggu 1 = Isnin 4 Jan 2027 (minggu berterusan, sama seperti RPT 2027)\n• 15 tempoh cuti umum / cuti sekolah Johor\n\nKalendar sedia ada akan diganti.')) return;
    setCalMsg('Menyimpan...');
    try { await saveCalendar(TAKWIM_SSEMJ_2027, userName); setCalMsg('✅ Kalendar Akademik 2027 ditetapkan (Minggu 1 = 4 Jan 2027).'); onChanged?.(); }
    catch (e: any) { setCalMsg('Gagal: ' + e.message); }
  };

  const go = async () => {
    setErr(''); setMsg(''); setBusy(true);
    try {
      let mig = '';
      if (Number(year) >= FIREBASE_ONLY_FROM) {
        // Mulai 2027: Google Sheet lama digugurkan → salin senarai guru & data induk ke Firebase DAHULU
        if (!teachers.length) throw new Error('Senarai guru belum dimuatkan. Tekan "Kemaskini Data" dan cuba lagi.');
        const r = await migrateSheetToFirebase(teachers, masterData as MasterData, userName);
        mig = ` Senarai guru dipindah ke Firebase (${r.teachersTotal} guru, ${r.teachersAdded} baharu)${r.masterSaved ? ' + data induk (subjek/kelas/bahan)' : ''}. Google Sheet lama tidak digunakan lagi.`;
      }
      await startSchoolYear(year, userName, calendar);
      setMsg(`✅ Tahun ${year} kini aktif untuk semua guru.${mig} Sila tetapkan Kalendar Akademik ${year} (Isnin Minggu 1 & cuti).`);
      setConfirmText('');
      onChanged?.();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  return (
    <div className="bg-white rounded-[2rem] border border-slate-100 premium-shadow p-6 md:p-8 scroll-mt-24 text-left">
      <h2 className="text-xl font-extrabold text-slate-900 flex items-center gap-2"><CalendarRange className="text-indigo-600" />Tahun Persekolahan</h2>
      <p className="text-sm text-slate-500 mt-1">Pilih tahun <b>sekali sahaja</b>. Tahun ini kekal untuk semua guru — RPH, RPT, Bank RPH, hantaran mingguan dan nombor minggu mengikut tahun aktif. Data tahun lepas disimpan sebagai arkib (boleh dilihat melalui butang tahun di bahagian atas).</p>

      <div className="mt-5 flex items-center gap-3 p-4 rounded-2xl bg-slate-50 border border-slate-200">
        {activeYear ? <Lock size={18} className="text-emerald-600" /> : <AlertTriangle size={18} className="text-amber-600" />}
        <div className="text-sm">
          {activeYear
            ? <>Tahun aktif: <b className="text-lg text-slate-900">{activeYear}</b> <span className="text-slate-500">• ditetapkan oleh {setting?.setBy || '—'}{setting?.setAt ? ` pada ${new Date(setting.setAt).toLocaleDateString('ms-MY')}` : ''}</span>
                {setting?.previousYears?.length ? <span className="block text-xs text-slate-500">Arkib: {setting.previousYears.join(', ')}</span> : null}</>
            : <>Tahun aktif belum ditetapkan — sistem memaparkan semua RPH tanpa penapis tahun.</>}
        </div>
      </div>

      <div className="mt-5 grid md:grid-cols-[180px_1fr_auto] gap-3 items-end">
        <div>
          <span className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">Mulakan tahun</span>
          <select value={year} onChange={e => setYear(e.target.value)} className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-sm font-bold">
            {options.map(y => <option key={y}>{y}</option>)}
          </select>
        </div>
        <div>
          <span className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">Taip {year} untuk sahkan</span>
          <input value={confirmText} onChange={e => setConfirmText(e.target.value)} placeholder={year} className="w-full px-3 py-2.5 rounded-xl border border-slate-200 text-sm" />
        </div>
        <button onClick={go} disabled={busy || confirmText.trim() !== year}
          className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 text-white text-sm font-black disabled:opacity-40">
          {busy ? <Loader2 size={16} className="animate-spin" /> : <CheckCircle2 size={16} />}Aktifkan Tahun {year}
        </button>
      </div>
      <ul className="mt-4 text-xs text-slate-500 space-y-1 list-disc pl-5">
        <li>Tindakan ini <b>tidak boleh diundur</b> ke tahun lebih awal.</li>
        {Number(year) >= FIREBASE_ONLY_FROM && <li><b>Mulai {FIREBASE_ONLY_FROM}: Firebase sahaja.</b> Google Sheet lama ("copy admin cloud") tidak digunakan lagi — senarai {teachers.length || ''} guru &amp; data induk disalin ke Firebase secara automatik semasa aktif. Sheet lama kekal sebagai arkib 2026.</li>}
        <li>Kalendar Akademik {activeYear || calendar?.year || now} diarkibkan; Admin perlu tetapkan Isnin Minggu 1 bagi tahun baharu.</li>
        <li>RPT &amp; Bank RPH tahun lepas digunakan sebagai sandaran sehingga Panitia memuat naik versi tahun baharu.</li>
      </ul>
      {msg && <div className="mt-4 p-3 rounded-xl bg-emerald-50 text-emerald-800 text-sm font-semibold">{msg} {onOpenCalendar && <button onClick={onOpenCalendar} className="underline ml-1">Buka Kalendar Akademik</button>}</div>}
      {err && <p className="mt-4 text-sm font-semibold text-rose-600">{err}</p>}
      {activeYear === '2027' && (
        <div className="mt-6 p-4 rounded-2xl border border-sky-200 bg-sky-50 flex flex-wrap items-center justify-between gap-3">
          <div className="text-sm text-sky-900">
            <b>Takwim SSeMJ 2027</b> — Minggu 1 = Isnin 4 Jan 2027, 15 tempoh cuti (dari RPT 2027 SSeMJ).
            {calendar?.week1Monday === '2027-01-04' && <span className="ml-2 text-emerald-700 font-bold">✓ Sudah ditetapkan</span>}
          </div>
          <button onClick={applyTakwim} className="px-4 py-2 rounded-xl bg-sky-600 text-white text-sm font-bold">Tetapkan Kalendar 2027</button>
          {calMsg && <p className="w-full text-xs font-semibold text-sky-900">{calMsg}</p>}
        </div>
      )}
    </div>
  );
};

export default SchoolYearSettings;
