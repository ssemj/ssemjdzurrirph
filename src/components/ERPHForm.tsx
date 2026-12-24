
import SearchSelect from './SearchSelect';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { UserProfile, ERPHData, ERPHStatus, MasterData, ScheduleSlot, DskpDocument, RptDocument, BankRphDocument, PdpcException } from '../types';
import { isKP2027, kpLists, STRATEGI, splitTagged, joinTagged, defaultKp } from '../services/kp2027';
import { buildDbContent, dailyCore, dailyContent, findBankDoc, findDailyRow } from '../services/dbEngine';
import { planLesson, lessonPosition, findRptDoc, findDskpDoc, lastSpFor, normDay, isBundledNextMonday, exceptionFor, enrolmentFor } from '../services/autoRphCore';
import { applyAttendance, attendanceLabel } from '../services/geminiService';
import { reasonLabel } from '../services/pdpcService';
import { generateErphContent, getGeminiKey, convertToJawi, subjectLanguage, effectiveLanguage, isManagementSubject, MGMT_SK, MGMT_TAJUK, MGMT_SP_FALLBACK, describeManagementSk } from '../services/geminiService';
import { findDskpRows, getFormOptions, splitField, joinField } from '../services/dskpService';
import { WEEKS, LANGUAGES } from '../constants';
import { 
  Sparkles, X, Loader2, Database, Clock, Calendar, 
  Book, Send, ChevronRight, Languages, Edit3, 
  Layers, Target, Activity, PenTool, MessageSquare, Info, RefreshCw, CheckCircle, Eye, LayoutGrid
} from 'lucide-react';
import ERPHPreview from './ERPHPreview';

interface ERPHFormProps {
  user: UserProfile;
  onSave: (data: ERPHData) => void;
  onCancel: () => void;
  masterData: MasterData;
  erphs?: ERPHData[];
  masterSchedule?: ScheduleSlot[];
  initialData?: ERPHData;
  /** @deprecated Groq telah dibuang — diabaikan */
  groqApiKey?: string | null;
  dskpDocs?: DskpDocument[];
  /** Mod editor mingguan: tiada tajuk/butang tutup, dan borang tidak ditutup selepas simpan. */
  embedded?: boolean;
  /** 'close' = kembali ke senarai RPH; 'next' = kekal & pergi ke slot seterusnya */
  onSaved?: (data: ERPHData, mode: 'close' | 'next') => void;
  /** RPT (Firestore) — untuk isi automatik Tajuk/Bidang/SK/SP */
  rptDocs?: RptDocument[];
  /** Database SSEMJ: Bank RPH + enjin (DATABASE = tanpa AI) */
  bankDocs?: BankRphDocument[];
  engine?: 'DATABASE' | 'GEMINI';
  /** Guru tukar Option A (Jana AI) / Option B (Database RPH2027) — disimpan dalam tetapan auto-jana */
  onEngineChange?: (engine: 'DATABASE' | 'GEMINI') => void;
  /** true = slot kosong diisi automatik (RPT/DSKP + Gemini) sebaik dibuka */
  autoFill?: boolean;
  /** PdPC tidak dapat dijalankan (kursus, MC ...) — refleksi automatik */
  pdpcExceptions?: PdpcException[];
  /** Bilangan murid kelas dikongsi semua guru */
  classSizes?: Record<string, { count: number }>;
}

