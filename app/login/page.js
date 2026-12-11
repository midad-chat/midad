'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

export default function LoginPage() {
  const router = useRouter();
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    setBusy(false);
    if (res.ok) {
      router.replace('/');
      router.refresh();
    } else {
      setError('كلمة المرور غير صحيحة');
    }
  }

  return (
    <div className="page" style={{ marginTop: '18vh' }}>
      <div className="card">
        <h2>مِداد</h2>
        <p className="note">أدخل كلمة المرور للدخول.</p>
        <form onSubmit={submit}>
          <label htmlFor="password">كلمة المرور</label>
          <input
            id="password"
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoFocus
          />
          {error && <p className="err" style={{ padding: 0, marginTop: 10 }}>{error}</p>}
          <button className="btn" type="submit" disabled={busy || !password}>
            دخول
          </button>
        </form>
      </div>
    </div>
  );
}
