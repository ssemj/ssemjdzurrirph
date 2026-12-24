// ============================================================
// IMPORT "RPH LENGKAP" (Word .docx) → Database RPH2027 (Bank RPH harian)
//   Format: satu RPH sehari (kepala "MINGGU n / HARI / tarikh"), jadual label → nilai:
//   BIDANG, SUBBIDANG, SK, SP, KOMPETENSI, PEMBENTUKAN KARAKTER, STRATEGI,
//   OBJEKTIF, AKTIVITI, BBM, REFLEKSI.  Contoh: "RPH Harian 2027 07 Seni Visual (SSeM) T1.docx"
// Penghurai tulen (regex atas HTML mammoth) — berfungsi di pelayar & Node.
// ============================================================
import type { BankRphRow } from '../types';

const MONTHS: Record<string, number> = {
  JAN: 1, FEB: 2, MAC: 3, MAR: 3, APR: 4, MEI: 5, MAY: 5, JUN: 6, JUL: 7, OGO: 8, OGOS: 8, AUG: 8,
  SEP: 9, OKT: 10, OCT: 10, NOV: 11, DIS: 12, DEC: 12,
};
const DAYS = ['ISNIN', 'SELASA', 'RABU', 'KHAMIS', 'JUMAAT', 'SABTU', 'AHAD'];
const DAY_LABEL: Record<string, string> = { ISNIN: 'Isnin', SELASA: 'Selasa', RABU: 'Rabu', KHAMIS: 'Khamis', JUMAAT: 'Jumaat', SABTU: 'Sabtu', AHAD: 'Ahad' };

const decode = (s: string) => s
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
/** Sel HTML → teks (setiap <p>/<li> satu baris). */
const cellText = (html: string) => decode(html
  .replace(/<img[^>]*>/gi, '')
  .replace(/<\/(p|li|h\d)>/gi, '\n').replace(/<br\s*\/?>/gi, '\n')
  .replace(/<[^>]+>/g, ''))
  .split('\n').map(l => l.replace(/[ \t]+/g, ' ').trim()).filter(Boolean).join('\n');

const rowsOf = (table: string) => (table.match(/<tr[\s\S]*?<\/tr>/gi) || [])
  .map(tr => (tr.match(/<t[dh][^>]*>[\s\S]*?<\/t[dh]>/gi) || []).map(td => cellText(td.replace(/^<t[dh][^>]*>|<\/t[dh]>$/gi, ''))));

/** "11 Jan 2027" → "2027-01-11" */
export function parseMalayDate(s: string): string {
  const m = String(s || '').match(/(\d{1,2})\s*([A-Za-z]{3,5})\w*\s*(\d{4})/);
  if (!m) return '';
  const mo = MONTHS[m[2].toUpperCase()] || MONTHS[m[2].toUpperCase().slice(0, 3)];
  if (!mo) return '';
  return `${m[3]}-${String(mo).padStart(2, '0')}-${String(Number(m[1])).padStart(2, '0')}`;
}

const LABELS: [keyof RphDocxEntry, RegExp][] = [
  ['field', /^BIDANG( PEMBELAJARAN)?$|^SKILLS?$/],
  ['subfield', /^SUB ?BIDANG( PEMBELAJARAN)?$|^TAJUK$|^UNIT$/],
  ['sk', /^STANDARD KANDUNGAN$|^SK$|^CONTENT STANDARDS?$/],
  ['sp', /^STANDARD PEMBELAJARAN$|^SP$|^LEARNING STANDARDS?$/],
  ['kompetensi', /^KOMPETENSI$|^COMPETENCES?$|^COMPETENCIES$/],
  ['karakter', /^PEMBENTUKAN KARAKTER$|^NILAI$|^CHARACTER BUILDING$/],
  ['strategi', /^STRATEGI( PDP| PDPC)?$/],
  ['objective', /^OBJEKTIF( PEMBELAJARAN)?$|^LEARNING OBJECTIVES?$/],
  ['activities', /^AKTIVITI( PDP| PDPC)?$|^ACTIVITIES$/],
  ['bbm', /^BAHAN BANTU MENGAJAR$|^BBM$/],
  ['reflection', /^REFLEKSI$/],
  ['subjectRaw', /^MATA PELAJARAN$/],
  ['classRaw', /^KELAS$/],
];

export interface RphDocxEntry {
  week?: number; day?: string; date?: string;
  field?: string; subfield?: string; sk?: string; sp?: string;
  kompetensi?: string; karakter?: string; strategi?: string;
  objective?: string; activities?: string; bbm?: string; reflection?: string;
  subjectRaw?: string; classRaw?: string;
}

export interface RphDocxImport {
  subject: string;    // dari kepala dokumen, cth "SENI VISUAL (SSEM)"
  form: string;       // cth "Tingkatan 1"
  rows: BankRphRow[];
}

