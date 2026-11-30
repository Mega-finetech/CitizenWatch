const firebaseConfig = {
  apiKey: "AIzaSyC9tDJ4LiRXmsaaolAnqFuwG2PiDGRIOAs",
  authDomain: "citizenwatch-a1514.firebaseapp.com",
  projectId: "citizenwatch-a1514",
  storageBucket: "citizenwatch-a1514.firebasestorage.app",
  messagingSenderId: "144826767841",
  appId: "1:144826767841:web:ea1f57aa26a9e3efc6daa0"
};

firebase.initializeApp(firebaseConfig);
const auth = firebase.auth();
const db = firebase.firestore();
db.settings({ experimentalAutoDetectLongPolling: true });