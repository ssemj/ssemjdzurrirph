// ============================================================
// ENJIN DATABASE SSEMJ — jana kandungan RPH TANPA AI
//   SK / SP / Objektif  → RPT (minggu semasa)
//   Aktiviti / BBM / Refleksi → Bank RPH SSEMJ (padanan SP → SK → Minggu)
//   Tiada padanan → TEMPLAT AYAT TETAP (ditanda "perlu semak")
// Logik tulen (tiada Firebase) — dikongsi aplikasi web & GitHub Actions.
// ============================================================
import type { BankRphDocument, BankRphRow } from '../types';
import { subjectKey } from './autoRphCore';

const norm = (s?: string) => String(s || '').trim().toUpperCase().replace(/\s+/g, ' ');
const normForm = (f?: string) => norm(f).replace(/^(TINGKATAN|TING\.?|TKT\.?|TAHUN|T)\s*/, '');
const splitList = (s?: string) => String(s || '').split(/\s*(?:;|؛|\n)\s*/).map(x => x.trim()).filter(Boolean);
const code = (s?: string) => String(s || '').match(/^\s*(\d+(?:\.\d+)*)/)?.[1] || '';
const uniq = (a: string[]) => Array.from(new Set(a.map(x => x.trim()).filter(Boolean)));
/** Buang nombor kod di hadapan: "1.1.2 Menghasilkan ..." → "menghasilkan ..." */
const describe = (s: string) => s.replace(/^\s*\d+(?:\.\d+)*\s*[:.)-]?\s*/, '').trim();
/** Huruf kecil di hadapan (ayat), atau semua huruf kecil jika teks HURUF BESAR. */
const lowerFirst = (s: string) => (!s ? s : s === s.toUpperCase() && /[A-Z]{3}/.test(s) ? s.toLowerCase() : /^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);

export const findBankDoc = (docs: BankRphDocument[], subject?: string, form?: string) =>
  docs.find(d => subjectKey(d.subject) === subjectKey(subject) && normForm(d.form) === normForm(form)) || null;

/**
 * Database RPH2027: RPH lengkap untuk TARIKH kelas (import .docx harian).
 * Padanan: tarikh tepat → minggu + hari yang sama. Pulangkan null jika tiada.
 */
export function findDailyRow(bank: BankRphDocument | null, date?: string, week?: number | null, day?: string): BankRphRow | null {
  const rows = (bank?.rows || []).filter(r => r.date || (r.day && r.week));
  if (!rows.length) return null;
  if (date) { const hit = rows.find(r => r.date === date); if (hit) return hit; }
  const d = norm(day);
  if (week != null && d) { const hit = rows.find(r => Number(r.week) === Number(week) && norm(r.day) === d); if (hit) return hit; }
  return null;
}

/** Teras / Nilai untuk RPH dari Database RPH2027: Strategi, Kompetensi & Karakter. */
export const dailyCore = (r: BankRphRow) => [
  r.strategi && `Strategi: ${r.strategi}`,
  r.kompetensi && `Kompetensi: ${r.kompetensi.replace(/^[◆★•]\s*/, '')}`,
  r.karakter && `Karakter: ${r.karakter.replace(/^[◆★•]\s*/, '')}`,
].filter(Boolean).join(' | ');

/** Kandungan RPH dari baris harian (bilangan murid diisi dalam refleksi "___/___"). */
export function dailyContent(r: BankRphRow, enrolment?: number): DbContent {
  return {
    objective: r.objective || '', activities: r.activities || '', bbm: r.bbm || '',
    reflection: fillEnrolment(r.reflection || '', enrolment),
    kompetensi: r.kompetensi, karakter: r.karakter, strategi: r.strategi,
    source: 'BANK', matchedBy: r.date ? `RPH ${r.day || ''} ${r.date}`.replace(/\s+/g, ' ') : `M${r.week} ${r.day || ''}`.trim(),
  };
}

export interface DbPlanInput {
  subject: string;
  title: string;
  sk: string;
  sp: string;
  objective?: string;      // dari RPT
  notes?: string;          // catatan RPT
  week: number | null;
  language: 'BM' | 'BI' | 'JAWI';
  enrolment?: number;
  isManagement?: boolean;
}

export interface DbContent {
  objective: string;
  activities: string;
  bbm: string;
  reflection: string;
  source: 'BANK' | 'TEMPLAT';
  matchedBy?: string;      // "SP 1.1.2" / "SK 1.1" / "Minggu 5"
  kompetensi?: string; karakter?: string; strategi?: string;   // templat KP2027 (Tingkatan 1)
}

