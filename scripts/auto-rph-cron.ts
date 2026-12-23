// ============================================================
// AUTO-JANA RPH BERJADUAL (PERCUMA) — dijalankan oleh GitHub Actions (setiap jam, 6 pagi–10 malam MYT)
// Enjin ikut tetapan guru: DATABASE SSEMJ (RPT + Bank RPH, tanpa AI — lalai) atau GEMINI (harian / mingguan)
// Tidak perlu aplikasi dibuka. Guna Firebase (SDK klien, Firestore Rules terbuka) + Gemini.
// Logik sama dengan aplikasi: src/services/autoRphCore.ts & autoRphGenerate.ts
//   Rahsia GitHub: GEMINI_API_KEY (hanya untuk guru mod Gemini), GAS_WEB_APP_URL (pilihan)
// Uji di komputer:  GEMINI_API_KEY=xxx npx tsx scripts/auto-rph-cron.ts
// ============================================================
import { collection, doc, getDoc, getDocs, query, serverTimestamp, setDoc, where } from 'firebase/firestore';
import { db } from '../src/firebaseConfig';
import { autoErphId, docKey, findExisting, mytDateStr, mytToMs, occurrencesBetween } from '../src/services/autoRphCore';
import { engineOf, generateForOccurrence } from '../src/services/autoRphGenerate';
import { autoWindowEnd } from '../src/services/autoRphRunner';
import { pickDocsForYear } from '../src/services/yearService';
import { setGeminiKey } from '../src/services/geminiService';
import type { AcademicCalendar, ActiveYearSetting, BankRphDocument, DskpDocument, ERPHData, PdpcException, RptDocument, TeacherTimetable } from '../src/types';

const MAX_PER_RUN = Number(process.env.MAX_PER_RUN || 40);
const GAS = process.env.GAS_WEB_APP_URL || '';

