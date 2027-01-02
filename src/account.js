// Google sign-in and the private backup of your reading. Built into ../account.js with:
//   npx esbuild src/account.js --bundle --minify --format=esm --outfile=account.js
import { initializeApp } from 'firebase/app';
import { initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, browserPopupRedirectResolver, GoogleAuthProvider, signInWithPopup, reauthenticateWithPopup, signInWithCredential, signOut, deleteUser, onAuthStateChanged, connectAuthEmulator } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator, collection, doc, getDoc, getDocs, query, where, writeBatch, setDoc, deleteDoc, arrayUnion, arrayRemove, serverTimestamp, Timestamp } from 'firebase/firestore/lite';
import { sync } from './sync.js';

// These only say which project to talk to. They are not secrets: the rules in firestore.rules decide who can see what.
const app = initializeApp({
  apiKey: 'AIzaSyAyNpfz2ixt5QFBMHMUikb3CjIxzCBEmHc',
  authDomain: 'spurred-feworks.firebaseapp.com',
  projectId: 'spurred-feworks',
  storageBucket: 'spurred-feworks.firebasestorage.app',
  messagingSenderId: '822084628744',
  appId: '1:822084628744:web:11237496081d36f66dfcbd'
});
const auth = initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence], popupRedirectResolver: browserPopupRedirectResolver });
const db = getFirestore(app);
const test = location.hostname === '127.0.0.1' && new URLSearchParams(location.search).get('emulator');
if (test) { connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true }); connectFirestoreEmulator(db, '127.0.0.1', 8080); }

// the pretend sign-in server used in tests can't open Google's window
const ask = () => test ? signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({ sub: test, email: test + '@example.com', name: test + ' Tester', email_verified: true }))) : signInWithPopup(auth, google);
const askAgain = u => test ? ask() : reauthenticateWithPopup(u, google);

const MEMO = 'spurred.sync';
const memo = {
  get() { try { return JSON.parse(localStorage.getItem(MEMO)); } catch { return null; } },
  set(m) { localStorage.setItem(MEMO, JSON.stringify(m)); }
};
const google = new GoogleAuthProvider();
google.setCustomParameters({ prompt: 'select_account' });

const days = uid => collection(db, 'users', uid, 'days');
const cloud = uid => ({
  async push(ch) {
    const all = Object.entries(ch);
    for (let i = 0; i < all.length; i += 200) {
      const b = writeBatch(db);
      for (const [d, o] of all.slice(i, i + 200)) {
        const ref = doc(days(uid), d), t = serverTimestamp();
        // additions first, so the day always exists before anything is taken out of it
        b.set(ref, { c: arrayUnion(...o.addC), p: arrayUnion(...o.addP), t }, { merge: true });
        if (o.delC.length || o.delP.length) b.set(ref, { c: arrayRemove(...o.delC), p: arrayRemove(...o.delP), t }, { merge: true });
      }
      await b.commit();
    }
  },
  async pull(at) {
    // look back a little further than last time, in case two phones saved at the same moment
    const q = at ? query(days(uid), where('t', '>=', new Timestamp(Math.max(0, at - 10), 0))) : days(uid);
    const out = {}; let last = at;
    (await getDocs(q)).forEach(s => { const v = s.data(); out[s.id] = { c: v.c || [], p: v.p || [] }; if (v.t) last = Math.max(last || 0, v.t.seconds); });
    return { days: out, at: last };
  },
  async getSettings() { const s = await getDoc(doc(db, 'users', uid)); return s.exists() ? s.data().s : null; },
  async putSettings(s) { await setDoc(doc(db, 'users', uid), { s, t: serverTimestamp() }); }
});

// phone: { get, set, empty }   show(state): called whenever there is something new to show
export function start(phone, show) {
  let user = null, busy = null, again = false, timer, state = { ready: false, user: null, status: '', when: 0 };
  const tell = x => { state = { ...state, ...x }; show(state); };
  const locked = fn => navigator.locks ? navigator.locks.request('spurred-sync', fn) : fn();

  async function run() {
    if (!user) return true;
    if (busy) { again = true; return busy; }
    const uid = user.uid;
    busy = (async () => {
      tell({ status: 'saving' });
      try { await locked(() => sync(uid, phone, memo, cloud(uid))); tell({ status: 'saved', when: Date.now() }); return true; }
      catch (e) { console.warn('backup', e.code || e.message); tell({ status: navigator.onLine === false || e.code === 'unavailable' ? 'offline' : 'failed', code: e.code || '' }); return false; }
    })();
    const ok = await busy; busy = null;
    if (again) { again = false; return run(); }
    return ok;
  }
  const soon = (ms = 1200) => { clearTimeout(timer); if (user) timer = setTimeout(run, ms); };

  onAuthStateChanged(auth, u => {
    const m = memo.get();
    // someone else's reading is on this phone: set it aside instead of mixing two people together
    if (u && m && m.uid !== u.uid) { try { localStorage.setItem('spurred.kept.' + m.uid, JSON.stringify(phone.get())); } catch {} phone.empty(); localStorage.removeItem(MEMO); }
    user = u;
    tell({ ready: true, user: u && { uid: u.uid, name: u.displayName || '', email: u.email || '' }, status: '' });
    if (u) run();
  });
  addEventListener('online', () => soon(200));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) soon(200); else if (user) run(); });

  return {
    changed: () => soon(),
    retry: () => run(),
    signIn: () => ask(),
    // your reading stays in your account, so this phone's copy can go once it's safely backed up
    async signOut() { if (!await run()) return false; await signOut(auth); localStorage.removeItem(MEMO); phone.empty(); return true; },
    async remove() {
      const u = auth.currentUser;
      await askAgain(u);
      user = null; clearTimeout(timer); await busy;
      const all = (await getDocs(days(u.uid))).docs;
      for (let i = 0; i < all.length; i += 400) { const b = writeBatch(db); all.slice(i, i + 400).forEach(d => b.delete(d.ref)); await b.commit(); }
      await deleteDoc(doc(db, 'users', u.uid));
      await deleteUser(u);
      localStorage.removeItem(MEMO);
    }
  };
}

// For the break-in test page only. It can do nothing your own browser couldn't already try.
export const lab = { db, doc, getDoc, getDocs, setDoc, deleteDoc, collection, serverTimestamp, Timestamp, me: async () => { await auth.authStateReady(); return auth.currentUser?.uid; } };
