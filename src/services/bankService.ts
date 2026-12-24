// ============================================================
// DATABASE SSEMJ (Firebase) — Bank RPH + Pautan Dokumen (Google Drive)
//   rph_bank/{TAHUN__SUBJEK__TINGKATAN}  : baris SK/SP → Objektif, Aktiviti, BBM, Refleksi
//   ssemj_docs/{id}                      : pautan Drive RPH / DSKP / DK / RPT / Buku Teks
// Sumber: Excel/CSV dimuat naik, ATAU Google Sheet (pautan) diimport terus.
// ============================================================
import { collection, deleteDoc, doc, getDocs, setDoc } from 'firebase/firestore';
import { cachedCollection, bumpVersion } from './fsCache';
import { db } from '../firebaseConfig';
import type { BankRphDocument, BankRphRow, SsemjDocLink } from '../types';
import { docKey } from './autoRphCore';
import { BANK_COLUMNS, BankImport, RPT_COLUMNS, parseBankTable } from './dbEngine';
import { getActiveYear, yearDocId } from './yearService';
import { parseRptTable } from './rptService';
import type { RptRow } from '../types';

const BANK = 'rph_bank';
const LINKS = 'ssemj_docs';
const withTimeout = <T,>(p: Promise<T>, ms = 20000): Promise<T> =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('Firestore tidak memberi respons (semak internet / Firestore Rules: benarkan koleksi rph_bank & ssemj_docs)')), ms))]);

// ---------------- Bank RPH ----------------
const cleanRows = (rows: BankRphRow[]): BankRphRow[] => {
  const t = (v: any) => String(v ?? '').replace(/[ \t]+/g, ' ').replace(/\r/g, '').trim();
  const seen = new Set<string>();
  return rows.map(r => ({
    ...(Number(r.week) > 0 ? { week: Number(r.week) } : {}),
    ...(r.date ? { date: t(r.date) } : {}), ...(r.day ? { day: t(r.day) } : {}),
    title: t(r.title), field: t(r.field), sk: t(r.sk), sp: t(r.sp),
    objective: t(r.objective), activities: t(r.activities), bbm: t(r.bbm), reflection: t(r.reflection),
    ...(r.kompetensi ? { kompetensi: t(r.kompetensi) } : {}), ...(r.karakter ? { karakter: t(r.karakter) } : {}), ...(r.strategi ? { strategi: t(r.strategi) } : {}),
  })).filter(r => (r.sk || r.sp) && (r.activities || r.objective)).filter(r => {
    const k = `${r.date || ''}|${r.week || ''}|${r.sp}|${r.sk}|${r.activities.slice(0, 40)}`;
    if (seen.has(k)) return false; seen.add(k); return true;
  });
};

export async function loadAllBank(): Promise<BankRphDocument[]> {
  const snap = { docs: await withTimeout(cachedCollection(BANK)) };
  return snap.docs.map(d => {
    const x = d.data() as any;
    return { id: d.id, subject: x.subject, form: x.form, year: x.year || '', rows: Array.isArray(x.rows) ? x.rows : [], sourceFile: x.sourceFile, updatedAt: x.updatedAt, updatedBy: x.updatedBy };
  });
}

export async function saveBank(input: { subject: string; form: string; rows: BankRphRow[]; sourceFile?: string; updatedBy?: string; year?: string }): Promise<BankRphDocument> {
  const year = input.year || getActiveYear();
  const id = yearDocId(docKey(input.subject, input.form), year);
  const payload = {
    subject: input.subject.trim(), form: input.form.trim(), year,
    rows: cleanRows(input.rows), rowCount: 0, sourceFile: input.sourceFile || '', updatedBy: input.updatedBy || '',
    updatedAt: new Date().toISOString(),
  };
  payload.rowCount = payload.rows.length;
  await withTimeout(setDoc(doc(db, BANK, id), payload));
  await bumpVersion(BANK);
  return { id, ...payload };
}

export const deleteBank = (id: string) => withTimeout(deleteDoc(doc(db, BANK, id))).then(() => bumpVersion(BANK));