/** Baris Bank RPH yang sepadan: SP (kod tepat) → SK → Minggu. */
export function matchBankRows(bank: BankRphDocument | null, plan: Pick<DbPlanInput, 'sk' | 'sp' | 'week'>): { rows: BankRphRow[]; by: string } {
  if (!bank?.rows?.length) return { rows: [], by: '' };
  const spCodes = splitList(plan.sp).map(code).filter(Boolean);
  const skCodes = splitList(plan.sk).map(code).filter(Boolean);
  const sameWeekFirst = (rows: BankRphRow[]) =>
    [...rows].sort((a, b) => Number(b.week === plan.week) - Number(a.week === plan.week));

  if (spCodes.length) {
    const rows: BankRphRow[] = [];
    for (const c of spCodes) {
      const hit = sameWeekFirst(bank.rows.filter(r => splitList(r.sp).some(x => code(x) === c)))[0];
      if (hit && !rows.includes(hit)) rows.push(hit);
    }
    if (rows.length) return { rows, by: `SP ${spCodes.filter(c => rows.some(r => splitList(r.sp).some(x => code(x) === c))).join(', ')}` };
    return { rows: [], by: '' };   // SP berkod tetapi tiada dalam bank → templat (jangan guna kandungan SP lain)
  }
  // Teks SP tanpa kod → padanan ayat
  const spText = splitList(plan.sp).map(describe).map(norm).filter(Boolean);
  if (spText.length) {
    const rows = bank.rows.filter(r => splitList(r.sp).map(describe).map(norm).some(t => spText.includes(t)));
    if (rows.length) return { rows: rows.slice(0, 3), by: 'SP (teks)' };
  }
  if (skCodes.length) {
    const rows = sameWeekFirst(bank.rows.filter(r => splitList(r.sk).some(x => skCodes.includes(code(x)))));
    if (rows.length) return { rows: rows.slice(0, 1), by: `SK ${skCodes.join(', ')}` };
  }
  if (plan.week != null) {
    const rows = bank.rows.filter(r => Number(r.week) === plan.week);
    if (rows.length) return { rows: rows.slice(0, 1), by: `Minggu ${plan.week}` };
  }
  return { rows: [], by: '' };
}

/** Nombor semula senarai bernombor: "1. ...\n2. ..." */
const renumber = (lines: string[]) => lines.map((l, i) => `${i + 1}. ${l.replace(/^\s*\d+[.)]\s*/, '').trim()}`).join('\n');
const linesOf = (s?: string) => String(s || '').split(/\n+/).map(x => x.trim()).filter(Boolean);

/** Gabung beberapa baris bank (bila RPH meliputi >1 SP). */
function mergeRows(rows: BankRphRow[]): Omit<DbContent, 'source' | 'matchedBy'> {
  if (rows.length === 1) {
    const r = rows[0];
    return { objective: r.objective || '', activities: r.activities || '', bbm: r.bbm || '', reflection: r.reflection || '' };
  }
  const objLines = uniq(rows.flatMap(r => linesOf(r.objective).map(l => l.replace(/^\s*\d+[.)]\s*/, ''))))
    .filter(l => !/^(di akhir|pada akhir|by the end)/i.test(l));
  const head = rows.map(r => linesOf(r.objective)[0] || '').find(l => /^(di akhir|pada akhir|by the end)/i.test(l));
  return {
    objective: (head ? head + '\n' : '') + renumber(objLines),
    activities: renumber(uniq(rows.flatMap(r => linesOf(r.activities)))),
    bbm: uniq(rows.flatMap(r => String(r.bbm || '').split(/\s*[,;]\s*/))).join(', '),
    reflection: rows.find(r => r.reflection)?.reflection || '',
  };
}

