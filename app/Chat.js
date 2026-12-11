'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeSanitize from 'rehype-sanitize';
import { MODELS } from '@/lib/models';

// Some models send a whole answer with literal \n sequences instead of real
// newlines. Turn those back into real ones before rendering, otherwise the
// Markdown arrives as one long line and no table or code block can form.
function normalizeMarkdown(text) {
  if (!text) return '';
  const literal = (text.match(/\\n/g) || []).length;
  const real = (text.match(/\n/g) || []).length;
  if (literal > 0 && literal > real) {
    return text.replace(/\\n/g, '\n').replace(/\\t/g, '\t');
  }
  return text;
}

function arabicError(detail, fallback) {
  try {
    const parsed = JSON.parse(detail);
    const map = {
      'too many requests': 'استنى شوية قبل ما تبعت رسالة تانية.',
      unauthorized: 'الجلسة انتهت، سجّل الدخول من جديد.',
      'message and conversationId are required': 'الرسالة فاضية.',
      'message too long': 'الرسالة طويلة جداً، اختصرها شوية.',
    };
    const raw = (parsed && parsed.error) || '';
    return map[raw] || raw || fallback;
  } catch {
    return detail && detail.length < 200 && !/[<>{}]/.test(detail) ? detail : fallback;
  }
}

const markdownComponents = {
  // react-markdown wraps blocks in <pre><code>; we render our own frame.
  pre: ({ children }) => <>{children}</>,
  code: ({ className, children }) => {
    const language = /language-([\w+-]+)/.exec(className || '');
    if (!language) return <code className="inline-code">{children}</code>;
    return (
      <div className="codeblock">
        <div className="codehead">
          <span>{language[1]}</span>
          <button type="button" onClick={() => navigator.clipboard.writeText(String(children))}>
            نسخ
          </button>
        </div>
        <pre>
          <code>{children}</code>
        </pre>
      </div>
    );
  },
};

