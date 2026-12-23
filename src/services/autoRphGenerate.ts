// ============================================================
// Jana SATU RPH automatik (Jadual + RPT + DSKP → Gemini AI)
// Isomorfik: digunakan di pelayar dan di Cloud Function.
// ============================================================
import { ERPHData, ERPHStatus, AutoPilotSettings, BankRphDocument, DskpDocument, PdpcException, RptDocument, ScheduleSlot } from '../types';
import { buildDbContent, findBankDoc } from './dbEngine';
import { generateErphContent, effectiveLanguage, isManagementSubject, MGMT_SP_FALLBACK } from './geminiService';
import {
  Occurrence, autoErphId, isFutureWeek, exceptionFor, enrolmentFor, dskpContextRows, durationLabel, findDskpDoc, findRptDoc, lastSpFor, lessonPosition, planLesson, isNonTeaching,
} from './autoRphCore';

export type AutoResultStatus = 'CREATED' | 'EXISTS' | 'SKIPPED' | 'ERROR';
export interface AutoResult {
  occ: Occurrence;
  status: AutoResultStatus;
  message: string;
  erph?: ERPHData;
}

export interface GenerateCtx {
  teacherId: string;
  teacherName: string;
  slots: ScheduleSlot[];
  settings: AutoPilotSettings;
  rptDocs: RptDocument[];
  dskpDocs: DskpDocument[];
  bankDocs?: BankRphDocument[];   // Database SSEMJ: Bank RPH
  year?: string;                  // tahun persekolahan aktif
  erphs: ERPHData[];          // RPH sedia ada (untuk sandaran turutan DSKP)
  generatedBy: 'AUTO_24J' | 'TRIGGER' | 'CLOUD';
  exceptions?: PdpcException[];   // PdPC ditunda (kursus, MC ...) → refleksi automatik
  classSizes?: Record<string, { count: number }>;   // bilangan murid dikongsi (class_sizes)
}

/** Enjin aktif — lalai DATABASE (Bank RPH SSEMJ, tanpa AI). */
export const engineOf = (s?: Partial<AutoPilotSettings>) => (s?.engine === 'GEMINI' ? 'GEMINI' : 'DATABASE') as 'DATABASE' | 'GEMINI';

