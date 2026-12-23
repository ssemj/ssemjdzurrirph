// ============================================================
// TAHUN PERSEKOLAHAN AKTIF — Firestore settings/activeYear
// Admin pilih tahun SEKALI (cth 2027) → kekal untuk semua guru.
// Tahun lama masih boleh dilihat (arkib) melalui butang tahun.
// ============================================================
import { useEffect, useState } from 'react';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { db } from '../firebaseConfig';
import type { AcademicCalendar, ActiveYearSetting, ERPHData } from '../types';
import { subjectKey } from './autoRphCore';

const REF = () => doc(db, 'settings', 'activeYear');
const CAL_REF = () => doc(db, 'settings', 'academicCalendar');
const LS_KEY = 'ssemj_active_year_v1';
const VIEW_KEY = 'ssemj_view_year_v1';

const withTimeout = <T,>(p: Promise<T>, ms = 15000): Promise<T> =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('Firestore tidak memberi respons')), ms))]);

// ---------------- Stor ringkas (tanpa prop drilling) ----------------
let active: ActiveYearSetting | null = (() => { try { return JSON.parse(localStorage.getItem(LS_KEY) || 'null'); } catch { return null; } })();
let viewing: string | null = (() => { try { return sessionStorage.getItem(VIEW_KEY); } catch { return null; } })();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(f => f());

/** Tahun aktif ("2027"), atau '' jika Admin belum menetapkan (tingkah laku lama: tiada penapisan tahun). */
export const getActiveYear = () => active?.year || '';
/** Tahun yang sedang dipaparkan (arkib) — lalai tahun aktif. */
export const getViewYear = () => viewing || getActiveYear();
export const isArchiveView = () => !!viewing && !!active?.year && viewing !== active.year;

export function setViewYear(y: string | null) {
  viewing = y && y !== getActiveYear() ? y : null;
  try { viewing ? sessionStorage.setItem(VIEW_KEY, viewing) : sessionStorage.removeItem(VIEW_KEY); } catch { /* abaikan */ }
  emit();
}

export function useActiveYear() {
  const [, setTick] = useState(0);
  useEffect(() => { const f = () => setTick(t => t + 1); listeners.add(f); return () => { listeners.delete(f); }; }, []);
  return { activeYear: getActiveYear(), viewYear: getViewYear(), isArchive: isArchiveView(), setting: active };
}

export async function loadActiveYear(): Promise<ActiveYearSetting | null> {
  try {
    const snap = await withTimeout(getDoc(REF()));
    active = snap.exists() ? (snap.data() as ActiveYearSetting) : null;
    try { active ? localStorage.setItem(LS_KEY, JSON.stringify(active)) : localStorage.removeItem(LS_KEY); } catch { /* abaikan */ }
    if (viewing && viewing === active?.year) viewing = null;
    emit();
  } catch (e) { console.warn('Gagal memuatkan tahun aktif:', e); }
  return active;
}

/**
 * Admin: mulakan tahun baharu (SEKALI sahaja — tidak boleh kembali ke tahun lebih awal).
 * Kalendar akademik tahun lama diarkibkan ke settings/academicCalendar_<tahun>.
 */