/** Objektif: "Di akhir PdP, murid dapat:\n1. ...\n2. ..." (kekalkan baris). Aktiviti: senarai bernombor. */
const tidyList = (s?: string) => String(s || '').replace(/\\\./g, '.').trim();

/** HTML mammoth dokumen "RPH lengkap" → baris Bank RPH harian. */
export function parseRphDocxHtml(html: string, fileName = ''): RphDocxImport {
  const tables = html.match(/<table[\s\S]*?<\/table>/gi) || [];
  const entries: RphDocxEntry[] = [];
  let cur: RphDocxEntry | null = null;
  let formHint = '';
  for (const t of tables) {
    const rows = rowsOf(t);
    const flat = rows.flat().join('\n');
    // Kepala RPH: "RANCANGAN PENGAJARAN HARIAN" + "MINGGU n"
    if (/RANCANGAN PENGAJARAN HARIAN/i.test(flat) && /MINGGU\s*\d+/i.test(flat)) {
      cur = {};
      entries.push(cur);
      const wk = flat.match(/MINGGU\s*(\d+)/i);
      if (wk) cur.week = Number(wk[1]);
      const d = DAYS.find(x => new RegExp(`(^|\\n)${x}(\\n|$)`, 'i').test(flat));
      if (d) cur.day = DAY_LABEL[d];
      cur.date = parseMalayDate(flat.split(/MINGGU\s*\d+/i)[1] || flat);
      const f = flat.match(/Tingkatan\s*(\d)/i);
      if (f) formHint = `Tingkatan ${f[1]}`;
      continue;
    }
    if (!cur) continue;
    for (const r of rows) {
      for (let i = 0; i + 1 < r.length; i += 2) {
        const key = r[i].replace(/\n/g, ' ').trim().toUpperCase();
        const hit = LABELS.find(([, re]) => re.test(key));
        if (hit && r[i + 1] && !(cur as any)[hit[0]]) (cur as any)[hit[0]] = r[i + 1];
      }
      // "TARIKH / HARI | Isnin, 11 Jan 2027"
      if (!cur.date) { const j = r.findIndex(c => /^TARIKH/i.test(c)); if (j >= 0 && r[j + 1]) cur.date = parseMalayDate(r[j + 1]); }
    }
  }
  const valid = entries.filter(e => (e.sp || e.sk) && (e.activities || e.objective));
  const subjFromDoc = valid.find(e => e.subjectRaw)?.subjectRaw || '';
  const subjFromName = fileName.replace(/\.docx$/i, '').replace(/^RPH\s*(Harian)?\s*\d{4}\s*/i, '').replace(/^\d+\s+/, '').replace(/\s+T\d\s*$/i, '').trim();
  const formFromName = fileName.match(/\bT(\d)\b/i)?.[1];
  const form = formHint || (formFromName ? `Tingkatan ${formFromName}` : '') || (valid.find(e => e.classRaw)?.classRaw.match(/Tingkatan\s*\d/i)?.[0] || '');
  const rows: BankRphRow[] = valid.map(e => ({
    ...(e.week ? { week: e.week } : {}),
    ...(e.date ? { date: e.date } : {}),
    ...(e.day ? { day: e.day } : {}),
    title: e.subfield || '', field: String(e.field || '').split('\n').join(', '),
    sk: String(e.sk || '').split('\n').join('; '), sp: String(e.sp || '').split('\n').join('; '),
    objective: tidyList(e.objective), activities: tidyList(e.activities),
    bbm: e.bbm || '', reflection: e.reflection || '',
    ...(e.kompetensi ? { kompetensi: e.kompetensi } : {}),
    ...(e.karakter ? { karakter: e.karakter } : {}),
    ...(e.strategi ? { strategi: e.strategi } : {}),
  }));
  return { subject: subjFromDoc || subjFromName, form, rows };
}

/** Fail .docx (pelayar) → baris Bank RPH harian. Gambar diabaikan supaya pantas. */
export async function importRphDocx(file: File): Promise<RphDocxImport> {
  const mammoth: any = await import('mammoth');
  const m = mammoth.default || mammoth;
  const { value: html } = await m.convertToHtml(
    { arrayBuffer: await file.arrayBuffer() },
    { convertImage: m.images.imgElement(() => Promise.resolve({ src: '' })) },
  );
  const out = parseRphDocxHtml(html, file.name);
  if (!out.rows.length) throw new Error(`Tiada RPH dikenali dalam ${file.name}. Format perlu sama seperti "RPH lengkap SSEMJ 2027" (kepala MINGGU / HARI / tarikh, jadual SK, SP, OBJEKTIF, AKTIVITI...).`);
  return out;
}
