/**
 * 1% — firebase.js
 * Inicializa Firebase (Auth con Google + Firestore con caché offline).
 * La configuración web de Firebase es pública: la seguridad real la dan
 * las reglas de Firestore (ver firestore.rules), no ocultar estos valores.
 */
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect,
  onAuthStateChanged, signOut,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  doc, getDoc, getDocs, setDoc, deleteDoc, collection, waitForPendingWrites,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';

const firebaseConfig = {
  apiKey: 'AIzaSyATv_AlOgVT5n-11ovyYF6U3SCHab4nTJ8',
  authDomain: 'app-skyv1.firebaseapp.com',
  projectId: 'app-skyv1',
  storageBucket: 'app-skyv1.firebasestorage.app',
  messagingSenderId: '609585051605',
  appId: '1:609585051605:web:ddcea367cf4b821dd1af5c',
};

const app  = initializeApp(firebaseConfig);
const auth = getAuth(app);
auth.languageCode = 'es';

// Caché local en IndexedDB: la app sigue funcionando sin conexión y sincroniza al volver.
const db = initializeFirestore(app, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
});

export {
  auth, db,
  GoogleAuthProvider, signInWithPopup, signInWithRedirect, onAuthStateChanged, signOut,
  doc, getDoc, getDocs, setDoc, deleteDoc, collection, waitForPendingWrites,
};