// ---------------- Templat ayat tetap (tiada padanan bank) ----------------
export function templateContent(p: DbPlanInput): Omit<DbContent, 'source' | 'matchedBy'> {
  const bi = p.language === 'BI';
  const sps = splitList(p.sp).map(describe).filter(Boolean);
  const topic = p.title || describe(splitList(p.sk)[0] || '') || p.subject;
  const n = p.enrolment && p.enrolment > 0 ? String(p.enrolment) : '___';

  if (p.isManagement) {
    return {
      objective: `Di akhir sesi, guru dapat:\n1. ${lowerFirst(sps[0] || 'melaksanakan tugasan pengurusan yang dirancang').replace(/\.$/, '')}.`,
      activities: renumber([
        'Guru menyemak agenda / senarai tugasan pengurusan.',
        `Guru melaksanakan ${lowerFirst(topic)}.`,
        'Guru merekod hasil dan tindakan susulan.',
      ]),
      bbm: 'Fail panitia, dokumen berkaitan',
      reflection: 'Sesi pengurusan dilaksanakan seperti yang dirancang.',
    };
  }

  if (bi) {
    return {
      objective: `By the end of the lesson, pupils will be able to:\n${renumber(sps.length ? sps.map(s => lowerFirst(s).replace(/\.$/, '') + '.') : [`understand ${topic}.`])}`,
      activities: renumber([
        `Pupils listen to the teacher's introduction on ${topic}.`,
        ...(sps.length ? sps.map(s => `Pupils carry out a guided task to ${lowerFirst(s).replace(/\.$/, '')}.`) : [`Pupils carry out a guided task on ${topic}.`]),
        'Pupils present their work in groups.',
        'Pupils summarise the lesson with the teacher.',
      ]),
      bbm: 'Textbook, slides, worksheet',
      reflection: `___/${n} pupils achieved the learning objectives.`,
    };
  }

  return {
    objective: `Di akhir PdPC, murid dapat:\n${renumber(sps.length ? sps.map(s => lowerFirst(s).replace(/\.$/, '') + '.') : [`memahami ${lowerFirst(topic)}.`])}`,
    activities: renumber([
      `Murid diperkenalkan dengan tajuk ${topic} melalui set induksi.`,
      ...(sps.length ? sps.map(s => `Murid dibimbing untuk ${lowerFirst(s).replace(/\.$/, '')}.`) : [`Murid dibimbing melaksanakan tugasan berkaitan ${lowerFirst(topic)}.`]),
      'Murid dibahagikan kepada kumpulan dan hasil kerja dibentangkan.',
      'Murid membuat rumusan pembelajaran bersama guru.',
    ]),
    bbm: 'Buku teks, slaid, lembaran kerja',
    reflection: `___/${n} orang murid dapat mencapai objektif pembelajaran.`,
  };
}

/** Isi bilangan murid ke dalam refleksi templat ("___/___" → "___/30"). */
const fillEnrolment = (text: string, enrolment?: number) =>
  enrolment && enrolment > 0 ? text.replace(/_{2,}\s*\/\s*_{2,}/, `___/${enrolment}`) : text;

/** Kandungan RPH dari Database SSEMJ (tanpa AI). Objektif RPT diutamakan. */
export function buildDbContent(bank: BankRphDocument | null, p: DbPlanInput): DbContent {
  const { rows, by } = p.isManagement ? { rows: [], by: '' } : matchBankRows(bank, p);
  const tpl = templateContent(p);
  const base = rows.length ? mergeRows(rows) : tpl;
  return {
    objective: String(p.objective || '').trim() || base.objective || tpl.objective,
    activities: base.activities || tpl.activities,
    bbm: base.bbm || tpl.bbm,
    reflection: fillEnrolment(base.reflection || tpl.reflection, p.enrolment),
    source: rows.length ? 'BANK' : 'TEMPLAT',
    matchedBy: by || undefined,
    kompetensi: rows[0]?.kompetensi, karakter: rows[0]?.karakter, strategi: rows[0]?.strategi,
  };
}

// ---------------- Import jadual (Excel / CSV / Google Sheet) ----------------
const ALIASES: Record<string, string[]> = {
  subject: ['SUBJEK', 'MATA PELAJARAN', 'MP', 'SUBJECT'],
  form: ['TINGKATAN', 'TING', 'KELAS', 'FORM', 'TAHUN'],
  week: ['MINGGU', 'WEEK', 'M'],
  title: ['TAJUK', 'UNIT', 'TEMA', 'TOPIK', 'TITLE'],
  field: ['BIDANG', 'KEMAHIRAN', 'MODUL', 'FIELD', 'SKILL'],
  sk: ['SK', 'STANDARD KANDUNGAN', 'CONTENT STANDARD'],
  sp: ['SP', 'STANDARD PEMBELAJARAN', 'LEARNING STANDARD'],
  objective: ['OBJEKTIF', 'OBJEKTIF PEMBELAJARAN', 'OBJECTIVE', 'OBJECTIVES'],
  activities: ['AKTIVITI', 'AKTIVITI PDP', 'AKTIVITI PDPC', 'ACTIVITIES', 'ACTIVITY'],
  bbm: ['BBM', 'BAHAN BANTU MENGAJAR', 'TEACHING AIDS', 'BBB'],
  reflection: ['REFLEKSI', 'REFLECTION', 'IMPAK'],
  kompetensi: ['KOMPETENSI'],
  karakter: ['PEMBENTUKAN KARAKTER', 'KARAKTER'],
  strategi: ['STRATEGI', 'STRATEGI PDP', 'STRATEGI PDPC'],
};
const pick = (row: Record<string, any>, key: string) => {
  for (const k of Object.keys(row)) if (ALIASES[key].includes(k.trim().toUpperCase())) return String(row[k] ?? '').replace(/\r/g, '').trim();
  return '';
};
const fixForm = (f: string) => { const x = f.trim(); return /^\d+$/.test(x) ? `Tingkatan ${x}` : x; };

