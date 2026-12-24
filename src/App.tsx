import { db } from "./firebaseConfig";

import { collection, addDoc, serverTimestamp, getDocs, query, where, orderBy, limit, doc, setDoc, writeBatch } from "firebase/firestore";
import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { UserProfile, UserRole, ERPHData, ERPHStatus, MasterData, Resource, WeeklyBundle, AppNotification, ScheduleSlot, DskpDocument, AcademicCalendar, RptDocument, TeacherTimetable, PdpcException, BankRphDocument } from './types';
import { loadTimetable, saveTimetable, DEFAULT_AUTOPILOT } from './services/timetableService';
import { loadAllRpt } from './services/rptService';
import { loadAllBank } from './services/bankService';
import { loadActiveYear, useActiveYear, filterErphsByYear, filterBundlesByYear, pickDocsForYear } from './services/yearService';
import { engineOf } from './services/autoRphGenerate';
import { ObservationDoc, loadObservations, saveObservation, deleteObservation, overlayObservations } from './services/observationService';
import { BundleReviewDoc, loadBundleReviews, loadSignatures, overlayBundles, overlayErphs, parseRphIds, reviewBundlesFs, saveSubmissionFs, cancelBundleFs, dedupeBundles, weekNumOf, isBundleReviewed } from './services/reviewService';
import { runAutoRph } from './services/autoRphRunner';
import { dayNameOf as dayNameOfDate, autoErphId as autoErphIdOf } from './services/autoRphCore';
import { getGeminiKey, applyAttendance } from './services/geminiService';
import { findBankDoc as findBankDocOf, reflectionFor } from './services/dbEngine';
import { incrementalDocs } from './services/fsCache';
import { isFirebaseOnly, gasFetch, ensureActiveYear, loadCloudFromFirebase, saveMasterDataFs, updateTeacherProfileFs } from './services/cloudService';
import { loadFirebaseTeachers, saveFirebaseTeacher, deleteFirebaseTeacher, markTeacherMoved, isMoved, toRegistryRow, NewTeacher, loadRegistryScriptUrl, pushTeacherToSheet } from './services/teacherService';
import { loadExceptions, saveException, deleteException, generateExceptionReflection } from './services/pdpcService';
import { exceptionFor, classSizeKey } from './services/autoRphCore';
import { loadClassSizes, saveClassSize, ClassSize } from './services/classSizeService';
import type { AutoResult } from './services/autoRphGenerate';
import AutoRphTodayCard, { AutoRunState } from './components/AutoRphTodayCard';
import AnnouncementBoard from './components/AnnouncementBoard';
import type { CenterTab } from './components/AutoRphCenter';
import { DEFAULT_MASTER_DATA, WEEKS, sortSubjects } from './constants';
import { loadAllDskp, mergeDskpIntoMasterData } from './services/dskpService';
import { loadCalendar } from './services/calendarService';
import { loadBranding } from './services/brandingService';
import Layout from './components/Layout';
import Register from './components/Register';
import CopyRphModal, { cleanCopy } from './components/CopyRphModal';
import { Loader2 } from 'lucide-react';

const TeacherDashboard = React.lazy(() => import('./components/TeacherDashboard'));
const AdminDashboard = React.lazy(() => import('./components/AdminDashboard'));
const WeeklyERPHEditor = React.lazy(() => import('./components/WeeklyERPHEditor'));
const ERPHPreview = React.lazy(() => import('./components/ERPHPreview'));
const Settings = React.lazy(() => import('./components/Settings'));
const Analysis = React.lazy(() => import('./components/Analysis'));
const Notifications = React.lazy(() => import('./components/Notifications'));
const Timetable = React.lazy(() => import('./components/Timetable'));
const Pencerapan = React.lazy(() => import('./components/Pencerapan'));
const RekodPencerapan = React.lazy(() => import('./components/RekodPencerapan'));
const MasterDataManager = React.lazy(() => import('./components/MasterDataManager'));
const AutoRphCenter = React.lazy(() => import('./components/AutoRphCenter'));

// Tulis ke Firebase di latar belakang — JANGAN tunggu, supaya simpanan ke Google Sheet (sumber utama)
// tidak tersekat bila Firebase lambat atau luar talian.
const fbBackground = (p: Promise<any>) => { p.catch(err => console.error("Firebase (latar belakang) gagal:", err)); };
const GAS_WEB_APP_URL = import.meta.env.VITE_GAS_WEB_APP_URL || "https://script.google.com/macros/s/AKfycbzm6fcZIr8gnraM-oJbADlfq-IV-QL38YJj0cjRkH42yHQn9L6vnm3Om2Q7Mz8ZYtru/exec";
const SECONDARY_GAS_URL = "https://script.google.com/macros/s/AKfycbyqm3_5TxT98s_3ZfaokoqUkbFRVqKLDZLX4wqTz_sTzMiAU3bCwiKbeZA6EjZJ5ffm/exec";

const ADMIN_ORDER = [
  "TEE TIAM CHAI",
  "SITI JAUHARA BINTI JAMIAN",
  "KHAIRINA BT WAHLED @ WALID",
  "MUHAMAD SAFIDZAN BIN SALMAN",
  "MAH NYUK YING",
  "AHMAD NAZRI BIN NORDIN",
  "IZU HANA ZILZA BINTI IMRAN",
  "MOHD FAUZI BIN AHMAD SELO",
  "FAEZAH BINTI BAHARI",
  "SARAVANAN A/L PALANISAMY",
  "NUREMELIA BINTI MOHAMAD RAWAN",
  "MOHD FIRDAUS BIN MOHD JALIL"
].map(name => name.toUpperCase());

