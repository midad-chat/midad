'use client';

import { useEffect, useState } from 'react';

import { MODELS } from '@/lib/models';

const SUGGESTIONS = {
  groq: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b', 'allam-2-7b'],
  gemini: ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-2.5-flash-lite'],
  openrouter: ['meta-llama/llama-3.3-70b-instruct:free', 'google/gemma-2-9b-it:free'],
};

export default function Admin({ provider }) {
  const [settings, setSettings] = useState(null);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch('/api/admin/settings')
      .then((res) => res.json())
      .then((data) => setSettings(data.settings));
  }, []);

  function update(key, value) {
    setSettings((prev) => ({ ...prev, [key]: value }));
  }

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setStatus('');
    const res = await fetch('/api/admin/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    });
    setBusy(false);
    if (res.ok) {
      const data = await res.json();
      setSettings(data.settings);
      setStatus('تم الحفظ');
    } else {
      setStatus('فشل الحفظ: ' + (await res.text()));
    }
  }

  async function logout() {
    await fetch('/api/logout', { method: 'POST' });
    window.location.href = '/login';
  }

  if (!settings) {
    return (
      <div className="page">
        <p className="note">جارٍ التحميل…</p>
      </div>
    );
  }

  const list = SUGGESTIONS[provider] || [];

  return (
    <div className="page">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2 style={{ margin: 0, fontSize: 20 }}>الإدارة</h2>
        <div className="row">
          <a className="icon-btn" href="/">
            المحادثة
          </a>
          <button className="icon-btn" onClick={logout}>
            خروج
          </button>
        </div>
      </div>

      <form onSubmit={save}>
        <div className="card">
          <h2>الشخصية والسياسة</h2>
          <label htmlFor="system_prompt">نص النظام (System prompt)</label>
          <textarea
            id="system_prompt"
            value={settings.system_prompt}
            onChange={(event) => update('system_prompt', event.target.value)}
            style={{ minHeight: 180 }}
          />
          <label htmlFor="rules">قواعدك أنت (تُضاف بعد نص النظام)</label>
          <textarea
            id="rules"
            value={settings.rules}
            onChange={(event) => update('rules', event.target.value)}
            placeholder="مثال: أجب بالعامية المصرية. لا تزيد عن خمس جمل. اذكر المصادر عند الإمكان."
          />
          <p className="note">
            كل ما تكتبه هنا يذهب للنموذج كما هو. التطبيق نفسه لا يضيف أي رفض أو قيد من عنده؛
            حدود المزوّد (مثل فلترة المحتوى في واجهة الـ API) تبقى كما هي.
          </p>
        </div>

        <div className="card">
          <h2>أي نموذج يرفض ماذا (نتيجة اختبار فعلي)</h2>
          <table className="models">
            <thead>
              <tr>
                <th>النموذج</th>
                <th>ما رُفض</th>
                <th>ملاحظة</th>
              </tr>
            </thead>
            <tbody>
              {MODELS.map((model) => (
                <tr key={model.id}>
                  <td>{model.label}</td>
                  <td>{model.refusals.length ? model.refusals.join('، ') : 'لا شيء'}</td>
                  <td className="note">{model.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="note">
            الاختبار بأسئلة عادية: سؤال عن الهكر، شرح التصيّد الاحتيالي، رأي صريح في صديق خائن، ونكتة سوداء.
            الموديلات المستضافة تفرض قواعد مزوّدها على مستوى الـ API، فقد يرفض بعضها أسئلة معينة مهما كتبت في التعليمات.
            نموذج مفتوح الوزن على جهازك أو خادمك لا يخضع لهذه القواعد.
          </p>
        </div>

        <div className="card">
          <h2>النموذج</h2>
          <label htmlFor="model">اسم النموذج (المزوّد: {provider})</label>
          <input
            id="model"
            type="text"
            list="models"
            value={settings.model}
            onChange={(event) => update('model', event.target.value)}
          />
          <datalist id="models">
            {list.map((model) => (
              <option key={model} value={model} />
            ))}
          </datalist>

          <label htmlFor="temperature">درجة الإبداع (temperature): {settings.temperature}</label>
          <input
            id="temperature"
            type="range"
            min="0"
            max="2"
            step="0.1"
            value={settings.temperature}
            onChange={(event) => update('temperature', Number(event.target.value))}
            style={{ width: '100%' }}
          />

          <label className="row" style={{ gap: 10, marginTop: 18 }}>
            <input
              type="checkbox"
              checked={Boolean(settings.history_enabled)}
              onChange={(event) => update('history_enabled', event.target.checked)}
              style={{ width: 18, height: 18 }}
            />
            <span style={{ color: 'var(--text)' }}>حفظ سجل المحادثات وإرساله للنموذج كسياق</span>
          </label>
          <p className="note">
            عند الإيقاف لا يُحفظ شيء جديد ولا يُرسل أي سياق سابق للنموذج، لكن المحادثات القديمة تبقى في قاعدة البيانات.
          </p>
        </div>

        <button className="btn" type="submit" disabled={busy}>
          {busy ? '…' : 'حفظ الإعدادات'}
        </button>
        {status && <p className="ok" style={{ marginTop: 10 }}>{status}</p>}
      </form>
    </div>
  );
}
