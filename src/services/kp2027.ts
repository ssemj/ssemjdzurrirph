// ============================================================
// TEMPLAT RPH KP2027 (Kurikulum Persekolahan 2027) — TINGKATAN 1
//   A. Kandungan Kurikulum : Bidang, Subbidang, SK, SP
//   B. Kompetensi & Pembentukan Karakter
//   C. Pelaksanaan PdP     : Strategi, Objektif, Aktiviti, BBM, Refleksi
// Tingkatan 2–5 kekal templat KSSM (Tema/Bidang/Tajuk, SK, SP, Objektif, Aktiviti, BBM, Refleksi).
// Rujukan: Drive "RPH lengkap SSEMJ 2027 DZHENSEM".
// ============================================================
import { normForm } from './autoRphCore';

/** Tingkatan 1 guna templat KP2027. */
export const isKP2027 = (className?: string) => /^1\b/.test(normForm(className));

export const KOMPETENSI: { tag: string; desc: string }[] = [
  { tag: 'Kemahiran Berfikir', desc: 'Murid boleh menjana dan menzahirkan idea yang asli dan berkualiti.' },
  { tag: 'Komunikasi', desc: 'Murid boleh menyampaikan idea, maklumat dan perasaan dengan jelas dan berkesan.' },
  { tag: 'Literasi Pelbagai', desc: 'Murid boleh memilih dan menggunakan pelbagai mod dan media komunikasi secara berkesan.' },
  { tag: 'Fasih Digital', desc: 'Murid boleh menggunakan teknologi digital secara beretika, selamat dan produktif.' },
  { tag: 'Tanggungjawab', desc: 'Murid melaksanakan tugasan dengan amanah dan bertanggungjawab terhadap hasil kerja.' },
  { tag: 'Perkembangan Diri', desc: 'Murid mengenal potensi diri dan berusaha memperbaiki kemahiran secara berterusan.' },
  { tag: 'Pembelajaran Sepanjang Hayat', desc: 'Murid berinisiatif mencari dan meneroka ilmu baharu secara kendiri.' },
];

export const KARAKTER: { tag: string; desc: string }[] = [
  { tag: 'Berdaya Tahan', desc: 'Murid terus mencuba dan tidak mudah berputus asa apabila menghadapi cabaran.' },
  { tag: 'Penyayang', desc: 'Murid menghormati, membantu dan mengambil berat terhadap rakan.' },
  { tag: 'Berupaya Memimpin', desc: 'Murid mengurus tugasan kumpulan dan memastikan semua ahli menyumbang.' },
  { tag: 'Warganegara Aktif', desc: 'Murid menghargai warisan dan menyumbang secara positif kepada komuniti.' },
];

export const STRATEGI = [
  'Pembelajaran Inkuiri Penemuan', 'Pembelajaran Koperatif (Round Table)', 'Pembelajaran Koperatif (Jigsaw)',
  'Think-Pair-Share', 'Stesen Pembelajaran (Gallery Walk)', 'Demonstrasi dan Latih Tubi', 'Pembelajaran Berasaskan Projek',
  'Pembelajaran Berasaskan Masalah (PBL)', 'Pembelajaran Digital', 'Gamifikasi (Kuiz Digital)', 'Main Peranan',
  'Pembelajaran Luar Bilik Darjah', 'Pembelajaran Eksperimen', 'Sumbang Saran dan Peta Minda', 'Pembelajaran Berasaskan Video (Flipped Classroom)',
  'Pembelajaran Kendiri Berpandu', 'Pembentangan (Show and Tell)', 'Kritikan Rakan Sebaya (Two Stars and a Wish)',
];

/** "◆ Kemahiran Berfikir — Murid boleh ..." → { tag, desc } (boleh berbilang baris; ambil baris pertama). */
export function splitTagged(s?: string): { tag: string; desc: string } {
  const line = String(s || '').split('\n')[0].replace(/^[◆★•\s]+/, '').trim();
  const i = line.search(/\s+[—–-]\s+/);
  return i > 0 ? { tag: line.slice(0, i).trim(), desc: line.slice(i).replace(/^\s+[—–-]\s+/, '').trim() } : { tag: line, desc: '' };
}
export const joinTagged = (tag: string, desc: string, mark = '◆') => (tag ? `${mark} ${tag}${desc ? ` — ${desc}` : ''}` : desc);
/** Paparan bersih tanpa simbol. */
export const plainTagged = (s?: string) => String(s || '').split('\n').map(l => l.replace(/^[◆★•\s]+/, '').trim()).filter(Boolean).join('\n');

/** Cadangan lalai (berputar ikut minggu) bila RPH dijana tanpa Database harian. */
export function defaultKp(week = 1) {
  const k = KOMPETENSI[week % KOMPETENSI.length], c = KARAKTER[week % KARAKTER.length];
  return { kompetensi: joinTagged(k.tag, k.desc, '◆'), karakter: joinTagged(c.tag, c.desc, '★'), strategi: STRATEGI[week % STRATEGI.length] };
}