export async function startSchoolYear(year: string, setBy: string, currentCalendar: AcademicCalendar | null): Promise<ActiveYearSetting> {
  const y = String(year).trim();
  if (!/^20\d\d$/.test(y)) throw new Error('Tahun tidak sah');
  const prev = getActiveYear();
  if (prev && Number(y) <= Number(prev)) throw new Error(`Tahun ${prev} sudah aktif. Tahun hanya boleh dimajukan, tidak boleh diundur.`);

  // Arkib kalendar lama (jika bukan untuk tahun baharu)
  const calSnap = await withTimeout(getDoc(CAL_REF()));
  const cal = calSnap.exists() ? (calSnap.data() as AcademicCalendar) : currentCalendar;
  const calYear = cal?.year || (cal?.week1Monday || '').slice(0, 4);
  if (cal && calYear && calYear !== y) {
    await withTimeout(setDoc(doc(db, 'settings', `academicCalendar_${calYear}`), { ...cal, archivedAt: new Date().toISOString() }));
    // Kalendar tahun baharu perlu ditetapkan semula oleh Admin (Minggu 1 & cuti)
    await withTimeout(setDoc(CAL_REF(), { year: y, week1Monday: '', holidays: [], updatedAt: new Date().toISOString(), updatedBy: setBy }));
  }

  const previousYears = Array.from(new Set([...(active?.previousYears || []), ...(prev ? [prev] : []), ...(calYear && calYear !== y ? [calYear] : [])])).sort();
  const next: ActiveYearSetting = { year: y, previousYears, setBy, setAt: new Date().toISOString() };
  await withTimeout(setDoc(REF(), next));
  active = next;
  viewing = null;
  try { localStorage.setItem(LS_KEY, JSON.stringify(next)); sessionStorage.removeItem(VIEW_KEY); } catch { /* abaikan */ }
  emit();
  return next;
}

/** Kalendar akademik arkib bagi tahun lama (untuk paparan). */
export async function loadArchivedCalendar(year: string): Promise<AcademicCalendar | null> {
  try {
    const snap = await withTimeout(getDoc(doc(db, 'settings', `academicCalendar_${year}`)));
    return snap.exists() ? (snap.data() as AcademicCalendar) : null;
  } catch { return null; }
}

// ---------------- Penapis ikut tahun ----------------
/** Tahun RPH: medan `year`, jika tiada → 4 digit pertama tarikh. */
export const erphYear = (e: Pick<ERPHData, 'year' | 'date'>) => String(e.year || String(e.date || '').slice(0, 4) || '');

/** Tapis RPH ikut tahun dipaparkan. Tiada tahun aktif → semua (tingkah laku lama). */
export const filterErphsByYear = <T extends Pick<ERPHData, 'year' | 'date'>>(list: T[], year = getViewYear()) =>
  year ? list.filter(e => { const y = erphYear(e); return !y || y === year; }) : list;

/** Senarai tahun yang ada data RPH (untuk butang tahun). */
export const yearsWithData = (list: Pick<ERPHData, 'year' | 'date'>[]) => {
  const set = new Set<string>(list.map(erphYear).filter(y => /^20\d\d$/.test(y)));
  if (getActiveYear()) set.add(getActiveYear());
  (active?.previousYears || []).forEach(y => set.add(y));
  return Array.from(set).sort().reverse();
};

/**
 * Pilih SATU dokumen bagi setiap Subjek+Tingkatan untuk tahun aktif (RPT / Bank RPH):
 * tahun sama dahulu; jika tiada, guna dokumen lama (paling baharu) sebagai sandaran.
 */
export function pickDocsForYear<T extends { subject: string; form: string; year?: string; updatedAt?: string }>(docs: T[], year = getActiveYear()): (T & { legacy?: boolean })[] {
  // Tiada tahun aktif → tahun semasa (waktu Malaysia). Dokumen tahun HADAPAN (cth RPT 2027 yang diimport awal) tidak digunakan.
  const target = year || String(new Date(Date.now() + 8 * 3600 * 1000).getUTCFullYear());
  const norm = (s?: string) => String(s || '').trim().toUpperCase().replace(/\s+/g, ' ');
  const nf = (f?: string) => norm(f).replace(/^(TINGKATAN|TING\.?|TKT\.?|TAHUN|T)\s*/, '');
  const groups = new Map<string, T[]>();
  docs.forEach(d => { const k = `${subjectKey(d.subject)}|${nf(d.form)}`; groups.set(k, [...(groups.get(k) || []), d]); });
  const out: (T & { legacy?: boolean })[] = [];
  const byNewest = (a: T, b: T) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
  groups.forEach(list => {
    const exact = list.filter(d => String(d.year || '') === target).sort(byNewest);
    if (exact.length) { out.push(exact[0]); return; }
    const older = list.filter(d => !/^20\d\d$/.test(String(d.year || '')) || Number(d.year) < Number(target)).sort(byNewest);
    if (older.length) out.push(year ? { ...older[0], legacy: true } : older[0]);
  });
  return out;
}

