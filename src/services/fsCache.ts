// ============================================================
// JIMAT KUOTA FIRESTORE (pelan percuma: 50,000 bacaan sehari)
//  1. Data rujukan (RPT, Bank RPH, DSKP, senarai guru …) jarang berubah →
//     disimpan dalam peranti (cache IndexedDB Firestore). Dibaca semula dari pelayan
//     HANYA jika settings/dataVersion menunjukkan ia telah dikemas kini (1 bacaan).
//  2. Senarai besar (RPH, hantaran, notifikasi) → muat penuh sekali, kemudian hanya
//     rekod yang BERUBAH sejak log masuk terakhir (medan updatedAt / fsUpdatedAt / createdAt).
//     Muat penuh semula setiap 7 hari untuk pastikan data tepat.
// ============================================================
import { collection, doc, getDoc, getDocs, getDocsFromCache, setDoc, Query, QueryDocumentSnapshot, DocumentData, Timestamp } from 'firebase/firestore';
import { db, PERSISTENT_CACHE } from '../firebaseConfig';

const LS = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const LSset = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* abaikan */ } };

// ---------------- 1. Versi data rujukan ----------------
const VER_REF = () => doc(db, 'settings', 'dataVersion');
let verPromise: Promise<Record<string, string>> | null = null;
const loadVersions = () => (verPromise ||= getDoc(VER_REF()).then(s => (s.exists() ? (s.data() as Record<string, string>) : {})).catch(() => ({})));

/** Tandakan koleksi telah berubah → peranti lain akan muat semula dari pelayan pada log masuk seterusnya. */
export async function bumpVersion(name: string): Promise<void> {
  const v = new Date().toISOString();
  try { await setDoc(VER_REF(), { [name]: v }, { merge: true }); } catch (e) { console.warn('bumpVersion gagal:', e); }
  LSset(`fsv_${name}`, '');   // peranti ini: muat semula dari pelayan
  verPromise = null;
}

/** Baca keseluruhan koleksi rujukan — dari cache peranti jika versi tidak berubah. */
export async function cachedCollection(name: string): Promise<QueryDocumentSnapshot<DocumentData>[]> {
  const ref = collection(db, name);
  const vers = await loadVersions();
  const v = vers[name] || 'v0';
  if (PERSISTENT_CACHE && LS(`fsv_${name}`) === v) {
    try { const s = await getDocsFromCache(ref); if (!s.empty) return s.docs; } catch { /* cache tiada → pelayan */ }
  }
  const s = await getDocs(ref);
  LSset(`fsv_${name}`, v);
  return s.docs;
}

/** Untuk dokumen tunggal (cth data induk): adakah salinan dalam peranti masih terkini? */
export async function versionState(name: string): Promise<{ fresh: boolean; mark: () => void }> {
  const v = (await loadVersions())[name] || 'v0';
  return { fresh: PERSISTENT_CACHE && LS(`fsv_${name}`) === v, mark: () => LSset(`fsv_${name}`, v) };
}

// ---------------- 2. Senarai besar: muat berperingkat ----------------
const FULL_EVERY_MS = 7 * 86400000;
const OVERLAP_MS = 15 * 60000;   // tolak beza jam peranti

/**
 * `fullQ`  : pertanyaan penuh (cth semua RPH guru ini)
 * `deltaQ` : pertanyaan rekod yang berubah sejak `since` (Timestamp & ISO disediakan)
 * Jika pertanyaan delta gagal (cth indeks belum dicipta) → muat penuh seperti biasa.
 */
export async function incrementalDocs(
  key: string,
  fullQ: Query<DocumentData>,
  deltaQ: (since: { ts: Timestamp; iso: string }) => Query<DocumentData>,
): Promise<QueryDocumentSnapshot<DocumentData>[]> {
  const metaKey = `fsinc_${key}`;
  let meta: { last: number; full: number } | null = null;
  try { meta = JSON.parse(LS(metaKey) || 'null'); } catch { meta = null; }
  const now = Date.now();
  if (PERSISTENT_CACHE && meta && now - meta.full < FULL_EVERY_MS) {
    try {
      const since = new Date(meta.last - OVERLAP_MS);
      await getDocs(deltaQ({ ts: Timestamp.fromDate(since), iso: since.toISOString() }));   // kemas kini cache
      const s = await getDocsFromCache(fullQ);
      if (!s.empty) { LSset(metaKey, JSON.stringify({ last: now, full: meta.full })); return s.docs; }
    } catch (e) { console.warn(`Muat berperingkat (${key}) gagal — muat penuh:`, e); }
  }
  const s = await getDocs(fullQ);
  LSset(metaKey, JSON.stringify({ last: now, full: now }));
  return s.docs;
}

/** Paksa muat penuh pada log masuk seterusnya (cth butang "Kemaskini Data"). */
export const resetIncremental = (key?: string) => {
  try {
    Object.keys(localStorage).filter(k => k.startsWith('fsinc_') && (!key || k === `fsinc_${key}`)).forEach(k => localStorage.removeItem(k));
  } catch { /* abaikan */ }
};
