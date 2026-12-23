// ============================================================
// Dropdown dengan carian + "Taip sendiri" — ganti <select> panjang (subjek, SK, SP ...)
//  • Klik → kotak carian terus aktif (taip untuk tapis, tak perlu scroll)
//  • Enter → pilih padanan pertama; jika tiada padanan → guna teks yang ditaip
//  • "✎ Guna: …" → nilai bebas (Taip sendiri)
// ============================================================
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Search, PencilLine, Check } from 'lucide-react';

export type SearchOption = string | { value: string; label?: string; disabled?: boolean; group?: string };

interface Props {
  value: string;                      // nilai semasa ('' = tiada; untuk pilihan berganda biasanya '')
  options: SearchOption[];
  placeholder: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  allowCustom?: boolean;              // tunjuk "Taip sendiri" (lalai: ya)
  customLabel?: string;               // cth "LAIN-LAIN (TAIP SENDIRI)"
  className?: string;                 // gaya butang (ikut <select> asal)
  selected?: string[];                // pilihan berganda — tanda ✓
}

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');

const SearchSelect: React.FC<Props> = ({ value, options, placeholder, onChange, disabled, allowCustom = true, customLabel, className = '', selected = [] }) => {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  const opts = useMemo(() => options.map(o => typeof o === 'string' ? { value: o, label: o } : { ...o, label: o.label ?? o.value }), [options]);
  const shown = useMemo(() => {
    const terms = norm(q).split(/\s+/).filter(Boolean);
    return terms.length ? opts.filter(o => { const t = norm(`${o.label} ${o.group || ''}`); return terms.every(w => t.includes(w)); }) : opts;
  }, [opts, q]);
  const pickable = shown.filter(o => !o.disabled);
  const current = opts.find(o => o.value === value);

  useEffect(() => {
    if (!open) return;
    setQ(''); setHi(0);
    setTimeout(() => input.current?.focus(), 0);
    const close = (e: MouseEvent | TouchEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close); document.addEventListener('touchstart', close);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('touchstart', close); };
  }, [open]);
  useEffect(() => { setHi(0); }, [q]);

  const choose = (v: string) => { setOpen(false); if (v.trim()) onChange(v.trim()); };
  const typed = q.trim();
  const exact = typed && opts.some(o => norm(o.value) === norm(typed));

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { setOpen(false); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi(h => Math.min(h + 1, pickable.length - 1)); }
    if (e.key === 'ArrowUp') { e.preventDefault(); setHi(h => Math.max(h - 1, 0)); }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (pickable[hi]) choose(pickable[hi].value);
      else if (typed && allowCustom) choose(typed);
    }
  };

  // Kumpulkan ikut group (cth SP ikut SK)
  let lastGroup: string | undefined;
  return (
    <div className="relative" ref={box}>
      <button type="button" disabled={disabled} onClick={() => setOpen(o => !o)}
        className={`${className} flex items-center justify-between gap-2 text-left disabled:opacity-30 disabled:cursor-not-allowed`}>
        <span className={`truncate ${current || value ? '' : 'text-slate-500 font-semibold'}`}>{current?.label || value || placeholder}</span>
        <ChevronDown size={14} className="shrink-0 text-slate-400" />
      </button>
      {open && (
        <div className="absolute z-50 left-0 right-0 mt-1 bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden min-w-[16rem]">
          <div className="flex items-center gap-2 px-3 py-2 border-b border-slate-100 bg-slate-50">
            <Search size={14} className="text-slate-400 shrink-0" />
            <input ref={input} value={q} onChange={e => setQ(e.target.value)} onKeyDown={onKey}
              placeholder="Cari… (atau taip sendiri)" className="w-full bg-transparent text-xs font-semibold outline-none py-1" />
          </div>
          <div className="max-h-72 overflow-y-auto py-1 text-xs">
            {shown.length === 0 && <p className="px-3 py-2 text-slate-400">Tiada padanan.</p>}
            {shown.map(o => {
              const head = o.group && o.group !== lastGroup ? <p key={`g-${o.group}`} className="px-3 pt-2 pb-1 text-[10px] font-black uppercase tracking-wide text-slate-400">{o.group}</p> : null;
              lastGroup = o.group;
              const idx = pickable.indexOf(o);
              const isSel = o.value === value || selected.includes(o.value);
              return (
                <React.Fragment key={`${o.group || ''}|${o.value}`}>
                  {head}
                  <button type="button" disabled={o.disabled} onMouseEnter={() => idx >= 0 && setHi(idx)} onClick={() => choose(o.value)}
                    className={`w-full text-left px-3 py-2 flex items-start gap-2 ${o.disabled ? 'text-slate-300 cursor-not-allowed' : idx === hi ? 'bg-blue-50 text-blue-800' : 'text-slate-700 hover:bg-slate-50'}`}>
                    <span className="w-3 shrink-0 pt-0.5">{isSel && <Check size={12} className="text-emerald-600" />}</span>
                    <span className="whitespace-normal">{o.label}</span>
                  </button>
                </React.Fragment>
              );
            })}
          </div>
          {allowCustom && (
            <button type="button" onClick={() => typed ? choose(typed) : input.current?.focus()}
              className="w-full text-left px-3 py-2.5 border-t border-slate-100 text-xs font-bold text-amber-700 bg-amber-50/60 hover:bg-amber-50 flex items-center gap-2">
              <PencilLine size={13} className="shrink-0" />
              {typed && !exact ? <span className="truncate">Guna: “{typed}”</span> : <span>{customLabel || 'Taip sendiri — taip dalam kotak carian di atas'}</span>}
            </button>
          )}
        </div>
      )}
    </div>
  );
};

export default SearchSelect;