/** Tahun untuk import Database SSEMJ: tahun aktif, atau (Nov–Dis) tahun hadapan supaya data tahun semasa tidak ditimpa. */
export const getImportYear = () => {
  if (getActiveYear()) return getActiveYear();
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return String(d.getUTCFullYear() + (d.getUTCMonth() >= 10 ? 1 : 0));
};

/** ID dokumen bertahun: "2027__SENI-MUZIK__5" (tiada tahun aktif → kunci lama). */
export const yearDocId = (key: string, year = getActiveYear()) => (year ? `${year}__${key}` : key);

/** Tahun hantaran mingguan: dari masa hantar (timestamp / id_minggu). Jan–Feb + minggu ≥ 30 → tahun sebelumnya. */
export function bundleYear(b: { timestamp?: string; id_minggu?: string; week?: string | number }): string {
  let ms = Date.parse(String(b.timestamp || ''));
  if (isNaN(ms)) { const m = String(b.id_minggu || '').match(/_(\d{13})$/); ms = m ? Number(m[1]) : NaN; }
  if (isNaN(ms)) return '';
  const d = new Date(ms + 8 * 3600 * 1000);
  const wk = parseInt(String(b.week || '').replace(/\D+/g, ''), 10);
  const y = d.getUTCFullYear();
  return String(d.getUTCMonth() <= 1 && wk >= 30 ? y - 1 : y);
}

export const filterBundlesByYear = <T extends { timestamp?: string; id_minggu?: string; week?: string | number }>(list: T[], year = getViewYear()) =>
  year ? list.filter(b => { const y = bundleYear(b); return !y || y === year; }) : list;

/**
 * Takwim SSeMJ 2027 (dari RPT 2027 SSeMJ — Senarai Cuti Johor). Minggu 1 = Isnin 4 Jan 2027, minggu berterusan
 * (minggu cuti turut dikira, sama seperti RPT). Tarikh bertanda * dalam RPT tertakluk kepada pengesahan rasmi.
 */
export const TAKWIM_SSEMJ_2027: AcademicCalendar = {
  year: '2027',
  week1Monday: '2027-01-04',
  holidays: [
    { name: 'Hari Thaipusam', start: '2027-01-22', end: '2027-01-22' },
    { name: 'Tahun Baharu Cina, Awal Ramadan & cuti tambahan KPM', start: '2027-02-05', end: '2027-02-12' },
    { name: 'Cuti Penggal 1 (termasuk Hari Raya Aidilfitri)', start: '2027-03-06', end: '2027-03-14' },
    { name: 'Hari Keputeraan Sultan Johor', start: '2027-03-23', end: '2027-03-23' },
    { name: 'Hari Pekerja', start: '2027-05-01', end: '2027-05-01' },
    { name: 'Hari Raya Aidiladha & Hari Wesak (termasuk cuti tambahan KPM)', start: '2027-05-17', end: '2027-05-21' },
    { name: 'Cuti Pertengahan Tahun', start: '2027-05-22', end: '2027-06-06' },
    { name: 'Hari Keputeraan YDP Agong', start: '2027-06-07', end: '2027-06-07' },
    { name: 'Awal Muharram (cuti ganti)', start: '2027-06-08', end: '2027-06-08' },
    { name: 'Hari Hol Almarhum Sultan Iskandar (cuti ganti)', start: '2027-07-12', end: '2027-07-12' },
    { name: 'Maulidur Rasul (cuti ganti)', start: '2027-08-16', end: '2027-08-16' },
    { name: 'Cuti Penggal 2 (termasuk Hari Kebangsaan)', start: '2027-08-28', end: '2027-09-05' },
    { name: 'Hari Malaysia', start: '2027-09-16', end: '2027-09-16' },
    { name: 'Hari Deepavali & cuti tambahan KPM', start: '2027-10-27', end: '2027-10-29' },
    { name: 'Cuti Akhir Persekolahan', start: '2027-12-04', end: '2027-12-31' },
  ],
};
