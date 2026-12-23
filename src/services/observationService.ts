// ============================================================
// PENCERAPAN PdP — Firestore: observations/{erphId}
// Rekod berasingan daripada RPH supaya ulasan & tandatangan pemantau TIDAK hilang
// bila RPH dimuat semula dari Google Sheet, disunting guru atau dihantar mingguan.
// Tandatangan disimpan sekali sahaja dalam koleksi `signatures` (sama seperti semakan mingguan).
// ============================================================
import { collection, deleteDoc, deleteField, doc, getDoc, getDocs, query, setDoc, where, serverTimestamp } from 'firebase/firestore';
import { db } from '../firebaseConfig';
import type { ERPHData } from '../types';

export interface ObservationDoc {
  erphId: string;
  teacherId: string;
  teacherName: string;
  subject: string;
  className: string;
  classTitle: string;
  week: number;
  date: string;          // tarikh PdP (yyyy-mm-dd)
  day: string;
  startTime: string;     // masa PdP
  endTime: string;
  comment: string;
  observedBy: string;
  observerDesignation: string;
  observedAt: string;    // ISO — masa ulasan diisi/dikemas kini
  firstObservedAt?: string;
  signatureId: string;
  updatedBy?: string;
}

const COL = 'observations';
const withTimeout = <T,>(p: Promise<T>, ms = 20000): Promise<T> =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('Firestore tidak memberi respons (semak internet / Firestore Rules: benarkan koleksi observations)')), ms))]);
const safeId = (s: string) => String(s || '').replace(/\//g, '_');
const hash = (s: string) => { let h = 5381; for (let i = 0; i < s.length; i += 7) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36) + s.length.toString(36); };

export async function saveObservation(erph: ERPHData, input: { comment: string; signature: string; observedBy: string; observerDesignation: string }, prev?: ObservationDoc | null): Promise<ObservationDoc> {
  const now = new Date().toISOString();
  const signatureId = input.signature ? `sig_${hash(input.signature)}` : '';
  if (signatureId) {
    const ref = doc(db, 'signatures', signatureId);
    const snap = await withTimeout(getDoc(ref)).catch(() => null);
    if (!snap || !snap.exists()) await withTimeout(setDoc(ref, { dataUrl: input.signature, owner: input.observedBy, createdAt: now }));
  }
  const rec: ObservationDoc = {
    erphId: erph.id, teacherId: String(erph.teacherId || ''), teacherName: erph.teacherName || '',
    subject: erph.subject || '', className: erph.className || '', classTitle: erph.classTitle || '',
    week: Number(erph.week) || 0, date: erph.date || '', day: erph.day || '', startTime: erph.startTime || '', endTime: erph.endTime || '',
    comment: input.comment, observedBy: input.observedBy, observerDesignation: input.observerDesignation || '',
    observedAt: now, firstObservedAt: prev?.firstObservedAt || prev?.observedAt || now, signatureId, updatedBy: input.observedBy,
  };
  await withTimeout(setDoc(doc(db, COL, safeId(erph.id)), rec));
  // Salinan ringkas pada rekod RPH (tanpa imej tandatangan) — status RPH TIDAK diubah
  await withTimeout(setDoc(doc(db, 'erph_records', safeId(erph.id)), {
    isObservation: true, observationComment: rec.comment, observedBy: rec.observedBy,
    observerDesignation: rec.observerDesignation, observedAt: rec.observedAt, observationSignatureId: signatureId,
    updatedAt: serverTimestamp(),
  }, { merge: true })).catch(() => { /* rekod RPH mungkin belum wujud di Firebase — rekod pencerapan tetap disimpan */ });
  return rec;
}

export async function deleteObservation(erphId: string) {
  await withTimeout(deleteDoc(doc(db, COL, safeId(erphId))));
  await withTimeout(setDoc(doc(db, 'erph_records', safeId(erphId)), {
    isObservation: deleteField(), observationComment: deleteField(), observedBy: deleteField(),
    observerDesignation: deleteField(), observedAt: deleteField(), observationSignatureId: deleteField(), observationSignature: deleteField(),
    updatedAt: serverTimestamp(),
  }, { merge: true })).catch(() => {});
}

/** Admin: semua rekod; guru: rekod sendiri sahaja. */
export async function loadObservations(opts: { teacherId?: string } = {}): Promise<ObservationDoc[]> {
  const col = collection(db, COL);
  const snap = await withTimeout(getDocs(opts.teacherId ? query(col, where('teacherId', '==', opts.teacherId)) : col));
  return snap.docs.map(d => d.data() as ObservationDoc);
}

/** Gabung rekod pencerapan ke RPH (ulasan, pemantau, tarikh/masa & tandatangan). Status RPH tidak diubah. */
export function overlayObservations(erphs: ERPHData[], obs: ObservationDoc[], sigs: Record<string, string>): ERPHData[] {
  if (!obs.length) return erphs;
  const byId = new Map(obs.map(o => [o.erphId, o]));
  let changed = false;
  const out = erphs.map(e => {
    const o = byId.get(e.id);
    if (!o) return e;
    const sig = (o.signatureId && sigs[o.signatureId]) || e.observationSignature || '';
    if (e.isObservation && e.observationComment === o.comment && e.observedBy === o.observedBy && e.observedAt === o.observedAt && (e.observationSignature || '') === sig) return e;
    changed = true;
    return { ...e, isObservation: true, observationComment: o.comment, observedBy: o.observedBy, observerDesignation: o.observerDesignation, observedAt: o.observedAt, observationSignature: sig };
  });
  return changed ? out : erphs;
}

/** "12 Januari 2027, 10:15 pg" */
export const fmtDateTime = (iso?: string) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return `${d.toLocaleDateString('ms-MY', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kuala_Lumpur' })}, ${d.toLocaleTimeString('ms-MY', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kuala_Lumpur' })}`;
};