async function main() {
  const key = process.env.GEMINI_API_KEY || '';
  if (key) setGeminiKey(key);
  else console.log('GEMINI_API_KEY tiada — hanya guru mod Database SSEMJ akan dijana.');

  // JIMAT KUOTA: baca jadual dahulu; RPT / Bank RPH hanya bagi subjek+tingkatan yang diajar (bukan semua ~190 dokumen)
  const [yearSnap, calSnap, ttSnap] = await Promise.all([
    getDoc(doc(db, 'settings', 'activeYear')),
    getDoc(doc(db, 'settings', 'academicCalendar')),
    getDocs(query(collection(db, 'timetables'), where('autoPilot.enabled', '==', true))),
  ]);
  if (ttSnap.empty) { console.log('Tiada guru mengaktifkan auto-jana — berhenti.'); return; }
  const yearNow = yearSnap.exists() ? String((yearSnap.data() as ActiveYearSetting).year || '') : '';
  const pairs = new Map<string, { subject: string; form: string }>();
  ttSnap.docs.forEach(t => ((t.data() as TeacherTimetable).slots || []).forEach(sl => {
    if (sl.subject && sl.className) pairs.set(docKey(sl.subject, sl.className), { subject: sl.subject, form: sl.className });
  }));
  const byIds = async (col: string) => {
    const ids = Array.from(pairs.keys()).flatMap(k => [yearNow ? `${yearNow}__${k}` : '', k]).filter(Boolean);
    const snaps = await Promise.all(ids.map(id => getDoc(doc(db, col, id))));
    const found = snaps.filter(x => x.exists());
    const covered = new Set(found.map(x => x.id.replace(/^\d{4}__/, '')));
    // Ada subjek yang namanya berbeza (cth ENGLISH / BAHASA INGGERIS) → baca koleksi penuh sebagai sandaran
    if (Array.from(pairs.keys()).some(k => !covered.has(k))) return (await getDocs(collection(db, col))).docs;
    return found;
  };
  const [rptList, bankList] = await Promise.all([byIds('rpt'), byIds('rph_bank')]);
  const needDskp = Array.from(pairs.keys()).some(k => !rptList.some(d => d.id.replace(/^\d{4}__/, '') === k));
  const teacherIds = ttSnap.docs.map(t => String((t.data() as TeacherTimetable).teacherId || t.id));
  const excChunks: string[][] = []; for (let i = 0; i < teacherIds.length; i += 30) excChunks.push(teacherIds.slice(i, i + 30));
  const [dskpSnap, excDocs, sizeSnap] = await Promise.all([
    needDskp ? getDocs(collection(db, 'dskp')) : Promise.resolve({ docs: [] as any[] }),
    Promise.all(excChunks.map(ch => getDocs(query(collection(db, 'pdpc_exceptions'), where('teacherId', 'in', ch))))).then(r => r.flatMap(x => x.docs)),
    getDocs(collection(db, 'class_sizes')),
  ]);
  const rptSnap = { docs: rptList }, bankSnap = { docs: bankList }, excSnap = { docs: excDocs };
  const classSizes: Record<string, { count: number }> = {};
  sizeSnap.docs.forEach(d => { classSizes[d.id] = d.data() as any; });
  const calendar = calSnap.exists() ? (calSnap.data() as AcademicCalendar) : null;
  if (!calendar?.week1Monday) { console.log('Kalendar akademik belum ditetapkan — berhenti.'); return; }
  const year = yearSnap.exists() ? String((yearSnap.data() as ActiveYearSetting).year || '') : '';
  // RPT & Bank RPH tahun aktif (sandaran: dokumen tahun lepas)
  const rptDocs = pickDocsForYear(rptSnap.docs.map(d => ({ id: d.id, ...d.data() } as RptDocument)), year);
  const bankDocs = pickDocsForYear(bankSnap.docs.map(d => ({ id: d.id, ...d.data() } as BankRphDocument)), year);
  console.log(`Tahun aktif: ${year || '(belum ditetapkan)'} • RPT ${rptDocs.length} • Bank RPH ${bankDocs.length}`);
  const dskpDocs = dskpSnap.docs.map(d => ({ id: d.id, ...d.data() } as DskpDocument));
  const allExc = excSnap.docs.map(d => ({ id: d.id, ...d.data() } as PdpcException));
  const now = Date.now();
  let created = 0, skipped = 0, errors = 0, geminiCreated = 0;

  for (const t of ttSnap.docs) {
    const tt = t.data() as TeacherTimetable;
    if (!tt.slots?.length) continue;
    const lead = tt.autoPilot?.leadHours || 12;
    const settings = { enabled: true, leadHours: lead, language: tt.autoPilot?.language || 'BM', skipManagement: !!tt.autoPilot?.skipManagement,
      engine: engineOf(tt.autoPilot), geminiSchedule: tt.autoPilot?.geminiSchedule || 'HARIAN' } as const;
    if (settings.engine === 'GEMINI' && !key) { console.log(`• ${tt.teacherName}: mod Gemini tetapi GEMINI_API_KEY tiada — dilangkau`); continue; }
    const to = autoWindowEnd(settings, now);
    const occs = occurrencesBetween(tt.slots, calendar, mytToMs(mytDateStr(now), '00:00'), to);
    if (!occs.length) continue;
    const dates = Array.from(new Set(occs.map(o => o.date))).slice(0, 10);   // Firestore 'in' ≤ 10
    const known = (await getDocs(query(collection(db, 'erph_records'), where('teacherId', '==', tt.teacherId), where('date', 'in', dates))))
      .docs.map(d => d.data() as ERPHData);   // termasuk DELETED: guru padam → jangan jana semula
    const exceptions = allExc.filter(x => x.teacherId === tt.teacherId);

    for (const occ of occs) {
      if (geminiCreated >= MAX_PER_RUN) break;   // had hanya untuk Gemini (mod Database tiada had kadar)
      if (findExisting(known, tt.teacherId, occ)) continue;
      const id = autoErphId(tt.teacherId, occ.date, occ.slot.startTime, occ.slot.classTitle || '', occ.slot.subject);
      const lockRef = doc(db, 'auto_rph_locks', id);
      const lock = await getDoc(lockRef);
      if (lock.exists() && Date.now() - Number(lock.data().at || 0) < 20 * 60 * 1000) continue;   // sedang dijana di tempat lain
      if ((await getDoc(doc(db, 'erph_records', id))).exists()) continue;
      await setDoc(lockRef, { at: Date.now() });
      try {
        const res = await generateForOccurrence(occ, {
          teacherId: tt.teacherId, teacherName: tt.teacherName || '', slots: tt.slots,
          settings, rptDocs, bankDocs, year: year || undefined, dskpDocs, erphs: known, generatedBy: 'CLOUD', exceptions, classSizes,
        });
        if (res.status !== 'CREATED' || !res.erph) { skipped++; console.log(`• Langkau ${id}: ${res.message}`); continue; }
        await setDoc(doc(db, 'erph_records', id), { ...res.erph, createdAt: serverTimestamp(), updatedAt: serverTimestamp(), source: 'GitHub_Auto_RPH' });
        known.push(res.erph);
        created++;
        if (settings.engine === 'GEMINI') geminiCreated++;
        console.log(`✓ ${tt.teacherName}: ${occ.date} ${occ.slot.startTime} ${occ.slot.subject} ${occ.slot.classTitle} [${res.erph.generatedFrom}]`);
        if (GAS && Number(year || 0) < 2027) {   // 2027+: Google Sheet lama tidak digunakan
          const { reviewSignature, ...payload } = res.erph as any;
          await fetch(GAS, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ ...payload, logType: 'RPH_RECORD' }) }).catch(() => {});
        }
        if (settings.engine === 'GEMINI') await new Promise(r => setTimeout(r, 1000));   // had kadar Gemini
      } catch (e: any) {
        errors++;
        console.error(`✗ ${id}: ${e?.message || e}`);
      }
    }
  }
  console.log(`Selesai: ${created} dijana, ${skipped} dilangkau, ${errors} ralat.`);
}

main().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
