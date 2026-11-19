import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { CalendarDays } from 'lucide-react'
import { sendPasswordResetEmail } from 'firebase/auth'
import { useAuth } from '../../context/AuthContext'
import { auth } from '../../lib/firebase'

/**
 * ログイン画面。改善指示書 D6（remaining-work-design.md §29）で、中央にロゴと枠を置き、
 * 「パスワードを忘れた方」（再設定メールの送信）を足した。ログインの処理と行き先は従来どおり
 */
export default function LoginPage() {
  const { signIn } = useAuth()
  const navigate = useNavigate()
  const [mode, setMode] = useState<'login' | 'reset'>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setSubmitting(true)
    setError(null)
    try {
      await signIn(email, password)
      navigate('/', { replace: true })
    } catch {
      setError('ログインできませんでした。メールアドレスとパスワードを確認してください。')
    } finally {
      setSubmitting(false)
    }
  }

  async function handleReset(e: FormEvent) {
    e.preventDefault()
    if (!auth) {
      setError('Firebase Authentication が未設定です')
      return
    }
    setSubmitting(true)
    setError(null)
    setNotice(null)
    try {
      auth.languageCode = 'ja'
      await sendPasswordResetEmail(auth, email.trim())
      // 登録の有無を外から調べられないよう、届いたかどうかにかかわらず同じ案内にする
      setNotice('入力したメールアドレスが登録されていれば、パスワードを設定し直すメールを送りました。メールのリンクから新しいパスワードを決めてください。届かないときは、迷惑メールのフォルダも見てください。')
    } catch (err) {
      const code = (err as { code?: string }).code
      if (code === 'auth/invalid-email') setError('メールアドレスの形が正しくありません。')
      else if (code === 'auth/user-not-found') {
        // 登録の有無を明かさない（上と同じ案内）
        setNotice('入力したメールアドレスが登録されていれば、パスワードを設定し直すメールを送りました。メールのリンクから新しいパスワードを決めてください。届かないときは、迷惑メールのフォルダも見てください。')
      } else setError('メールを送れませんでした。通信の状態を確かめて、もう一度お試しください。')
    } finally {
      setSubmitting(false)
    }
  }

  function switchMode(next: 'login' | 'reset') {
    setMode(next)
    setError(null)
    setNotice(null)
  }

  return (
    <main className="login-page">
      <div className="login-brand">
        <span className="login-brand-mark" aria-hidden="true">
          <CalendarDays size={22} strokeWidth={2} />
        </span>
        <div>
          <h1 className="login-brand-name">SHIFT MAKER</h1>
          <p className="login-brand-sub">介護シフト作成</p>
        </div>
      </div>

      <section className="login-card">
        {mode === 'login' ? (
          <>
            <h2>ログイン</h2>
            <form onSubmit={handleSubmit} className="form-stack">
              <label>
                メールアドレス
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  autoComplete="username"
                />
              </label>
              <label>
                パスワード
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  autoComplete="current-password"
                />
              </label>
              {error && <p className="warn">{error}</p>}
              <button type="submit" disabled={submitting}>
                {submitting ? 'ログイン中…' : 'ログイン'}
              </button>
            </form>
            <p className="login-switch">
              <button type="button" className="link-btn" onClick={() => switchMode('reset')}>
                パスワードを忘れた方
              </button>
            </p>
          </>
        ) : (
          <>
            <h2>パスワードの再設定</h2>
            <p className="muted login-help">
              登録しているメールアドレスを入れてください。パスワードを設定し直すためのメールを送ります。
            </p>
            <form onSubmit={handleReset} className="form-stack">
              <label>
                メールアドレス
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  autoComplete="username"
                />
              </label>
              {error && <p className="warn">{error}</p>}
              {notice && <p className="ok">{notice}</p>}
              <button type="submit" disabled={submitting}>
                {submitting ? '送信中…' : '再設定のメールを送る'}
              </button>
            </form>
            <p className="login-switch">
              <button type="button" className="link-btn" onClick={() => switchMode('login')}>
                ログインに戻る
              </button>
            </p>
          </>
        )}
      </section>
    </main>
  )
}