/**
 * Simpan RPH lengkap harian (import .docx) ke Database RPH2027.
 * Baris SP sedia ada (tanpa tarikh) dikekalkan; baris harian untuk tarikh yang sama diganti.
 */
export async function saveDailyBank(input: { subject: string; form: string; rows: BankRphRow[]; sourceFile?: string; updatedBy?: string; year?: string }, existing?: BankRphDocument | null): Promise<BankRphDocument> {
  const dates = new Set(input.rows.map(r => r.date).filter(Boolean));
  const keep = (existing?.rows || []).filter(r => !r.date || !dates.has(r.date));
  const rows = [...input.rows, ...keep].sort((a, b) => String(a.date || '9').localeCompare(String(b.date || '9')) || (Number(a.week) || 99) - (Number(b.week) || 99));
  const srcs = Array.from(new Set([existing?.sourceFile, input.sourceFile].filter(Boolean) as string[])).join(' + ');
  return saveBank({ ...input, rows, sourceFile: srcs || input.sourceFile, year: input.year || existing?.year });
}

// ---------------- Pautan dokumen (Google Drive) ----------------
export async function loadDocLinks(): Promise<SsemjDocLink[]> {
  const snap = { docs: await withTimeout(cachedCollection(LINKS)) };
  return snap.docs.map(d => ({ id: d.id, ...(d.data() as any) } as SsemjDocLink))
    .sort((a, b) => a.subject.localeCompare(b.subject) || String(a.form || '').localeCompare(String(b.form || '')) || a.type.localeCompare(b.type));
}
export async function saveDocLink(link: Omit<SsemjDocLink, 'id'> & { id?: string }): Promise<SsemjDocLink> {
  const id = link.id || 'doc_' + Math.random().toString(36).slice(2, 11);
  const payload = { ...link, id, year: link.year || getActiveYear(), addedAt: link.addedAt || new Date().toISOString() };
  await withTimeout(setDoc(doc(db, LINKS, id), payload));
  await bumpVersion(LINKS);
  return payload as SsemjDocLink;
}
export const deleteDocLink = (id: string) => withTimeout(deleteDoc(doc(db, LINKS, id))).then(() => bumpVersion(LINKS));

// ---------------- Import ----------------
export interface WorkbookImport { bank: BankImport[]; rpt: { subject: string; form: string; rows: RptRow[] }[] }

/** Kenal pasti helaian: ada lajur AKTIVITI → Bank RPH; ada MINGGU + SK/SP tanpa AKTIVITI → RPT. */
function classifySheets(sheets: { name: string; objects: Record<string, any>[] }[], defaults: { subject?: string; form?: string }): WorkbookImport {
  const out: WorkbookImport = { bank: [], rpt: [] };
  const has = (o: Record<string, any>, names: string[]) => Object.keys(o).some(k => names.includes(k.trim().toUpperCase()));
  for (const sh of sheets) {
    if (!sh.objects.length) continue;
    const first = sh.objects[0];
    const isBank = /BANK|RPH/i.test(sh.name) || has(first, ['AKTIVITI', 'ACTIVITIES', 'AKTIVITI PDP', 'AKTIVITI PDPC']) && !/RPT/i.test(sh.name);
    if (isBank) { out.bank.push(...parseBankTable(sh.objects, defaults)); continue; }
    // RPT: kumpul ikut subjek + tingkatan
    const groups = new Map<string, Record<string, any>[]>();
    for (const o of sh.objects) {
      const subj = String(o['SUBJEK'] ?? o['Subjek'] ?? o['MATA PELAJARAN'] ?? defaults.subject ?? '').trim();
      let form = String(o['TINGKATAN'] ?? o['Tingkatan'] ?? defaults.form ?? '').trim();
      if (/^\d+$/.test(form)) form = `Tingkatan ${form}`;
      if (!subj || !form) continue;
      const k = `${subj}|${form}`;
      groups.set(k, [...(groups.get(k) || []), o]);
    }
    groups.forEach((objs, k) => {
      const [subject, form] = k.split('|');
      const rows = parseRptTable(objs);
      if (rows.length) out.rpt.push({ subject, form, rows });
    });
  }
  // Gabung kumpulan Bank berganda (subjek+tingkatan sama dari beberapa helaian)
  const merged = new Map<string, BankImport>();
  out.bank.forEach(b => {
    const k = `${b.subject.toUpperCase()}|${b.form.toUpperCase()}`;
    merged.set(k, merged.has(k) ? { ...b, rows: [...merged.get(k)!.rows, ...b.rows] } : b);
  });
  out.bank = Array.from(merged.values());
  return out;
}