export default function Chat() {
  const [conversations, setConversations] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [error, setError] = useState('');
  const [offline, setOffline] = useState(false);
  const endRef = useRef(null);
  const taRef = useRef(null);
  const abortRef = useRef(null);
  const [copiedIndex, setCopiedIndex] = useState(-1);
  const [model, setModel] = useState(() => {
    if (typeof window === 'undefined') return '';
    return window.localStorage.getItem('midad:model') || '';
  });
  const [query, setQuery] = useState('');
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef(null);

  const loadConversations = useCallback(async () => {
    const res = await fetch('/api/conversations');
    if (!res.ok) return;
    const data = await res.json();
    setConversations(data.conversations || []);
  }, []);

  useEffect(() => {
    loadConversations();
  }, [loadConversations]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [messages]);

  async function openConversation(id) {
    setDrawer(false);
    setError('');
    const res = await fetch('/api/conversations/' + id);
    if (!res.ok) return;
    const data = await res.json();
    setActiveId(id);
    setMessages(data.messages || []);
  }

  function newChat() {
    setActiveId(null);
    setMessages([]);
    setInput('');
    setError('');
    setDrawer(false);
    taRef.current?.focus();
  }

  async function deleteConversation(id, event) {
    event.stopPropagation();
    await fetch('/api/conversations/' + id, { method: 'DELETE' });
    if (id === activeId) newChat();
    loadConversations();
  }

  async function send(event) {
    event?.preventDefault();
    const text = input.trim();
    if (!text || busy) return;

    setBusy(true);
    setError('');
    setInput('');
    setMessages((prev) => [...prev, { role: 'user', content: text }, { role: 'assistant', content: '' }]);

    try {
      let conversationId = activeId;
      if (!conversationId) {
        const res = await fetch('/api/conversations', { method: 'POST' });
        const data = await res.json();
        conversationId = data.conversation?.id;
        if (!conversationId) throw new Error('تعذر إنشاء محادثة');
        setActiveId(conversationId);
      }

      const controller = new AbortController();
      abortRef.current = controller;
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId, message: text, model: model || undefined }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const detail = await res.text();
        throw new Error(arabicError(detail, 'فشل الاتصال بالنموذج، جرّب تاني.'));
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let answer = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        answer += decoder.decode(value, { stream: true });
        setMessages((prev) => {
          const next = prev.slice();
          next[next.length - 1] = { role: 'assistant', content: answer };
          return next;
        });
      }
      loadConversations();
    } catch (err) {
      if (err.name !== 'AbortError') {
        setError('حصل خطأ: ' + err.message);
        setMessages((prev) => (prev[prev.length - 1]?.content === '' ? prev.slice(0, -1) : prev));
      }
      loadConversations();
    } finally {
      abortRef.current = null;
      setBusy(false);
      if (taRef.current) taRef.current.style.height = 'auto';
      taRef.current?.focus();
    }
  }

  async function uploadFile(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setUploading(true);
    setError('');
    const form = new FormData();
    form.append('file', file);
    try {
      const res = await fetch('/api/documents', { method: 'POST', body: form });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'فشل الرفع');
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content:
            'أضفت الملف **' + data.document.filename + '** (' + data.chunks + ' مقطع' +
            (data.ocr ? '، قُرئ بالتعرف الضوئي لأنه صورة' : '') +
            '). اسألني عنه في أي وقت.',
        },
      ]);
    } catch (err) {
      setError('تعذر رفع الملف: ' + err.message);
    } finally {
      setUploading(false);
    }
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedIndex(messages.findIndex((m) => m.content === text));
      setTimeout(() => setCopiedIndex(-1), 1500);
    } catch {
      // clipboard blocked: nothing else to do
    }
  }

  async function regenerate() {
    if (busy) return;
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    if (!lastUser) return;
    const trimmed = messages.slice(0, messages.length - 1);
    setMessages([...trimmed, { role: 'assistant', content: '' }]);
    setBusy(true);
    setError('');
    try {
      const controller = new AbortController();
      abortRef.current = controller;
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: activeId, message: lastUser.content, regenerate: true, model: model || undefined }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const detail = await res.text();
        throw new Error(arabicError(detail, 'تعذر إعادة التوليد، جرّب تاني.'));
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let answer = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        answer += decoder.decode(value, { stream: true });
        setMessages((prev) => {
          const next = prev.slice();
          next[next.length - 1] = { role: 'assistant', content: answer };
          return next;
        });
      }
    } catch (err) {
      if (err.name !== 'AbortError') setError('حصل خطأ: ' + err.message);
    } finally {
      abortRef.current = null;
      setBusy(false);
    }
  }

  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem('midad:model', model || '');
  }, [model]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const update = () => setOffline(!navigator.onLine);
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  function onKeyDown(event) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      send();
    }
  }

  function autoGrow(event) {
    const el = event.target;
    el.style.height = 'auto';
    el.style.height = Math.max(52, Math.min(el.scrollHeight, window.innerHeight * 0.25)) + 'px';
  }

  return (
    <div className="app">
      <div className="topbar">
        <button className="icon-btn" onClick={() => setDrawer(true)} aria-label="المحادثات">
          ☰
        </button>
        <h1>مِداد</h1>
        <div className="spacer" />
        <a className="icon-btn" href="/admin" aria-label="الإدارة">
          ⚙︎
        </a>
        <button className="icon-btn new-chat" onClick={newChat} aria-label="محادثة جديدة" title="محادثة جديدة">
          <span className="label">محادثة جديدة</span>
          <span className="plus">+</span>
        </button>
      </div>

      <div className="messages">
        <div className="wrap">
          {messages.length === 0 && (
            <div className="empty">
              <strong>مِداد</strong>
              اكتب رسالتك بالعربية وسأجيب فوراً.
            </div>
          )}
          {messages.map((message, index) => (
            <div key={index} className={'msg ' + message.role}>
              <div className="bubble">
                {message.role === 'assistant' ? (
                  message.content ? (
                    <Markdown
                      remarkPlugins={[remarkGfm]}
                      rehypePlugins={[rehypeSanitize]}
                      components={markdownComponents}
                    >
                      {normalizeMarkdown(message.content)}
                    </Markdown>
                  ) : (
                    busy && index === messages.length - 1 ? '…' : ''
                  )
                ) : (
                  message.content
                )}
                {message.role === 'assistant' && message.content && !busy && (
                  <div className="actions">
                    <button type="button" onClick={() => copyText(message.content)}>
                      {copiedIndex === index ? '✓ تم' : 'نسخ'}
                    </button>
                    {index === messages.length - 1 && (
                      <button type="button" onClick={regenerate}>
                        إعادة التوليد
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          ))}
          <div ref={endRef} />
        </div>
      </div>

      {offline && (
        <div className="err" role="status">
          لا يوجد اتصال بالإنترنت. الرسائل مش هتتبعت لحد ما الاتصال يرجع.
        </div>
      )}
      {error && <div className="err">{error}</div>}

      <div className="composer">
        <form onSubmit={send}>
          <input
            ref={fileRef}
            type="file"
            accept=".pdf,.txt,.md,.csv,.json"
            onChange={uploadFile}
            style={{ display: 'none' }}
          />
          <div className="field">
            <textarea
              ref={taRef}
              value={input}
              maxLength={8000}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={onKeyDown}
              onInput={autoGrow}
              placeholder="اكتب رسالتك…"
              rows={1}
            />
            <div className="field-tools">
              {busy ? (
                <button className="send round stop" type="button" onClick={() => abortRef.current?.abort()} aria-label="إيقاف">
                  <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor" /></svg>
                </button>
              ) : (
                <button className="send round" type="submit" disabled={!input.trim()} aria-label="إرسال">
                  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" style={{ transform: 'scaleX(-1)' }}>
                    <path d="M3.4 20.4l17.5-8.4c.8-.4.8-1.6 0-2L3.4 1.6c-.7-.3-1.4.3-1.2 1l2 6.4c.1.4.5.7.9.7l9.6.3-9.6.3c-.4 0-.8.3-.9.7l-2 6.4c-.2.7.5 1.3 1.2 1z" fill="currentColor" />
                  </svg>
                </button>
              )}
              <button
                className="tool-btn attach"
                type="button"
                onClick={() => fileRef.current?.click()}
                disabled={uploading}
                aria-label="أرفق ملفاً"
                title="أرفق ملفاً (PDF أو نص)"
              >
                {uploading ? '…' : '📎'}
              </button>
              <select
                className="model-pick"
                value={model}
                onChange={(event) => setModel(event.target.value)}
                aria-label="النموذج"
              >
                <option value="">النموذج الافتراضي</option>
                {MODELS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </form>
      </div>

      {drawer && (
        <>
          <div className="drawer-backdrop" onClick={() => setDrawer(false)} />
          <aside className="drawer">
            <header>
              <strong style={{ flex: 1 }}>المحادثات</strong>
              <button className="icon-btn" onClick={newChat}>
                + جديدة
              </button>
            </header>
            <div style={{ padding: '0 8px 8px' }}>
              <input
                type="text"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="ابحث في المحادثات"
                aria-label="ابحث في المحادثات"
              />
            </div>
            <div className="list">
              {conversations.length === 0 && (
                <p className="note" style={{ padding: '10px 12px' }}>
                  لا توجد محادثات بعد.
                </p>
              )}
              {conversations
                .filter((c) => !query.trim() || (c.title || '').includes(query.trim()))
                .map((conversation) => (
                <button
                  key={conversation.id}
                  className={'conv' + (conversation.id === activeId ? ' active' : '')}
                  onClick={() => openConversation(conversation.id)}
                >
                  <span>{conversation.title || 'محادثة'}</span>
                  <small
                    onClick={(event) => deleteConversation(conversation.id, event)}
                    className="del"
                    title="حذف"
                  >
                    ✕
                  </small>
                </button>
              ))}
            </div>
          </aside>
        </>
      )}
    </div>
  );
}
