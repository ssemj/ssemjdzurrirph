// ============================================================
// MOD FIREBASE SAHAJA — bermula tahun persekolahan 2027
// Tahun ≤ 2026 : data dibaca/ditulis melalui GAS + Google Sheet lama ("copy admin cloud").
// Tahun ≥ 2027 : Google Sheet lama TIDAK digunakan lagi. Semua data di Firebase:
//   • Senarai guru (log masuk)  → teachers/{login} (Google Sheet "ERPH GURU SSEMJ 2027" = salinan untuk paparan Admin)
//   • Data induk (subjek, kelas, bahan) → settings/masterData (+ _partN jika besar)
//   • RPH → erph_records • Hantaran/semakan → weekly_bundles • Notifikasi → app_notifications
// Sheet lama dibiarkan sebagai arkib 2026 (tidak dipadam, tidak diubah).
// ============================================================
import { collection, doc, getDoc, getDocs, limit, orderBy, query, setDoc, where, writeBatch, getDocFromCache } from 'firebase/firestore';
import { db } from '../firebaseConfig';
import { bumpVersion, incrementalDocs, versionState } from './fsCache';
import type { AppNotification, ERPHData, MasterData } from '../types';
import { getActiveYear, loadActiveYear } from './yearService';
import { loadFirebaseTeachers, toRegistryRow, type NewTeacher } from './teacherService';

export const FIREBASE_ONLY_FROM = 2027;

/** true jika tahun aktif ≥ 2027 → Google Sheet / GAS lama tidak digunakan. */
export const isFirebaseOnly = (year = getActiveYear()) => Number(year || 0) >= FIREBASE_ONLY_FROM;

/** Pastikan tahun aktif dimuatkan sekali sebelum penyegerakan pertama (termasuk skrin log masuk). */
let yearReady: Promise<unknown> | null = null;
export const ensureActiveYear = () => (yearReady ||= loadActiveYear());

/** Pengganti fetch() untuk GAS lama: dalam mod Firebase, tiada apa dihantar ke Google Sheet. */
export function gasFetch(url: string, init?: RequestInit): Promise<Response> {
  if (isFirebaseOnly()) return Promise.resolve(new Response(null, { status: 204 }));
  return fetch(url, init);
}

const withTimeout = <T,>(p: Promise<T>, ms = 20000): Promise<T> =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('Firestore tidak memberi respons')), ms))]);

// ---------------- Data induk (settings/masterData) ----------------
const PART = 300_000;   // had dokumen Firestore 1 MiB (bait UTF-8; Jawi = 2–3 bait/aksara) → pecah JSON besar

export async function saveMasterDataFs(m: MasterData, by = ''): Promise<void> {
  const json = JSON.stringify({ ...m, lastUpdated: new Date().toISOString() });
  const parts = Math.max(1, Math.ceil(json.length / PART));
  const batch = writeBatch(db);
  for (let i = 1; i < parts; i++) batch.set(doc(db, 'settings', `masterData_part${i}`), { chunk: json.slice(i * PART, (i + 1) * PART) });
  batch.set(doc(db, 'settings', 'masterData'), { chunk: json.slice(0, PART), parts, updatedAt: new Date().toISOString(), updatedBy: by });
  await withTimeout(batch.commit());
  await bumpVersion('masterData');
}

export async function loadMasterDataFs(): Promise<MasterData | null> {
  const ver = await versionState('masterData');
  // Versi sama → baca dari cache peranti (0 bacaan pelayan); jika cache tiada → pelayan
  const read = async (id: string) => {
    if (ver.fresh) { try { const c = await getDocFromCache(doc(db, 'settings', id)); if (c.exists()) return c; } catch { /* tiada dalam cache */ } }
    return withTimeout(getDoc(doc(db, 'settings', id)));
  };
  const head = await read('masterData');
  if (!head.exists()) return null;
  const h = head.data() as { chunk: string; parts?: number };
  let json = h.chunk || '';
  for (let i = 1; i < (h.parts || 1); i++) {
    const p = await read(`masterData_part${i}`);
    json += p.exists() ? (p.data() as any).chunk || '' : '';
  }
  try { const m = JSON.parse(json) as MasterData; ver.mark(); return m; } catch { return null; }
}

// ---------------- Pindahan sekali (semasa Admin mengaktifkan 2027) ----------------
export interface MigrationResult { teachersAdded: number; teachersTotal: number; masterSaved: boolean }

/**
 * Salin data asas dari Google Sheet lama ke Firebase (selamat diulang):
 *  • Semua guru dalam senarai log masuk semasa → teachers/{login} (yang sudah ada tidak ditimpa)
 *  • Data induk semasa (subjek, kelas, bahan, pautan DSKP) → settings/masterData
 */
