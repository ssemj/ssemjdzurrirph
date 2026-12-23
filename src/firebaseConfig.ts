import { initializeApp } from "firebase/app";
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager } from "firebase/firestore";

// Kod rahsia Cikgu (Dah masukkan yang betul)
const firebaseConfig = {
  apiKey: "AIzaSyBfIJJtJ9pkv7FwQqd_QASeorxVLv7Wgrg",
  authDomain: "smart-rph-dzurri.firebaseapp.com",
  projectId: "smart-rph-dzurri",
  storageBucket: "smart-rph-dzurri.firebasestorage.app",
  messagingSenderId: "1067321929449",
  appId: "1:1067321929449:web:db07762c316c9ed0464a78",
  measurementId: "G-S3XQWYF07E"
};

// 1. Initialize Firebase
const app = initializeApp(firebaseConfig);

// 2. Export database Firestore (Ini yang App.tsx cari!)
// ignoreUndefinedProperties: medan `undefined` diabaikan (elak ralat "Unsupported field value: undefined")
// Cache dalam peranti (IndexedDB) — data yang sama tidak dibaca semula dari pelayan (jimat kuota bacaan).
// Tiada IndexedDB (cth skrip GitHub Actions / Node) → tanpa cache.
export const PERSISTENT_CACHE = typeof indexedDB !== 'undefined' && typeof window !== 'undefined';
export const db = initializeFirestore(app, PERSISTENT_CACHE
  ? { ignoreUndefinedProperties: true, localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) }
  : { ignoreUndefinedProperties: true });
