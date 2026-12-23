// ============================================================
// REKOD PENCERAPAN — Guru: rekod sendiri. Admin/Pemantau: semua guru.
// Data dari Firestore `observations` (tidak bergantung pada status RPH).
// ============================================================
import React, { useState, useMemo } from 'react';
import { ERPHData, UserProfile } from '../types';
import { Search, ArrowLeft, ShieldCheck, Calendar, Clock, BookOpen, User, PenLine, Trash2, Eye, RefreshCw } from 'lucide-react';
import { ObservationDoc, fmtDateTime } from '../services/observationService';
import { getViewYear } from '../services/yearService';

interface RekodPencerapanProps {
  user: UserProfile;
  isAdmin?: boolean;
  erphs: ERPHData[];
  teachers: UserProfile[];
  observations: ObservationDoc[];
  onBack: () => void;
  onView: (erph: ERPHData) => void;
  onEdit?: (erphId: string) => void;          // admin: buka borang pencerapan
  onDelete?: (erphId: string) => Promise<void>;
  onReload?: () => void;
}

const RekodPencerapan: React.FC<RekodPencerapanProps> = ({ user, isAdmin, erphs, observations, onBack, onView, onEdit, onDelete, onReload }) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [teacherFilter, setTeacherFilter] = useState('');
  const year = getViewYear();

  // Rekod pencerapan (baharu: koleksi observations) + rekod lama yang hanya tersimpan dalam RPH
  const records = useMemo(() => {
    const map = new Map<string, ObservationDoc & { legacy?: boolean }>();
    observations.forEach(o => map.set(o.erphId, o));
    erphs.forEach(e => {
      if (map.has(e.id) || !e.isObservation || !(e.observedBy || e.observationComment)) return;
      map.set(e.id, {
        erphId: e.id, teacherId: e.teacherId, teacherName: e.teacherName, subject: e.subject, className: e.className, classTitle: e.classTitle,
        week: Number(e.week) || 0, date: e.date, day: e.day, startTime: e.startTime, endTime: e.endTime,
        comment: e.observationComment || '', observedBy: e.observedBy || '', observerDesignation: e.observerDesignation || '',
        observedAt: e.observedAt || '', signatureId: '', legacy: true,
      });
    });
    const mine = (o: ObservationDoc) => String(o.teacherId || '').toLowerCase() === String(user.id || '').toLowerCase()
      || String(o.teacherName || '').toLowerCase() === String(user.name || '').toLowerCase();
    return Array.from(map.values())
      .filter(o => (isAdmin ? true : mine(o)))
      .filter(o => !year || !o.date || o.date.startsWith(year))
      .sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.startTime).localeCompare(String(a.startTime)));
  }, [observations, erphs, user.id, user.name, isAdmin, year]);

  const teacherNames = useMemo(() => Array.from(new Set(records.map(r => r.teacherName).filter(Boolean))).sort(), [records]);

  const filtered = useMemo(() => {
    const lower = searchTerm.toLowerCase();
    return records
      .filter(r => !teacherFilter || r.teacherName === teacherFilter)
      .filter(r => !lower || [r.teacherName, r.subject, r.className, r.classTitle, r.observedBy, r.comment].some(x => String(x || '').toLowerCase().includes(lower)));
  }, [records, searchTerm, teacherFilter]);

  const erphOf = (id: string) => erphs.find(e => e.id === id);

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 animate-fadeIn">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-8">
        <div className="flex items-center gap-4">
          <button onClick={onBack} className="p-3 bg-white text-slate-600 rounded-full hover:bg-slate-50 premium-shadow transition-all hover:-translate-x-1">
            <ArrowLeft size={20} />
          </button>
          <div>
            <h1 className="font-black text-slate-900 uppercase tracking-tight text-xl md:text-2xl flex items-center gap-3">
              <ShieldCheck className="text-emerald-600" size={28} />
              Rekod Pencerapan {year}
            </h1>
            <p className="text-slate-500 text-sm mt-1">{isAdmin ? 'Semua pencerapan PdP guru — tarikh/masa PdP & masa ulasan diisi pemantau' : 'Pencerapan PdP anda — ulasan & tandatangan pemantau'}</p>
          </div>
        </div>
        <div className="flex flex-col sm:flex-row gap-2 w-full md:w-auto">
          {isAdmin && (
            <select value={teacherFilter} onChange={e => setTeacherFilter(e.target.value)} className="px-4 py-3 bg-white border-2 border-slate-100 rounded-2xl text-sm font-medium">
              <option value="">Semua guru ({teacherNames.length})</option>
              {teacherNames.map(n => <option key={n}>{n}</option>)}
            </select>
          )}
          <div className="relative w-full md:w-72">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
            <input type="text" placeholder="Cari guru, subjek, kelas..." value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-11 pr-4 py-3 bg-white border-2 border-slate-100 rounded-2xl text-sm focus:outline-none focus:border-emerald-500 font-medium" />
          </div>
          {onReload && <button onClick={onReload} title="Muat semula" className="p-3 bg-white border-2 border-slate-100 rounded-2xl text-slate-500 hover:text-emerald-600"><RefreshCw size={18} /></button>}
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="bg-white rounded-[2rem] p-12 text-center border-2 border-slate-100 premium-shadow">
          <div className="w-20 h-20 bg-slate-50 rounded-full flex items-center justify-center mx-auto mb-4"><ShieldCheck className="text-slate-300" size={32} /></div>
          <h3 className="text-lg font-black text-slate-900 uppercase tracking-widest mb-2">Tiada Rekod</h3>
          <p className="text-slate-500">Belum ada RPH yang dicerap{year ? ` bagi tahun ${year}` : ''} atau tiada padanan carian.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {filtered.map(r => {
            const erph = erphOf(r.erphId);
            return (
              <div key={r.erphId} className="bg-white rounded-[2rem] p-6 border-2 border-slate-100 premium-shadow hover:border-emerald-300 transition-all flex flex-col h-full">
                <div className="flex justify-between items-start mb-4 gap-2">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 shrink-0 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center font-bold text-sm">{(r.teacherName || 'G').charAt(0)}</div>
                    <div className="min-w-0">
                      <h3 className="font-bold text-slate-900 text-sm line-clamp-1">{r.teacherName}</h3>
                      <span className="text-xs font-medium text-slate-500 uppercase tracking-wider">Minggu {r.week}</span>
                    </div>
                  </div>
                  <span className="shrink-0 px-2.5 py-1 bg-emerald-50 text-emerald-600 rounded-full text-[10px] font-black uppercase tracking-widest border border-emerald-200">Dicerap</span>
                </div>
                <div className="space-y-2 mb-4 flex-grow text-sm text-slate-600">
                  <div className="flex items-center gap-2"><BookOpen size={16} className="text-slate-400 shrink-0" /><span className="font-medium truncate">{r.subject} • {r.className} {r.classTitle}</span></div>
                  <div className="flex items-center gap-2"><Calendar size={16} className="text-slate-400 shrink-0" /><span>PdP: {r.day}, {r.date}</span></div>
                  <div className="flex items-center gap-2"><Clock size={16} className="text-slate-400 shrink-0" /><span>Masa PdP: {r.startTime} – {r.endTime}</span></div>
                  <div className="flex items-center gap-2"><PenLine size={16} className="text-slate-400 shrink-0" /><span>Ulasan diisi: {r.observedAt ? fmtDateTime(r.observedAt) : '—'}</span></div>
                  {r.comment && (
                    <div className="mt-3 p-3 bg-emerald-50/50 rounded-xl border border-emerald-100">
                      <p className="text-xs text-emerald-800 italic line-clamp-3">"{r.comment}"</p>
                    </div>
                  )}
                </div>
                <div className="pt-4 border-t border-slate-100 mt-auto space-y-3">
                  <div className="flex items-center gap-2 text-xs text-slate-500">
                    <User size={14} /><span className="truncate">Pemantau: {r.observedBy || '—'}{r.observerDesignation ? ` (${r.observerDesignation})` : ''}</span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button disabled={!erph} onClick={() => erph && onView(erph)} className="flex-1 inline-flex items-center justify-center gap-1 px-3 py-2 rounded-xl bg-emerald-600 text-white text-[11px] font-black uppercase disabled:opacity-40"><Eye size={14} />Lihat RPH</button>
                    {isAdmin && onEdit && <button disabled={!erph} onClick={() => onEdit(r.erphId)} className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-slate-200 text-slate-700 text-[11px] font-black uppercase disabled:opacity-40"><PenLine size={14} />Sunting</button>}
                    {isAdmin && onDelete && !r.legacy && <button onClick={async () => { if (confirm(`Padam rekod pencerapan ${r.teacherName} (${r.date})?`)) { try { await onDelete(r.erphId); } catch (e: any) { alert(e.message); } } }} className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-rose-200 text-rose-600 text-[11px] font-black uppercase"><Trash2 size={14} /></button>}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default RekodPencerapan;