/** Pulangkan RPH lengkap (status DRAF) atau sebab ia dilangkau. */
export async function generateForOccurrence(occ: Occurrence, ctx: GenerateCtx): Promise<AutoResult> {
  const s = occ.slot;
  if (occ.holiday) return { occ, status: 'SKIPPED', message: `Cuti: ${occ.holiday}` };
  if (isNonTeaching(s.subject)) return { occ, status: 'SKIPPED', message: 'Slot bukan PdP' };
  const mgmt = isManagementSubject(s.subject);
  if (mgmt && ctx.settings.skipManagement) return { occ, status: 'SKIPPED', message: 'Slot Pengurusan dilangkau (tetapan)' };

  const rpt = findRptDoc(ctx.rptDocs, s.subject, s.className);
  const dskp = findDskpDoc(ctx.dskpDocs, s.subject, s.className);
  let plan = mgmt ? null : planLesson({
    rpt, dskp, week: occ.week,
    position: lessonPosition(ctx.slots, s),
    lastSp: lastSpFor(ctx.erphs, ctx.teacherId, s, occ.date),
  });
  if (mgmt) {
    const sk = 'PERKONGSIAN PINTAR';
    plan = { title: 'PENGURUSAN DALAM BIDANG', field: '', sk, sp: MGMT_SP_FALLBACK[sk], notes: '', source: 'Pengurusan' };
  }
  // Mod Database: tiada RPT/DSKP tetapi Bank RPH ada baris untuk minggu ini → guna terus
  if ((!plan || (!plan.sk && !plan.sp)) && !mgmt && engineOf(ctx.settings) === 'DATABASE' && occ.week != null) {
    const bank = findBankDoc(ctx.bankDocs || [], s.subject, s.className);
    const rows = (bank?.rows || []).filter(r => Number(r.week) === occ.week);
    if (rows.length) {
      const { index, total } = lessonPosition(ctx.slots, s);
      const r = rows[Math.min(rows.length - 1, Math.floor(index * rows.length / total))];
      plan = { title: r.title || '', field: r.field || '', sk: r.sk, sp: r.sp, notes: '', source: `Bank RPH M${occ.week}` };
    }
  }
  if (!plan || (!plan.sk && !plan.sp)) {
    const why = occ.week == null ? 'Kalendar akademik belum ditetapkan'
      : !rpt && !dskp ? `Tiada RPT/DSKP untuk ${s.subject} ${s.className}`
      : `RPT tiada isi untuk Minggu ${occ.week}`;
    return { occ, status: 'SKIPPED', message: why };
  }

  const language = effectiveLanguage(s.subject, ctx.settings.language);
  const engine = engineOf(ctx.settings);
  const enrolment = enrolmentFor(ctx.classSizes, s.className, s.classTitle, s.studentCount) || undefined;
  let dbSource = '';
  const ai = engine === 'DATABASE' ? (() => {
    const c = buildDbContent(findBankDoc(ctx.bankDocs || [], s.subject, s.className), {
      subject: s.subject, title: plan!.title, sk: plan!.sk, sp: plan!.sp, objective: plan!.objective, notes: plan!.notes,
      week: occ.week, language, enrolment, isManagement: mgmt,
    });
    dbSource = c.source === 'BANK' ? `Bank RPH SSEMJ (${c.matchedBy})` : 'Templat — perlu semak';
    return c;
  })() : await generateErphContent({
    subject: s.subject, form: s.className, classTitle: s.classTitle,
    title: plan.title, field: plan.field, sk: plan.sk, sp: plan.sp,
    dskpRows: dskpContextRows(dskp, plan.sk, plan.sp),
    language, duration: durationLabel(s.startTime, s.endTime),
    extraNotes: plan.notes ? `Cadangan aktiviti/PBD dari RPT: ${plan.notes}` : undefined,
    enrolment: enrolmentFor(ctx.classSizes, s.className, s.classTitle, s.studentCount) || undefined,
  });
  const exc = exceptionFor(ctx.exceptions, occ.date, s.id);

  const erph: ERPHData = {
    id: autoErphId(ctx.teacherId, occ.date, s.startTime, s.classTitle || '', s.subject),
    teacherId: ctx.teacherId, teacherName: ctx.teacherName,
    week: occ.week || 0, date: occ.date, day: occ.day,
    startTime: s.startTime, endTime: s.endTime,
    className: s.className, classTitle: s.classTitle, subject: s.subject,
    field: plan.field, title: plan.title, sk: plan.sk, sp: plan.sp, core: 'Teras',
    objective: ai.objective, activities: ai.activities, bbm: ai.bbm,
    // PdPC ditunda → ayat khas; minggu hadapan → refleksi diisi selepas PdP
    reflection: exc ? exc.reflectionText : isFutureWeek(occ.date) ? '' : ai.reflection,
    enrolment: enrolmentFor(ctx.classSizes, s.className, s.classTitle, s.studentCount) || undefined,
    pdpcExceptionId: exc?.id,
    language, status: ERPHStatus.DRAFT,
    autoGenerated: true, generatedAt: new Date().toISOString(), generatedBy: ctx.generatedBy,
    generatedEngine: engine,
    ...(ctx.year ? { year: ctx.year } : {}),
    generatedFrom: engine === 'DATABASE'
      ? [plan.source, dbSource].filter(Boolean).join(' • ')
      : [plan.source, dskp ? 'DSKP' : '', 'Gemini AI'].filter(Boolean).join(' • '),
  };
  return { occ, status: 'CREATED', message: `Dijana (${erph.generatedFrom})`, erph };
}