const App: React.FC = () => {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [adminUser, setAdminUser] = useState<UserProfile | null>(null);
  const [view, setView] = useState<'DASHBOARD' | 'FORM' | 'ADMIN' | 'REGISTER' | 'PREVIEW' | 'CALENDAR' | 'RPT' | 'ANALYSIS' | 'TEXTBOOKS' | 'DSKP_COLL' | 'CHAT' | 'SETTINGS' | 'TIMETABLE' | 'PENCERAPAN' | 'REKOD_PENCERAPAN' | 'MASTER_DATA_MANAGER' | 'AUTO_RPH'>('REGISTER');
  const [allErphs, setAllErphs] = useState<ERPHData[]>([]);
  const [bundles, setBundles] = useState<WeeklyBundle[]>([]);
  const [masterData, setMasterData] = useState<MasterData>(DEFAULT_MASTER_DATA);
  // --- DSKP dari Firestore (koleksi "dskp") ---
  const [dskpDocs, setDskpDocs] = useState<DskpDocument[]>([]);
  // Minggu untuk dibuka dalam editor, dan minggu untuk difokuskan di senarai RPH selepas simpan/tutup
  const [editorWeek, setEditorWeek] = useState<number | undefined>(undefined);
  const [dashboardFocus, setDashboardFocus] = useState<{ week: number; ts: number } | null>(null);
  // --- Kalendar Akademik (Firestore settings/academicCalendar) ---
  const [academicCalendar, setAcademicCalendar] = useState<AcademicCalendar | null>(null);
  const reloadCalendar = useCallback(async () => {
    try { setAcademicCalendar(await loadCalendar()); }
    catch (e) { console.warn("Gagal memuatkan kalendar akademik:", e); }
  }, []);
  const reloadDskp = useCallback(async () => {
    try { setDskpDocs(await loadAllDskp()); }
    catch (e) { console.warn("Gagal memuatkan DSKP dari Firestore:", e); }
  }, []);
  // masterData (GAS) + DSKP (Firestore). Hanya untuk paparan/borang — JANGAN hantar balik ke GAS.
  const effectiveMasterData = useMemo(() => {
    const merged = mergeDskpIntoMasterData(masterData, dskpDocs);
    return merged === masterData ? masterData : { ...merged, subjects: sortSubjects(merged.subjects) };
  }, [masterData, dskpDocs]);
  const [editingErph, setEditingErph] = useState<ERPHData | null>(null);
  const [copySource, setCopySource] = useState<ERPHData | null>(null);   // Salin RPH → pilih minggu & hari
  const [previewErphs, setPreviewErphs] = useState<ERPHData[]>([]);
  const [syncStatus, setSyncStatus] = useState<'IDLE' | 'SYNCING' | 'OFFLINE'>('IDLE');
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [readNotifIds, setReadNotifIds] = useState<string[]>([]);
  const readNotifIdsRef = useRef<string[]>([]);
  useEffect(() => { readNotifIdsRef.current = readNotifIds; }, [readNotifIds]);

  const [allRegisteredTeachers, setAllRegisteredTeachers] = useState<any[]>(() => {
    const saved = localStorage.getItem('ssemj_registered_teachers');
    return saved ? JSON.parse(saved) : [];
  });
  const [notification, setNotification] = useState<{ message: string, type: 'success' | 'error' | 'info' } | null>(null);
  const [locallyReviewedIds, setLocallyReviewedIds] = useState<Set<string>>(() => {
    const saved = sessionStorage.getItem('ssemj_locally_reviewed');
    return saved ? new Set(JSON.parse(saved)) : new Set();
  });
  const locallyReviewedIdsRef = useRef<Set<string>>(locallyReviewedIds);
  useEffect(() => { locallyReviewedIdsRef.current = locallyReviewedIds; }, [locallyReviewedIds]);

  useEffect(() => {
    sessionStorage.setItem('ssemj_locally_reviewed', JSON.stringify(Array.from(locallyReviewedIds)));
  }, [locallyReviewedIds]);
  const [masterSchedule, setMasterSchedule] = useState<ScheduleSlot[]>(() => {
    const saved = localStorage.getItem('ssemj_master_schedule');
    return saved ? JSON.parse(saved) : [];
  });

  const showNotification = useCallback((message: string, type: 'success' | 'error' | 'info' = 'info') => {
    setNotification({ message, type });
    setTimeout(() => setNotification(null), 5000);
  }, []);

  // ===== RPH AUTOMATIK: Jadual (Firestore timetables/{id}) + RPT (Firestore rpt) =====
  const [rptDocs, setRptDocs] = useState<RptDocument[]>([]);
  // ===== TAHUN PERSEKOLAHAN AKTIF (Admin pilih sekali) + DATABASE SSEMJ (Bank RPH) =====
  const { activeYear, viewYear, isArchive } = useActiveYear();
  const [bankDocs, setBankDocs] = useState<BankRphDocument[]>([]);
  const reloadBank = useCallback(async () => {
    try { setBankDocs(await loadAllBank()); } catch (e) { console.warn('Gagal memuatkan Bank RPH:', e); }
  }, []);
  // RPT & Bank RPH bagi tahun aktif (dokumen tahun lepas digunakan sebagai sandaran sehingga yang baharu dimuat naik)
  const rptForYear = useMemo(() => pickDocsForYear(rptDocs, activeYear), [rptDocs, activeYear]);
  const bankForYear = useMemo(() => pickDocsForYear(bankDocs, activeYear), [bankDocs, activeYear]);
  const yearErphs = useMemo(() => filterErphsByYear(allErphs, viewYear), [allErphs, viewYear]);
  const [timetable, setTimetable] = useState<TeacherTimetable | null>(null);
  const [centerTab, setCenterTab] = useState<CenterTab>('JADUAL');
  const [autoRun, setAutoRun] = useState<AutoRunState>({ running: false, message: '', done: 0, total: 0 });
  const [autoResults, setAutoResults] = useState<AutoResult[]>([]);
  // RPH / slot yang dipadam guru (status DELETED di Firebase) — tidak dipapar & tidak dijana semula oleh AI
  const [deletedErphs, setDeletedErphs] = useState<ERPHData[]>([]);
  // ===== SEMAKAN (Firebase weekly_bundles) — mengatasi status dari Google Sheet =====
  const [fsReviews, setFsReviews] = useState<BundleReviewDoc[]>([]);
  // PdPC tidak dapat dijalankan (kursus, MC, cuti bencana ...) — Firestore pdpc_exceptions
  const [pdpcExceptions, setPdpcExceptions] = useState<PdpcException[]>([]);
  // Bilangan murid kelas — dikongsi semua guru (Firestore class_sizes)
  const [classSizes, setClassSizes] = useState<Record<string, ClassSize>>({});
  const reloadClassSizes = useCallback(async () => {
    try { setClassSizes(await loadClassSizes()); } catch (e) { console.warn('Gagal memuatkan bilangan murid:', e); }
  }, []);
  const reloadPdpc = useCallback(async (u: UserProfile | null) => {
    if (!u) return;
    try { setPdpcExceptions(await loadExceptions(u.id)); } catch (e) { console.warn('Gagal memuatkan PdPC ditunda:', e); }
  }, []);
  const [signatures, setSignatures] = useState<Record<string, string>>({});
  const [overlayTick, setOverlayTick] = useState(0);
  const reloadReviews = useCallback(async (u: UserProfile | null) => {
    if (!u) return;
    try {
      const list = await loadBundleReviews(u.role === UserRole.ADMIN ? { days: 200 } : { teacherId: u.id });
      setSignatures(await loadSignatures(list.map(r => r.signatureId || '')));
      setFsReviews(list);
      setOverlayTick(t => t + 1);
    } catch (e) { console.warn('Gagal memuatkan semakan Firebase:', e); }
  }, []);
  // ===== PENCERAPAN (Firestore observations) — ulasan & tandatangan pemantau =====
  const [observations, setObservations] = useState<ObservationDoc[]>([]);
  const [obsSigs, setObsSigs] = useState<Record<string, string>>({});
  const [pencerapanTarget, setPencerapanTarget] = useState<string | null>(null);
  const reloadObservations = useCallback(async (u: UserProfile | null) => {
    if (!u) return;
    try {
      const list = await loadObservations(u.role === UserRole.ADMIN ? {} : { teacherId: u.id });
      setObsSigs(await loadSignatures(list.map(o => o.signatureId)));
      setObservations(list);
    } catch (e) { console.warn('Gagal memuatkan rekod pencerapan:', e); }
  }, []);
  const reloadRpt = useCallback(async () => {
    try { setRptDocs(await loadAllRpt()); } catch (e) { console.warn('Gagal memuatkan RPT:', e); }
  }, []);

  const handleSaveSchedule = async (schedule: ScheduleSlot[]) => {
    if (!user) return;
    setSyncStatus('SYNCING');
    try {
      await gasFetch(GAS_WEB_APP_URL, {
        method: 'POST',
        mode: 'no-cors',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ 
          logType: "SCHEDULE_SYNC", 
          teacherId: user.id, 
          schedule: JSON.stringify(schedule) 
        })
      });
      setSyncStatus('IDLE');
    } catch (err) {
      setSyncStatus('OFFLINE');
    }
  };
  const [isProcessingBundle, setIsProcessingBundle] = useState(false);
  const [reviewQueue, setReviewQueue] = useState<any[]>([]);
  const [isProcessingQueue, setIsProcessingQueue] = useState(false);
  const hiddenRenderRef = useRef<HTMLDivElement>(null);

  const getDirectImageUrl = (url: string) => {
    if (!url) return "";
    if (url.includes('drive.google.com')) {
      const idMatch = url.match(/\/d\/([^/]+)/) || url.match(/id=([^&]+)/) || url.match(/\/file\/d\/([^/]+)/);
      if (idMatch && idMatch[1]) {
        return `https://lh3.googleusercontent.com/d/${idMatch[1]}`;
      }
    }
    return url;
  };

  // Guru baharu yang didaftarkan Admin di Firebase (digabung dengan senarai Google Sheet)
  const [fsTeachers, setFsTeachers] = useState<NewTeacher[]>([]);
  const reloadFsTeachers = useCallback(async () => {
    try { setFsTeachers(await loadFirebaseTeachers()); } catch (e) { console.warn('Gagal memuatkan guru Firebase:', e); }
  }, []);
  useEffect(() => { reloadFsTeachers(); }, [reloadFsTeachers]);
  const registrySource = useMemo(() => {
    const logins = new Set(allRegisteredTeachers.map((t: any) => String(t.login || t.loginid || t.login_id || t.id || t["LOGIN ID"] || t["Login ID"] || t["ID"] || t["LOGIN"] || "").trim().toLowerCase()));
    // Guru BERPINDAH (ditanda Admin di Firebase) tidak boleh log masuk & tidak disenaraikan
    const moved = new Set(fsTeachers.filter(isMoved).map(t => t.login.trim().toLowerCase()));
    const loginOfRow = (t: any) => String(t.login || t.loginid || t.login_id || t.id || t["LOGIN ID"] || t["Login ID"] || t["ID"] || t["LOGIN"] || "").trim().toLowerCase();
    return [...allRegisteredTeachers.filter((t: any) => !moved.has(loginOfRow(t))),
      ...fsTeachers.filter(t => !isMoved(t) && !logins.has(t.login.trim().toLowerCase())).map(toRegistryRow)];
  }, [allRegisteredTeachers, fsTeachers]);

  const allTeachers = useMemo(() => {
    if (registrySource && registrySource.length > 0) {
      return registrySource
        .map((teacher: any) => {
          // Robust ID/Login detection
          const loginId = String(
            teacher.login || 
            teacher.loginid || 
            teacher.login_id || 
            teacher.id || 
            teacher["LOGIN ID"] || 
            teacher["Login ID"] || 
            teacher["ID"] ||
            teacher["LOGIN"] ||
            teacher["No IC"] ||
            teacher["NO IC"] ||
            teacher.ic ||
            ""
          ).trim();

          // Robust Name detection
          const teacherName = String(
            teacher.namaguru || 
            teacher.nama_guru || 
            teacher.name || 
            teacher["NAMA GURU"] || 
            teacher["Nama Guru"] || 
            teacher["NAMA"] || 
            teacher["Nama"] ||
            teacher["NAMA PENUH"] ||
            teacher["Nama Penuh"] ||
            ""
          ).trim();

          // Robust Department detection
          const department = String(
            teacher.bidang || 
            teacher.department || 
            teacher.unit || 
            teacher["BIDANG"] || 
            teacher["UNIT"] || 
            ""
          ).trim();

          return {
            id: loginId,
            name: teacherName,
            login: loginId,
            ic: teacher.ic || teacher.no_ic || teacher["NO IC"] || "",
            designation: teacher.designation || teacher.jawatan || "Guru",
            password: String(teacher.password || teacher["KATA LALUAN"] || '').trim(),
            subjects: teacher.subjects || [],
            email: teacher.email || teacher.emel || "",
            phone: teacher.phone || teacher.no_tel || "",
            department: department,
            grade: teacher.grade || teacher.gred || "",
            photoUrl: getDirectImageUrl(
              teacher.gambar || 
              teacher.photo || 
              teacher["GAMBAR"] || 
              teacher["Gambar"] || 
              teacher["PHOTO"] || 
              teacher["Photo"] || 
              teacher["URL FOTO"] || 
              teacher["Url Foto"] || 
              ""
            ),
            raw: teacher
          };
        })
        .filter(teacher => teacher.id && teacher.id !== "" && teacher.name && teacher.name !== "")
        .sort((a, b) => {
          const deptA = (a.department || "").trim().toUpperCase();
          const deptB = (b.department || "").trim().toUpperCase();
          
          // "PENTADBIRAN" first
          if (deptA === "PENTADBIRAN" && deptB !== "PENTADBIRAN") return -1;
          if (deptA !== "PENTADBIRAN" && deptB === "PENTADBIRAN") return 1;
          
          if (deptA === "PENTADBIRAN" && deptB === "PENTADBIRAN") {
            const nameA = (a.name || "").trim().toUpperCase();
            const nameB = (b.name || "").trim().toUpperCase();
            
            const indexA = ADMIN_ORDER.indexOf(nameA);
            const indexB = ADMIN_ORDER.indexOf(nameB);
            
            if (indexA !== -1 && indexB !== -1) return indexA - indexB;
            if (indexA !== -1) return -1;
            if (indexB !== -1) return 1;
            
            return nameA.localeCompare(nameB);
          }

          // Then sort by department
          if (deptA < deptB) return -1;
          if (deptA > deptB) return 1;
          
          // Then sort by name
          const nameA = (a.name || "").trim().toUpperCase();
          const nameB = (b.name || "").trim().toUpperCase();
          return nameA.localeCompare(nameB);
        });
    }
    
    // Fallback to bundles if no registered teachers
    const uniqueTeachers = new Map<string, any>();
    bundles.forEach(bundle => {
      const teacherId = String(bundle.teacherId || "").trim();
      const teacherName = String(bundle.teacherName || "").trim();
      
      if (teacherId && !uniqueTeachers.has(teacherId)) {
        uniqueTeachers.set(teacherId, {
          id: teacherId,
          name: teacherName || 'Guru SSEMJ',
          login: teacherId,
          ic: `IC-${teacherId.slice(0, 5).toUpperCase()}`,
          designation: 'Guru',
          subjects: ['Pendidikan Seni Visual'],
          photoUrl: "",
          department: 'Bidang Kesenian',
          raw: bundle
        });
      }
    });
    return Array.from(uniqueTeachers.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [registrySource, registrySource.length > 0 ? null : bundles]);

  const fetchRobust = async (url: string): Promise<any> => {
    const timestamp = Date.now();
    const urlWithCacheBust = `${url}${url.includes('?') ? '&' : '?'}t=${timestamp}`;
    try {
      const directRes = await fetch(urlWithCacheBust, { method: 'GET', redirect: 'follow' });
      if (directRes.ok) {
        const text = await directRes.text();
        try {
          return JSON.parse(text);
        } catch (e) {
          console.warn("Direct fetch returned non-JSON:", text.substring(0, 100));
        }
      }
    } catch (e) { console.warn("Fallback proxy..."); }
    try {
      const proxyUrl = `https://api.allorigins.win/get?url=${encodeURIComponent(urlWithCacheBust)}`;
      const res = await fetch(proxyUrl);
      const data = await res.json();
      const contents = data.contents;
      
      if (!contents) throw new Error("Tiada respon dari pelayan.");
      
      try {
        return typeof contents === 'string' ? JSON.parse(contents) : contents;
      } catch (e) {
        if (typeof contents === 'string' && (contents.includes('<!DOCTYPE') || contents.includes('<html') || contents.includes('Oops'))) {
          throw new Error("Pelayan memulangkan ralat HTML (Mungkin had kuota Google atau skrip tidak aktif).");
        }
        throw new Error("Format data tidak sah.");
      }
    } catch (e: any) { throw new Error(`Sync Cloud Gagal: ${e.message}`); }
  };

  useEffect(() => {
    if (user) {
      const saved = localStorage.getItem(`ssemj_read_notifs_${user.id}`);
      if (saved) {
        setReadNotifIds(JSON.parse(saved));
      } else {
        // Fallback to old key for backward compatibility
        const oldSaved = localStorage.getItem('ssemj_read_notifs');
        if (oldSaved) {
          setReadNotifIds(JSON.parse(oldSaved));
        } else {
          setReadNotifIds([]);
        }
      }
    } else {
      setReadNotifIds([]);
    }
  }, [user]);

  const handleSyncCloud = useCallback(async () => {
    setSyncStatus('SYNCING');
    try {
      // --- START FIREBASE INJECTION (READ PANTAS) ---
      let fbRecords: ERPHData[] = [];
      await ensureActiveYear();
      const fbOnly = isFirebaseOnly();   // tahun ≥ 2027 → Google Sheet lama tidak digunakan
      if (user) {
        try {
          // Cari 30 rekod RPH terbaru milik cikgu dari Firebase
          const q = query(
            collection(db, "erph_records"), 
            where("teacherId", "==", user.id),
            orderBy("createdAt", "desc"),
            limit(fbOnly ? 3000 : 500)
          );
          // Berperingkat: muat penuh sekali, seterusnya hanya RPH yang berubah (indeks: teacherId + updatedAt)
          const docsLoaded = await incrementalDocs(`erph_${user.id}`, q,
            ({ ts }) => query(collection(db, "erph_records"), where("teacherId", "==", user.id), where("updatedAt", ">", ts)));
          const fbData = docsLoaded.map(doc => ({ ...doc.data() } as ERPHData));
          
          if (fbData.length > 0) {
            // Tapis yang status DELETED (supaya selari dengan logik GAS cikgu)
            fbRecords = fbData;
            setDeletedErphs(fbData.filter(e => (e as any).status === 'DELETED'));
            const activeFbData = fbData.filter(e => (e as any).status !== 'DELETED');
            setAllErphs(activeFbData);
            console.log("🚀 Data Firebase berjaya dimuatkan!");
          }
        } catch (fbErr) {
          console.warn("⚠️ Firebase Read Gagal, teruskan dengan GAS:", fbErr);
        }
      }
      // --- END FIREBASE INJECTION ---

      const data: any = fbOnly
        ? await loadCloudFromFirebase({ isAdmin: user?.role === UserRole.ADMIN, userId: user?.id, legacyGasUrl: GAS_WEB_APP_URL })
        : await fetchRobust(GAS_WEB_APP_URL);
      const secondaryData = fbOnly ? null : await fetchRobust(SECONDARY_GAS_URL).catch(() => null);

      if (data && data.status === "success") {
        if (data.masterData) {
          if (data.masterData.resources) {
            const uniqueMap = new Map();
            data.masterData.resources.forEach((r: any) => uniqueMap.set(r.id, r));
            data.masterData.resources = Array.from(uniqueMap.values());
          }
          data.masterData.notifications = data.masterData.notifications || [];
          setMasterData({
            ...DEFAULT_MASTER_DATA,
            ...data.masterData,
            subjects: sortSubjects(data.masterData.subjects && data.masterData.subjects.length > 0 ? data.masterData.subjects : DEFAULT_MASTER_DATA.subjects),
            // Hierarki kosong ({}) adalah sah — bermakna DSKP lama telah dikosongkan oleh Admin
            hierarchy: data.masterData.hierarchy && typeof data.masterData.hierarchy === 'object' ? data.masterData.hierarchy : {},
            classes: data.masterData.classes && Object.keys(data.masterData.classes).length > 0 ? data.masterData.classes : DEFAULT_MASTER_DATA.classes,
            resources: data.masterData.resources || DEFAULT_MASTER_DATA.resources,
            dskpLinks: data.masterData.dskpLinks || DEFAULT_MASTER_DATA.dskpLinks
          });
        }
        if (data.erphs) {
          // Gabung: rekod Google Sheet + rekod Firebase yang belum sampai ke Sheet (cth RPH auto-jana Cloud Function)
          const merged = new Map<string, ERPHData>();
          (data.erphs as ERPHData[]).forEach(e => merged.set(e.id, e));
          fbRecords.forEach(e => { if (!merged.has(e.id)) merged.set(e.id, e); else if ((e as any).status === 'DELETED') merged.set(e.id, e); });
          const activeErphs = Array.from(merged.values()).filter((e: ERPHData) => (e as any).status !== 'DELETED');
          setAllErphs(activeErphs);
        }
        
        let registry: any[] = [];
        let maxScore = -1;
        const scanForRegistry = (obj: any, depth = 0) => {
          if (!obj || typeof obj !== 'object' || depth > 3) return;
          for (const key in obj) {
            const val = obj[key];
            if (Array.isArray(val) && val.length > 0) {
              let score = 0;
              const sample = val[0];
              if (typeof sample === 'object' && sample !== null) {
                const keys = Object.keys(sample).map(k => k.toLowerCase());
                if (keys.some(k => k.includes('nama') || k.includes('name'))) score += 10;
                if (keys.some(k => k.includes('login') || k.includes('id') || k.includes('ic'))) score += 5;
                if (keys.some(k => k.includes('bidang') || k.includes('dept') || k.includes('unit'))) score += 3;
                if (key.toLowerCase().includes('registry')) score += 20;
                if (key.toLowerCase().includes('teacher')) score += 15;
                if (key.toLowerCase().includes('guru')) score += 15;
                if (score > maxScore) { maxScore = score; registry = val; }
              }
            } else if (typeof val === 'object' && val !== null) {
              scanForRegistry(val, depth + 1);
            }
          }
        };
        if (fbOnly) {
          registry = data.userRegistry || [];   // Firebase teachers (gagal dimuat → kekalkan senarai cache)
        } else scanForRegistry(data);

        if (registry && registry.length > 0) {
          setAllRegisteredTeachers(registry);
          localStorage.setItem('ssemj_registered_teachers', JSON.stringify(registry));
          if (user && user.role === UserRole.GURU) {
            const freshData = registry.find((t: any) => {
              const tid = String(t.id || t.login || t.loginid || t.login_id || t["LOGIN ID"] || t["Login ID"] || t["ID"] || t["LOGIN"] || t["No IC"] || t["NO IC"] || t.ic || "").trim().toLowerCase();
              return tid === String(user.id || "").trim().toLowerCase();
            });
            if (freshData) {
              const department = String(freshData.bidang || freshData.department || freshData.unit || freshData["BIDANG"] || freshData["UNIT"] || user.department || "").trim();
              const updatedUser: UserProfile = {
                ...user,
                name: String(freshData.namaguru || freshData.nama_guru || freshData.name || freshData["NAMA GURU"] || freshData["Nama Guru"] || freshData["NAMA"] || freshData["Nama"] || freshData["NAMA PENUH"] || freshData["Nama Penuh"] || user.name).trim(),
                email: freshData.email || freshData.emel || user.email || "",
                phone: freshData.phone || freshData.no_tel || user.phone || "",
                department: department,
                grade: freshData.grade || freshData.gred || user.grade || "",
                photoUrl: getDirectImageUrl(freshData.gambar || freshData.photo || freshData["GAMBAR"] || freshData["Gambar"] || freshData["PHOTO"] || freshData["Photo"] || freshData["URL FOTO"] || freshData["Url Foto"] || user.photoUrl || "")
              };
              if (JSON.stringify(updatedUser) !== JSON.stringify(user)) {
                setUser(updatedUser);
                localStorage.setItem('ssemj_user', JSON.stringify(updatedUser));
              }
            }
          }
        }
        if (data.schedules) {
          // If the cloud has schedules, merge or overwrite local ones
          // For "Individu", we might want to keep other teachers' schedules if they were already there
          // but prioritize cloud data for the current user
          const cloudSchedules: ScheduleSlot[] = data.schedules;
          setMasterSchedule(prev => {
            const otherTeachersSchedules = prev.filter(s => s.teacherId !== user?.id);
            const myCloudSchedules = cloudSchedules.filter(s => s.teacherId === user?.id);
            const next = [...otherTeachersSchedules, ...myCloudSchedules];
            localStorage.setItem('ssemj_master_schedule', JSON.stringify(next));
            return next;
          });
        }

        if (data.notifications) {
          // Sort notifications: latest first with robust date parsing
          const sortedNotifications = data.notifications
            .filter((n: AppNotification) => !n.recipientId || n.recipientId === user?.id)
            .map((n: AppNotification) => {
              const stableId = `${n.timestamp}_${n.senderId}`;
              return {
                ...n,
                read: n.read || readNotifIds.includes(n.id) || readNotifIds.includes(stableId)
              };
            })
            .sort((a: AppNotification, b: AppNotification) => {
              const timeA = new Date(a.timestamp).getTime();
              const timeB = new Date(b.timestamp).getTime();
              if (isNaN(timeA) && isNaN(timeB)) return 0;
              if (isNaN(timeA)) return 1;
              if (isNaN(timeB)) return -1;
              return timeB - timeA;
            });
          setNotifications(sortedNotifications);
        }
        
        if (data.bundles || (secondaryData && secondaryData.bundles)) {
          const bundleMap = new Map<string, WeeklyBundle>();
          const allBundles = [...(data.bundles || []), ...(secondaryData?.bundles || [])];
          
          for (const bundle of allBundles) {
            // Check if this bundle is in our local "just reviewed" cache
            const isLocallyReviewed = locallyReviewedIds.has(bundle.id_minggu);
            const effectiveStatus = isLocallyReviewed ? 'DISEMAK' : bundle.status_proses;
            
            // If the server finally caught up, we can remove it from local cache
            if (isLocallyReviewed && bundle.status_proses === 'DISEMAK') {
              setLocallyReviewedIds(prev => {
                const next = new Set(prev);
                next.delete(bundle.id_minggu);
                return next;
              });
            }

            const existing = bundleMap.get(bundle.id_minggu);
            if (!existing) {
              bundleMap.set(bundle.id_minggu, { ...bundle, status_proses: effectiveStatus });
            } else {
              // Priority: linkPdfSelesai > DISEMAK > newer timestamp
              const hasLink = bundle.linkPdfSelesai && bundle.linkPdfSelesai.trim() !== "";
              const existingHasLink = existing.linkPdfSelesai && existing.linkPdfSelesai.trim() !== "";

              if (hasLink && !existingHasLink) {
                bundleMap.set(bundle.id_minggu, { ...bundle, status_proses: effectiveStatus });
              } else if (effectiveStatus === 'DISEMAK' && existing.status_proses !== 'DISEMAK') {
                bundleMap.set(bundle.id_minggu, { ...bundle, status_proses: effectiveStatus });
              } else if (effectiveStatus === existing.status_proses) {
                if (new Date(bundle.timestamp) > new Date(existing.timestamp)) {
                  bundleMap.set(bundle.id_minggu, { ...bundle, status_proses: effectiveStatus });
                }
              }
            }
          }

          const processedBundles = Array.from(bundleMap.values()).map((b: WeeklyBundle) => ({
            ...b,
            activePdfUrl: b.linkPdfSelesai && b.linkPdfSelesai.trim() !== "" 
              ? b.linkPdfSelesai 
              : (b.jana_url || b.pdfBase64)
          }));
          setBundles(dedupeBundles(processedBundles));   // satu hantaran bagi setiap guru + minggu
        }
        setSyncStatus('IDLE');
        reloadReviews(user);   // semakan Firebase digabung SELEPAS data Google Sheet
      } else {
        console.error("Sync returned non-success status:", data);
        setSyncStatus('OFFLINE');
      }
    } catch (error: any) { 
      console.error("Sync Error:", error);
      setSyncStatus('OFFLINE'); 
    }
  }, [user, readNotifIds, locallyReviewedIds, reloadReviews]);

  useEffect(() => {
    const savedUser = localStorage.getItem('ssemj_user');
    if (savedUser) {
      const parsedUser = JSON.parse(savedUser);
      setUser(parsedUser);
      setView(parsedUser.role === UserRole.ADMIN ? 'ADMIN' : 'DASHBOARD');
    }
    
    // Groq telah dibuang — bersihkan kunci lama
    try { localStorage.removeItem('groq_api_key'); } catch { /* abaikan */ }
  }, []);

  // Segerak SEKALI bagi setiap log masuk (bukan setiap kali fungsi dicipta semula — jimat kuota bacaan Firestore)
  const syncRef = useRef(handleSyncCloud);
  syncRef.current = handleSyncCloud;
  useEffect(() => {
    syncRef.current();
  }, [user?.id]);

  // Logo & nama sekolah (dipaparkan juga di halaman log masuk)
  useEffect(() => { loadBranding(); }, []);

  useEffect(() => {
    if (user) { loadActiveYear(); reloadDskp(); reloadCalendar(); reloadRpt(); reloadBank(); reloadReviews(user); reloadPdpc(user); reloadClassSizes(); reloadObservations(user); }   // hantaran/semakan Firebase tidak bergantung pada Google Sheet
  }, [user?.id, reloadDskp, reloadCalendar, reloadRpt, reloadBank, reloadReviews, reloadPdpc, reloadClassSizes, reloadObservations]);

  // Gabung pencerapan ke RPH setiap kali senarai RPH dimuat semula (overlay tidak mengubah apa-apa jika sudah sama)
  useEffect(() => {
    if (!observations.length) return;
    setAllErphs(prev => overlayObservations(prev, observations, obsSigs));
  }, [allErphs, observations, obsSigs]);

  // Muat jadual waktu guru dari Firestore; jika tiada, guna jadual lama (localStorage / Google Sheet)
  useEffect(() => {
    if (!user) { setTimetable(null); return; }
    let cancelled = false;
    const fallback = (): TeacherTimetable => ({
      teacherId: user.id, teacherName: user.name, autoPilot: { ...DEFAULT_AUTOPILOT },
      slots: masterSchedule.filter(s => s.teacherId === user.id),
    });
    loadTimetable(user.id)
      .then(tt => { if (!cancelled) setTimetable(tt && tt.slots.length ? tt : { ...fallback(), autoPilot: tt?.autoPilot || fallback().autoPilot }); })
      .catch(() => { if (!cancelled) setTimetable(fallback()); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  // Jadual lama dari Google Sheet tiba selepas jadual Firestore (kosong) → guna jadual lama
  useEffect(() => {
    if (!user || !timetable || timetable.updatedAt || timetable.slots.length) return;
    const mine = masterSchedule.filter(s => s.teacherId === user.id);
    if (mine.length) setTimetable(tt => tt && { ...tt, slots: mine });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [masterSchedule, timetable?.updatedAt]);

  /** Option A (Jana AI) / Option B (Database RPH2027) — dipilih guru dalam borang RPH */
  const handleEngineChange = async (engine: 'DATABASE' | 'GEMINI') => {
    if (!user) return;
    const base: TeacherTimetable = timetable || { teacherId: user.id, teacherName: user.name, slots: [], autoPilot: { ...DEFAULT_AUTOPILOT } };
    const next: TeacherTimetable = { ...base, autoPilot: { ...base.autoPilot, engine } };
    setTimetable(next);
    try { await saveTimetable(next); } catch (e) { console.warn('Gagal simpan pilihan sumber RPH:', e); }
  };

  const handleSaveTimetable = async (tt: TeacherTimetable) => {
    if (!user) return;
    const next = { ...tt, teacherId: user.id, teacherName: user.name, slots: tt.slots.map(s => ({ ...s, teacherId: user.id })) };
    await saveTimetable(next);
    // Kongsi bilangan murid setiap kelas dengan semua guru (hanya yang berubah)
    const seenKeys = new Set<string>();
    const updates: ClassSize[] = [];
    for (const sl of next.slots) {
      const n = Number(sl.studentCount);
      if (!(n > 0) || !sl.classTitle || /^\s*pengurusan\s*$/i.test(sl.subject)) continue;
      const k = classSizeKey(sl.className, sl.classTitle);
      if (seenKeys.has(k)) continue; seenKeys.add(k);
      // Simpan hanya jika kelas belum didaftarkan, atau guru MENUKAR nilainya (bukan nilai lama dalam jadual)
      const prev = (timetable?.slots || []).find(p => classSizeKey(p.className, p.classTitle) === k)?.studentCount;
      if (!classSizes[k] || (Number(prev) !== n && classSizes[k].count !== n)) updates.push(await saveClassSize(sl.className, sl.classTitle, n, user.name));
    }
    if (updates.length) setClassSizes(prev => ({ ...prev, ...Object.fromEntries(updates.map(u => [u.key, u])) }));
    setTimetable({ ...next, updatedAt: new Date().toISOString() });
    // Selaraskan dengan jadual sedia ada (editor mingguan & Google Sheet)
    setMasterSchedule(prev => {
      const merged = [...prev.filter(s => s.teacherId !== user.id), ...next.slots];
      localStorage.setItem('ssemj_master_schedule', JSON.stringify(merged));
      return merged;
    });
    handleSaveSchedule(next.slots);
    showNotification('✅ Jadual waktu disimpan ke Firebase', 'success');
  };

  // ===== PdPC TIDAK DAPAT DIJALANKAN: simpan + kemas kini refleksi RPH dalam julat tarikh =====
  const handleSavePdpc = async (input: { startDate: string; endDate: string; reason: string; detail: string; slotIds: string[] }) => {
    if (!user) return;
    const reflectionText = await generateExceptionReflection(input.reason, input.detail, input.startDate, input.endDate);
    const saved = await saveException({ ...input, teacherId: user.id, teacherName: user.name, reflectionText });
    const nextList = [saved, ...pdpcExceptions.filter(x => x.id !== saved.id)];
    setPdpcExceptions(nextList);
    // RPH sedia ada dalam julat tarikh → refleksi diganti secara automatik
    const mySlots = timetable?.slots || masterSchedule.filter(s => s.teacherId === user.id);
    const affected = allErphs.filter(e => String(e.teacherId).toLowerCase() === String(user.id).toLowerCase() && e.date >= saved.startDate && e.date <= saved.endDate)
      .filter(e => {
        if (!saved.slotIds?.length) return true;
        const sl = mySlots.find(s => String(s.day).toUpperCase() === String(e.day).toUpperCase() && s.startTime === e.startTime);
        return !!sl && saved.slotIds.includes(sl.id);
      });
    for (const e of affected) await saveErphQuiet({ ...e, reflection: saved.reflectionText, pdpcExceptionId: saved.id });
    showNotification(`✅ Direkod: ${affected.length} RPH dikemas kini. RPH baharu dalam tarikh ini akan diisi refleksi secara automatik.`, 'success');
    return saved;
  };
  const handleDeletePdpc = async (id: string) => {
    await deleteException(id);
    setPdpcExceptions(prev => prev.filter(x => x.id !== id));
    showNotification('Rekod PdPC ditunda dipadam.', 'info');
  };

  // Simpan RPH auto-jana: Firebase (ditunggu) + Google Sheet, tanpa sync penuh setiap rekod
  const saveErphQuiet = async (data: ERPHData) => {
    setAllErphs(prev => {
      const updated = prev.filter(e => e.id !== data.id);
      updated.push(data);
      return updated;
    });
    try { await setDoc(doc(db, "erph_records", data.id), { ...data, createdAt: serverTimestamp(), updatedAt: serverTimestamp(), source: "Auto_RPH_AI" }); }
    catch (e) { console.error("FB auto-RPH gagal:", e); }
    const { reviewSignature, ...payloadData } = data;
    gasFetch(GAS_WEB_APP_URL, {
      method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ ...payloadData, logType: "RPH_RECORD" })
    }).catch(() => {});
  };

  // ---- Isi refleksi yang kosong (RPH lama) dari Database RPH2027 ----
  const missingReflections = useMemo(() => !user ? [] : allErphs.filter(e => e.teacherId === user.id
    && !String(e.reflection || '').trim() && !e.pdpcExceptionId && e.status !== ERPHStatus.REVIEWED
    && String(e.status) !== 'DELETED' && !/pengurusan/i.test(e.subject || '')), [allErphs, user?.id]);
  const [fillingRefl, setFillingRefl] = useState(false);
  const handleFillReflections = async () => {
    if (!missingReflections.length) { showNotification('Semua RPH anda sudah ada refleksi.', 'info'); return; }
    if (!window.confirm(`Isi refleksi untuk ${missingReflections.length} RPH yang tiada refleksi (dari Database RPH2027)? RPH yang sudah disemak tidak diubah.`)) return;
    setFillingRefl(true);
    let n = 0;
    try {
      for (const e of missingReflections) {
        const enrol = Number(e.enrolment) || classSizes[classSizeKey(e.className, e.classTitle)]?.count || undefined;
        const r = reflectionFor(findBankDocOf(bankForYear, e.subject, e.className), e, enrol);
        if (!r) continue;
        const lang = (e.language as any) || 'BM';
        await saveErphQuiet({ ...e, reflection: applyAttendance(r, lang, e.attendance, enrol), enrolment: enrol || e.enrolment });
        n++;
      }
      showNotification(`✅ Refleksi diisi untuk ${n} RPH.`, 'success');
    } catch (err: any) { showNotification('Gagal mengisi refleksi: ' + (err?.message || err), 'error'); }
    finally { setFillingRefl(false); }
  };

  const allErphsRef = useRef<ERPHData[]>([]);
  useEffect(() => { allErphsRef.current = allErphs; }, [allErphs]);
  const autoRunningRef = useRef(false);
  const deletedErphsRef = useRef<ERPHData[]>([]);
  useEffect(() => { deletedErphsRef.current = deletedErphs; }, [deletedErphs]);
  const autoStopRef = useRef(false);
  const stopAuto = () => { autoStopRef.current = true; setAutoRun(r => ({ ...r, message: 'Menghentikan... (menunggu kelas semasa)' })); };

  const runAuto = useCallback(async (mode: 'AUTO_24J' | 'TRIGGER' | 'WEEK', date?: string, regenerate = false) => {
    if (!user || !timetable || autoRunningRef.current) return;
    if (isArchive) { if (mode !== 'AUTO_24J') showNotification(`Paparan arkib ${viewYear} — tukar ke tahun ${activeYear} untuk menjana RPH.`, 'info'); return; }
    if (!timetable.slots.length) { if (mode === 'TRIGGER') showNotification('Sila rekod jadual waktu dahulu.', 'error'); return; }
    autoRunningRef.current = true;
    autoStopRef.current = false;
    setAutoRun({ running: true, message: 'Menyediakan...', done: 0, total: 0 });
    try {
      const report = await runAutoRph({
        mode, date, regenerateAutoDrafts: regenerate,
        teacherId: user.id, teacherName: user.name,
        slots: timetable.slots, settings: timetable.autoPilot, calendar: academicCalendar,
        rptDocs: rptForYear, bankDocs: bankForYear, year: activeYear || undefined,
        dskpDocs, erphs: [...allErphsRef.current, ...deletedErphsRef.current],
        exceptions: pdpcExceptions,
        classSizes,
        save: saveErphQuiet,
        shouldStop: () => autoStopRef.current,
        onProgress: (message, done, total) => setAutoRun({ running: true, message, done, total }),
      });
      setAutoResults(report.results);
      if (report.created > 0) showNotification(`${engineOf(timetable.autoPilot) === 'DATABASE' ? '📚' : '🤖'} ${report.created} RPH dijana ${engineOf(timetable.autoPilot) === 'DATABASE' ? 'dari Database RPH2027' : 'oleh Gemini AI'}${report.skipped ? ` • ${report.skipped} dilangkau` : ''}`, 'success');
      else if (autoStopRef.current) showNotification('Penjanaan dihentikan. Guru boleh jana secara manual.', 'info');
      else if (mode !== 'AUTO_24J') {
        const why = report.results.find(r => r.status === 'SKIPPED' || r.status === 'ERROR')?.message;
        showNotification(report.results.every(r => r.status === 'EXISTS') && report.results.length ? 'Semua RPH tarikh ini sudah tersedia.' : `Tiada RPH dijana. ${why || ''}`, 'info');
      }
    } catch (e: any) {
      if (mode !== 'AUTO_24J') showNotification(e.message || 'Gagal menjana RPH', 'error');
      console.warn('Auto-RPH:', e);
    } finally {
      autoRunningRef.current = false;
      setAutoRun({ running: false, message: '', done: 0, total: 0 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, timetable, academicCalendar, rptForYear, bankForYear, activeYear, isArchive, viewYear, dskpDocs, pdpcExceptions, classSizes]);

  // Auto-jana 24 jam sebelum kelas: semasa aplikasi dibuka & setiap 30 minit
  const runAutoRef = useRef(runAuto);
  useEffect(() => { runAutoRef.current = runAuto; }, [runAuto]);
  const autoReady = !!(user && user.role === UserRole.GURU && !adminUser && timetable?.autoPilot.enabled && timetable.slots.length && academicCalendar);
  useEffect(() => {
    if (!autoReady || isArchive || (engineOf(timetable?.autoPilot) === 'GEMINI' && !getGeminiKey())) return;
    const first = setTimeout(() => runAutoRef.current('AUTO_24J'), 10000);
    const every = setInterval(() => runAutoRef.current('AUTO_24J'), 30 * 60 * 1000);
    // Bila guru kembali ke tab/aplikasi (cth buka telefon) → semak semula serta-merta
    let lastVis = 0;
    const onVis = () => { if (document.visibilityState === 'visible' && Date.now() - lastVis > 5 * 60 * 1000) { lastVis = Date.now(); runAutoRef.current('AUTO_24J'); } };
    document.addEventListener('visibilitychange', onVis);
    return () => { clearTimeout(first); clearInterval(every); document.removeEventListener('visibilitychange', onVis); };
  }, [autoReady, user?.id, isArchive, timetable?.autoPilot.engine]);

  useEffect(() => {
    const hasUnappliedRead = notifications.some(n => {
      const stableId = `${n.timestamp}_${n.senderId}`;
      return !n.read && (readNotifIds.includes(n.id) || readNotifIds.includes(stableId));
    });
    if (hasUnappliedRead) {
      setNotifications(prev => prev.map(n => {
        const stableId = `${n.timestamp}_${n.senderId}`;
        return {
          ...n,
          read: n.read || readNotifIds.includes(n.id) || readNotifIds.includes(stableId)
        };
      }));
    }
  }, [notifications, readNotifIds]);
  
  const handleSaveERPH = async (data: ERPHData) => {
    setAllErphs(prev => {
      const updated = [...prev];
      const idx = updated.findIndex(e => e.id === data.id);
      if (idx > -1) updated[idx] = data; else updated.push(data);
      return updated;
    });
    setSyncStatus('SYNCING');

    try {
      // 1. Simpan ke Firebase (Laju)
      try {
        // Guna ID RPH sebagai ID dokumen supaya tiada rekod berganda bila disunting
        const { observationSignature: _obsSig, ...fbData } = data;
        fbBackground(setDoc(doc(db, "erph_records", data.id), {
          ...fbData,
          createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
          source: "Firebase_Web"
        }));
      } catch (fbErr) { console.error("FB Save Gagal:", fbErr); }

      // 2. Simpan ke Google Sheets (GAS)
      const { reviewSignature, observationSignature, ...payloadData } = data;
      await gasFetch(GAS_WEB_APP_URL, {
        method: 'POST', 
        mode: 'no-cors', 
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ ...payloadData, logType: "RPH_RECORD" })
      });

      setSyncStatus('IDLE');
      setTimeout(handleSyncCloud, 1500);
    } catch (err) { setSyncStatus('OFFLINE'); }
  };

  // --- SIMPAN BANYAK RPH SEKALI GUS (cth salin RPH minggu lepas) ---
  const handleSaveERPHBatch = async (list: ERPHData[]) => {
    if (list.length === 0) return;
    setAllErphs(prev => {
      const map = new Map(prev.map(e => [e.id, e]));
      list.forEach(d => map.set(d.id, d));
      return Array.from(map.values());
    });
    setSyncStatus('SYNCING');
    try {
      for (const data of list) {
        fbBackground(setDoc(doc(db, "erph_records", data.id), { ...data, createdAt: serverTimestamp(), updatedAt: serverTimestamp(), source: "Salin_Minggu_Lepas" }));
        const { reviewSignature, ...payloadData } = data;
        await gasFetch(GAS_WEB_APP_URL, {
          method: 'POST', mode: 'no-cors',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ ...payloadData, logType: "RPH_RECORD" })
        });
        await new Promise(r => setTimeout(r, 400)); // elak had serentak Google Apps Script
      }
      setSyncStatus('IDLE');
      showNotification(`✅ ${list.length} RPH disalin ke minggu ini (status Draf)`, 'success');
      setTimeout(handleSyncCloud, 2500);
    } catch (err) {
      console.error("Batch save error:", err);
      setSyncStatus('OFFLINE');
      showNotification('Sebahagian RPH gagal disimpan. Cuba lagi.', 'error');
    }
  };

  /** Padam slot jadual untuk satu tarikh (tiada RPH) — simpan "batu nisan" supaya AI tidak menjananya. */
  const handleSkipSlot = async (data: ERPHData) => {
    if (!user) return;
    const id = autoErphIdOf(user.id, data.date, data.startTime, data.classTitle || '', data.subject);
    const tomb = { ...data, id, teacherId: user.id, teacherName: user.name, status: 'DELETED' } as any as ERPHData;
    setDeletedErphs(prev => [...prev.filter(e => e.id !== id), tomb]);
    try { await setDoc(doc(db, "erph_records", id), { ...tomb, deletedAt: serverTimestamp(), createdAt: serverTimestamp(), updatedAt: serverTimestamp(), source: "Padam_Slot" }); }
    catch (e) { console.error("Padam slot gagal:", e); }
    showNotification('Slot dipadam untuk tarikh ini', 'info');
  };

  const handleDeleteERPH = async (id: string) => {
    const erphToDelete = allErphs.find(e => e.id === id);
    if (!erphToDelete) return;
    setDeletedErphs(prev => [...prev.filter(e => e.id !== id), { ...erphToDelete, status: 'DELETED' } as any]);
    // RPH manual bagi slot jadual: tanda juga ID automatik supaya AI tidak menjana semula slot ini
    if (user && !String(id).startsWith('AUTO_') && erphToDelete.date && erphToDelete.startTime) handleSkipSlot(erphToDelete);

    const updated = allErphs.filter(e => e.id !== id);
    setAllErphs(updated);
    setSyncStatus('SYNCING');

    try {
      try {
        fbBackground(setDoc(doc(db, "erph_records", erphToDelete.id), { 
          ...erphToDelete, 
          status: 'DELETED', 
          deletedAt: serverTimestamp(),
          createdAt: serverTimestamp(), updatedAt: serverTimestamp()
        }));
      } catch (fbErr) { console.error("FB Delete Gagal:", fbErr); }

      await gasFetch(GAS_WEB_APP_URL, {
        method: 'POST', mode: 'no-cors', 
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ ...erphToDelete, status: 'DELETED', logType: "RPH_RECORD" })
      });
      setSyncStatus('IDLE');
      setTimeout(handleSyncCloud, 1500);
    } catch (err) { setSyncStatus('OFFLINE'); }
  };



  // ===== Tapisan hantaran: satu hantaran aktif bagi setiap minggu =====
  const submittingRef = useRef(false);
  const myBundlesForWeek = (week: number) => bundles.filter(b =>
    weekNumOf(b.week) === Number(week) && (
      String(b.teacherId || '').trim().toLowerCase() === String(user?.id || '').trim().toLowerCase() ||
      String(b.teacherName || '').trim().toLowerCase() === String(user?.name || '').trim().toLowerCase()));
  const isReviewedBundle = isBundleReviewed;

  /** Batal (tarik balik) hantaran yang belum disemak → RPH kembali ke Draf. */
  const handleCancelBundle = async (b: WeeklyBundle, silent = false, force = false) => {
    if (!user) return;
    if (!force && isReviewedBundle(b)) { showNotification('Hantaran ini sudah disemak dan tidak boleh dibatalkan.', 'error'); return; }
    const ids = bundleRphIdsOf(b);
    try {
      const at = await cancelBundleFs(b, ids, user.id);
      setFsReviews(prev => [...prev.filter(r => r.id_minggu !== b.id_minggu), {
        id_minggu: b.id_minggu, teacherId: b.teacherId || user.id, teacherName: b.teacherName || user.name, week: b.week,
        rphIds: JSON.stringify(ids), status_proses: 'DIBATALKAN', timestamp: b.timestamp, fsUpdatedAt: at,
      }]);
      setBundles(prev => prev.filter(x => x.id_minggu !== b.id_minggu));
      setAllErphs(prev => prev.map(e => ids.includes(e.id) && e.status !== ERPHStatus.REVIEWED ? { ...e, status: ERPHStatus.DRAFT } : e));
      // Isnin minggu hadapan yang ikut hantaran ini → boleh dihantar semula
      const w = weekNumOf(b.week);
      allErphs.filter(e => ids.includes(e.id) && Number(e.bundledInWeek) === w).forEach(e => saveErphQuiet({ ...e, bundledInWeek: 0, status: ERPHStatus.DRAFT }));
      setOverlayTick(t => t + 1);
      if (!silent) showNotification(`↩️ Hantaran ${b.week} dibatalkan. RPH kembali ke Draf — sunting & hantar semula.`, 'success');
    } catch (e: any) {
      showNotification('Gagal membatalkan hantaran: ' + (e?.message || e), 'error');
      throw e;
    }
  };

  const handleBulkSubmitWeek = async (week: number, _pdfIgnored?: string) => {
    if (!user) return;
    if (submittingRef.current) return;              // elak klik berganda
    const mine = (r: { teacherId?: string; teacherName?: string }) =>
      String(r.teacherId || '').trim().toLowerCase() === String(user.id || '').trim().toLowerCase() ||
      String(r.teacherName || '').trim().toLowerCase() === String(user.name || '').trim().toLowerCase();

    // 1) FIREBASE = sumber utama: hantaran aktif bagi minggu ini
    const fsWeek = fsReviews.filter(r => mine(r) && weekNumOf(r.week) === Number(week) && r.status_proses !== 'DIBATALKAN');
    const fsReviewed = fsWeek.find(r => r.status_proses === 'DISEMAK');
    if (fsReviewed) {
      showNotification(`Minggu ${week} sudah DISEMAK oleh ${fsReviewed.reviewedBy || 'pentadbir'}. Hantaran semula tidak dibenarkan.`, 'error');
      return;
    }
    // 2) Rekod LAMA dari Google Sheet (sebelum Firebase) — tidak menyekat, guru boleh gantikan
    const legacy = myBundlesForWeek(week).filter(b => !fsReviews.some(r => r.id_minggu === b.id_minggu));
    const toReplace: WeeklyBundle[] = [
      ...fsWeek.map(r => bundles.find(b => b.id_minggu === r.id_minggu) || ({
        id_minggu: r.id_minggu, teacherId: r.teacherId, teacherName: r.teacherName, week: r.week, rphIds: r.rphIds,
        status_proses: r.status_proses, status: r.status_proses, timestamp: r.timestamp || '', jana_url: '',
      } as WeeklyBundle)),
      ...legacy,
    ];
    if (toReplace.length > 0) {
      const legacyReviewed = legacy.some(isReviewedBundle);
      const msg = legacyReviewed
        ? `Rekod lama (Google Sheet) menunjukkan Minggu ${week} pernah dihantar/disemak.\n\nGantikan dengan hantaran baharu di Firebase?`
        : `Minggu ${week} sudah dihantar dan sedang menunggu semakan.\n\nBatalkan hantaran lama dan hantar versi terkini?`;
      if (!window.confirm(msg)) return;
      submittingRef.current = true;
      try { for (const b of toReplace) await handleCancelBundle(b, true, true); }
      catch { submittingRef.current = false; return; }
    }
    submittingRef.current = true;
    const weekRPHs = weekBundleRphs(week);   // Isnin → Isnin minggu hadapan
    if (weekRPHs.length === 0) { submittingRef.current = false; return; }
    // Tandakan Isnin minggu hadapan sebagai sudah dihantar bersama minggu ini
    weekRPHs.filter(e => Number(e.week) === Number(week) + 1).forEach(e => { saveErphQuiet({ ...e, bundledInWeek: week, status: ERPHStatus.SELESAI }); });

    setIsProcessingBundle(true);
    try {
      const id_minggu = `M${week}_${user.id}_${Date.now()}`;
      // HANTARAN → FIREBASE SAHAJA (tiada lagi Google Sheet / muat naik PDF)
      const fsDoc = { id_minggu, teacherId: user.id, teacherName: user.name, week: `Minggu ${week}`, rphIds: weekRPHs.map(r => r.id) };
      await saveSubmissionFs(fsDoc);
      const now = new Date().toISOString();
      setFsReviews(prev => [...prev.filter(r => r.id_minggu !== id_minggu), { ...fsDoc, rphIds: JSON.stringify(fsDoc.rphIds), status_proses: 'PENDING', timestamp: now, fsUpdatedAt: now }]);
      setOverlayTick(t => t + 1);
      // Status RPH → Dihantar (Firebase)
      const batchIds = weekRPHs.map(r => r.id);
      setAllErphs(prev => prev.map(e => batchIds.includes(e.id) ? { ...e, status: ERPHStatus.SELESAI } : e));
      weekRPHs.forEach(e => fbBackground(setDoc(doc(db, "erph_records", String(e.id).replace(/\//g, '_')), { status: ERPHStatus.SELESAI, submittedAt: now, bundleId: id_minggu, updatedAt: serverTimestamp() }, { merge: true })));
      showNotification(`✅ Minggu ${week} telah berjaya dihantar!`, 'success');
      setView('DASHBOARD');
      setPreviewErphs([]);
    } catch (e: any) {
      showNotification("Gagal hantar: " + (e?.message || 'sila cuba lagi'), "error");
    } finally { setIsProcessingBundle(false); submittingRef.current = false; }
  };

  // ===== SEMAKAN PENTADBIR → FIREBASE (satu batch, tiada PDF / GAS) =====
  const bundleRphIdsOf = (b: WeeklyBundle): string[] => {
    const ids = parseRphIds(b.rphIds);
    if (ids.length) return ids;
    const w = parseInt(String(b.week).replace(/[^0-9]/g, ''), 10);
    return allErphs.filter(e => Number(e.week) === w && (
      (b.teacherId && String(e.teacherId).trim() === String(b.teacherId).trim()) ||
      String(e.teacherName || '').trim().toLowerCase() === String(b.teacherName || '').trim().toLowerCase())).map(e => e.id);
  };

  const notifyQuiet = (message: string, recipientId: string) => {
    if (!user) return;
    const n: AppNotification = { id: `NOTIF_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, senderId: user.id, senderName: user.name, message, timestamp: new Date().toISOString(), type: 'SYSTEM', read: false, recipientId };
    fbBackground(addDoc(collection(db, "app_notifications"), { ...n, createdAt: serverTimestamp(), updatedAt: serverTimestamp() }));
    // Notifikasi kecil ke Google Sheet (tanpa PDF) supaya guru nampak di loceng
    gasFetch(GAS_WEB_APP_URL, { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ ...n, logType: "NOTIFICATION" }) }).catch(() => {});
  };

  const handleReviewBundles = async (
    bundleIds: string[], status: string, comment: string, signature: string, reviewedBy: string,
    reviewerDesignation = '', onProgress?: (done: number, total: number) => void,
  ) => {
    const items = bundleIds.map(id => bundles.find(b => b.id_minggu === id)).filter(Boolean)
      .map(b => ({ bundle: b as WeeklyBundle, rphIds: bundleRphIdsOf(b as WeeklyBundle) }));
    if (!items.length) return;
    setSyncStatus('SYNCING');
    const { signatureId, reviewedAt } = await reviewBundlesFs(items, { status, comment, signature, reviewedBy, reviewerDesignation }, onProgress);
    // Kemas kini paparan serta-merta
    setSignatures(prev => ({ ...prev, [signatureId]: signature }));
    setFsReviews(prev => {
      const map = new Map(prev.map(r => [r.id_minggu, r]));
      items.forEach(({ bundle: b, rphIds }) => map.set(b.id_minggu, {
        id_minggu: b.id_minggu, teacherId: b.teacherId || '', teacherName: b.teacherName || '', week: b.week || '',
        rphIds: JSON.stringify(rphIds), status_proses: status, timestamp: b.timestamp, comment, reviewedBy, reviewerDesignation,
        reviewedAt, signatureId, fsUpdatedAt: reviewedAt,
      }));
      return Array.from(map.values());
    });
    setOverlayTick(t => t + 1);
    setLocallyReviewedIds(prev => { const n = new Set(prev); items.forEach(i => n.add(i.bundle.id_minggu)); return n; });
    setSyncStatus('IDLE');
    // Notifikasi guru di latar belakang (berperingkat, tidak menyekat)
    items.forEach(({ bundle: b }, i) => b.teacherId && setTimeout(() => notifyQuiet(`RPH anda untuk ${b.week} telah disemak oleh ${reviewedBy}.`, b.teacherId), i * 400));
  };

  // Gabung semakan Firebase ke hantaran & RPH (selepas setiap sync / semakan)
  useEffect(() => {
    if (!fsReviews.length) return;
    setBundles(prev => overlayBundles(prev, fsReviews));
    setAllErphs(prev => overlayErphs(prev, fsReviews, signatures));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overlayTick, signatures]);

  /** Buka RPH bagi satu hantaran (PDF rasmi dijana semula daripada data + tandatangan). */
  const openBundlePreview = (b: WeeklyBundle) => {
    const ids = new Set(bundleRphIdsOf(b));
    const list = allErphs.filter(e => ids.has(e.id)).sort((a, c) => String(a.date).localeCompare(String(c.date)) || String(a.startTime).localeCompare(String(c.startTime)));
    if (!list.length) { showNotification('Rekod RPH bagi hantaran ini tidak ditemui.', 'error'); return; }
    setPreviewErphs(list);
    setView('PREVIEW');
  };

  /** Semakan satu hantaran → Firebase. (reviewedPdfBase64 diabaikan: PDF dijana semula bila dibuka) */
  const handleReviewBundle = async (bundleId: string, status: string, comment: string, signature: string, reviewedBy: string, _pdf?: string, reviewerDesignation = '') => {
    await handleReviewBundles([bundleId], status, comment, signature, reviewedBy, reviewerDesignation);
  };

  /** @deprecated (laluan lama GAS — tidak digunakan lagi) */
  const handleReviewBundleLegacy = (bundleId: string, status: string, comment: string, signature: string, reviewedBy: string, reviewedPdfBase64?: string) => {
    const bundle = bundles.find(b => b.id_minggu === bundleId);
    if (status === "DISEMAK") {
      setLocallyReviewedIds(prev => new Set(prev).add(bundleId));
      try {
        addDoc(collection(db, "bundle_reviews"), {
          bundleId, status, comment, reviewedBy,
          timestamp: serverTimestamp()
        });
      } catch (fbErr) { console.error("FB Review Gagal:", fbErr); }

      if (bundle) {
        let rphIds: string[] = [];
        try {
          rphIds = JSON.parse(bundle.rphIds || "[]");
        } catch (e) {
          if (typeof bundle.rphIds === 'string') {
            rphIds = bundle.rphIds.split(',').map(id => id.trim());
          }
        }
        if (rphIds.length === 0) {
          const weekMatch = String(bundle.week).match(/\d+/);
          const weekNum = weekMatch ? parseInt(weekMatch[0], 10) : null;
          if (weekNum !== null) {
            setAllErphs(prev => prev.map(e => {
              const eWeekMatch = String(e.week).match(/\d+/);
              const eWeekNum = eWeekMatch ? parseInt(eWeekMatch[0], 10) : null;
              return (String(e.teacherName || "").trim().toLowerCase() === String(bundle.teacherName).trim().toLowerCase() && eWeekNum === weekNum)
                ? { ...e, status: ERPHStatus.REVIEWED, reviewComment: comment, reviewSignature: signature, reviewedBy: reviewedBy } 
                : e;
            }));
          }
        } else {
          setAllErphs(prev => prev.map(e => rphIds.includes(e.id) ? { 
            ...e, 
            status: ERPHStatus.REVIEWED, 
            reviewComment: comment, 
            reviewSignature: signature, 
            reviewedBy: reviewedBy 
          } : e));
        }
   // Update senarai bundle supaya hilang dari "Pending"
        setBundles(prev => prev.map(b => b.id_minggu === bundleId ? { ...b, status_proses: "DISEMAK" } : b));

        if (bundle.teacherId) {
          sendDirectNotification(`RPH anda untuk Minggu ${bundle.week} telah disemak oleh ${reviewedBy}.`, bundle.teacherId, 'SYSTEM');
        }
      }
    }

    // --- 2. MASUKKAN DALAM QUEUE UNTUK GOOGLE SHEETS (GAS) ---
    // Kita guna satu sahaja setReviewQueue supaya tidak bertindih (Dah dibetulkan)
    setReviewQueue(prev => [...prev, { 
      bundleId, status, comment, signature, reviewedBy, reviewedPdfBase64,
      teacherName: bundle?.teacherName || "",
      week: bundle?.week || "",
      teacherId: bundle?.teacherId || ""
    }]);
  };

  // Background Queue Processor
  useEffect(() => {
    const processQueue = async () => {
      if (isProcessingQueue || reviewQueue.length === 0) return;

      setIsProcessingQueue(true);
      const task = reviewQueue[0];

      try {
        const pdfBase64 = task.reviewedPdfBase64 || "";
        const pdfSize = pdfBase64.length;
        const pdfSizeKB = Math.round(pdfSize / 1024);
        console.log(`[QUEUE] Memproses hantaran: ${task.bundleId} (Saiz PDF: ${pdfSizeKB}KB) (${reviewQueue.length} baki)`);
        setSyncStatus('SYNCING');
        
        const bundle = bundles.find(b => b.id_minggu === task.bundleId);
        const payload = { 
          logType: "BUNDLE_REVIEW", 
          action: "review",
          id_minggu: task.bundleId, 
          id: task.bundleId,
          ID_Minggu: task.bundleId,
          method: "review",
          status: task.status, 
          status_proses: task.status,
          comment: task.comment, 
          signature: task.signature, 
          reviewedBy: task.reviewedBy,
          teacherName: task.teacherName,
          week: task.week,
          teacherId: task.teacherId,
          rphIds: bundle?.rphIds || "[]",
          reviewedPdfBase64: task.reviewedPdfBase64,
          URL_PDF: task.reviewedPdfBase64,
          sheetName: "Copy of Hantaran_Mingguan",
          "rekod semakan": task.status,
          "Ulasan Penyemak": task.comment,
          "tandatangan penyemak": task.signature,
          "Disemak oleh": task.reviewedBy,
          "ulasan": task.comment,
          "reviewer": task.reviewedBy
        };

        // 1. Send Metadata and Full PDF to BOTH scripts (Redundancy)
        console.log(`[QUEUE] Menghantar data semakan ke kedua-dua GAS...`);
        const secondaryPromise = gasFetch(SECONDARY_GAS_URL, {
          method: 'POST', mode: 'no-cors', 
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify(payload)
        });

        await new Promise(resolve => setTimeout(resolve, 1000));

        const primaryPromise = gasFetch(GAS_WEB_APP_URL, {
          method: 'POST', mode: 'no-cors', 
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify(payload)
        });

        await Promise.all([secondaryPromise, primaryPromise]);
        console.log(`[QUEUE] Berjaya dihantar: ${task.bundleId}`);
        
        setReviewQueue(prev => prev.slice(1));
        
        if (reviewQueue.length === 1) {
          setTimeout(() => {
            setIsProcessingQueue(false);
            setSyncStatus('IDLE');
            handleSyncCloud();
          }, 8000);
        } else {
          setTimeout(() => {
            setIsProcessingQueue(false);
            setSyncStatus('IDLE');
          }, 5000);
        }
      } catch (e) {
        console.error("[QUEUE] Ralat pemprosesan:", e);
        setReviewQueue(prev => prev.slice(1));
        setIsProcessingQueue(false);
        setSyncStatus('IDLE');
      }
    };
    processQueue();
  }, [reviewQueue, isProcessingQueue, bundles, handleSyncCloud]);

  const handleSyncMaster = async (updated: MasterData) => {
    setSyncStatus('SYNCING');
    try {
      if (isFirebaseOnly()) await saveMasterDataFs(updated, user?.name || '');
      else await gasFetch(GAS_WEB_APP_URL, {
        method: 'POST', 
        mode: 'no-cors', 
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ logType: "MASTER_DATA_UPDATE", masterData: updated })
      });
      setSyncStatus('IDLE');
      setTimeout(handleSyncCloud, 1500);
      return true;
    } catch(e) { setSyncStatus('OFFLINE'); return false; }
  };

  const handleUpdateTeacherPhoto = async (teacherId: string, photoBase64: string) => {
    // This function is now deprecated as users update their own photo URLs.
    // We can keep it for now in case admin override is needed later.
    console.log(`Admin photo update for ${teacherId} is deprecated.`);
  };

  const handleLogout = () => { 
    setUser(null); 
    setAdminUser(null);
    localStorage.removeItem('ssemj_user'); 
    setAllErphs([]);
    setBundles([]);
    setNotifications([]);
    // Keep allRegisteredTeachers to avoid empty login screen
    setView('REGISTER'); 
  };

  const handleUpdateProfile = async (data: Partial<UserProfile>) => {
    if (!user) return;
    
    const updatedUser = { ...user, ...data };
    setUser(updatedUser);
    localStorage.setItem('ssemj_user', JSON.stringify(updatedUser));

    // Also update the master list of teachers if the user is a teacher
    setAllRegisteredTeachers(prev => {
      const updated = prev.map(t => t.id === user.id ? updatedUser : t);
      localStorage.setItem('ssemj_registered_teachers', JSON.stringify(updated));
      return updated;
    });

    // Background sync
    try {
      if (isFirebaseOnly()) {
        // 2027+: Login ID kekal (ID rekod RPH); tukar kata laluan disimpan berasingan & disalin ke Sheet supaya Admin nampak
        await updateTeacherProfileFs(user.id, { ...data });
        if (data.password) loadRegistryScriptUrl().then(u => u && pushTeacherToSheet(u, { login: user.id, name: updatedUser.name, password: data.password })).catch(() => {});
        reloadFsTeachers(); return;
      }
      await gasFetch(GAS_WEB_APP_URL, {
        method: 'POST',
        mode: 'no-cors',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ 
          logType: "UPDATE_PROFILE", // Match GAS Workflow 3
          login: data.id || user.id, // Column A
          name: data.name || user.name, // Column B
          photoUrl: data.photoUrl !== undefined ? data.photoUrl : user.photoUrl, // Column C
          department: data.department || user.department, // Column D
          email: data.email || user.email, // Column E
          phone: data.phone || user.phone, // Column F
          grade: data.grade || user.grade // Column G
        })
      });
    } catch (e) {
      console.error("Profile Sync Error", e);
    }
  };

  // --- PREVIEW SEMINGGU (digunakan oleh dashboard & editor mingguan) ---
  // ===== Hantaran mingguan ISNIN → ISNIN =====
  // Minggu N = RPH minggu N (kecuali Isnin yang sudah dihantar bersama minggu N-1) + RPH Isnin minggu N+1
  const isMondayRph = (e: ERPHData) => String(e.day || '').trim().toUpperCase() === 'ISNIN' || (!!e.date && dayNameOfDate(e.date) === 'ISNIN');
  const weekBundleRphs = (week: number): ERPHData[] => {
    if (!user) return [];
    const mine = allErphs.filter(e =>
      (String(e.teacherId || "").trim().toLowerCase() === String(user.id || "").trim().toLowerCase()) ||
      (String(e.teacherName || "").trim().toLowerCase() === String(user.name || "").trim().toLowerCase()));
    const byTime = (a: ERPHData, b: ERPHData) => String(a.date).localeCompare(String(b.date)) || String(a.startTime).localeCompare(String(b.startTime));
    const thisWeek = mine.filter(e => Number(e.week) === Number(week) && !(isMondayRph(e) && Number(e.bundledInWeek) === Number(week) - 1)).sort(byTime);
    const nextMonday = mine.filter(e => Number(e.week) === Number(week) + 1 && isMondayRph(e)).sort(byTime);
    return [...thisWeek, ...nextMonday];
  };

  const openWeekPreview = (week: number) => {
    if (!user) return;
    const weekRPHs = weekBundleRphs(week);
    setPreviewErphs(weekRPHs);
    setView('PREVIEW');
  };

  // --- KONGSI RPH SEMINGGU SECARA PUKAL ---
  // ===== KONGSI RPH (Firebase dahulu — pantas & tidak bergantung pada Google Sheet) =====
  /** Salinan bersih untuk penerima: tiada data semakan/pencerapan/tandatangan, status Draf, ID baharu. */
  const makeSharedCopy = (erph: ERPHData, recipient: { id: string; name: string }): ERPHData => {
    const { reviewSignature, reviewComment, reviewedBy, reviewedAt, reviewerDesignation,
            observationComment, observationSignature, observedBy, observerDesignation, observedAt, isObservation,
            peerFeedback, sharedWith, submittedAt, bundledInWeek, autoGenerated, generatedAt, generatedBy, generatedFrom,
            attendance, pdpcExceptionId, ...content } = erph as any;
    // JSON → buang nilai undefined/fungsi supaya Firestore tidak menolak
    return JSON.parse(JSON.stringify({
      ...content,
      id: `SHR_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      teacherId: recipient.id, teacherName: recipient.name,
      status: ERPHStatus.DRAFT, sharedFrom: user?.name || '',
    }));
  };

  const shareMany = async (list: ERPHData[], recipientIds: string[]) => {
    const recipients = recipientIds.map(id => allTeachers.find(t => t.id === id)).filter(Boolean) as any[];
    if (!recipients.length) throw new Error('Penerima tidak dijumpai dalam senarai guru.');
    const copies = recipients.flatMap(r => list.map(e => makeSharedCopy(e, r)));
    // Firestore: maks 500 operasi setiap batch
    for (let i = 0; i < copies.length; i += 400) {
      const batch = writeBatch(db);
      copies.slice(i, i + 400).forEach(c => batch.set(doc(db, "erph_records", c.id), { ...c, createdAt: serverTimestamp(), updatedAt: serverTimestamp(), source: "Kongsi_RPH" }));
      await batch.commit();
    }
    // Salinan ke Google Sheet di latar belakang (tidak menyekat)
    (async () => {
      for (const c of copies) {
        await gasFetch(GAS_WEB_APP_URL, { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ ...c, logType: "RPH_RECORD" }) }).catch(() => {});
        await new Promise(r => setTimeout(r, 300));
      }
    })();
    return { copies, recipients };
  };

  const handleShareWeek = async (week: number, recipientIds: string[]) => {
    if (!user || recipientIds.length === 0) return;
    const mine = allErphs.filter(e =>
      ((String(e.teacherId || "").trim().toLowerCase() === String(user.id || "").trim().toLowerCase()) ||
       (String(e.teacherName || "").trim().toLowerCase() === String(user.name || "").trim().toLowerCase())) &&
      Number(e.week) === Number(week)
    );
    if (mine.length === 0) { showNotification(`Tiada RPH untuk Minggu ${week}`, 'error'); return; }
    setSyncStatus('SYNCING');
    try {
      const { copies, recipients } = await shareMany(mine, recipientIds);
      recipients.forEach((r, i) => setTimeout(() => notifyQuiet(`${user.name} berkongsi ${mine.length} RPH Minggu ${week} dengan anda. Semak di senarai RPH (status Draf).`, r.id), i * 300));
      setSyncStatus('IDLE');
      showNotification(`✅ ${copies.length} RPH Minggu ${week} dikongsi dengan ${recipients.length} guru`, 'success');
    } catch (err: any) {
      console.error("Share week error:", err);
      setSyncStatus('IDLE');
      showNotification(`Gagal berkongsi: ${err?.message || err}`, 'error');
      throw err;
    }
  };

  const handleShareERPH = async (erph: ERPHData, recipientId: string) => {
    if (!user) return;
    setSyncStatus('SYNCING');
    try {
      const { recipients } = await shareMany([erph], [recipientId]);
      notifyQuiet(`${user.name} berkongsi RPH ${erph.subject} ${erph.classTitle || ''} (${erph.date}) dengan anda.`, recipientId);
      setSyncStatus('IDLE');
      showNotification(`✅ RPH dikongsi dengan ${recipients[0]?.name || 'rakan'}`, 'success');
    } catch (err: any) {
      console.error("Share error:", err);
      setSyncStatus('IDLE');
      showNotification(`Gagal berkongsi: ${err?.message || err}`, 'error');
    }
  };

  // --- 1. NOTIFIKASI TERUS (FIREBASE + GAS) ---
  const sendDirectNotification = async (message: string, recipientId: string, type: 'SYSTEM' | 'MESSAGE' = 'SYSTEM') => {
    if (!user) return;
    const newNotif: AppNotification = {
      id: `NOTIF_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
      senderId: user.id,
      senderName: user.name,
      message,
      timestamp: new Date().toISOString(),
      type,
      read: false,
      recipientId,
    };

    // Optimistic Update: Masuk dalam UI terus
    setNotifications(prev => [newNotif, ...prev].sort((a, b) => 
      new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
    ));

    try {
      // --- SIMPAN KE FIREBASE (REAL-TIME) ---
      try {
        fbBackground(addDoc(collection(db, "app_notifications"), {
          ...newNotif,
          createdAt: serverTimestamp(), updatedAt: serverTimestamp()
        }));
      } catch (fbErr) { console.error("FB Notif Error:", fbErr); }

      // --- SIMPAN KE GAS ---
      await gasFetch(GAS_WEB_APP_URL, {
        method: 'POST', 
        mode: 'no-cors', 
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ ...newNotif, logType: "NOTIFICATION" })
      });
      
      setTimeout(handleSyncCloud, 1500); 
    } catch (err) { 
      console.error("Failed to send notification", err);
    }
  };

  const handleSendNotification = async (message: string) => {
    if (!user) return;
    const newNotif: AppNotification = {
      id: `ANN_${Date.now()}`,
      senderId: user.id,
      senderName: user.name,
      message,
      timestamp: new Date().toISOString(),
      type: user.role === UserRole.ADMIN ? 'ANNOUNCEMENT' : 'MESSAGE',
      read: false,
    };

    setNotifications(prev => [newNotif, ...prev].sort((a, b) => 
      new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
    ));
    
    setSyncStatus('SYNCING');
    try {
      // Firebase Broadcast
      try {
        fbBackground(addDoc(collection(db, "app_notifications"), {
          ...newNotif,
          createdAt: serverTimestamp(), updatedAt: serverTimestamp()
        }));
      } catch (e) { console.error("FB Announcement Error", e); }

      await gasFetch(GAS_WEB_APP_URL, {
        method: 'POST', 
        mode: 'no-cors', 
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ ...newNotif, logType: "NOTIFICATION" })
      });
      setSyncStatus('IDLE');
      setTimeout(handleSyncCloud, 1500); 
    } catch (err) { setSyncStatus('OFFLINE'); }
  };

  const handleAddResource = async (resource: Omit<Resource, 'id' | 'uploadedAt'>) => {
    const newResource: Resource = {
      ...resource,
      id: `RES_${Date.now()}`,
      uploadedAt: new Date().toISOString(),
      uploaderId: user?.id
    };

    const updatedResources = [newResource, ...masterData.resources];
    setMasterData(prev => ({ ...prev, resources: updatedResources }));
    if (isFirebaseOnly()) saveMasterDataFs({ ...masterData, resources: updatedResources }, user?.name || '').catch(e => console.warn('Gagal simpan bahan:', e));

    setSyncStatus('SYNCING');
    try {
      // Simpan Resource ke Firebase
      try {
        fbBackground(addDoc(collection(db, "resources"), { ...newResource, createdAt: serverTimestamp(), updatedAt: serverTimestamp() }));
      } catch (e) { console.error("FB Resource Error", e); }

      // Background sync GAS - HANYA kemaskini Resources
      await gasFetch(GAS_WEB_APP_URL, {
        method: 'POST',
        mode: 'no-cors',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ logType: "RESOURCE_UPDATE", resources: updatedResources })
      });
      setSyncStatus('IDLE');
      showNotification("Bahan berjaya dimuat naik!", "success");
    } catch (e) {
      console.error("Add Resource Error", e);
      setSyncStatus('OFFLINE');
    }
  };

  const handleDeleteResource = async (id: string) => {
    const updatedResources = masterData.resources.filter(r => r.id !== id);
    setMasterData(prev => ({ ...prev, resources: updatedResources }));
    if (isFirebaseOnly()) saveMasterDataFs({ ...masterData, resources: updatedResources }, user?.name || '').catch(e => console.warn('Gagal simpan bahan:', e));

    // Background sync - HANYA kemaskini Resources
    try {
      setSyncStatus('SYNCING');
      await gasFetch(GAS_WEB_APP_URL, {
        method: 'POST',
        mode: 'no-cors',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ 
          logType: "RESOURCE_UPDATE", 
          resources: updatedResources 
        })
      });
      setSyncStatus('IDLE');
    } catch (e) {
      console.error("Delete Resource Error", e);
      setSyncStatus('OFFLINE');
    }
  };


  const handleMarkAsRead = (id: string) => {
    const notif = notifications.find(n => n.id === id);
    if (!notif) return;
    
    const stableId = `${notif.timestamp}_${notif.senderId}`;

    setReadNotifIds(prev => {
      if (prev.includes(id) || prev.includes(stableId)) return prev;
      const next = [...prev, id, stableId];
      if (user) {
        localStorage.setItem(`ssemj_read_notifs_${user.id}`, JSON.stringify(next));
      }
      return next;
    });
  };

  return (
    <Layout 
      user={user} 
      onLogout={handleLogout} 
      setView={(v) => setView(v as any)} 
      onUpdateProfile={handleUpdateProfile} 
      notifications={notifications}
      adminUser={adminUser}
      onReturnToAdmin={() => {
        if (adminUser) {
          setUser(adminUser);
          setAdminUser(null);
          setView('ADMIN');
          setNotification({
            message: `Kembali ke Admin Dashboard`,
            type: 'info'
          });
          setTimeout(() => setNotification(null), 3000);
        }
      }}
    >
      {isProcessingBundle && (
        <div className="fixed inset-0 z-[700] bg-slate-900/90 backdrop-blur-md flex flex-col items-center justify-center">
          <div className="p-12 bg-white rounded-[3rem] shadow-2xl flex flex-col items-center text-center max-w-sm">
            <Loader2 className="animate-spin text-blue-600 mb-6" size={48} />
            <h3 className="text-xl font-black text-slate-900 tracking-tight">Menghantar...</h3>
            <p className="text-slate-400 font-bold mt-2 uppercase text-[9px] tracking-widest">Sila tunggu sebentar...</p>
          </div>
        </div>
      )}

      {reviewQueue.length > 0 && (
        <div className="fixed bottom-6 right-6 z-[600] animate-slideUp">
          <div className="bg-white p-4 rounded-2xl shadow-2xl border border-blue-100 flex items-center gap-4 min-w-[280px]">
            <div className="p-2 bg-blue-50 text-blue-600 rounded-xl">
              <Loader2 className="animate-spin" size={20} />
            </div>
            <div className="flex-1">
              <p className="text-[10px] font-black text-slate-900 uppercase tracking-tight">Menyimpan Semakan...</p>
              <div className="w-full h-1 bg-slate-100 rounded-full mt-1 overflow-hidden">
                <div 
                  className="h-full bg-blue-600 transition-all duration-500" 
                  style={{ width: `${(1 / (reviewQueue.length + 1)) * 100}%` }}
                ></div>
              </div>
              <p className="text-[8px] font-bold text-slate-400 uppercase mt-1 tracking-widest">
                {reviewQueue.length} hantaran dalam barisan
              </p>
            </div>
          </div>
        </div>
      )}

      <React.Suspense fallback={<div className="flex items-center justify-center h-[80vh]"><Loader2 className="animate-spin w-12 h-12 text-blue-600" /></div>}>
      {view === 'REGISTER' && (
        <Register 
          teachers={allTeachers}
          isLoading={syncStatus === 'SYNCING'}
          isOffline={syncStatus === 'OFFLINE'}
          onSync={handleSyncCloud}
          onSelectRole={(role, teacherProfile) => {
            if (role === UserRole.GURU && teacherProfile) {
              setUser(teacherProfile);
              localStorage.setItem('ssemj_user', JSON.stringify(teacherProfile));
              setView('DASHBOARD');
            } else {
              const newUser: UserProfile = {
                id: role === UserRole.ADMIN ? 'admin-1' : 'teacher-1',
                name: role === UserRole.ADMIN ? 'Pentadbir SSEMJ' : 'Guru SSEMJ',
                email: '',
                phone: '',
                role: role,
                designation: role === UserRole.ADMIN ? 'Pentadbir' : 'Guru Akademik',
                department: role === UserRole.ADMIN ? 'Pentadbiran' : 'Bidang Kesenian',
                grade: 'DG41',
                photoUrl: "",
              };
              setUser(newUser);
              localStorage.setItem('ssemj_user', JSON.stringify(newUser));
              setView(role === UserRole.ADMIN ? 'ADMIN' : 'DASHBOARD');
            }
          }} 
        />
      )}

      {user && view === 'DASHBOARD' && (
        <TeacherDashboard 
          user={user} 
          adminUser={adminUser}
          erphs={yearErphs.filter(e => 
            (String(e.teacherId || "").trim().toLowerCase() === String(user.id || "").trim().toLowerCase()) ||
            (String(e.teacherName || "").trim().toLowerCase() === String(user.name || "").trim().toLowerCase())
          )} 
          bundles={filterBundlesByYear(bundles, viewYear).filter(b => 
            (String(b.teacherId || "").trim().toLowerCase() === String(user.id || "").trim().toLowerCase()) ||
            (String(b.teacherName || "").trim().toLowerCase() === String(user.name || "").trim().toLowerCase())
          )}
          teachers={allTeachers}
          masterSchedule={masterSchedule}
          masterData={masterData}
          onAddNew={() => { setEditingErph(null); setEditorWeek(undefined); setView('FORM'); }}
          onOpenWeek={(week) => { setEditingErph(null); setEditorWeek(week); setView('FORM'); }}
          focusWeek={dashboardFocus}
          onEdit={(erph) => { setEditingErph(erph); setEditorWeek(undefined); setView('FORM'); }}
          onCopy={(erph) => setCopySource(erph)}
          onView={(erph) => { setPreviewErphs([erph]); setView('PREVIEW'); }}
          onShare={handleShareERPH}
          onDelete={handleDeleteERPH}
          onViewWeek={openWeekPreview}
          onViewBundle={openBundlePreview}
          onCancelBundle={(b) => handleCancelBundle(b)}
          onDskpUpdated={reloadDskp}
          onShareWeek={handleShareWeek}
          onBulkSubmit={handleBulkSubmitWeek}
          onSync={handleSyncCloud}
          syncStatus={syncStatus}
          onAddResource={handleAddResource}
          onDeleteResource={handleDeleteResource}
          onSelectScheduleSlot={(slot) => {
            // 1. Find the latest unsubmitted week
            const submittedWeekNums = bundles.map(b => {
              const m = b.week.match(/\d+/);
              return m ? parseInt(m[0]) : 0;
            });
            const latestUnsubmittedWeek = WEEKS.find(w => !submittedWeekNums.includes(w)) || 1;

            // 2. Try to find a reference date for this week
            let targetDate = new Date().toISOString().split('T')[0];
            const daysMap: Record<string, number> = { 'ISNIN': 1, 'SELASA': 2, 'RABU': 3, 'KHAMIS': 4, 'JUMAAT': 5, 'SABTU': 6, 'AHAD': 0 };
            const targetDayIdx = daysMap[slot.day?.toUpperCase() || 'ISNIN'];

            // Find any RPH as a reference to calculate the date for the target week
            const sortedRPHs = [...allErphs].sort((a, b) => b.week - a.week);
            if (sortedRPHs.length > 0) {
              const refRPH = sortedRPHs[0];
              const refDate = new Date(refRPH.date + 'T12:00:00');
              const refDayIdx = daysMap[refRPH.day?.toUpperCase() || 'ISNIN'];
              
              const weekDiff = latestUnsubmittedWeek - refRPH.week;
              const dayDiff = targetDayIdx - refDayIdx;
              refDate.setDate(refDate.getDate() + (weekDiff * 7) + dayDiff);
              targetDate = refDate.toISOString().split('T')[0];
            } else {
              // If no RPHs at all, use today as a reference for the current week
              // This is a fallback and might not be perfectly accurate without a school calendar start date
              const today = new Date();
              const todayDayIdx = today.getDay();
              const dayDiff = targetDayIdx - todayDayIdx;
              today.setDate(today.getDate() + dayDiff);
              targetDate = today.toISOString().split('T')[0];
            }

            setEditingErph({
              ...slot,
              id: Math.random().toString(36).substr(2, 9),
              week: latestUnsubmittedWeek,
              date: targetDate,
              status: ERPHStatus.DRAFT,
              objective: '',
              activities: '',
              reflection: '',
              language: 'BM',
              bbm: 'Buku Teks'
            } as ERPHData);
            setView('FORM');
          }}
          onNavigate={(v) => { if (v === 'AUTO_RPH' || v === 'TIMETABLE' || v === 'PDPC') setCenterTab(v === 'TIMETABLE' ? 'JADUAL' : v === 'PDPC' ? 'PDPC' : 'AUTO'); setView(v === 'TIMETABLE' || v === 'PDPC' ? 'AUTO_RPH' : v as any); }}
          notifications={notifications}
          topSlot={<div className="space-y-6"><AnnouncementBoard />{timetable && (
            <AutoRphTodayCard
              teacherId={user.id}
              slots={timetable.slots}
              erphs={allErphs}
              calendar={academicCalendar}
              autoPilot={timetable.autoPilot}
              hasGeminiKey={!!getGeminiKey()}
              run={autoRun}
              onTrigger={(d) => runAuto('TRIGGER', d)}
              onGenerateWeek={(d) => runAuto('WEEK', d)}
              onStop={stopAuto}
              missingReflections={missingReflections.length}
              fillingReflections={fillingRefl}
              onFillReflections={handleFillReflections}
              onOpenCenter={(t) => { setCenterTab(t); setView('AUTO_RPH'); }}
              onOpenErph={(erph) => { setEditingErph(erph); setEditorWeek(undefined); setView('FORM'); }}
            />
          )}</div>}
        />
      )}

      {user && (view === 'AUTO_RPH' || view === 'TIMETABLE') && timetable && (
        <AutoRphCenter
          user={user}
          isAdmin={user.role === UserRole.ADMIN || !!adminUser}
          initialTab={view === 'TIMETABLE' ? 'JADUAL' : centerTab}
          masterData={effectiveMasterData}
          dskpDocs={dskpDocs}
          rptDocs={rptForYear}
          onRptUpdated={reloadRpt}
          bankDocs={bankForYear}
          onBankUpdated={reloadBank}
          rptAll={rptDocs}
          bankAll={bankDocs}
          timetable={timetable}
          onSaveTimetable={handleSaveTimetable}
          erphs={allErphs}
          calendar={academicCalendar}
          run={autoRun}
          lastResults={autoResults}
          onTrigger={(d, regen) => runAuto('TRIGGER', d, regen)}
          onRunWindow={() => runAuto('AUTO_24J')}
          onGenerateWeek={(d) => runAuto('WEEK', d)}
          onStop={stopAuto}
          pdpcExceptions={pdpcExceptions}
          classSizes={classSizes}
          onSavePdpc={handleSavePdpc}
          onDeletePdpc={handleDeletePdpc}
          onOpenErph={(erph) => { setEditingErph(erph); setEditorWeek(undefined); setView('FORM'); }}
          onBack={() => setView(user.role === UserRole.ADMIN ? 'ADMIN' : 'DASHBOARD')}
        />
      )}

      {user && view === 'FORM' && (
        <WeeklyERPHEditor
          user={user}
          masterData={effectiveMasterData}
          dskpDocs={dskpDocs}
          rptDocs={rptForYear}
          bankDocs={bankForYear}
          engine={engineOf(timetable?.autoPilot)}
          onEngineChange={handleEngineChange}
          autoRun={autoRun}
          onGenerateWeek={(d) => runAuto('WEEK', d)}
          onStopAuto={stopAuto}
          deletedErphs={deletedErphs}
          pdpcExceptions={pdpcExceptions}
          classSizes={classSizes}
          onDelete={handleDeleteERPH}
          onSkipSlot={handleSkipSlot}
          erphs={allErphs}
          masterSchedule={masterSchedule}
          initialErph={editingErph}
          initialWeek={editorWeek}
          onSave={handleSaveERPH}
          onSaveMany={handleSaveERPHBatch}
          calendar={academicCalendar}
          onClose={(week) => { if (week) setDashboardFocus({ week, ts: Date.now() }); setView('DASHBOARD'); }}
          onPreviewWeek={openWeekPreview}
        />
      )}

      {user && view === 'ADMIN' && (
        <AdminDashboard 
          user={user}
          teachers={allTeachers} // Pass the generated teachers list
          erphs={yearErphs}
          bundles={filterBundlesByYear(bundles, viewYear)}
          masterData={masterData}
          setMasterData={setMasterData}
          onReview={(id, status, comment, signature) => {
            const erph = allErphs.find(e => e.id === id);
            if (erph) handleSaveERPH({ ...erph, status, reviewComment: comment, reviewSignature: signature, reviewedAt: new Date().toISOString() });
          }}
          onReviewBundle={handleReviewBundle}
          onReviewBundles={handleReviewBundles}
          fsTeachers={fsTeachers}
          onSaveTeacher={async (t) => { const saved = await saveFirebaseTeacher({ ...t, createdBy: user.name }); await reloadFsTeachers(); return saved; }}
          onDeleteTeacher={async (t, permanent) => { if (permanent) await deleteFirebaseTeacher(t.login); else await markTeacherMoved(t, user.name); await reloadFsTeachers(); }}
          onViewBundle={openBundlePreview}
          onSyncMaster={handleSyncMaster}
          onRefresh={handleSyncCloud}
          onLogout={handleLogout} // Pass the handleLogout function
          onNavigate={(v) => { if (v === 'DB_SSEMJ') { setCenterTab('DATABASE'); setView('AUTO_RPH'); } else setView(v as any); }}
          calendar={academicCalendar}
          onAddResource={handleAddResource}
          onDeleteResource={handleDeleteResource}
          onDskpUpdated={reloadDskp}
          onCalendarUpdated={reloadCalendar}
          onLoginAsTeacher={(teacher) => {
            // Save the current admin user
            setAdminUser(user);
            // Set the user to the selected teacher
            setUser(teacher);
            // Change view to teacher dashboard
            setView('DASHBOARD');
            // Show a notification
            setNotification({
              message: `Anda kini log masuk sebagai ${teacher.name}`,
              type: 'info'
            });
            setTimeout(() => setNotification(null), 3000);
          }}
        />
      )}

      {user && view === 'PREVIEW' && (
        <ERPHPreview 
          erphs={previewErphs} 
          onBack={() => setView('DASHBOARD')}
          onSubmit={(week, pdfBase64) => handleBulkSubmitWeek(week, pdfBase64)}
        />
      )}

      {user && view === 'SETTINGS' && (
        <Settings 
          onBack={() => setView(user.role === UserRole.ADMIN ? 'ADMIN' : 'DASHBOARD')}
        />
      )}

      {user && view === 'ANALYSIS' && (
        <Analysis 
          teachers={allTeachers}
          bundles={bundles}
          onBack={() => setView(user.role === UserRole.ADMIN ? 'ADMIN' : 'DASHBOARD')}
        />
      )}

      {user && view === 'CHAT' && (
        <Notifications 
          user={user}
          notifications={notifications}
          onSend={handleSendNotification}
          onRead={handleMarkAsRead}
          onBack={() => setView(user.role === UserRole.ADMIN ? 'ADMIN' : 'DASHBOARD')}
        />
      )}

 {/* Jadual lama digantikan oleh Pusat RPH Automatik (tab Jadual Waktu) */}
      {false && user && view === 'TIMETABLE' && (
        <Timetable 
          user={user}
          schedule={masterSchedule}
          erphs={allErphs}
          masterData={effectiveMasterData}
          onAddSlot={(slot) => {
            const next = [...masterSchedule, slot];
            setMasterSchedule(next);
            localStorage.setItem('ssemj_master_schedule', JSON.stringify(next));
            handleSaveSchedule(next.filter(s => s.teacherId === user.id));
          }}
          onDeleteSlot={(id) => {
            const next = masterSchedule.filter(s => s.id !== id);
            setMasterSchedule(next);
            localStorage.setItem('ssemj_master_schedule', JSON.stringify(next));
            handleSaveSchedule(next.filter(s => s.teacherId === user.id));
          }}
          onSelectSlot={(slot) => {
            setEditingErph({
              ...slot,
              id: Math.random().toString(36).substr(2, 9),
              date: new Date().toISOString().split('T')[0],
              status: ERPHStatus.DRAFT,
              objective: '',
              activities: '',
              reflection: '',
              language: 'BM',
              bbm: 'Buku Teks'
            } as ERPHData);
            setView('FORM');
          }}
          onBack={() => setView(user.role === UserRole.ADMIN ? 'ADMIN' : 'DASHBOARD')}
        />
      )}

      {user && view === 'PENCERAPAN' && (user.role === UserRole.ADMIN ? (
        <Pencerapan 
          user={user}
          teachers={allTeachers}
          erphs={yearErphs}
          observations={observations}
          initialErphId={pencerapanTarget}
          onBack={() => { setPencerapanTarget(null); setView('ADMIN'); }}
          onSubmitObservation={async (erph, input) => {
            const prev = observations.find(o => o.erphId === erph.id) || null;
            const rec = await saveObservation(erph, input, prev);
            setObsSigs(m => ({ ...m, [rec.signatureId]: input.signature }));
            setObservations(list => [rec, ...list.filter(o => o.erphId !== rec.erphId)]);
            if (erph.teacherId) sendDirectNotification(`RPH anda (${erph.subject}, ${erph.day} ${erph.date}, ${erph.startTime}) telah dicerap oleh ${input.observedBy}. Ulasan & tandatangan kini pada RPH anda.`, erph.teacherId, 'SYSTEM');
          }}
          onDeleteObservation={async (erphId) => {
            await deleteObservation(erphId);
            setObservations(list => list.filter(o => o.erphId !== erphId));
            setAllErphs(prev => prev.map(e => e.id === erphId ? { ...e, isObservation: false, observationComment: '', observationSignature: '', observedBy: '', observerDesignation: '', observedAt: '' } : e));
          }}
        />
      ) : (
        <div className="max-w-xl mx-auto mt-16 p-8 bg-white rounded-3xl border border-slate-200 text-center text-sm text-slate-600">Pencerapan hanya boleh diisi oleh Pemantau melalui log masuk Admin.</div>
      ))}

      {user && view === 'REKOD_PENCERAPAN' && (
        <RekodPencerapan 
          user={user}
          isAdmin={user.role === UserRole.ADMIN}
          erphs={yearErphs}
          teachers={allTeachers}
          observations={observations}
          onReload={() => reloadObservations(user)}
          onBack={() => setView(user.role === UserRole.ADMIN ? 'ADMIN' : 'DASHBOARD')}
          onView={(erph) => { setPreviewErphs([erph]); setView('PREVIEW'); }}
          onEdit={(erphId) => { setPencerapanTarget(erphId); setView('PENCERAPAN'); }}
          onDelete={async (erphId) => {
            await deleteObservation(erphId);
            setObservations(list => list.filter(o => o.erphId !== erphId));
            setAllErphs(prev => prev.map(e => e.id === erphId ? { ...e, isObservation: false, observationComment: '', observationSignature: '', observedBy: '', observerDesignation: '', observedAt: '' } : e));
          }}
        />
      )}

      {user && view === 'MASTER_DATA_MANAGER' && (
        <MasterDataManager 
          masterData={masterData}
          onSave={async (newData) => {
            const success = await handleSyncMaster(newData);
            if (success) {
              setMasterData(newData);
              localStorage.setItem('ssemj_master_data', JSON.stringify(newData));
              showNotification("Data Utama telah dikemaskini!", 'success');
            } else {
              showNotification("Gagal mengemaskini Data Utama ke awan.", 'error');
            }
          }}
          onBack={() => setView('ADMIN')}
        />
      )}
      </React.Suspense>

      <div ref={hiddenRenderRef} className="fixed left-[-9999px] top-[-9999px] opacity-0 pointer-events-none">
        {previewErphs.length > 0 && <ERPHPreview erphs={previewErphs} onBack={() => {}} />}
      </div>

      {copySource && (
        <CopyRphModal source={copySource} calendar={academicCalendar}
          onConfirm={(t) => {
            setEditingErph(cleanCopy(copySource, { teacherId: user?.id || copySource.teacherId, teacherName: user?.name || copySource.teacherName,
              week: t.week, day: t.day, date: t.date, startTime: t.startTime, endTime: t.endTime }));
            setEditorWeek(undefined); setCopySource(null); setView('FORM');
          }}
          onClose={() => setCopySource(null)} />
      )}

      {/* Notification Toast */}
      {notification && (
        <div className={`fixed bottom-8 left-1/2 -translate-x-1/2 z-[300] px-6 py-4 rounded-2xl shadow-2xl flex items-center gap-3 animate-slideUp border ${
          notification.type === 'success' ? 'bg-emerald-500 text-white border-emerald-400' : 
          notification.type === 'error' ? 'bg-rose-500 text-white border-rose-400' : 
          'bg-slate-900 text-white border-slate-800'
        }`}>
          <span className="text-xs font-black uppercase tracking-widest">{notification.message}</span>
        </div>
      )}
    </Layout>
  );
};

export default App;
