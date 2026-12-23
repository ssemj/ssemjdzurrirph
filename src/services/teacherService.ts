// ============================================================
// PENDAFTARAN GURU BAHARU (oleh Admin) — Firestore: teachers/{loginId}
// Digabung dengan senarai guru dari Google Sheet semasa log masuk.
// ============================================================
import { collection, deleteDoc, doc, getDoc, getDocs, setDoc } from 'firebase/firestore';
import { cachedCollection, bumpVersion } from './fsCache';
import { db } from '../firebaseConfig';

export interface NewTeacher {
  login: string;          // Login ID (cth No. IC / ID guru) — digunakan untuk log masuk
  name: string;
  designation?: string;   // Jawatan
  department?: string;    // Bidang / Unit
  grade?: string;         // Gred
  email?: string;
  phone?: string;
  photo?: string;         // URL gambar (pilihan)
  /** Kata laluan baharu (jika guru/admin menukar). Tiada → Login ID ialah kata laluan. Login ID kekal sebagai ID rekod RPH. */
  password?: string;
  createdAt?: string;
  createdBy?: string;
  /** BERPINDAH = guru telah berpindah: tidak boleh log masuk, tiada dalam senarai (rekod RPH lama kekal) */
  status?: 'AKTIF' | 'BERPINDAH';
  movedAt?: string;
  movedBy?: string;
}

