/**
 * Firebase 初期化。
 *
 * 接続情報は .env.development（dev）/ .env.production（prod）から読み込む（どちらもコミット済み。秘密情報ではない）。
 * すべて揃っていない間は初期化せず、firebaseStatus.configured = false になる。
 * App.tsx は未設定のとき案内を出し、isDevEnvironment で試験用（dev）の帯を出す（A5）。
 */
import { initializeApp, type FirebaseApp } from 'firebase/app'
import { getAuth, type Auth } from 'firebase/auth'
import { getFirestore, type Firestore } from 'firebase/firestore'

const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
}

const configured = Object.values(config).every(
  (v) => typeof v === 'string' && v.length > 0,
)

let app: FirebaseApp | null = null
let auth: Auth | null = null
let db: Firestore | null = null

if (configured) {
  app = initializeApp(config as Record<string, string>)
  auth = getAuth(app)
  db = getFirestore(app)
}

export const firebaseStatus = {
  configured,
  projectId: config.projectId ?? null,
}

/** 試験用（dev）の Firebase プロジェクトにつながっているか。本番との見分けの表示に使う（§18 A5） */
export const isDevEnvironment = firebaseStatus.projectId === 'kaigo-shift-saas'

/** 管理者ユーザー招待用のセカンダリAppを作るときに再利用する（features/orgAdmin/inviteAdmin.ts） */
export const firebaseConfig = config

export { app, auth, db }