const ERPHForm: React.FC<ERPHFormProps> = ({ user, onSave, onCancel, masterData, erphs = [], masterSchedule = [], initialData, dskpDocs = [], embedded = false, onSaved, rptDocs = [], bankDocs = [], engine: engineProp = 'DATABASE', onEngineChange, autoFill = true, pdpcExceptions = [], classSizes = {} }) => {
  const bbmOptions = masterData.bbmOptions || [
    'Buku Teks',
    'Nota',
    'Latihan',
    'Slide',
    'Komputer',
    'Lain-lain (nyatakan)'
  ];
  
  const [loading, setLoading] = useState(false);
  // Option A: Jana AI (GEMINI) | Option B: Database RPH2027 (DATABASE)
  const [engine, setEngine] = useState<'DATABASE' | 'GEMINI'>(engineProp);
  useEffect(() => { setEngine(engineProp); }, [engineProp]);
  const [draftSaved, setDraftSaved] = useState(false);
    const isCustomBbm = initialData?.bbm && !bbmOptions.includes(initialData.bbm);
  const [customBbm, setCustomBbm] = useState(isCustomBbm ? initialData.bbm : '');
  const [showPreview, setShowPreview] = useState(false);
  
  const filledWeeks = useMemo(() => {
    const weeks = new Set<number>();
    erphs.forEach(e => {
      if (e.teacherId === user.id) {
        weeks.add(Number(e.week));
      }
    });
    return weeks;
  }, [erphs, user.id]);

  const latestWeek = useMemo(() => {
    if (filledWeeks.size === 0) return 1;
    return Math.max(...Array.from(filledWeeks));
  }, [filledWeeks]);

  const [formData, setFormData] = useState<Partial<ERPHData>>(() => {
    const today = new Date();
    const days = ['Ahad', 'Isnin', 'Selasa', 'Rabu', 'Khamis', 'Jumaat', 'Sabtu'];
    const defaults = {
      id: Math.random().toString(36).substr(2, 9),
      teacherId: user.id,
      teacherName: user.name,
      week: 1, // Will be updated by useEffect if not initialData
      date: today.toISOString().split('T')[0],
      day: days[today.getDay()],
      startTime: '08:00',
      endTime: '09:00',
      className: '',
      classTitle: '',
      subject: '',
      title: '',
      field: '',
      sk: '',
      sp: '',
      core: '',
      language: 'BM' as 'BM' | 'BI',
      status: ERPHStatus.DRAFT,
      bbm: 'Buku Teks',
      objective: '',
      activities: '',
      reflection: ''
    };

    const cleanInitialData: Partial<ERPHData> = {};
    if (initialData && typeof initialData === 'object') {
      for (const key in initialData) {
        const k = key as keyof ERPHData;
        const value = initialData[k];
        if (typeof value === 'string' || typeof value === 'number') {
          (cleanInitialData as any)[k] = value;
        }
      }
    }

    const combinedData = { ...defaults, ...cleanInitialData };

    if (combinedData.date) {
      const dateObj = new Date(combinedData.date + 'T12:00:00');
      const days = ['Ahad', 'Isnin', 'Selasa', 'Rabu', 'Khamis', 'Jumaat', 'Sabtu'];
      combinedData.day = days[dateObj.getDay()];
    }

    if (combinedData.bbm && !bbmOptions.includes(combinedData.bbm)) {
      combinedData.bbm = 'Lain-lain (nyatakan)';
    }

    return combinedData;
  });

  const [availableForms, setAvailableForms] = useState<string[]>([]);
  const [availableClassTitles, setAvailableClassTitles] = useState<string[]>([]);
  const [availableTitles, setAvailableTitles] = useState<string[]>([]);
  const [availableFields, setAvailableFields] = useState<string[]>([]);
  const [availableSKs, setAvailableSKs] = useState<string[]>([]);
  const [availableSPs, setAvailableSPs] = useState<string[]>([]);
  const [selectedSKs, setSelectedSKs] = useState<string[]>([]);
  const [selectedSPs, setSelectedSPs] = useState<string[]>([]);
  const [selectedCores, setSelectedCores] = useState<string[]>([]);

  const hierarchy = useMemo(() => masterData.hierarchy || {}, [masterData.hierarchy]);
  const normalize = (str: string) => str.toLowerCase().replace(/\s+/g, '').replace(/tingkatan/g, 't').trim();

  

  useEffect(() => {
    if (formData.subject) {
      if (hierarchy[formData.subject] && Object.keys(hierarchy[formData.subject]).length > 0) {
        setAvailableForms(Object.keys(hierarchy[formData.subject]).sort());
      } else if (masterData.classes && Object.keys(masterData.classes).length > 0) {
        setAvailableForms(Object.keys(masterData.classes).sort());
      } else {
        setAvailableForms([]);
      }
    } else {
      setAvailableForms([]);
    }
  }, [formData.subject, hierarchy, masterData.classes]);

  useEffect(() => {
    if (formData.className && masterData.classes) {
      const normalizedSelectedForm = normalize(formData.className);
      const levelKey = Object.keys(masterData.classes).find(k => {
        const normalizedKey = normalize(k);
        if (normalizedKey === normalizedSelectedForm) return true;
        const num1 = k.match(/\d+/);
        const num2 = formData.className?.match(/\d+/);
        return num1 && num2 && num1[0] === num2[0];
      });

      if (levelKey && masterData.classes[levelKey]) {
        setAvailableClassTitles(masterData.classes[levelKey]);
      } else {
        setAvailableClassTitles([]);
      }
    } else {
      setAvailableClassTitles([]);
    }
  }, [formData.className, masterData.classes]);

  // ---- Pilihan bebas: Tema, Bidang/Skill & Tajuk tidak bergantung antara satu sama lain.
  //      Hanya SK → SP yang berkait (mengikut DSKP).
  const formOpts = useMemo(
    () => getFormOptions(masterData, dskpDocs, formData.subject, formData.className),
    [masterData, dskpDocs, formData.subject, formData.className]
  );
  const { tema: curTema, bidang: curBidang } = splitField(formData.field);
  const withCurrent = (list: string[], cur?: string) => (cur && !list.includes(cur) ? [cur, ...list] : list);
  const availableThemes = withCurrent(formOpts.tema, curTema);

  // ---- AUTO: Tema / Bidang-Skill / Tajuk diisi sendiri dari SK pertama yang dipilih (hanya jika masih kosong) ----
  useEffect(() => {
    const sk = selectedSKs.find(k => formOpts.skIndex[k]);
    if (!sk) return;
    const bidang = formOpts.skField?.[sk] || '';
    const tajuk = formOpts.skTitle?.[sk] || '';
    const temaList = formOpts.tema || [];
    const norm = (x: string) => x.toLowerCase().replace(/^\d+[.)]?\s*/, '').trim();
    const tema = temaList.find(t => norm(t) === norm(tajuk)) || temaList.find(t => tajuk && (norm(tajuk).includes(norm(t)) || norm(t).includes(norm(tajuk)))) || '';
    setFormData(prev => {
      const cur = splitField(prev.field);
      const nextTema = cur.tema || tema;
      const nextBidang = cur.bidang || bidang;
      const field = joinField(nextTema, nextBidang);
      const title = prev.title || tajuk;
      return field === (prev.field || '') && title === (prev.title || '') ? prev : { ...prev, field, title };
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSKs, formOpts]);

  // ---- PENGURUSAN: SK = senarai aktiviti tetap, SP = huraian dijana AI ----
  const isPengurusan = isManagementSubject(formData.subject);
  const teacherSubjects = useMemo(() => {
    const skip = /pengurusan|cuti|peperiksaan|program|serlahan|ujian/i;
    const set = new Set<string>();
    masterSchedule.filter(sl => sl.teacherId === user.id).forEach(sl => sl.subject && set.add(sl.subject));
    erphs.filter(e => e.teacherId === user.id).forEach(e => e.subject && set.add(e.subject));
    return Array.from(set).filter(x => !skip.test(x));
  }, [masterSchedule, erphs, user.id]);
  // Bidang untuk PENGURUSAN = senarai subjek berdaftar (tanpa slot bukan subjek)
  const registeredSubjects = useMemo(() => {
    const skip = /^(pengurusan|cuti|cuti umum|cuti tambahan|program sekolah|ses[iİ] serlahan seni)$|peperiksaan|ujian/i;
    const seen = new Set<string>();
    return (masterData.subjects || []).filter(sub => {
      const k = sub.trim().toUpperCase();
      if (!sub.trim() || skip.test(sub.trim()) || seen.has(k)) return false;
      seen.add(k); return true;
    });
  }, [masterData.subjects]);
  // Subjek rujukan AI: Bidang yang dipilih, jika tiada guna subjek yang diajar guru
  const mgmtSubjects = () => (isPengurusan && splitField(formData.field).bidang ? [splitField(formData.field).bidang] : teacherSubjects);
  const [mgmtSp, setMgmtSp] = useState<Record<string, string>>({});
  const [mgmtLoading, setMgmtLoading] = useState(false);
  const addMgmtSk = async (sk: string) => {
    handleAddSK(sk);
    if (!MGMT_SK.includes(sk)) return;          // ditaip sendiri → tiada huraian automatik
    setMgmtLoading(true);
    try {
      const desc = (await describeManagementSk([sk], mgmtSubjects()))[sk] || MGMT_SP_FALLBACK[sk];
      if (desc) {
        setMgmtSp(prev => ({ ...prev, [sk]: desc }));
        handleAddSP(desc);                       // terus masukkan huraian sebagai SP
      }
    } finally { setMgmtLoading(false); }
  };

  // ---- Kumpulan SK ikut nombor utama: 1.0, 2.0, 3.0 ... ----
  const skGroupKey = (sk: string) => sk.match(/^\s*(\d+)\s*[.)]/)?.[1] || 'Lain';
  const [skGroup, setSkGroup] = useState('');
  const skGroups = useMemo(() => {
    const map = new Map<string, string>();
    formOpts.sks.forEach(sk => {
      const k = skGroupKey(sk);
      if (!map.has(k)) map.set(k, formOpts.skTitle?.[sk] || '');
    });
    return Array.from(map.entries())
      .sort((a, b) => (a[0] === 'Lain' ? 1 : b[0] === 'Lain' ? -1 : Number(a[0]) - Number(b[0])))
      .map(([key, title]) => ({ key, label: key === 'Lain' ? 'Lain-lain' : `${key}.0${title ? ` — ${title}` : ''}` }));
  }, [formOpts]);
  useEffect(() => { setSkGroup(''); }, [formData.subject, formData.className]);

  useEffect(() => {
    setAvailableTitles(withCurrent(formOpts.tajuk, formData.title));
    setAvailableFields(withCurrent(isPengurusan ? registeredSubjects : formOpts.bidang, curBidang));
    setAvailableSKs(formOpts.sks);
  }, [formOpts, formData.title, curBidang, isPengurusan, registeredSubjects]);

  useEffect(() => {
    const allSPs = new Set<string>();
    selectedSKs.forEach(sk => Object.keys(formOpts.skIndex[sk] || {}).forEach(sp => allSPs.add(sp)));
    setAvailableSPs(Array.from(allSPs).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })));
  }, [formOpts, selectedSKs]);

  useEffect(() => {
    if (initialData?.sk) {
      const sks = initialData.sk.split('; ').filter(s => s.trim() !== '');
      setSelectedSKs(sks);
    }
    if (initialData?.sp) {
      const sps = initialData.sp.split('; ').filter(s => s.trim() !== '');
      setSelectedSPs(sps);
    }
  }, [initialData]);

  useEffect(() => {
    if (selectedSKs.length > 0 && selectedSPs.length > 0) {
      const cores = new Set<string>();
      selectedSKs.forEach(sk => selectedSPs.forEach(sp => {
        const core = formOpts.skIndex[sk]?.[sp];
        if (core) cores.add(core);
      }));
      const uniqueCores = Array.from(cores).filter(c => c !== '');
      setSelectedCores(uniqueCores);
      setFormData(prev => ({ ...prev, core: uniqueCores.join('; ') || 'N/A' }));
    } else if (selectedSPs.length === 0) {
      setSelectedCores([]);
      setFormData(prev => ({ ...prev, core: 'N/A' }));
    }
  }, [selectedSPs, selectedSKs, formOpts]);

  useEffect(() => {
    if (!initialData && latestWeek > 1) {
      setFormData(prev => ({ ...prev, week: latestWeek }));
    }
  }, [latestWeek, initialData]);

  const handleFieldChange = (field: keyof ERPHData, value: string | number) => {
    const updates: any = { [field]: value };
    if (field === 'date') {
      const dateObj = new Date((value as string) + 'T12:00:00');
      const days = ['Ahad', 'Isnin', 'Selasa', 'Rabu', 'Khamis', 'Jumaat', 'Sabtu'];
      updates.day = days[dateObj.getDay()];
    }
    else if (field === 'subject') { updates.language = subjectLanguage(String(value)) || 'BM';
      // PENGURUSAN: tiada kelas — Tingkatan & Nama Kelas terus "GURU" (boleh ditaip sendiri)
      const mgmt = isManagementSubject(String(value));
      updates.className = mgmt ? 'GURU' : ''; updates.classTitle = mgmt ? 'GURU' : ''; updates.title = ''; updates.field = ''; updates.sk = ''; updates.sp = ''; updates.core = ''; setSelectedSKs([]); setSelectedSPs([]); }
    else if (field === 'className') { updates.classTitle = ''; updates.title = ''; updates.field = ''; updates.sk = ''; updates.sp = ''; updates.core = ''; setSelectedSKs([]); setSelectedSPs([]); }
    // Tajuk & Bidang bebas — tidak mengosongkan SK/SP
    setFormData(prev => ({ ...prev, ...updates }));
  };

  // Kemas kini secara fungsian supaya penambahan berturut-turut (cth selepas AI) tidak hilang
  const handleAddSK = (sk: string) => {
    if (!sk) return;
    setSelectedSKs(prev => {
      if (prev.includes(sk)) return prev;
      const next = [...prev, sk];
      setFormData(f => ({ ...f, sk: next.join('; ') }));
      return next;
    });
  };

  const handleRemoveSK = (sk: string) => {
    setSelectedSKs(prev => {
      const next = prev.filter(s => s !== sk);
      setFormData(f => ({ ...f, sk: next.join('; ') }));
      return next;
    });
    // Buang hanya SP milik SK ini (SP yang ditaip sendiri dikekalkan)
    const owned = new Set<string>([...Object.keys(formOpts.skIndex[sk] || {}), ...(mgmtSp[sk] ? [mgmtSp[sk]] : [])]);
    setSelectedSPs(prev => {
      const next = prev.filter(sp => !owned.has(sp));
      setFormData(f => ({ ...f, sp: next.join('; ') }));
      return next;
    });
  };

  const handleAddSP = (sp: string) => {
    if (!sp) return;
    setSelectedSPs(prev => {
      if (prev.includes(sp)) return prev;
      const next = [...prev, sp];
      setFormData(f => ({ ...f, sp: next.join('; ') }));
      return next;
    });
  };

  const handleRemoveSP = (sp: string) => {
    const newSPs = selectedSPs.filter(s => s !== sp);
    setSelectedSPs(newSPs);
    setFormData(prev => ({ ...prev, sp: newSPs.join('; ') }));
  };

  // Baris DSKP penuh (TP & catatan) dari pangkalan data Firestore untuk pilihan semasa
  const matchedDskpRows = useMemo(
    () => findDskpRows(dskpDocs, formData.subject, formData.className, formData.title, selectedSKs, selectedSPs),
    [dskpDocs, formData.subject, formData.className, formData.title, selectedSKs, selectedSPs]
  );
  const [aiExtraNotes, setAiExtraNotes] = useState('');

  // ---- KEHADIRAN MURID: hadir / bilangan murid kelas (dari Jadual Waktu) ----
  const mySlotForForm = useMemo(() => masterSchedule.find(sl => sl.teacherId === user.id
    && String(sl.classTitle || '').trim().toUpperCase() === String(formData.classTitle || '').trim().toUpperCase()
    && Number(sl.studentCount) > 0), [masterSchedule, user.id, formData.classTitle]);
  // Utamakan daftar sekolah (dikongsi), kemudian nilai tersimpan dalam RPH, kemudian jadual guru
  const enrolment = enrolmentFor(classSizes, formData.className, formData.classTitle, Number(formData.enrolment) > 0 ? Number(formData.enrolment) : Number(mySlotForForm?.studentCount) || 0);
  const langOf = () => effectiveLanguage(formData.subject, formData.language);
  const setAttendance = (v: string) => {
    const att = v === '' ? '' : Math.max(0, Math.min(Number(v), enrolment || 999));
    setFormData(prev => ({ ...prev, attendance: att, enrolment: enrolment || prev.enrolment,
      reflection: applyAttendance(prev.reflection || '', langOf(), att, enrolment) }));
  };
  // ---- PdPC DITUNDA (kursus, MC, cuti bencana ...) pada tarikh ini ----
  const mySlotId = useMemo(() => masterSchedule.find(sl => sl.teacherId === user.id && normDay(sl.day) === normDay(formData.day) && sl.startTime === formData.startTime)?.id, [masterSchedule, user.id, formData.day, formData.startTime]);
  const pdpcExc = exceptionFor(pdpcExceptions, formData.date, mySlotId);
  useEffect(() => {
    if (pdpcExc && !String(formData.reflection || '').startsWith(pdpcExc.reflectionText.slice(0, 20)))
      setFormData(prev => ({ ...prev, reflection: pdpcExc.reflectionText, pdpcExceptionId: pdpcExc.id }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdpcExc?.id]);

  // ---- Henti jana / had masa: hasil Gemini yang lewat diabaikan ----
  const genTokenRef = useRef(0);
  const AI_TIMEOUT_MS = 90000;
  const withAiTimeout = <T,>(p: Promise<T>) => Promise.race([p,
    new Promise<T>((_, rej) => setTimeout(() => rej(new Error('Gemini mengambil masa terlalu lama (lebih 90 saat). Tekan JANA AI untuk cuba semula.')), AI_TIMEOUT_MS))]);
  const stopGeneration = () => {
    genTokenRef.current++;
    setLoading(false);
    setAutoMsg('⏹ Penjanaan dihentikan. Anda boleh isi sendiri atau tekan JANA AI untuk cuba semula.');
  };
  /** Minggu hadapan (cth Isnin depan dalam hantaran Isnin→Isnin): refleksi dikosongkan. */
  const noReflection = isBundledNextMonday(String(formData.date || ''));   // AI sahaja; Database sentiasa isi refleksi

  const handleBulkAiGenerate = async () => {
    if (!getGeminiKey()) { alert('Sila masukkan Kunci API Gemini di halaman Tetapan terlebih dahulu.'); return; }

    if (isPengurusan ? !formData.sk : (!formData.title || !formData.sk || !formData.sp)) {
      alert(isPengurusan ? "Sila pilih sekurang-kurangnya satu aktiviti pengurusan (SK)." : "Sila lengkapkan pilihan DSKP dahulu.");
      return;
    }
    setLoading(true);
    const token = ++genTokenRef.current;
    setAutoMsg('✨ Gemini sedang menjana...');
    try {
      const toMin = (t?: string) => { const [h, m] = (t || '0:0').split(':').map(Number); return h * 60 + m; };
      const mins = toMin(formData.endTime) - toMin(formData.startTime);
      const out = await withAiTimeout(generateErphContent({
        subject: formData.subject,
        form: formData.className,
        classTitle: formData.classTitle,
        title: formData.title,
        field: formData.field,
        sk: formData.sk,
        sp: formData.sp,
        dskpRows: matchedDskpRows,
        language: (formData.language as any) || 'BM',
        duration: mins > 0 ? `${mins} minit` : undefined,
        extraNotes: aiExtraNotes || undefined,
        teacherSubjects: mgmtSubjects(),
        attendance: formData.attendance, enrolment: enrolment || undefined,
      }));
      if (token !== genTokenRef.current) return;   // telah dihentikan
      setAutoMsg(noReflection ? '✅ Dijana. Refleksi dikosongkan (RPH minggu hadapan).' : '✅ Dijana oleh Gemini AI.');
      setFormData(prev => ({
        ...prev,
        language: effectiveLanguage(formData.subject, formData.language),   // PI → JAWI, English → BI
        ...(isKP2027(prev.className) && !prev.kompetensi ? defaultKp(Number(prev.week) || 1, prev.subject) : {}),
        objective: out.objective,
        activities: out.activities,
        reflection: pdpcExc ? pdpcExc.reflectionText : noReflection ? '' : out.reflection,
        bbm: 'Lain-lain (nyatakan)',
      }));
      setCustomBbm(out.bbm);
    } catch (error: any) {
      if (token !== genTokenRef.current) return;
      console.error("Gemini AI Error:", error);
      setAutoMsg(`⚠ Gagal menjana: ${String(error.message).slice(0, 160)}`);
    } finally {
      if (token === genTokenRef.current) setLoading(false);
    }
  };

  // ================= ISI AUTOMATIK: Jadual + RPT + DSKP → dropdown + Gemini =================
  const [autoMsg, setAutoMsg] = useState('');
  const autoDoneRef = useRef(false);
  const codeOf = (t: string) => String(t || '').match(/^\s*(\d+(?:\.\d+)*)/)?.[1] || '';
  const matchOpt = (list: string[], text: string) => {
    const c = codeOf(text);
    return (c && list.find(x => codeOf(x) === c)) || list.find(x => x.trim().toLowerCase() === text.trim().toLowerCase()) || text.trim();
  };

  const handleAutoFill = async (withAi = true, eng: 'DATABASE' | 'GEMINI' = engine) => {
    if (!formData.subject || !formData.className) { alert('Pilih Mata Pelajaran dan Tingkatan dahulu.'); return; }
    // ---- Option B: Database RPH2027 — RPH lengkap untuk tarikh ini → isi semua medan (guru boleh sunting) ----
    if (eng === 'DATABASE') {
      const daily = findDailyRow(findBankDoc(bankDocs, formData.subject, formData.className), formData.date, Number(formData.week) || null, formData.day);
      if (daily) {
        const allSps = Object.values(formOpts.skIndex).flatMap(m => Object.keys(m || {}));
        const raw = effectiveLanguage(formData.subject, formData.language) === 'JAWI';   // PI: kekalkan teks Jawi dari Database
        const sps = String(daily.sp || '').split(/\s*[;؛]\s*/).filter(Boolean).map(sp => raw ? sp : matchOpt(allSps, sp));
        const sks = String(daily.sk || '').split(/\s*[;؛]\s*/).filter(Boolean).map(sk => raw ? sk : matchOpt(formOpts.sks, sk));
        const lang = effectiveLanguage(formData.subject, formData.language);
        const c = dailyContent(daily, enrolment || undefined);
        setSelectedSKs(sks); setSelectedSPs(sps);
        setFormData(prev => ({
          ...prev, language: lang,
          field: joinField(curTema, daily.field || curBidang || ''), title: daily.title || prev.title,
          sk: sks.join('; '), sp: sps.join('; '), core: dailyCore(daily) || prev.core,
          kompetensi: daily.kompetensi || prev.kompetensi, karakter: daily.karakter || prev.karakter, strategi: daily.strategi || prev.strategi,
          objective: c.objective, activities: c.activities, bbm: 'Lain-lain (nyatakan)',
          reflection: pdpcExc ? pdpcExc.reflectionText : applyAttendance(c.reflection, lang, prev.attendance, enrolment || undefined),
        }));
        setCustomBbm(c.bbm);
        setAutoMsg(`📚 Option B: RPH diisi dari Database RPH2027 (${c.matchedBy}). Sila semak, sunting jika perlu & tekan Simpan.`);
        return;
      }
    }
    const rpt = findRptDoc(rptDocs, formData.subject, formData.className);
    const dskp = findDskpDoc(dskpDocs, formData.subject, formData.className);
    const mySlots = masterSchedule.filter(sl => sl.teacherId === user.id);
    const slot = mySlots.find(sl => normDay(sl.day) === normDay(formData.day) && sl.startTime === formData.startTime
      && String(sl.subject).toLowerCase() === String(formData.subject).toLowerCase());
    const plan = planLesson({
      rpt, dskp, week: Number(formData.week) || null,
      position: slot ? lessonPosition(mySlots, slot) : { index: 0, total: 1 },
      lastSp: slot ? lastSpFor(erphs, user.id, slot, formData.date || '') : undefined,
    });
    if (!plan) {
      // RPT ada tetapi minggu ini kosong (cuti / peperiksaan / orientasi) — bukan RPT tiada
      setAutoMsg(rpt?.rows?.length
        ? `ℹ RPT ${formData.subject} ${formData.className} tiada kandungan untuk Minggu ${formData.week || '?'} (cuti / peperiksaan / orientasi). Isi SK & SP secara manual jika ada PdP.`
        : `⚠ Tiada RPT atau DSKP untuk ${formData.subject} ${formData.className}. Muat naik di menu RPH Automatik AI.`);
      return;
    }

    // Padankan teks RPT dengan pilihan dropdown DSKP (ikut nombor SK/SP)
    const allSps = Object.values(formOpts.skIndex).flatMap(m => Object.keys(m || {}));
    const rawJ = effectiveLanguage(formData.subject, formData.language) === 'JAWI' && /[\u0600-\u06FF]/.test(plan.sp + plan.sk);   // RPT/Database Jawi → kekalkan
    const sps = plan.sp.split(/\s*[;؛]\s*/).filter(Boolean).map(sp => rawJ ? sp : matchOpt(allSps, sp));
    const sks = plan.sk.split(/\s*[;؛]\s*/).filter(Boolean).map(sk => rawJ ? sk : matchOpt(formOpts.sks, sk));
    sps.forEach(sp => { const owner = formOpts.sks.find(k => formOpts.skIndex[k]?.[sp] !== undefined); if (owner && !sks.includes(owner)) sks.push(owner); });
    const dRow = dskp?.rows.find(r => sps.some(sp => codeOf(sp) && codeOf(r.sp) === codeOf(sp)));
    const title = (sks[0] && formOpts.skTitle?.[sks[0]]) || dRow?.title || plan.title;
    const bidang = dRow?.field && dRow.field !== 'Umum' ? dRow.field : (plan.field || curBidang);
    const field = joinField(curTema, bidang || '');
    setSelectedSKs(sks); setSelectedSPs(sps);
    setFormData(prev => ({ ...prev, title, field, sk: sks.join('; '), sp: sps.join('; ') }));
    // ---- Mod Database SSEMJ: kandungan dari RPT + Bank RPH, tanpa AI ----
    if (withAi && eng === 'DATABASE') {
      const lang = effectiveLanguage(formData.subject, formData.language);
      const c = buildDbContent(findBankDoc(bankDocs, formData.subject, formData.className), {
        subject: formData.subject, title, sk: sks.join('; '), sp: sps.join('; '), objective: plan.objective, notes: plan.notes,
        week: Number(formData.week) || null, language: lang, enrolment: enrolment || undefined,
      });
      setFormData(prev => ({
        ...prev, language: lang, objective: c.objective, activities: c.activities,
        ...(isKP2027(prev.className) ? { kompetensi: c.kompetensi || prev.kompetensi || defaultKp(Number(prev.week) || 1, prev.subject).kompetensi, karakter: c.karakter || prev.karakter || defaultKp(Number(prev.week) || 1, prev.subject).karakter, strategi: c.strategi || prev.strategi || defaultKp(Number(prev.week) || 1, prev.subject).strategi } : {}),
        reflection: pdpcExc ? pdpcExc.reflectionText : applyAttendance(c.reflection, lang, prev.attendance, enrolment || undefined), bbm: 'Lain-lain (nyatakan)',
      }));
      setCustomBbm(c.bbm);
      setAutoMsg(c.source === 'BANK'
        ? `📚 RPH diisi dari ${plan.source} + Bank RPH SSEMJ (${c.matchedBy}). Semak & tekan Simpan.`
        : `📝 RPH diisi dari ${plan.source} + templat ayat (SP ini belum ada dalam Bank RPH) — sila semak/sunting, atau tekan JANA AI.`);
      return;
    }
    setAutoMsg(`🤖 Diisi dari ${plan.source}${withAi && getGeminiKey() ? ' — Gemini sedang menjana objektif & aktiviti...' : ''}`);

    if (!withAi) return;
    if (!getGeminiKey()) { setAutoMsg(`🤖 Diisi dari ${plan.source}. Masukkan Kunci API Gemini (Tetapan) untuk jana Objektif/Aktiviti.`); return; }
    setLoading(true);
    const token = ++genTokenRef.current;
    try {
      const toMin = (t?: string) => { const [h, m] = (t || '0:0').split(':').map(Number); return h * 60 + m; };
      const mins = toMin(formData.endTime) - toMin(formData.startTime);
      const out = await withAiTimeout(generateErphContent({
        subject: formData.subject, form: formData.className, classTitle: formData.classTitle,
        title, field, sk: sks.join('; '), sp: sps.join('; '),
        dskpRows: findDskpRows(dskpDocs, formData.subject, formData.className, title, sks, sps),
        language: (formData.language as any) || 'BM',
        duration: mins > 0 ? `${mins} minit` : undefined,
        extraNotes: [plan.notes && `Cadangan dari RPT: ${plan.notes}`, aiExtraNotes].filter(Boolean).join('. ') || undefined,
        attendance: formData.attendance, enrolment: enrolment || undefined,
      }));
      if (token !== genTokenRef.current) return;   // telah dihentikan
      setFormData(prev => ({
        ...prev, language: effectiveLanguage(formData.subject, formData.language),
        ...(isKP2027(prev.className) && !prev.kompetensi ? defaultKp(Number(prev.week) || 1, prev.subject) : {}),
        objective: out.objective, activities: out.activities, reflection: pdpcExc ? pdpcExc.reflectionText : noReflection ? '' : out.reflection, bbm: 'Lain-lain (nyatakan)',
      }));
      setCustomBbm(out.bbm);
      setAutoMsg(`✅ RPH diisi automatik (${plan.source} + Gemini AI)${noReflection ? ' — refleksi dikosongkan (minggu hadapan)' : ''}. Semak & tekan Simpan.`);
    } catch (e: any) {
      if (token !== genTokenRef.current) return;
      setAutoMsg(`⚠ Tajuk/SK/SP diisi, tetapi Gemini gagal: ${String(e?.message || e).slice(0, 140)}. Tekan JANA AI untuk cuba semula.`);
    } finally { if (token === genTokenRef.current) setLoading(false); }
  };

  // Slot kosong → isi automatik sebaik DSKP/RPT tersedia
  useEffect(() => {
    if (!autoFill || autoDoneRef.current || isPengurusan) return;
    if (initialData?.sk || initialData?.sp || initialData?.objective) return;
    if (!formData.subject || !formData.className) return;
    const ready = formOpts.sks.length > 0 || !!findRptDoc(rptDocs, formData.subject, formData.className)
      || (engine === 'DATABASE' && !!findBankDoc(bankDocs, formData.subject, formData.className));
    if (!ready) return;
    autoDoneRef.current = true;
    handleAutoFill(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoFill, formOpts.sks.length, rptDocs.length, bankDocs.length, formData.subject, formData.className]);

  // Tukar kandungan Rumi → Jawi menggunakan Gemini
  const handleJawiConversion = async () => {
    if (!getGeminiKey()) { alert('Sila masukkan Kunci API Gemini di halaman Tetapan terlebih dahulu.'); return; }
    if (!formData.objective && !formData.activities) { alert("Sila jana kandungan RPH rumi terlebih dahulu."); return; }
    setLoading(true);
    try {
      const result = await convertToJawi({
        objective: formData.objective || '',
        activities: formData.activities || '',
        reflection: formData.reflection || '',
        bbm: formData.bbm === 'Lain-lain (nyatakan)' ? customBbm : (formData.bbm || ''),
      });
      setFormData(prev => ({
        ...prev,
        objective: result.objective || prev.objective,
        activities: result.activities || prev.activities,
        reflection: result.reflection || prev.reflection,
        language: 'JAWI',
        bbm: 'Lain-lain (nyatakan)',
      }));
      if (result.bbm) setCustomBbm(result.bbm);
    } catch (error: any) {
      console.error("Jawi Conversion Error:", error);
      alert(`Gagal menukar ke Jawi: ${error.message}`);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const finalBbmValue = formData.bbm === 'Lain-lain (nyatakan)' ? customBbm : (formData.bbm || '');
    const fullData: ERPHData = {
      id: formData.id || Math.random().toString(36).substr(2, 9),
      teacherId: user.id,
      teacherName: user.name,
      week: formData.week || 1,
      date: formData.date || new Date().toISOString().split('T')[0],
      day: formData.day || 'Isnin',
      startTime: formData.startTime || '08:00',
      endTime: formData.endTime || '09:00',
      className: formData.className || '',
      classTitle: formData.classTitle || '',
      subject: formData.subject || '',
      title: formData.title || '',
      field: formData.field || '',
      sk: formData.sk || '',
      sp: formData.sp || '',
      core: formData.core || '',
      language: formData.language || 'BM',
      objective: formData.objective || '',
      activities: formData.activities || '',
      reflection: formData.reflection || '',
      bbm: finalBbmValue,
      status: ERPHStatus.SELESAI,
      attendance: formData.attendance ?? '', enrolment: enrolment || undefined, pdpcExceptionId: pdpcExc?.id,
      ...(isKP2027(formData.className) ? { kompetensi: formData.kompetensi || '', karakter: formData.karakter || '', strategi: formData.strategi || '' } : {}),
    };
    onSave(fullData);
  };

  const handleSaveDraft = (mode: 'close' | 'next' = 'close') => {
    const finalBbmValue = formData.bbm === 'Lain-lain (nyatakan)' ? customBbm : (formData.bbm || '');
    const fullData: ERPHData = {
      id: formData.id || Math.random().toString(36).substr(2, 9),
      teacherId: user.id,
      teacherName: user.name,
      week: formData.week || 1,
      date: formData.date || new Date().toISOString().split('T')[0],
      day: formData.day || 'Isnin',
      startTime: formData.startTime || '08:00',
      endTime: formData.endTime || '09:00',
      className: formData.className || '',
      classTitle: formData.classTitle || '',
      subject: formData.subject || '',
      title: formData.title || '',
      field: formData.field || '',
      sk: formData.sk || '',
      sp: formData.sp || '',
      core: formData.core || '',
      language: formData.language || 'BM',
      objective: formData.objective || '',
      activities: formData.activities || '',
      reflection: formData.reflection || '',
      bbm: finalBbmValue,
      status: ERPHStatus.DRAFT,
      attendance: formData.attendance ?? '', enrolment: enrolment || undefined, pdpcExceptionId: pdpcExc?.id,
      ...(isKP2027(formData.className) ? { kompetensi: formData.kompetensi || '', karakter: formData.karakter || '', strategi: formData.strategi || '' } : {}),
    };
    onSave(fullData);
    
    setDraftSaved(true);
    setTimeout(() => {
      setDraftSaved(false);
      if (embedded) onSaved?.(fullData, mode);   // editor mingguan
      else onCancel();                     // Close form after saving draft
    }, embedded ? 900 : 2000);
  };

  const isPendidikanIslam = subjectLanguage(formData.subject) === 'JAWI';
  const isJawiUI = formData.language === 'JAWI' || isPendidikanIslam;

  const scheduleSlots = useMemo(() => {
    if (masterSchedule && masterSchedule.length > 0) {
      return masterSchedule;
    }
    const teacherSlots = erphs.filter(e => e.teacherId === user.id);
    const uniqueSlots = new Map();
    teacherSlots.forEach(s => {
      const key = `${s.subject}-${s.className}-${s.classTitle}`;
      if (!uniqueSlots.has(key)) {
        uniqueSlots.set(key, s);
      }
    });
    return Array.from(uniqueSlots.values());
  }, [erphs, user.id, masterSchedule]);

  const labels = {
    title: isPendidikanIslam ? 'ڤنيضاءن سمار‌ت ر.ڤ.ه' : (initialData ? 'Kemaskini SMART RPH' : 'Penyediaan SMART RPH'),
    weekDate: isPendidikanIslam ? 'ميڠڬو & تاريخ' : 'Minggu & Tarikh',
    timeSlot: isPendidikanIslam ? 'سلوت وقتو ڤڠاجرن' : 'Slot Waktu PdP',
    to: isPendidikanIslam ? 'ك' : 'KE',
    curriculum: isPendidikanIslam ? 'كاندوڠن كوريكولوم' : 'Kandungan Kurikulum',
    subject: isPendidikanIslam ? 'مات ڤلاجرن' : 'Mata Pelajaran',
    form: isPendidikanIslam ? 'تيڠكتن' : 'Tingkatan',
    className: isPendidikanIslam ? 'نام كلس' : 'Nama Kelas',
    pdpTitle: isPendidikanIslam ? 'تاجوق ڤڠاجرن' : 'Tajuk PdP',
    field: isPendidikanIslam ? 'بيدڠ / تيما' : 'Bidang / Tema',
    sk: isPendidikanIslam ? 'ستندرد كاندوڠن' : 'Standard Kandungan (SK)',
    sp: isPendidikanIslam ? 'ستندرد ڤمبلاجرن' : 'Standard Pembelajaran (SP)',
    core: isPendidikanIslam ? 'نيلاي / كماهيرن / ترس' : 'Nilai / Kemahiran / Teras',
    objective: isPendidikanIslam ? 'اوبجيكتيف ڤمبلاجرن' : 'Objektif Pembelajaran',
    activities: isPendidikanIslam ? 'اكتيويتي ڤڠاجرن' : 'Aktiviti PdP',
    bbm: isPendidikanIslam ? 'باهن بنتو مڠاجر' : 'BBM',
    reflection: isPendidikanIslam ? 'ريفليك‌سي' : 'Refleksi',
    saveDraft: isPendidikanIslam ? 'سيمڤن' : 'Simpan',
    preview: isPendidikanIslam ? 'ڤراتينجاو' : 'Preview RPH',
    generateAI: isPendidikanIslam ? 'جانا ا.ءي.' : 'Jana AI',
    jawiBtn: isPendidikanIslam ? 'جاوي' : 'JAWI',
    syncSchedule: isPendidikanIslam ? 'امبيل دري جدول' : 'Sync dari Jadual'
  };

  return (
    <div className={embedded ? "relative text-left" : "max-w-5xl mx-auto pb-10 animate-fadeIn relative text-left"}>
      <div className={embedded ? "relative" : "bg-white rounded-[2rem] premium-shadow border border-slate-100 p-5 sm:p-8 md:p-10 relative overflow-hidden"}>
        {!embedded && <div className="absolute top-0 right-0 p-10 opacity-[0.02] pointer-events-none rotate-12"><Book size={200} /></div>}
        
        {!embedded && <div className={`flex justify-between items-center mb-6 sm:mb-8 relative z-10 ${isPendidikanIslam ? 'flex-row-reverse' : ''}`}>
          <div className={isPendidikanIslam ? 'text-right' : ''}>
            <h2 className={`text-xl sm:text-2xl md:text-3xl font-extrabold text-slate-900 tracking-tight ${isPendidikanIslam ? 'font-jawi' : ''}`}>
              {labels.title}
            </h2>
            <p className="text-[8px] sm:text-[9px] font-black text-blue-600 uppercase tracking-widest mt-1">Portal Digital Warga SSEMJ</p>
          </div>
          <button onClick={onCancel} className="p-2 sm:p-3 bg-slate-50 text-slate-400 hover:text-red-500 hover:bg-red-50 rounded-xl transition-all">
            <X size={20} />
          </button>
        </div>}

        <form onSubmit={handleSubmit} className="space-y-8 relative z-10" dir={isPendidikanIslam ? 'rtl' : 'ltr'}>
          {/* ===== Pilih sumber pengisian: Option A (AI) / Option B (Database RPH2027) ===== */}
          <div className="p-3 sm:p-4 rounded-2xl border-2 border-slate-100 bg-white" dir="ltr">
            <p className="text-[9px] font-black text-slate-400 uppercase tracking-widest mb-2">Sumber pengisian RPH — pilih sebelum isi</p>
            <div className="grid grid-cols-2 gap-2">
              {([
                ['GEMINI', 'Option A: Jana AI', 'Gemini menulis objektif, aktiviti & refleksi'],
                ['DATABASE', 'Option B: Database RPH2027', 'RPH siap SSEMJ ikut tarikh & minggu — tinggal sunting'],
              ] as const).map(([id, t, d]) => (
                <button key={id} type="button" disabled={loading}
                  onClick={() => {
                    if (engine === id) return;
                    setEngine(id); onEngineChange?.(id);
                    const empty = !formData.objective && !formData.activities;
                    if (formData.subject && formData.className && (empty || confirm(`Tukar ke ${t} dan isi semula RPH ini? Kandungan semasa akan diganti.`))) handleAutoFill(true, id);
                    else setAutoMsg(`Sumber ditukar ke ${t}. Tekan AUTO ISI untuk mengisi.`);
                  }}
                  className={`text-left p-3 rounded-xl border-2 transition-all disabled:opacity-60 ${engine === id ? (id === 'DATABASE' ? 'border-emerald-500 bg-emerald-50' : 'border-indigo-500 bg-indigo-50') : 'border-slate-200 hover:border-slate-300'}`}>
                  <p className="text-xs sm:text-sm font-extrabold text-slate-900 flex items-center gap-1.5">
                    {id === 'DATABASE' ? <Database size={14} className="text-emerald-600 shrink-0" /> : <Sparkles size={14} className="text-indigo-600 shrink-0" />}{t}
                    {engine === id && <CheckCircle size={14} className={`ml-auto shrink-0 ${id === 'DATABASE' ? 'text-emerald-600' : 'text-indigo-600'}`} />}
                  </p>
                  <p className="text-[10px] sm:text-[11px] text-slate-500 mt-0.5">{d}</p>
                </button>
              ))}
            </div>
            {engine === 'DATABASE' && formData.subject && formData.className && !isPengurusan && (() => {
              const bank = findBankDoc(bankDocs, formData.subject, formData.className);
              const daily = findDailyRow(bank, formData.date, Number(formData.week) || null, formData.day);
              return <p className={`mt-2 text-[11px] font-semibold ${daily ? 'text-emerald-700' : 'text-amber-700'}`}>
                {daily ? `✓ RPH siap tersedia untuk ${daily.day || formData.day}, ${daily.date || formData.date} (M${daily.week || formData.week}): ${daily.sp.slice(0, 90)}`
                  : bank ? '⚠ Tiada RPH siap untuk tarikh ini dalam Database RPH2027 — diisi dari RPT + Bank RPH (padanan SP) atau templat.'
                  : `⚠ Database RPH2027 belum ada untuk ${formData.subject} ${formData.className}. Muat naik di Pusat RPH Automatik → Database.`}
              </p>;
            })()}
          </div>

          {/* Header Info Section */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 bg-slate-50/50 p-4 sm:p-6 rounded-2xl border border-slate-100">
            <div className="space-y-1.5">
              <label className={`text-[9px] font-black text-slate-400 uppercase tracking-widest ml-1 flex items-center gap-2 ${isPendidikanIslam ? 'font-jawi text-lg flex-row-reverse' : ''}`}>
                <Calendar size={12} className="text-blue-600" /> {labels.weekDate}
              </label>
              {embedded ? (
                // Mod mingguan: minggu & tarikh dikawal oleh tab hari (ikut kalendar)
                <div className="p-3 bg-white border border-slate-200 rounded-xl text-xs font-bold text-slate-700">
                  M{formData.week} · {formData.day}, {formData.date ? new Date(formData.date + 'T12:00:00').toLocaleDateString('ms-MY', { day: 'numeric', month: 'long', year: 'numeric' }) : '-'}
                </div>
              ) : (
              <div className="flex gap-2">
                <select className="flex-1 p-3 bg-white border border-slate-200 rounded-xl font-bold text-xs outline-none" value={Number(formData.week ?? 1)} onChange={e => handleFieldChange('week', parseInt(e.target.value))}>
                  {WEEKS.map(w => (
                    <option key={w} value={w}>
                      M{w}{filledWeeks.has(w) ? ' .' : ''}
                    </option>
                  ))}
                </select>
                <input type="date" className="flex-[2] p-3 bg-white border border-slate-200 rounded-xl font-bold text-xs outline-none" value={formData.date} onChange={e => handleFieldChange('date', e.target.value)} />
              </div>
              )}
            </div>
            <div className="md:col-span-2 space-y-1.5">
              <label className={`text-[9px] font-black text-slate-400 uppercase tracking-widest ml-1 flex items-center gap-2 ${isPendidikanIslam ? 'font-jawi text-lg flex-row-reverse' : ''}`}>
                <Clock size={12} className="text-blue-600" /> {labels.timeSlot}
              </label>
              <div className="flex items-center gap-2">
                <input type="time" className="flex-1 p-3 bg-white border border-slate-200 rounded-xl font-bold text-xs outline-none" value={formData.startTime} onChange={e => handleFieldChange('startTime', e.target.value)} />
                <span className={`text-slate-300 font-black text-[10px] ${isPendidikanIslam ? 'font-jawi text-sm' : ''}`}>{labels.to}</span>
                <input type="time" className="flex-1 p-3 bg-white border border-slate-200 rounded-xl font-bold text-xs outline-none" value={formData.endTime} onChange={e => handleFieldChange('endTime', e.target.value)} />
                <div className="flex bg-slate-200/50 p-1 rounded-lg ml-2">
                  {LANGUAGES.map(l => (
                    <button key={l.value} type="button" onClick={() => handleFieldChange('language', l.value)} className={`px-3 py-1.5 rounded-md text-[9px] font-black transition-all ${formData.language === l.value ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}>
                      {l.value}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Quick Sync from Schedule */}
          {!embedded && scheduleSlots.length > 0 && (
            <div className="bg-indigo-50/50 p-4 rounded-2xl border border-indigo-100 space-y-3">
              <div className={`flex items-center justify-between ${isPendidikanIslam ? 'flex-row-reverse' : ''}`}>
                <div className={`flex items-center gap-2 ${isPendidikanIslam ? 'flex-row-reverse' : ''}`}>
                  <LayoutGrid size={14} className="text-indigo-600" />
                  <span className={`text-[9px] font-black text-indigo-400 uppercase tracking-widest ${isPendidikanIslam ? 'font-jawi text-sm' : ''}`}>{labels.syncSchedule}</span>
                </div>
                <span className="text-[8px] font-bold text-indigo-300 uppercase">Pilihan Pantas</span>
              </div>
              <div className={`flex flex-wrap gap-2 ${isPendidikanIslam ? 'flex-row-reverse' : ''}`}>
                {scheduleSlots.slice(0, 5).map((slot, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      setFormData(prev => ({
                        ...prev,
                        subject: slot.subject,
                        className: slot.className,
                        classTitle: slot.classTitle,
                        startTime: slot.startTime,
                        endTime: slot.endTime,
                        day: slot.day,
                        title: '',
                        field: '',
                        sk: '',
                        sp: '',
                        core: ''
                      }));
                      setSelectedSKs([]);
                      setSelectedSPs([]);
                    }}
                    className="px-3 py-2 bg-white border border-indigo-100 rounded-xl text-[10px] font-black text-indigo-600 hover:bg-indigo-600 hover:text-white transition-all shadow-sm flex items-center gap-2 group"
                  >
                    <div className="w-1.5 h-1.5 rounded-full bg-indigo-400 group-hover:bg-white"></div>
                    {slot.subject} ({slot.classTitle})
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Curriculum Selection Section */}
          <div className="space-y-4">
            <div className={`flex items-center gap-2 ${isPendidikanIslam ? 'flex-row-reverse' : ''}`}>
              <div className="w-1 h-4 bg-blue-600 rounded-full"></div>
              <h3 className={`text-sm font-black text-slate-900 uppercase tracking-tight ${isPendidikanIslam ? 'font-jawi text-xl' : ''}`}>{labels.curriculum}</h3>
            </div>
            
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
               <div className="space-y-1.5">
                <label className={`text-[9px] font-black text-slate-400 uppercase ml-1 tracking-widest ${isPendidikanIslam ? 'font-jawi text-lg' : ''}`}>{labels.subject}</label>
                <SearchSelect className="w-full p-3.5 bg-white border border-slate-200 rounded-xl font-extrabold text-xs outline-none" value={String(formData.subject ?? '')}
                  placeholder="Pilih Subjek" options={Array.from(new Set([...(formData.subject ? [String(formData.subject)] : []), ...masterData.subjects]))}
                  onChange={v => handleFieldChange('subject', masterData.subjects.includes(v) ? v : v.toUpperCase())} />
               </div>
               <div className="space-y-1.5">
                <label className={`text-[9px] font-black text-slate-400 uppercase ml-1 tracking-widest ${isPendidikanIslam ? 'font-jawi text-lg' : ''}`}>{labels.form}</label>
                <SearchSelect className="w-full p-3.5 bg-white border border-slate-200 rounded-xl font-extrabold text-xs outline-none" disabled={!formData.subject} value={String(formData.className ?? '')}
                  placeholder="Pilih Tingkatan" options={Array.from(new Set([...(isPengurusan ? ['GURU'] : []), ...(formData.className ? [String(formData.className)] : []), ...availableForms]))}
                  onChange={v => handleFieldChange('className', v)} />
               </div>
               <div className="space-y-1.5">
                <label className={`text-[9px] font-black text-blue-600 uppercase ml-1 tracking-widest ${isPendidikanIslam ? 'font-jawi text-lg' : ''}`}>{labels.className}</label>
                <SearchSelect className="w-full p-3.5 bg-blue-50/50 border border-blue-100 rounded-xl font-black text-xs outline-none" disabled={!formData.className} value={String(formData.classTitle ?? '')}
                  placeholder="Pilih Nama Kelas" options={Array.from(new Set([...(isPengurusan ? ['GURU'] : []), ...(formData.classTitle ? [String(formData.classTitle)] : []), ...availableClassTitles]))}
                  onChange={v => handleFieldChange('classTitle', v)} />
               </div>
            </div>

            {/* Tema > Bidang/Skill > Tajuk — pilihan bebas (tidak berkait) */}
            <div className={`grid grid-cols-1 gap-4 ${availableThemes.length > 0 ? 'md:grid-cols-3' : 'md:grid-cols-2'}`}>
               {availableThemes.length > 0 && (
               <div className="space-y-1.5">
                <label className="text-[9px] font-black text-slate-400 uppercase ml-1 tracking-widest flex items-center gap-2"><Layers size={12}/> Tema</label>
                <SearchSelect className="w-full p-3 bg-white border border-slate-200 rounded-xl font-bold text-xs outline-none" disabled={!formData.className}
                  value={curTema} placeholder="Pilih Tema" options={availableThemes} onChange={v => handleFieldChange('field', joinField(v, curBidang))} />
               </div>
               )}
               <div className="space-y-1.5">
                <label className={`text-[9px] font-black text-slate-400 uppercase ml-1 tracking-widest flex items-center gap-2 ${isPendidikanIslam ? 'font-jawi text-lg flex-row-reverse' : ''}`}><Layers size={12}/> {isKP2027(formData.className) ? (kpLists(formData.subject).field === 'SKILL' ? 'Skill' : 'Bidang Pembelajaran') : availableThemes.length > 0 ? 'Bidang / Skill' : labels.field}</label>
                <SearchSelect className="w-full p-3 bg-white border border-slate-200 rounded-xl font-bold text-xs outline-none" disabled={!formData.className}
                  value={curBidang} placeholder="Pilih Bidang" options={availableFields} onChange={v => handleFieldChange('field', joinField(curTema, v))} />
               </div>
               <div className="space-y-1.5">
                <label className={`text-[9px] font-black text-slate-400 uppercase ml-1 tracking-widest flex items-center gap-2 ${isPendidikanIslam ? 'font-jawi text-lg flex-row-reverse' : ''}`}><Edit3 size={12}/> {isKP2027(formData.className) ? (kpLists(formData.subject).field === 'SKILL' ? 'Topic' : 'Subbidang Pembelajaran') : labels.pdpTitle}</label>
                <SearchSelect className="w-full p-3 bg-white border border-slate-200 rounded-xl font-bold text-xs outline-none" disabled={!formData.className}
                  value={String(formData.title ?? '')} placeholder="Pilih Tajuk"
                  options={isPengurusan ? MGMT_TAJUK.map((t, i) => ({ value: t, label: `${i + 1}) ${t}` })) : availableTitles}
                  customLabel={isPengurusan ? `${MGMT_TAJUK.length + 1}) LAIN-LAIN (TAIP SENDIRI) — taip di kotak carian` : undefined}
                  onChange={v => handleFieldChange('title', v)} />
               </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
               <div className="space-y-1.5">
                <label className={`text-[9px] font-black text-slate-400 uppercase ml-1 tracking-widest flex items-center gap-2 ${isPendidikanIslam ? 'font-jawi text-lg flex-row-reverse' : ''}`}><Target size={12}/> {labels.sk}</label>
                <div className="space-y-2">
                  {/* Langkah 1: pilih kumpulan (1.0, 2.0 ...) — Langkah 2: pilih butiran (2.1, 2.2 ...) */}
                  {!isPengurusan && skGroups.length > 1 && (
                    <select
                      className="w-full p-3 bg-blue-50/60 border border-blue-100 rounded-xl font-bold text-[11px] outline-none"
                      disabled={!formData.className}
                      value={skGroup}
                      onChange={e => setSkGroup(e.target.value)}
                    >
                      <option value="">Semua kumpulan SK</option>
                      {skGroups.map(g => <option key={g.key} value={g.key}>{g.label}</option>)}
                    </select>
                  )}
                  <SearchSelect
                    className="w-full p-3 bg-white border border-slate-200 rounded-xl font-medium text-[11px] outline-none"
                    disabled={!formData.className}
                    value=""
                    selected={selectedSKs}
                    placeholder={isPengurusan ? (mgmtLoading ? 'AI sedang menjana huraian...' : 'Pilih aktiviti pengurusan (boleh lebih dari satu)') : (skGroup ? `Pilih SK ${skGroup === 'Lain' ? '' : skGroup + '.x'}` : 'Pilih SK (Boleh pilih lebih dari satu)')}
                    options={isPengurusan
                      ? MGMT_SK.map((sk, i) => ({ value: sk, label: `${i + 1}) ${sk}`, disabled: selectedSKs.includes(sk) }))
                      : availableSKs.filter(sk => !skGroup || skGroupKey(sk) === skGroup)}
                    customLabel={isPengurusan ? `${MGMT_SK.length + 1}) LAIN-LAIN (TAIP SENDIRI) — taip di kotak carian` : undefined}
                    onChange={isPengurusan ? addMgmtSk : handleAddSK}
                  />
                  
                  {selectedSKs.length > 0 && (
                    <div className="flex flex-wrap gap-2 p-2 bg-slate-50 rounded-xl border border-slate-100">
                      {selectedSKs.map(sk => (
                        <div key={sk} className="flex items-center gap-2 bg-white px-3 py-1.5 rounded-lg border border-slate-200 shadow-sm animate-fadeIn">
                          <span className="text-[10px] font-bold text-slate-700">{sk}</span>
                          <button 
                            type="button" 
                            onClick={() => handleRemoveSK(sk)}
                            className="text-slate-400 hover:text-red-500 transition-colors"
                          >
                            <X size={12} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
               </div>
               <div className="space-y-1.5">
                <label className={`text-[9px] font-black text-slate-400 uppercase ml-1 tracking-widest flex items-center gap-2 ${isPendidikanIslam ? 'font-jawi text-lg flex-row-reverse' : ''}`}><Activity size={12}/> {labels.sp}</label>
                <div className="space-y-2">
                  {/* SP dikumpul ikut SK yang dipilih (cth 2.1 → 2.1.1, 2.1.2 ...) */}
                  <SearchSelect
                    className="w-full p-3 bg-white border border-slate-200 rounded-xl font-medium text-[11px] outline-none"
                    disabled={!formData.className}
                    value=""
                    selected={selectedSPs}
                    placeholder={selectedSKs.length ? 'Pilih SP (Boleh pilih lebih dari satu)' : 'Pilih SK dahulu, atau taip SP sendiri'}
                    options={isPengurusan
                      ? selectedSKs.filter(sk => mgmtSp[sk]).map(sk => ({ value: mgmtSp[sk], group: sk }))
                      : selectedSKs.flatMap(sk => Object.keys(formOpts.skIndex[sk] || {}).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map(sp => ({ value: sp, group: sk })))}
                    onChange={handleAddSP}
                  />
                  
                  {selectedSPs.length > 0 && (
                    <div className="flex flex-wrap gap-2 p-2 bg-slate-50 rounded-xl border border-slate-100">
                      {selectedSPs.map(sp => (
                        <div key={sp} className="flex items-center gap-2 bg-white px-3 py-1.5 rounded-lg border border-slate-200 shadow-sm animate-fadeIn">
                          <span className="text-[10px] font-bold text-slate-700">{sp}</span>
                          <button 
                            type="button" 
                            onClick={() => handleRemoveSP(sp)}
                            className="text-slate-400 hover:text-red-500 transition-colors"
                          >
                            <X size={12} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
               </div>
            </div>

            {isKP2027(formData.className) && (() => {
              const L = kpLists(formData.subject);
              return (
              <div className="p-4 sm:p-5 rounded-2xl border border-violet-200 bg-violet-50/50 space-y-4" dir="ltr">
                <p className="text-[10px] font-black uppercase tracking-widest text-violet-700">{L.section} • C. Strategi PdP <span className="font-bold text-violet-400">(Templat KP2027 — Tingkatan 1)</span></p>
                <div className="grid md:grid-cols-2 gap-4">
                  {([['kompetensi', L.kLabel, L.kompetensi, '◆'], ['karakter', 'Pembentukan Karakter', L.karakter, '★']] as const).map(([key, lbl, list, mark]) => (
                    <div key={key} className="space-y-1.5">
                      <label className="text-[9px] font-black text-violet-600 uppercase ml-1 tracking-widest">{lbl}</label>
                      <select className="w-full p-3 bg-white border border-violet-200 rounded-xl font-bold text-xs outline-none" value=""
                        onChange={e => {
                          const v = e.target.value; if (!v) return;
                          const tag = v === '__CUSTOM__' ? (window.prompt(`Taip ${lbl}:`) || '').trim() : v; if (!tag) return;
                          const line = joinTagged(tag, list.find(x => x.tag === tag)?.desc || '', mark);
                          setFormData(prev => {
                            const cur = String(prev[key] || '').trim();
                            const add = !cur || window.confirm(`Tambah "${tag}" sebagai baris baharu?\n(OK = tambah, Batal = ganti kandungan sedia ada)`);
                            return { ...prev, [key]: add && cur ? `${cur}\n${line}` : line };
                          });
                        }}>
                        <option value="">+ Pilih {lbl}...</option>
                        {list.map(x => <option key={x.tag} value={x.tag}>{x.tag}</option>)}
                        <option value="__CUSTOM__">✎ Taip sendiri...</option>
                      </select>
                      <textarea rows={3} className="w-full p-3 bg-white border border-violet-100 rounded-xl text-xs outline-none whitespace-pre-wrap"
                        placeholder={`${mark} ${list[0].tag} — ${list[0].desc}`}
                        value={String(formData[key] || '')} onChange={e => setFormData(prev => ({ ...prev, [key]: e.target.value }))} />
                    </div>
                  ))}
                </div>
                <div className="space-y-1.5">
                  <label className="text-[9px] font-black text-violet-600 uppercase ml-1 tracking-widest">Strategi PdP</label>
                  <input list="kp2027-strategi" className="w-full p-3 bg-white border border-violet-200 rounded-xl font-bold text-xs outline-none" placeholder="Pilih atau taip strategi PdP"
                    value={formData.strategi || ''} onChange={e => setFormData(prev => ({ ...prev, strategi: e.target.value }))} />
                  <datalist id="kp2027-strategi">{STRATEGI.map(x => <option key={x} value={x} />)}</datalist>
                </div>
              </div>
              );
            })()}

            <div className="p-4 bg-blue-600 text-white rounded-2xl shadow-lg flex flex-col sm:flex-row items-start sm:items-center gap-4">
              <div className="bg-white/20 p-2 rounded-lg hidden sm:block"><Info size={16} /></div>
              <div className="flex-1">
                <p className={`text-[8px] font-black uppercase tracking-widest text-blue-100 ${isPendidikanIslam ? 'font-jawi text-lg text-right' : ''}`}>{isKP2027(formData.className) ? 'Templat KP2027 • Tingkatan 1' : labels.core}</p>
                <p className={`text-xs sm:text-sm font-black italic ${isPendidikanIslam ? 'text-right' : ''}`}>{isKP2027(formData.className)
                  ? ([splitTagged(formData.kompetensi).tag, splitTagged(formData.karakter).tag, formData.strategi].filter(Boolean).join(' • ') || 'Pilih Kompetensi, Karakter & Strategi di bawah')
                  : (formData.core || "Sila lengkapkan pilihan SP...")}</p>
              </div>
              <div className="flex flex-wrap gap-2 w-full sm:w-auto">
                <button
                  type="button"
                  onClick={() => handleAutoFill(true)}
                  title="Isi Tajuk, Bidang, SK, SP dari RPT/DSKP mengikut jadual, kemudian jana Objektif/Aktiviti/BBM/Refleksi"
                  disabled={loading || isPengurusan}
                  className="flex-1 sm:flex-none justify-center bg-amber-400 text-slate-900 px-4 py-3 sm:py-2 rounded-xl font-black text-[10px] uppercase flex items-center gap-2 hover:bg-amber-300 transition-all disabled:opacity-50"
                >
                  {loading ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
                  {engine === 'DATABASE' ? 'AUTO ISI (DATABASE RPH2027)' : 'AUTO ISI (RPT + AI)'}
                </button>
                {loading && (
                  <button type="button" onClick={stopGeneration} title="Henti penjanaan Gemini"
                    className="flex-1 sm:flex-none justify-center bg-rose-500 text-white px-4 py-3 sm:py-2 rounded-xl font-black text-[10px] uppercase flex items-center gap-2 hover:bg-rose-600 transition-all">
                    <X size={14} /> HENTI JANA
                  </button>
                )}
                <button 
                  type="button" 
                  onClick={handleBulkAiGenerate} 
                  title="Jana dengan Gemini (konteks DSKP)"
                  disabled={loading} 
                  className="flex-1 sm:flex-none justify-center bg-white text-blue-600 px-4 py-3 sm:py-2 rounded-xl font-black text-[10px] uppercase flex items-center gap-2 hover:bg-blue-50 transition-all disabled:opacity-50"
                >
                  {loading ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
                  {labels.generateAI}
                </button>
                <button 
                  type="button" 
                  onClick={handleJawiConversion} 
                  disabled={loading || (!formData.objective && !formData.activities)} 
                  className="flex-1 sm:flex-none justify-center bg-blue-500 text-white px-4 py-3 sm:py-2 rounded-xl font-black text-[10px] uppercase flex items-center gap-2 hover:bg-blue-400 transition-all disabled:opacity-50"
                >
                  {loading ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                  {labels.jawiBtn}
                </button>
              </div>
            </div>
          {autoMsg && (
            <div className="p-3 rounded-2xl bg-amber-50 border border-amber-200 text-xs font-semibold text-amber-900 flex items-center gap-2">
              {loading && <Loader2 size={14} className="animate-spin shrink-0" />}<span className="flex-1">{autoMsg}</span>
              {loading && <button type="button" onClick={stopGeneration} className="shrink-0 px-3 py-1.5 rounded-lg bg-rose-500 text-white text-[10px] font-black uppercase">Henti</button>}
            </div>
          )}
          {matchedDskpRows.some(r => r.performance || r.notes) && (
            <div className="p-4 bg-violet-50 border border-violet-100 rounded-2xl space-y-2 text-xs text-slate-700">
              <p className="text-[9px] font-black uppercase tracking-widest text-violet-500 flex items-center gap-1"><Database size={12} /> Rujukan DSKP (digunakan oleh AI)</p>
              {matchedDskpRows.map((r, i) => (
                <div key={i} className="space-y-0.5">
                  <p className="font-bold">{r.sp}</p>
                  {r.performance && <p><span className="font-semibold text-violet-600">TP:</span> {r.performance}</p>}
                  {r.notes && <p><span className="font-semibold text-violet-600">Catatan:</span> {r.notes}</p>}
                </div>
              ))}
            </div>
          )}
          {getGeminiKey() && (
            <input
              value={aiExtraNotes}
              onChange={e => setAiExtraNotes(e.target.value)}
              placeholder="Arahan tambahan untuk AI (pilihan) — cth: guna kaedah stesen, murid lemah, ada projektor"
              className="w-full p-3 bg-white border border-slate-200 rounded-xl text-xs outline-none focus:ring-2 focus:ring-blue-100"
            />
          )}
          </div>

          {/* PdPC ditunda + Kehadiran murid */}
          {pdpcExc && (
            <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-xs text-rose-900">
              <p className="font-black uppercase tracking-widest text-[10px] text-rose-600 mb-1">PdPC tidak dijalankan — {reasonLabel(pdpcExc.reason)}{pdpcExc.detail ? ` (${pdpcExc.detail})` : ''}</p>
              <p>Refleksi diisi secara automatik: <i>"{pdpcExc.reflectionText}"</i></p>
            </div>
          )}
          {!isPengurusan && (
            <div className="flex flex-wrap items-center gap-3 p-4 rounded-2xl bg-emerald-50 border border-emerald-100">
              <span className="text-[10px] font-black uppercase tracking-widest text-emerald-700">Kehadiran Murid</span>
              <div className="flex items-center gap-2">
                <input type="number" min={0} max={enrolment || undefined} inputMode="numeric"
                  value={formData.attendance ?? ''} onChange={e => setAttendance(e.target.value)} placeholder="___"
                  className="w-20 p-2 text-center bg-white border border-emerald-200 rounded-xl font-black text-sm outline-none focus:ring-2 focus:ring-emerald-200" />
                <span className="text-sm font-black text-emerald-800">/ {enrolment || '___'}</span>
                <span className="text-xs text-emerald-700">murid hadir</span>
              </div>
              {!enrolment && <span className="text-[11px] text-amber-700">Bilangan murid belum didaftarkan — isi di <b>RPH Automatik AI → Jadual Waktu</b>.</span>}
              {enrolment > 0 && <span className="text-[11px] text-emerald-700">Refleksi akan bermula: <b>{attendanceLabel(formData.attendance, enrolment)} murid dapat ...</b></span>}
            </div>
          )}

          {/* AI Content Section */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="space-y-1.5">
              <label className={`text-[9px] font-black text-slate-400 uppercase ml-2 tracking-widest flex items-center gap-2 ${isPendidikanIslam ? 'font-jawi text-lg flex-row-reverse' : ''}`}><PenTool size={12}/> {labels.objective}</label>
              <textarea rows={4} dir={isJawiUI ? "rtl" : "ltr"} className={`w-full p-4 bg-white border border-slate-200 rounded-xl text-xs font-medium outline-none leading-relaxed ${isJawiUI ? 'font-jawi text-2xl' : ''}`} value={formData.objective || ''} onChange={e => handleFieldChange('objective', e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <label className={`text-[9px] font-black text-slate-400 uppercase ml-2 tracking-widest flex items-center gap-2 ${isPendidikanIslam ? 'font-jawi text-lg flex-row-reverse' : ''}`}><Activity size={12}/> {labels.activities}</label>
              <div className="relative">
                <textarea 
                  rows={4} 
                  dir={isJawiUI ? "rtl" : "ltr"}
                  className={`w-full p-4 bg-white border border-slate-200 rounded-xl text-xs font-medium outline-none leading-relaxed ${isJawiUI ? 'font-jawi text-2xl' : ''}`} 
                  value={formData.activities || ''} 
                  onChange={e => handleFieldChange('activities', e.target.value)} 
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <label className={`text-[9px] font-black text-slate-400 uppercase ml-2 tracking-widest flex items-center gap-2 ${isPendidikanIslam ? 'font-jawi text-lg flex-row-reverse' : ''}`}><Layers size={12}/> {labels.bbm}</label>
              <div className="space-y-2">
                <select className="w-full p-3 bg-white border border-slate-200 rounded-xl font-bold text-xs outline-none" value={String(formData.bbm ?? '')} onChange={e => handleFieldChange('bbm', e.target.value)}>
                  {bbmOptions.map(opt => <option key={opt} value={opt}>{opt}</option>)}
                </select>
                {formData.bbm === 'Lain-lain (nyatakan)' && (
                  <input type="text" className={`w-full p-3 bg-blue-50/50 border border-blue-100 rounded-xl font-bold text-xs outline-none ${isJawiUI ? 'font-jawi text-xl' : ''}`} placeholder="Nyatakan BBM..." value={customBbm} onChange={e => setCustomBbm(e.target.value)} />
                )}
              </div>
            </div>
            <div className="space-y-1.5">
              <label className={`text-[9px] font-black text-slate-400 uppercase ml-2 tracking-widest flex items-center gap-2 ${isPendidikanIslam ? 'font-jawi text-lg flex-row-reverse' : ''}`}><MessageSquare size={12}/> {labels.reflection}</label>
              <textarea rows={3} dir={isJawiUI ? "rtl" : "ltr"} className={`w-full p-4 bg-white border border-slate-200 rounded-xl text-xs font-medium outline-none leading-relaxed ${isJawiUI ? 'font-jawi text-2xl' : ''}`} value={formData.reflection || ''} onChange={e => handleFieldChange('reflection', e.target.value)} />
            </div>
          </div>

          {/* Action Buttons */}
          <div className="flex flex-col sm:flex-row gap-3 pt-4 border-t border-slate-100">
            <motion.button 
              type="button" 
              onClick={() => handleSaveDraft('close')} 
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.98 }}
              disabled={draftSaved}
              className={`flex-[2] py-4 rounded-xl font-black text-base shadow-lg transition-all flex items-center justify-center gap-3 relative overflow-hidden ${
                draftSaved ? 'bg-emerald-600 text-white' : 'bg-emerald-500 text-white hover:bg-emerald-600'
              }`}
            >
              <AnimatePresence mode="wait">
                {draftSaved ? (
                  <motion.div 
                    key="saved"
                    initial={{ y: 20, opacity: 0 }}
                    animate={{ y: 0, opacity: 1 }}
                    exit={{ y: -20, opacity: 0 }}
                    className="flex items-center gap-3"
                  >
                    <CheckCircle size={22} className="text-white" />
                    <span>Draf Disimpan!</span>
                  </motion.div>
                ) : (
                  <motion.div 
                    key="save"
                    initial={{ y: -20, opacity: 0 }}
                    animate={{ y: 0, opacity: 1 }}
                    exit={{ y: 20, opacity: 0 }}
                    className="flex items-center gap-3"
                  >
                    <CheckCircle size={18} /> {labels.saveDraft}
                  </motion.div>
                )}
              </AnimatePresence>
              
              {draftSaved && (
                <motion.div 
                  initial={{ scale: 0, opacity: 0 }}
                  animate={{ scale: 4, opacity: 0.2 }}
                  transition={{ duration: 0.5 }}
                  className="absolute inset-0 bg-white rounded-full"
                />
              )}
            </motion.button>
            {embedded && (
              <button
                type="button"
                onClick={() => handleSaveDraft('next')}
                disabled={draftSaved}
                className="flex-1 py-4 rounded-xl font-black text-sm border-2 border-emerald-500 text-emerald-700 bg-white hover:bg-emerald-50 transition-all flex items-center justify-center gap-2 disabled:opacity-50"
                title="Simpan dan terus isi slot seterusnya tanpa keluar"
              >
                <CheckCircle size={16} /> Simpan &amp; Slot Seterusnya
              </button>
            )}
            <motion.button 
              type="button" 
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.98 }}
              onClick={() => setShowPreview(true)} 
              className="flex-1 bg-slate-900 text-white py-4 rounded-xl font-black text-sm hover:bg-slate-800 transition-all flex items-center justify-center gap-2"
            >
              <Eye size={16} /> {labels.preview}
            </motion.button>
          </div>
        </form>
      </div>

      {showPreview && (
        <ERPHPreview 
          erphs={[{ ...formData, bbm: formData.bbm === 'Lain-lain (nyatakan)' ? customBbm : (formData.bbm || '') } as ERPHData]} 
          onBack={() => setShowPreview(false)} 
        />
      )}
    </div>
  );
};

export default ERPHForm;