const withTimeout = <T,>(p: Promise<T>, ms = 15000): Promise<T> =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('Firestore tidak memberi respons (semak internet / Firestore Rules)')), ms))]);
const safeId = (s: string) => String(s || '').trim().replace(/\//g, '_');

export async function loadFirebaseTeachers(): Promise<NewTeacher[]> {
  const snap = { docs: await withTimeout(cachedCollection('teachers')) };
  return snap.docs.map(d => d.data() as NewTeacher).filter(t => t.login && t.name);
}

export async function saveFirebaseTeacher(t: NewTeacher): Promise<NewTeacher> {
  const clean: NewTeacher = {
    login: t.login.trim(), name: t.name.trim().toUpperCase(),
    designation: (t.designation || 'Guru').trim(), department: (t.department || '').trim().toUpperCase(),
    grade: (t.grade || '').trim().toUpperCase(), email: (t.email || '').trim(), phone: (t.phone || '').trim(),
    photo: (t.photo || '').trim(), createdAt: t.createdAt || new Date().toISOString(), createdBy: t.createdBy || '',
    status: 'AKTIF',
    ...(t.password && t.password.trim() && t.password.trim() !== t.login.trim() ? { password: t.password.trim() } : {}),
  };
  if (!clean.login || !clean.name) throw new Error('Nama dan Login ID wajib diisi.');
  await withTimeout(setDoc(doc(db, 'teachers', safeId(clean.login)), clean));
  await bumpVersion('teachers');
  return clean;
}

export const isMoved = (t?: Pick<NewTeacher, 'status'> | null) => t?.status === 'BERPINDAH';

/** Guru berpindah: ditanda di Firebase (bukan dipadam) supaya tidak muncul semula dari Google Sheet / cache. */
export async function markTeacherMoved(t: NewTeacher, by = ''): Promise<NewTeacher> {
  const rec: NewTeacher = { ...t, login: t.login.trim(), status: 'BERPINDAH', movedAt: new Date().toISOString(), movedBy: by };
  Object.keys(rec).forEach(k => (rec as any)[k] === undefined && delete (rec as any)[k]);
  await withTimeout(setDoc(doc(db, 'teachers', safeId(rec.login)), rec, { merge: true }));
  await bumpVersion('teachers');
  return rec;
}

export const deleteFirebaseTeacher = (login: string) => withTimeout(deleteDoc(doc(db, 'teachers', safeId(login)))).then(() => bumpVersion('teachers'));

/** Bentuk rekod seperti baris registry Google Sheet supaya App memprosesnya sama. */
export const toRegistryRow = (t: NewTeacher) => ({
  login: t.login, id: t.login, namaguru: t.name, name: t.name, jawatan: t.designation, designation: t.designation,
  bidang: t.department, department: t.department, gred: t.grade, grade: t.grade, email: t.email, phone: t.phone,
  gambar: t.photo, password: t.password || '', source: 'FIREBASE',
});

// ============================================================
// SALINAN KE GOOGLE SHEET "Senarai Guru" (2027) — melalui SKRIP_SENARAI_GURU_2027.gs (Apps Script web app)
// Google Sheet lama ("copy admin cloud") tidak lagi dikemas kini dari sini.
// URL skrip disimpan di Firestore settings/teacherRegistry supaya boleh ditukar tanpa deploy semula.
// ============================================================

export const REGISTRY_KEY = 'SSEMJ-ERPH';   // sama dengan SHARED_KEY dalam SKRIP_SENARAI_GURU_2027.gs
export const LOGIN_PREFIX = 'seni';

export async function loadRegistryScriptUrl(): Promise<string> {
  try {
    const s = await withTimeout(getDoc(doc(db, 'settings', 'teacherRegistry')));
    return s.exists() ? String((s.data() as any).scriptUrl || '') : '';
  } catch { return ''; }
}
export async function saveRegistryScriptUrl(url: string, by = '') {
  await withTimeout(setDoc(doc(db, 'settings', 'teacherRegistry'), { scriptUrl: url.trim(), updatedBy: by, updatedAt: new Date().toISOString() }, { merge: true }));
}

export interface SheetTeacher { login: string; name: string; password?: string; photo?: string; bidang?: string; email?: string; phone?: string; gred?: string }
export interface SheetRegistryInfo { ok: boolean; sheet?: string; count?: number; logins: string[]; names?: string[]; maxSeni?: number; teachers?: SheetTeacher[]; next?: string; bidang?: string[]; error?: string }
/** Baris Sheet → NewTeacher (untuk senarai log masuk 2027). */
export const fromSheetTeacher = (t: SheetTeacher): NewTeacher => ({ login: t.login, name: String(t.name || '').toUpperCase(), department: String(t.bidang || '').toUpperCase(), grade: String(t.gred || '').toUpperCase(), email: t.email || '', phone: t.phone || '', photo: t.photo || '', designation: 'Guru', ...(t.password ? { password: t.password } : {}) });
export const TEACHER_SHEET_URL = 'https://docs.google.com/spreadsheets/d/1QFdMcxy_vDHTJndCgRepmetFSO5d50j0mjWfonwf3BM/edit?gid=1195964566#gid=1195964566';

export async function fetchSheetRegistry(url: string): Promise<SheetRegistryInfo> {
  if (!url) return { ok: false, logins: [], error: 'URL skrip belum ditetapkan' };
  try {
    const r = await fetch(`${url}${url.includes('?') ? '&' : '?'}action=list&t=${Date.now()}`);
    const j = await r.json();
    return { ok: !!j.ok, sheet: j.sheet, count: j.count, logins: j.logins || [], names: j.names || [], maxSeni: Number(j.maxSeni || 0), teachers: [], next: j.next, bidang: j.bidang || [], error: j.error };
  } catch (e: any) { return { ok: false, logins: [], error: 'Tidak dapat menghubungi skrip: ' + (e?.message || e) }; }
}

/** Tambah / kemas kini baris guru dalam Google Sheet. */
export async function pushTeacherToSheet(url: string, t: NewTeacher, action: 'register' | 'delete' = 'register'): Promise<{ ok: boolean; row?: number; created?: boolean; updated?: boolean; error?: string }> {
  if (!url) return { ok: false, error: 'URL skrip pendaftaran belum ditetapkan' };
  try {
    const r = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action, key: REGISTRY_KEY, ...sheetRow(t) }),
    });
    return await r.json();
  } catch (e: any) { return { ok: false, error: 'Tidak dapat menghubungi skrip: ' + (e?.message || e) }; }
}

const sheetRow = (t: NewTeacher) => ({ login: t.login, name: t.name, password: t.password || '', photo: t.photo || '', bidang: t.department || '', gred: t.grade || '', email: t.email || '', phone: t.phone || '' });

/** Salin ramai guru sekali gus (cth semua guru selepas pindahan 2027). */
export async function pushTeachersBulk(url: string, list: NewTeacher[]): Promise<{ ok: boolean; created?: number; updated?: number; failed?: number; error?: string }> {
  if (!url) return { ok: false, error: 'URL skrip belum ditetapkan' };
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'bulk', key: REGISTRY_KEY, teachers: list.map(sheetRow) }) });
    return await r.json();
  } catch (e: any) { return { ok: false, error: 'Tidak dapat menghubungi skrip: ' + (e?.message || e) }; }
}

/** Login seterusnya ikut turutan: seni63 → seni64 (dari Sheet + Firebase + senarai log masuk). */
export function suggestNextLogin(logins: string[]): string {
  let max = 0;
  logins.forEach(l => { const m = String(l || '').trim().match(new RegExp(`^${LOGIN_PREFIX}(\\d+)$`, 'i')); if (m) max = Math.max(max, Number(m[1])); });
  const n = max + 1;
  return `${LOGIN_PREFIX}${n < 10 ? '0' + n : n}`;
}