export async function migrateSheetToFirebase(
  teachers: { id: string; name: string; department?: string; grade?: string; email?: string; phone?: string; photoUrl?: string; designation?: string }[],
  master: MasterData, by: string,
): Promise<MigrationResult> {
  const existing = new Set((await loadFirebaseTeachers()).map(t => t.login.trim().toLowerCase()));
  const add: NewTeacher[] = teachers
    .filter(t => t.id && t.name && !existing.has(String(t.id).trim().toLowerCase()))
    .map(t => ({
      login: String(t.id).trim(), name: String(t.name).trim().toUpperCase(),
      designation: t.designation || 'Guru', department: String(t.department || '').trim().toUpperCase(),
      grade: String(t.grade || '').trim().toUpperCase(), email: t.email || '', phone: t.phone || '', photo: t.photoUrl || '',
      createdAt: new Date().toISOString(), createdBy: `${by} (pindahan Sheet 2026)`,
    }));
  for (let i = 0; i < add.length; i += 400) {
    const batch = writeBatch(db);
    add.slice(i, i + 400).forEach(t => batch.set(doc(db, 'teachers', t.login.replace(/\//g, '_')), t));
    await withTimeout(batch.commit());
  }
  if (add.length) await bumpVersion('teachers');
  // Hierarki DSKP (Tema / Bidang / Tajuk / SK / SP untuk dropdown) dibawa bersama — dipecah jika besar
  const masterSaved = !!(master?.subjects?.length);
  if (masterSaved) await saveMasterDataFs({ ...master, hierarchyRestoredAt: new Date().toISOString() } as MasterData, by);
  return { teachersAdded: add.length, teachersTotal: existing.size + add.length, masterSaved };
}

// ---------------- Senarai guru 2027 ----------------
export async function loadTeachers2027(): Promise<NewTeacher[]> {
  // Sumber log masuk = Firebase sahaja. Skrip Sheet (URL awam) sengaja TIDAK mendedahkan LOGIN / kata laluan.
  const fs = await loadFirebaseTeachers().catch(() => [] as NewTeacher[]);
  return fs.filter(t => t.status !== 'BERPINDAH');
}

// ---------------- Bacaan penuh (ganti GET GAS) ----------------
/**
 * Hasilkan objek dengan bentuk sama seperti respons GAS lama, supaya logik App sedia ada tidak berubah.
 * Admin: semua RPH tahun aktif (tarikh ≥ 1 Jan). Guru: RPH sendiri (dibaca berasingan dalam App).
 */
/**
 * Pembaikan sekali: pindahan awal 2027 tidak membawa hierarki DSKP (dropdown Tema/Bidang/Tajuk/SK/SP kosong).
 * Ambil semula hierarki dari GAS lama (baca sahaja) dan simpan ke Firebase. Tidak diulang selepas berjaya.
 */
async function withHierarchy(master: MasterData | null, legacyGasUrl?: string, by = ''): Promise<MasterData | null> {
  if (!master || !legacyGasUrl) return master;
  if ((master as any).hierarchyRestoredAt || Object.keys(master.hierarchy || {}).length) return master;
  try {
    const r = await fetch(`${legacyGasUrl}${legacyGasUrl.includes('?') ? '&' : '?'}t=${Date.now()}`, { redirect: 'follow' });
    const j = await r.json();
    const h = j?.masterData?.hierarchy;
    if (!h || typeof h !== 'object' || !Object.keys(h).length) return master;
    const next = { ...master, hierarchy: h, hierarchyRestoredAt: new Date().toISOString() } as MasterData;
    await saveMasterDataFs(next, by || 'pemulihan hierarki DSKP');
    return next;
  } catch (e) { console.warn('Gagal memulihkan hierarki DSKP:', e); return master; }
}

export async function loadCloudFromFirebase(opts: { isAdmin: boolean; userId?: string; legacyGasUrl?: string }) {
  const year = getActiveYear() || String(new Date().getFullYear());
  const [master, teachers, notifs, erphs] = await Promise.all([
    loadMasterDataFs().catch(() => null).then(m => withHierarchy(m, opts.legacyGasUrl, opts.userId)),
    loadTeachers2027(),
    incrementalDocs('notifs', query(collection(db, 'app_notifications'), orderBy('createdAt', 'desc'), limit(80)),
      ({ ts }) => query(collection(db, 'app_notifications'), where('createdAt', '>', ts)))
      .then(docs => docs.map(d => { const x = { ...d.data() } as any; delete x.createdAt; delete x.updatedAt; return x as AppNotification; }))
      .catch(() => [] as AppNotification[]),
    opts.isAdmin
      ? incrementalDocs(`erph_admin_${year}`, query(collection(db, 'erph_records'), where('date', '>=', `${year}-01-01`), limit(20000)),
          ({ ts }) => query(collection(db, 'erph_records'), where('updatedAt', '>', ts)))
          .then(docs => docs.map(d => d.data() as ERPHData)).catch(() => [] as ERPHData[])
      : Promise.resolve([] as ERPHData[]),
  ]);
  return {
    status: 'success',
    source: 'FIREBASE',
    masterData: master || undefined,
    userRegistry: teachers.map(toRegistryRow),
    notifications: notifs.filter(n => n && n.message),
    erphs,
    bundles: [],   // hantaran mingguan dibaca melalui reloadReviews (weekly_bundles)
  };
}

/** Kemas kini profil guru (ganti UPDATE_PROFILE GAS). */
export async function updateTeacherProfileFs(login: string, p: { name?: string; password?: string; photoUrl?: string; department?: string; email?: string; phone?: string; grade?: string }) {
  const ref = doc(db, 'teachers', String(login).trim().replace(/\//g, '_'));
  const patch: Record<string, string> = { updatedAt: new Date().toISOString() };
  if (p.name) patch.name = p.name.trim().toUpperCase();
  if (p.password && p.password.trim()) patch.password = p.password.trim();
  if (p.photoUrl !== undefined) patch.photo = p.photoUrl;
  if (p.department) patch.department = p.department.trim().toUpperCase();
  if (p.email !== undefined) patch.email = p.email;
  if (p.phone !== undefined) patch.phone = p.phone;
  if (p.grade) patch.grade = p.grade.trim().toUpperCase();
  await withTimeout(setDoc(ref, { login: String(login).trim(), ...patch }, { merge: true }));
  await bumpVersion('teachers');
}
