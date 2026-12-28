// Import the functions you need from the SDKs you need
import { initializeApp } from "firebase/app";
import { getAnalytics } from "firebase/analytics";
import {
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  connectFirestoreEmulator,
} from "firebase/firestore";
import { getAuth, connectAuthEmulator } from "firebase/auth";
import { getStorage } from "firebase/storage";
import { getMessaging, getToken, onMessage } from "firebase/messaging";

// Your web app's Firebase configuration
// For Firebase JS SDK v7.20.0 and later, measurementId is optional
const firebaseConfig = {
  apiKey: "AIzaSyDn5uzZ3BgewpBcv5VHXXNm7RNKe1Pi3Yg",
  authDomain: "foolball-payment.firebaseapp.com",
  projectId: "foolball-payment",
  storageBucket: "foolball-payment.firebasestorage.app",
  messagingSenderId: "398658240449",
  appId: "1:398658240449:web:da59bcb3a2f7c1db2c3940",
  measurementId: "G-TC5GWMCLL9",
};

// Initialize Firebase
const useEmulators = import.meta.env.VITE_USE_EMULATORS === "true";
const app = initializeApp(useEmulators ? {
  apiKey: "demo-api-key",
  authDomain: "demo-football.firebaseapp.com",
  projectId: "demo-football",
  appId: "demo-football-app",
} : firebaseConfig);
const analytics = useEmulators ? null : getAnalytics(app);
let db: ReturnType<typeof getFirestore>;
try {
  db = initializeFirestore(app, {
    localCache: persistentLocalCache({
      tabManager: persistentMultipleTabManager(),
    }),
  });
} catch {
  db = getFirestore(app);
}
const auth = getAuth(app);
const storage = getStorage(app);
if (useEmulators) {
  connectFirestoreEmulator(db, "127.0.0.1", 8080);
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
}
const messaging = useEmulators ? null : getMessaging(app);

// Function to request permission and get token
export const requestNotificationPermission = async () => {
  if (!messaging) return null;
  try {
    if (typeof Notification === "undefined") {
      console.warn("Notifications are not supported in this browser.");
      return null;
    }
    const permission = await Notification.requestPermission();
    if (permission === "granted") {
      console.log("Notification permission granted.");
      const currentToken = await getToken(messaging, {
        vapidKey:
          "BPwIdXHEntWSQ9AGkKSy7dcN7aO4TYQ67mV627wzVAvfPkFKau2DB7C8A91KRepbeBY93Pv9XsX_kn2Jv-5cn7Y",
      });
      if (currentToken) {
        console.log("FCM Token:", currentToken);
        return currentToken;
      } else {
        console.log(
          "No registration token available. Request permission to generate one."
        );
        return null;
      }
    } else {
      console.log("Unable to get permission to notify.");
      return null;
    }
  } catch (err) {
    console.error("An error occurred while retrieving token. ", err);
    return null;
  }
};

// Listen for foreground messages
if (messaging) onMessage(messaging, (payload) => {
  console.log("Message received. ", payload);
  // You can display a toast notification here
  // For example, using a library like react-toastify or a custom component
  new Notification(payload.notification.title, {
    body: payload.notification.body,
    icon: "/pwa-192x192.png",
  });
});

export { app, db, analytics, auth, storage };