export interface BankImport { subject: string; form: string; rows: BankRphRow[] }

/** Baris jadual → kumpulan Bank RPH ikut Subjek + Tingkatan. Lajur SUBJEK/TINGKATAN boleh kosong jika diberi `defaults`. */
export function parseBankTable(objects: Record<string, any>[], defaults: { subject?: string; form?: string } = {}): BankImport[] {
  const groups = new Map<string, BankImport>();
  for (const o of objects) {
    const subject = pick(o, 'subject') || defaults.subject || '';
    const form = fixForm(pick(o, 'form') || defaults.form || '');
    const sk = pick(o, 'sk'), sp = pick(o, 'sp');
    const activities = pick(o, 'activities'), objective = pick(o, 'objective');
    if (!subject || !form || (!sp && !sk) || (!activities && !objective)) continue;
    const wk = parseInt(pick(o, 'week'), 10);
    const row: BankRphRow = {
      ...(wk > 0 ? { week: wk } : {}),
      title: pick(o, 'title'), field: pick(o, 'field'), sk, sp, objective, activities,
      bbm: pick(o, 'bbm'), reflection: pick(o, 'reflection'),
      ...(pick(o, 'kompetensi') ? { kompetensi: pick(o, 'kompetensi') } : {}),
      ...(pick(o, 'karakter') ? { karakter: pick(o, 'karakter') } : {}),
      ...(pick(o, 'strategi') ? { strategi: pick(o, 'strategi') } : {}),
    };
    const key = `${norm(subject)}|${normForm(form)}`;
    if (!groups.has(key)) groups.set(key, { subject: subject.trim(), form, rows: [] });
    groups.get(key)!.rows.push(row);
  }
  return Array.from(groups.values());
}

/** Lajur templat Excel (Bank RPH & RPT). */
export const BANK_COLUMNS = ['SUBJEK', 'TINGKATAN', 'MINGGU', 'TAJUK', 'BIDANG', 'SK', 'SP', 'OBJEKTIF', 'AKTIVITI', 'BBM', 'REFLEKSI', 'KOMPETENSI', 'PEMBENTUKAN KARAKTER', 'STRATEGI'];
export const RPT_COLUMNS = ['SUBJEK', 'TINGKATAN', 'MINGGU', 'MINGGU AKHIR', 'TAJUK', 'BIDANG', 'SK', 'SP', 'OBJEKTIF', 'CATATAN'];


/**
 * Refleksi untuk RPH yang sudah disimpan tanpa refleksi (dari Database RPH2027).
 * Utamakan RPH harian (tarikh) → padanan SP dalam Bank RPH → ayat ringkas dari SP.
 */
export function reflectionFor(bank: BankRphDocument | null, e: { date?: string; week?: number; day?: string; sk?: string; sp?: string; language?: string }, enrolment?: number): string {
  const daily = findDailyRow(bank, e.date, Number(e.week) || null, e.day);
  const row = daily || matchBankRows(bank, { sk: e.sk || '', sp: e.sp || '', week: Number(e.week) || null }).rows[0];
  if (row?.reflection) return fillEnrolment(row.reflection, enrolment);
  const n = enrolment && enrolment > 0 ? String(enrolment) : '___';
  const sp = describe(splitList(e.sp)[0] || '').replace(/\.$/, '');
  if (!sp) return '';
  return e.language === 'BI' ? `___/${n} pupils were able to ${lowerFirst(sp)}.` : `___/${n} orang murid dapat ${lowerFirst(sp)}.`;
}
