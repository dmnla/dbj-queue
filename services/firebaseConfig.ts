
import { initializeApp } from 'firebase/app';
import {
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
} from 'firebase/firestore';
import { getStorage } from 'firebase/storage';

// Cast import.meta to any to avoid TypeScript errors when Vite types aren't loaded
const env = (import.meta as any).env;

const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: env.VITE_FIREBASE_APP_ID
};

let db: any = null;
let storage: any = null;

if (firebaseConfig.apiKey && firebaseConfig.projectId) {
  try {
    const app = initializeApp(firebaseConfig);
    try {
      db = initializeFirestore(app, {
        localCache: persistentLocalCache({
          tabManager: persistentMultipleTabManager(),
        }),
      });
    } catch (cacheError) {
      console.warn("Firestore persistent cache unavailable, falling back to default:", cacheError);
      db = getFirestore(app);
    }
    storage = getStorage(app);
    storage.maxUploadRetryTime = 5000; // Fail quickly (5s) instead of waiting forever for CORS/Permissions
    console.log("🔥 Firebase initialized successfully.");
  } catch (error) {
    console.error("Firebase Initialization Error:", error);
    alert("Critical Error: Could not connect to Database.");
  }
} else {
    console.error("Firebase Configuration Missing. Please check your .env file.");
    alert("Database Configuration Missing.");
}

export { db, storage };
