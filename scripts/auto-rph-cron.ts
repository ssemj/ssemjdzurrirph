// ============================================================
// AUTO-JANA RPH BERJADUAL (PERCUMA) — dijalankan oleh GitHub Actions setiap 30 minit
// Enjin ikut tetapan guru: DATABASE SSEMJ (RPT + Bank RPH, tanpa AI — lalai) atau GEMINI (harian / mingguan)
// Tidak perlu aplikasi dibuka. Guna Firebase (SDK klien, Firestore Rules terbuka) + Gemini.
// Logik sama dengan aplikasi: src/services/autoRphCore.ts & autoRphGenerate.ts
//   Rahsia GitHub: GEMINI_API_KEY (hanya untuk guru mod Gemini), GAS_WEB_APP_URL (pilihan)
// Uji di komputer:  GEMINI_API_KEY=xxx npx tsx scripts/auto-rph-cron.ts
// ============================================================
import { collection, doc, getDoc, getDocs, query, serverTimestamp, setDoc, where } from 'firebase/firestore';
import { db } from '../src/firebaseConfig';
import { autoErphId, findExisting, mytDateStr, mytToMs, occurrencesBetween } from '../src/services/autoRphCore';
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

  const [yearSnap, calSnap, rptSnap, bankSnap, dskpSnap, ttSnap, excSnap, sizeSnap] = await Promise.all([
    getDoc(doc(db, 'settings', 'activeYear')),
    getDoc(doc(db, 'settings', 'academicCalendar')),
    getDocs(collection(db, 'rpt')),
    getDocs(collection(db, 'rph_bank')),
    getDocs(collection(db, 'dskp')),
    getDocs(query(collection(db, 'timetables'), where('autoPilot.enabled', '==', true))),
    getDocs(collection(db, 'pdpc_exceptions')),
    getDocs(collection(db, 'class_sizes')),
  ]);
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
        await setDoc(doc(db, 'erph_records', id), { ...res.erph, createdAt: serverTimestamp(), source: 'GitHub_Auto_RPH' });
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
