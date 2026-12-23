// Butang tahun di kepala aplikasi + jalur amaran bila melihat arkib tahun lepas.
import React, { useEffect, useRef, useState } from 'react';
import { CalendarRange, ChevronDown, Archive } from 'lucide-react';
import { setViewYear, useActiveYear } from '../services/yearService';

export const YearButton: React.FC = () => {
  const { activeYear, viewYear, isArchive, setting } = useActiveYear();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const f = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', f);
    return () => document.removeEventListener('mousedown', f);
  }, []);
  if (!activeYear) return null;
  const years = Array.from(new Set([activeYear, ...(setting?.previousYears || [])])).sort().reverse();
  return (
    <div className="relative" ref={ref}>
      <button onClick={() => setOpen(o => !o)} title="Tahun persekolahan"
        className={`flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-xl text-xs sm:text-sm font-black border transition-all ${isArchive ? 'bg-amber-50 text-amber-800 border-amber-300' : 'bg-slate-900 text-white border-slate-900'}`}>
        {isArchive ? <Archive size={14} /> : <CalendarRange size={14} />}{viewYear}<ChevronDown size={13} className="opacity-70" />
      </button>
      {open && (
        <div className="absolute right-0 mt-2 w-48 bg-white rounded-2xl shadow-xl border border-slate-100 p-1.5 z-[60]">
          {years.map(y => (
            <button key={y} onClick={() => { setViewYear(y === activeYear ? null : y); setOpen(false); }}
              className={`w-full text-left px-3 py-2 rounded-xl text-sm font-bold flex items-center justify-between ${y === viewYear ? 'bg-slate-100 text-slate-900' : 'text-slate-600 hover:bg-slate-50'}`}>
              {y}<span className="text-[10px] font-bold text-slate-400">{y === activeYear ? 'AKTIF' : 'ARKIB'}</span>
            </button>
          ))}
          <p className="px-3 py-1.5 text-[10px] text-slate-400 leading-snug">Tahun aktif ditetapkan oleh Admin.</p>
        </div>
      )}
    </div>
  );
};

export const ArchiveBanner: React.FC = () => {
  const { activeYear, viewYear, isArchive } = useActiveYear();
  if (!isArchive) return null;
  return (
    <div className="bg-amber-50 border-b border-amber-200 text-amber-900 text-xs sm:text-sm">
      <div className="max-w-7xl mx-auto px-4 sm:px-8 py-2 flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2 font-semibold"><Archive size={15} />Anda sedang melihat arkib RPH tahun {viewYear}. Auto-jana RPH dimatikan semasa paparan arkib.</span>
        <button onClick={() => setViewYear(null)} className="px-3 py-1 rounded-lg bg-amber-600 text-white font-bold">Kembali ke {activeYear}</button>
      </div>
    </div>
  );
};