/** Excel / CSV → Bank RPH + RPT (boleh banyak subjek dalam satu fail). */
export async function importWorkbookFile(file: File, defaults: { subject?: string; form?: string } = {}): Promise<WorkbookImport> {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const sheets = wb.SheetNames.filter(n => !/PANDUAN|ARAHAN|README/i.test(n))
    .map(name => ({ name, objects: XLSX.utils.sheet_to_json<Record<string, any>>(wb.Sheets[name], { defval: '' }) }));
  return classifySheets(sheets, defaults);
}

/** ID Google Sheet daripada pautan. */
export const sheetIdFromUrl = (url: string) => url.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/)?.[1] || (/^[a-zA-Z0-9_-]{30,}$/.test(url.trim()) ? url.trim() : '');

/**
 * Import terus dari Google Sheet (folder Database SSEMJ di Drive).
 * Sheet perlu dikongsi "Sesiapa yang mempunyai pautan boleh melihat".
 * Helaian dibaca: BANK_RPH dan RPT (atau semua nama yang diberi).
 */
export async function importGoogleSheet(url: string, defaults: { subject?: string; form?: string } = {}, sheetNames = ['BANK_RPH', 'RPT']): Promise<WorkbookImport> {
  const id = sheetIdFromUrl(url);
  if (/drive\.google\.com\/(drive\/)?(u\/\d+\/)?folders\//.test(url) || /drive\.google\.com\/file\//.test(url))
    throw new Error('Ini pautan folder/fail Google Drive, bukan Google Sheet. Untuk RPH lengkap (.docx): buka folder Drive → muat turun fail .docx → tekan butang hijau "Muat naik RPH Lengkap (.docx)" di atas.');
  if (!id) throw new Error('Pautan Google Sheet tidak sah. Salin pautan penuh dari bar alamat (…/spreadsheets/d/…).');
  const XLSX = await import('xlsx');
  const sheets: { name: string; objects: Record<string, any>[] }[] = [];
  let lastErr = '';
  for (const name of sheetNames) {
    try {
      const res = await fetch(`https://docs.google.com/spreadsheets/d/${id}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(name)}`);
      if (!res.ok) { lastErr = `HTTP ${res.status}`; continue; }
      const csv = await res.text();
      if (/<html/i.test(csv.slice(0, 200))) { lastErr = 'Sheet tidak dikongsi secara umum'; continue; }
      const wb = XLSX.read(csv, { type: 'string' });
      const objects = XLSX.utils.sheet_to_json<Record<string, any>>(wb.Sheets[wb.SheetNames[0]], { defval: '' });
      // gviz memulangkan helaian pertama jika nama tidak wujud → semak pengepala sepadan
      if (objects.length) sheets.push({ name, objects });
    } catch (e: any) { lastErr = e?.message || String(e); }
  }
  if (!sheets.length) throw new Error(`Gagal membaca Google Sheet (${lastErr || 'tiada data'}). Pastikan Sheet dikongsi "Sesiapa yang mempunyai pautan – Pemapar" dan ada helaian bernama BANK_RPH / RPT. Jika domain sekolah tidak membenarkan, muat turun sebagai Excel (.xlsx) dan muat naik di sini.`);
  // Elak import berganda bila gviz memulangkan helaian sama untuk nama berbeza
  const seen = new Set<string>();
  const unique = sheets.filter(s => { const k = JSON.stringify(s.objects.slice(0, 2)); if (seen.has(k)) return false; seen.add(k); return true; });
  return classifySheets(unique, defaults);
}

// ---------------- Templat Excel ----------------
export async function downloadTemplate(prefill?: { subject?: string; form?: string }) {
  const XLSX = await import('xlsx');
  const s = prefill?.subject || 'Pendidikan Seni Visual', f = prefill?.form || 'Tingkatan 1';
  const bank = [
    BANK_COLUMNS,
    [s, f, 1, 'Bahasa Seni Visual', 'Persepsi Estetik', '1.1 Bahasa Seni Visual', '1.1.1 Mengenal pasti unsur seni dalam karya',
      'Di akhir PdPC, murid dapat:\n1. Mengenal pasti sekurang-kurangnya tiga unsur seni dalam karya yang ditunjukkan.',
      '1. Murid dipertontonkan beberapa contoh karya seni.\n2. Murid dibimbing untuk mengenal pasti unsur seni dalam karya.\n3. Murid berbincang dalam kumpulan dan membentangkan dapatan.\n4. Murid membuat rumusan bersama guru.',
      'Buku teks, slaid, contoh karya', '___/___ orang murid dapat mengenal pasti unsur seni dengan betul.'],
  ];
  const rpt = [
    RPT_COLUMNS,
    [s, f, 1, 1, 'Bahasa Seni Visual', 'Persepsi Estetik', '1.1 Bahasa Seni Visual', '1.1.1 Mengenal pasti unsur seni dalam karya; 1.1.2 Menerangkan prinsip rekaan', 'Murid dapat mengenal pasti unsur seni dan menerangkan prinsip rekaan.', 'PBD: TP1–TP2'],
    [s, f, 2, 3, 'Bahasa Seni Visual', 'Persepsi Estetik', '1.1 Bahasa Seni Visual', '1.1.3 Menghasilkan karya berdasarkan unsur seni', '', ''],
  ];
  const guide = [
    ['PANDUAN DATABASE SSEMJ'],
    ['1. Helaian BANK_RPH: satu baris = satu SP. Lajur AKTIVITI wajib (bernombor 1. 2. 3., mulakan dengan "Murid ...").'],
    ['2. Helaian RPT: satu baris = satu minggu (atau julat MINGGU → MINGGU AKHIR). SK/SP berbilang dipisah dengan ";".'],
    ['3. Lajur SUBJEK & TINGKATAN mesti sama dengan nama dalam Jadual Waktu (cth "Pendidikan Seni Visual", "Tingkatan 1"). Satu fail boleh mengandungi banyak subjek.'],
    ['4. OBJEKTIF dalam RPT diutamakan. Jika kosong, objektif diambil dari BANK_RPH, kemudian templat.'],
    ['5. Gunakan "___/___" dalam REFLEKSI — sistem isi bilangan murid secara automatik.'],
    ['6. Muat naik fail ini di SMART RPH → Pusat RPH Automatik → Database SSEMJ, atau simpan sebagai Google Sheet dan tampal pautannya.'],
  ];
  const wb = XLSX.utils.book_new();
  const ws1 = XLSX.utils.aoa_to_sheet(bank); ws1['!cols'] = [18, 14, 8, 22, 18, 26, 34, 40, 60, 22, 36].map(w => ({ wch: w }));
  const ws2 = XLSX.utils.aoa_to_sheet(rpt); ws2['!cols'] = [18, 14, 8, 12, 22, 18, 26, 40, 36, 20].map(w => ({ wch: w }));
  const ws3 = XLSX.utils.aoa_to_sheet(guide); ws3['!cols'] = [{ wch: 120 }];
  XLSX.utils.book_append_sheet(wb, ws1, 'BANK_RPH');
  XLSX.utils.book_append_sheet(wb, ws2, 'RPT');
  XLSX.utils.book_append_sheet(wb, ws3, 'PANDUAN');
  XLSX.writeFile(wb, `Templat_Database_SSEMJ_${getActiveYear() || new Date().getFullYear()}.xlsx`);
}
