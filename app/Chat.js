'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeSanitize from 'rehype-sanitize';
import { MODELS } from '@/lib/models';

// Some models send a whole answer with literal \n sequences instead of real
// newlines. Turn those back into real ones before rendering, otherwise the
// Markdown arrives as one long line and no table or code block can form.
const AR_MONTHS = ['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'];

// 2025-03-09 reads badly inside Arabic: show it as 9 مارس 2025.
function humanizeDates(text) {
  return text.replace(/\b(19|20)(\d{2})-(\d{2})-(\d{2})\b/g, (whole, century, year, month, day) => {
    const monthIndex = Number(month) - 1;
    if (monthIndex < 0 || monthIndex > 11) return whole;
    const dayNumber = Number(day);
    if (!dayNumber || dayNumber > 31) return whole;
    return dayNumber + ' ' + AR_MONTHS[monthIndex] + ' ' + century + year;
  });
}

function normalizeMarkdown(text) {
  if (!text) return '';
  const literal = (text.match(/\\n/g) || []).length;
  const real = (text.match(/\n/g) || []).length;
  const fixed =
    literal > 0 && literal > real ? text.replace(/\\n/g, '\n').replace(/\\t/g, '\t') : text;
  return humanizeDates(fixed);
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

// The route streams status and error markers next to the answer text:
// [[P]] a quiet progress line, [[E]] {arabic, detail} a mapped provider error.
function readStream(raw, final = false) {
  const lines = raw.split('\n');
  if (!final) lines.pop(); // the last line may still be arriving
  let answer = '';
  let progress = '';
  let error = null;
  let model = '';
  let cut = false;
  let stopped = false;
  for (const line of lines) {
    if (line.startsWith('[[P]]')) progress = line.slice(5).trim();
    else if (line.startsWith('[[M]]')) model = line.slice(5).trim();
    else if (line === '[[T]]') cut = true;
    else if (line === '[[S]]') stopped = true;
    // [[R]] means: throw away what arrived and take the answer that follows.
    else if (line.startsWith('[[R]]')) answer = '';
    else if (line.startsWith('[[E]]')) {
      try {
        error = JSON.parse(line.slice(5));
      } catch {
        error = { arabic: 'حصلت مشكلة في توليد الرد، جرّب تاني.' };
      }
    } else answer += line + '\n';
  }
  return { answer: final ? answer.replace(/\n$/, '') : answer, progress, error, model, cut, stopped };
}

// Stored answers keep their markers so a reloaded conversation still knows the
// reply was cut off or stopped. They are never shown as text.
function splitMarkers(content) {
  let text = String(content || '');
  let cut = false;
  let stopped = false;
  if (text.includes('[[T]]')) {
    cut = true;
    text = text.replace(/\[\[T\]\]/g, '');
  }
  if (text.includes('[[S]]') || text.includes('[تم إيقاف الرد]')) {
    stopped = true;
    text = text.replace(/\[\[S\]\]/g, '').replace(/\[تم إيقاف الرد\]/g, '');
  }
  return { text: text.replace(/\s+$/, ''), cut, stopped };
}

// Both error shapes the API can send: {error:{arabic,detail}} and {error:'code'}.
function failureFrom(data) {
  const raw = data && data.error;
  if (raw && typeof raw === 'object') {
    return { arabic: raw.arabic || 'تعذر إكمال الطلب، جرّب تاني.', detail: raw.detail || '' };
  }
  const known = {
    'too many requests': 'استنى شوية قبل ما تبعت رسالة تانية.',
    unauthorized: 'الجلسة انتهت، سجّل الدخول من جديد.',
    'message and conversationId are required': 'الرسالة فاضية.',
    'message too long': 'الرسالة طويلة جداً، اختصرها شوية.',
  };
  return { arabic: known[raw] || 'تعذر إكمال الطلب، جرّب تاني.', detail: typeof raw === 'string' ? raw : '' };
}

// Day dividers between message groups, in Arabic, from the stored timestamps.
function dayOf(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString().slice(0, 10);
}

function dayLabel(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('ar-EG', { day: 'numeric', month: 'long', year: 'numeric' });
}

// The time under a message: short, Arabic, and never a wall of digits.
function shortTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('ar-EG', { hour: 'numeric', minute: '2-digit' });
}

function shortDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const sameYear = date.getFullYear() === new Date().getFullYear();
  // An older chat keeps its own date, and a chat from another year says which
  // year, so the list never quietly claims everything happened today.
  return date.toLocaleDateString(
    'ar-EG',
    sameYear
      ? { day: 'numeric', month: 'short' }
      : { day: 'numeric', month: 'short', year: 'numeric' }
  );
}

const MAX_FILES = 4;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const FILE_OK = (file) =>
  /^(application\/pdf|text\/|image\/)/.test(file.type || '') || /\.(pdf|txt|md|csv|json)$/i.test(file.name);
const AR_DIGITS = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
const ar = (value) => String(value).replace(/[0-9]/g, (digit) => AR_DIGITS[Number(digit)]);
const humanSize = (bytes) => {
  if (bytes < 1024) return bytes + ' بايت';
  if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + ' ك.ب';
  return (bytes / (1024 * 1024)).toFixed(1) + ' م.ب';
};
const fileIcon = (type, name) => {
  if ((type || '').startsWith('image/')) return '🖼';
  if (/pdf/i.test(type || '') || /\.pdf$/i.test(name)) return '📄';
  return '🗒';
};
const tsvToMarkdown = (text) => {
  const rows = text.replace(/\r/g, '').trim().split('\n').filter(Boolean).map((row) => row.split('\t'));
  if (rows.length < 2 || !rows[0] || rows[0].length < 2) return text;
  const head = '| ' + rows[0].join(' | ') + ' |';
  const sep = '| ' + rows[0].map(() => '---').join(' | ') + ' |';
  return [head, sep, ...rows.slice(1).map((row) => '| ' + row.join(' | ') + ' |')].join('\n');
};

const STARTERS = [
  'لخّص لي ملفاً أرفعه لك',
  'اكتب عقد عمل عربي بسيط',
  'اشرح فكرة صعبة بمثال',
];

// The model sometimes writes Arabic inside code (identifiers, string literals,
// comments). The block stays left-to-right, and each Arabic run is isolated so
// it displays in its own logical order instead of being reordered by the
// surrounding LTR text.
const ARABIC_RUN =
  /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF](?:[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF\s_\-]*[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF])?/g;

function isolateArabic(text) {
  const value = String(text ?? '');
  if (!/[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/.test(value)) return value;
  const pieces = [];
  let last = 0;
  let match;
  ARABIC_RUN.lastIndex = 0;
  while ((match = ARABIC_RUN.exec(value)) !== null) {
    if (match.index > last) pieces.push(value.slice(last, match.index));
    pieces.push(
      <span className="ar-run" dir="rtl" key={match.index}>
        {match[0]}
      </span>
    );
    last = match.index + match[0].length;
  }
  if (last < value.length) pieces.push(value.slice(last));
  return pieces;
}

function buildMarkdownComponents(openPreview) {
  return {
  // Every fenced block arrives wrapped in <pre>. The frame is built here so a
  // fence without a language still renders as a block, just with no label.
    pre: ({ children }) => {
      const child = Array.isArray(children) ? children[0] : children;
      const props = (child && child.props) || {};
      const language = /language-([\w+-]+)/.exec(props.className || '');
      return <CodeBlock language={language ? language[1] : ''} code={String(props.children ?? '')} />;
    },
    code: ({ children }) => <code className="inline-code">{isolateArabic(children)}</code>,
    // A wide table scrolls inside the message, never the whole page.
    table: ({ children }) => (
      <div className="table-wrap">
        <table>{children}</table>
      </div>
    ),
    // A generated PDF opens in the app first, so nothing downloads by accident.
    a: ({ href, children }) => {
      const link = String(href || '');
      if (/^\/api\/files\/.+\.pdf/i.test(link)) {
        return (
          <a
            href={link}
            className="docbtn"
            onClick={(event) => {
              event.preventDefault();
              // The document's own HTML sits beside the PDF, so the preview
              // renders inside the app instead of leaning on the phone's viewer.
              const [path, search] = link.split('?');
              const htmlPath = path.replace(/\.pdf$/i, '.html');
              const params = new URLSearchParams(search || '');
              const fileName = (params.get('name') || '').replace(/\.pdf$/i, '').trim();
              openPreview({
                url: htmlPath + '?inline=1&' + (search || ''),
                title: fileName || String(children).replace('تحميل', 'معاينة'),
              });
            }}
          >
            {children}
          </a>
        );
      }
      return (
        <a href={link} target="_blank" rel="noreferrer">
          {children}
        </a>
      );
    },
  };
}

// Long lines wrap by default so nothing is cut off on a phone, with a hanging
// indent so a continuation reads as part of the same line. Anyone who prefers
// the raw layout can switch wrapping off from the header.
function CodeBlock({ language, code }) {
  const [wrap, setWrap] = useState(true);
  const [saving, setSaving] = useState(false);

  async function download() {
    setSaving(true);
    try {
      const res = await fetch('/api/code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ language: language || 'txt', code }),
      });
      const data = await res.json();
      if (!res.ok || !data.url) throw new Error(data.error || 'تعذر حفظ الملف');
      const link = document.createElement('a');
      link.href = data.url;
      link.download = data.name;
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch (problem) {
      window.alert(problem.message || 'تعذر حفظ الملف');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={'codeblock' + (wrap ? ' wrap' : '')}>
      <div className={'codehead' + (language ? '' : ' nolabel')}>
        {language ? <span>{language}</span> : <span className="code-nolabel" aria-hidden="true" />}
        <span className="code-actions">
          <button type="button" onClick={() => setWrap((value) => !value)} aria-pressed={wrap}>
            {wrap ? 'بلا التفاف' : 'التفاف الأسطر'}
          </button>
          <button type="button" onClick={() => navigator.clipboard.writeText(code)}>
            نسخ
          </button>
          <button type="button" onClick={download} disabled={saving}>
            {saving ? '…' : 'تحميل الملف'}
          </button>
        </span>
      </div>
      <pre>
        <code>{isolateArabic(code)}</code>
      </pre>
    </div>
  );
}

export default function Chat() {
  const [conversations, setConversations] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [followUps, setFollowUps] = useState([]);
  const [input, setInput] = useState('');
  const [hint, setHint] = useState('');
  const [undoText, setUndoText] = useState(null);
  const [slow, setSlow] = useState(false);
  const [escArmed, setEscArmed] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [dragPreview, setDragPreview] = useState('');
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [style, setStyle] = useState('');
  const [pending, setPending] = useState([]);
  const [rejected, setRejected] = useState('');
  const [lastFile, setLastFile] = useState(null);
  const [plusOpen, setPlusOpen] = useState(false);
  const [quiet, setQuiet] = useState(false);
  const [awaiting, setAwaiting] = useState(false);
  const [assisting, setAssisting] = useState('');
  const [interrupted, setInterrupted] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const xhrRef = useRef(null);
  const sendingRef = useRef(false);
  const recRef = useRef(null);
  const sentRef = useRef([]);
  const [busy, setBusy] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [preview, setPreview] = useState(null);
  // name -> {path,type,size} for the files uploaded inside this conversation,
  // so an old message's chip can still open its file.
  const [chatFiles, setChatFiles] = useState({});
  const [openFiles, setOpenFiles] = useState({});
  const [editText, setEditText] = useState('');
  const markdownComponents = useMemo(() => buildMarkdownComponents(setPreview), []);
  const [error, setError] = useState('');
  const [offline, setOffline] = useState(false);
  const endRef = useRef(null);
  const listRef = useRef(null);
  const pinnedRef = useRef(true);
  const [away, setAway] = useState(false);
  const taRef = useRef(null);
  const abortRef = useRef(null);
  const [copiedIndex, setCopiedIndex] = useState(-1);
  const [available, setAvailable] = useState(null);
  const [model, setModel] = useState(() => {
    if (typeof window === 'undefined') return '';
    return window.localStorage.getItem('midad:model') || '';
  });
  const [query, setQuery] = useState('');
  const [uploading, setUploading] = useState(false);
  const [rowMenu, setRowMenu] = useState(null);
  const pressRef = useRef(null);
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
    let alive = true;
    fetch('/api/models')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!alive || !data?.models) return;
        setAvailable(data.models);
        // A stored choice the server cannot serve is dropped, not shown as a lie.
        setModel((current) => (current && !data.models.some((item) => item.id === current) ? '' : current));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    setQuiet(window.localStorage.getItem('midad:quiet') === '1');
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem('midad:quiet', quiet ? '1' : '0');
  }, [quiet]);

  useEffect(() => {
    if (!recording) return undefined;
    const timer = window.setInterval(() => setRecordSeconds((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [recording]);

  // The box is ready to type on the first load, no extra click.
  useEffect(() => {
    taRef.current?.focus();
  }, []);

  // Drafts are per conversation, so switching chats or reloading never loses typing.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    setInput(window.localStorage.getItem(draftKey(activeId)) || '');
    setEscArmed(false);
    setUndoText(null);
  }, [activeId]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (input) window.localStorage.setItem(draftKey(activeId), input);
    else window.localStorage.removeItem(draftKey(activeId));
  }, [input, activeId]);

  // The page follows the stream only while the reader is at the bottom. Someone
  // reading an older message is never dragged down by the next chunk, and the
  // jump button is the only thing that moves them.
  useEffect(() => {
    const box = listRef.current;
    if (!box || !pinnedRef.current) return;
    box.scrollTop = box.scrollHeight;
  }, [messages]);

  function trackScroll(event) {
    const box = event.currentTarget;
    const distance = box.scrollHeight - box.scrollTop - box.clientHeight;
    pinnedRef.current = distance < 90;
    setAway(distance > 280);
  }

  function jumpToLatest() {
    const box = listRef.current;
    if (!box) return;
    pinnedRef.current = true;
    setAway(false);
    box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' });
  }

  async function openConversation(id) {
    setDrawer(false);
    setRowMenu(null);
    setError('');
    const res = await fetch('/api/conversations/' + id);
    if (!res.ok) return;
    const data = await res.json();
    setActiveId(id);
    setMessages(data.messages || []);
    setChatFiles({});
    setOpenFiles({});
    fetch('/api/conversations/' + id + '/files')
      .then((answer) => (answer.ok ? answer.json() : null))
      .then((payload) => {
        if (!payload?.files) return;
        const map = {};
        for (const file of payload.files) map[file.name] = file;
        setChatFiles(map);
      })
      .catch(() => {});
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

  const trimmedInput = input.trim();
  const completion = trimmedInput
    ? STARTERS.find((item) => item.startsWith(trimmedInput) && item !== trimmedInput) || ''
    : '';
  const loneLink = /^https?:\/\/\S+$/.test(trimmedInput) ? trimmedInput : '';

  function draftKey(id) {
    return 'midad:draft:' + (id || 'new');
  }

  // The error card's retry asks the same question again, from the message that
  // produced it, without the owner having to type it a second time.
  function retryFrom(index) {
    for (let i = index - 1; i >= 0; i -= 1) {
      if (messages[i]?.role === 'user' && messages[i].content) {
        send(null, messages[i].content);
        return;
      }
    }
  }

  async function send(event, override) {
    event?.preventDefault();
    const text = (override ?? input).trim();
    if (uploading) {
      setHint('استنى لحد ما الملف يخلص رفع.');
      return;
    }
    if (sendingRef.current) {
      setHint('استنى شوية، لسه بجهّز الرد.');
      return;
    }
    if (busy) {
      setHint('استنى شوية، لسه بجهّز الرد.');
      return;
    }
    if (!text) {
      setHint('اكتب رسالة الأول.');
      return;
    }

    sendingRef.current = true;
    setBusy(true);
    setError('');
    setHint('');
    setFollowUps([]);
    sentRef.current = [text, ...sentRef.current.filter((item) => item !== text)].slice(0, 3);
    setHistoryIndex(-1);
    if (!override) {
      setInput('');
      if (typeof window !== 'undefined') window.localStorage.removeItem(draftKey(activeId));
    }
    feedback();
    setAwaiting(true);
    setInterrupted(false);
    const startedAt = Date.now();
    const slowTimer = window.setTimeout(() => setSlow(true), 3000);

    try {
      const controller = new AbortController();
      abortRef.current = controller;
      let conversationId = activeId;
      if (!conversationId) {
        const res = await fetch('/api/conversations', { method: 'POST' });
        const data = await res.json();
        conversationId = data.conversation?.id;
        if (!conversationId) throw new Error('تعذر إنشاء محادثة');
        setActiveId(conversationId);
      }

      if (controller.signal.aborted) {
        sendingRef.current = false;
        setMessages((prev) => {
          const last = prev[prev.length - 1];
          if (last?.role === 'assistant' && !last.content) return prev.slice(0, -1);
          return prev;
        });
        return;
      }

      // Files ride with the message: they upload first, and the message only
      // appears once the whole set has landed.
      const sentFiles = [];
      if (pending.length) {
        setUploading(true);
        for (const item of pending) {
          setPending((prev) => prev.map((entry) => (entry.id === item.id ? { ...entry, status: 'uploading', progress: 0 } : entry)));
          try {
            await uploadOne(item, conversationId, (progress) => {
              setPending((prev) => prev.map((entry) => (entry.id === item.id ? { ...entry, progress } : entry)));
            });
          } catch (uploadError) {
            setUploading(false);
            setPending((prev) => prev.map((entry) => ({ ...entry, status: 'queued', progress: 0 })));
            setError('تعذر رفع الملف: ' + uploadError.message + '. الرسالة لم تُرسل، والملفات باقية في الصندوق.');
            sendingRef.current = false;
            setBusy(false);
            window.clearTimeout(slowTimer);
            setSlow(false);
            return;
          }
          sentFiles.push({ name: item.name, size: item.size, type: item.type });
        }
        setUploading(false);
        setLastFile(pending[pending.length - 1].file || null);
        setPending([]);
      }

      const stamp = new Date().toISOString();
      setMessages((prev) => [
        ...prev,
        { role: 'user', content: text, attachments: sentFiles, created_at: stamp },
        { role: 'assistant', content: '', created_at: stamp },
      ]);

      const runTurn = async (extra) => {
        const res = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            conversationId,
            message: text,
            model: model || undefined,
            style: override ? undefined : style || undefined,
            ...extra,
          }),
          signal: controller.signal,
        });

        if (!res.ok) {
          const data = await res.json().catch(() => null);
          const failure = failureFrom(data);
          setInput(text);
          setAwaiting(false);
          setMessages((prev) => {
            const next = prev.slice();
            next[next.length - 1] = { role: 'assistant', content: '', error: failure };
            return next;
          });
          loadConversations();
          return null;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let raw = '';
        const apply = (final) => {
          const parsed = readStream(raw, final);
          if (parsed.answer) setAwaiting(false);
          const seconds = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
          const answeredId = parsed.model || model;
          const modelLabel =
            (MODELS.find((item) => item.id === answeredId) || {}).label || 'النموذج الافتراضي';
          setMessages((prev) => {
            const next = prev.slice();
            const previous = next[next.length - 1];
            next[next.length - 1] = {
              role: 'assistant',
              content: parsed.answer,
              progress: parsed.progress,
              error: parsed.error,
              cut: parsed.cut || undefined,
              stopped: parsed.stopped || undefined,
              // The time the answer arrived stays on the message; rebuilding the
              // object on every stream paint used to drop it.
              created_at: previous?.created_at,
              meta: parsed.answer ? { model: modelLabel, seconds } : undefined,
            };
            return next;
          });
          return parsed;
        };
        // Repainting on every token re-parses the whole Markdown dozens of
        // times a second and makes the text stutter. Paint at most every 70ms;
        // the final paint below still shows the last character.
        let lastPaint = 0;
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          raw += decoder.decode(value, { stream: true });
          const now = Date.now();
          if (now - lastPaint < 70) continue;
          lastPaint = now;
          apply(false);
        }
        return apply(true);
      };

      let parsed = await runTurn({});
      if (parsed && !parsed.answer && !parsed.error && !controller.signal.aborted) {
        // An empty body is never shown to the owner: one silent retry first.
        setMessages((prev) => {
          const next = prev.slice();
          next[next.length - 1] = { role: 'assistant', content: '', progress: 'بجرّب تاني…' };
          return next;
        });
        parsed = await runTurn({ regenerate: true });
      }
      if (parsed && !parsed.answer && !parsed.error && !controller.signal.aborted) {
        setMessages((prev) => {
          const next = prev.slice();
          next[next.length - 1] = {
            role: 'assistant',
            content: '',
            error: { arabic: 'ما وصلتش إجابة من النموذج. جرّب تاني.', detail: '' },
          };
          return next;
        });
      }
      setFollowUps(['اختصرها في سطر واحد', 'اشرحها بمثال بسيط', 'اكتب أهم النقاط كخطوات']);
      loadConversations();
    } catch (err) {
      if (err.name === 'AbortError') {
        setInterrupted(true);
        // A stop before the first word should not leave an empty bubble behind.
        setMessages((prev) => {
          const last = prev[prev.length - 1];
          if (last?.role === 'assistant' && !last.content) return prev.slice(0, -1);
          return prev;
        });
      } else {
        setError('تعذر إكمال الطلب، جرّب تاني.');
        setInput(text);
        setMessages((prev) => {
          const last = prev[prev.length - 1];
          if (last?.role === 'assistant' && !last.content && !last.error) return prev.slice(0, -1);
          return prev;
        });
      }
      loadConversations();
    } finally {
      sendingRef.current = false;
      window.clearTimeout(slowTimer);
      setSlow(false);
      setAwaiting(false);
      abortRef.current = null;
      setBusy(false);
      if (taRef.current) taRef.current.style.height = 'auto';
      taRef.current?.focus();
      const box = taRef.current;
      if (box) box.setSelectionRange(box.value.length, box.value.length);
    }
  }

  function uploadFileFromInput(event) {
    const files = event.target.files;
    event.target.value = '';
    if (files && files.length) addFiles(files);
  }

  function addFiles(list) {
    const files = Array.from(list || []);
    const next = [...pending];
    let rejectName = '';
    for (const file of files) {
      if (next.length >= MAX_FILES) {
        rejectName = file.name;
        break;
      }
      if (!FILE_OK(file) || file.size > MAX_FILE_BYTES) {
        rejectName = file.name;
        continue;
      }
      next.push({
        id: 'f' + Date.now() + Math.random().toString(36).slice(2, 6),
        name: file.name,
        size: file.size,
        type: file.type,
        status: 'queued',
        progress: 0,
        file,
      });
    }
    setPending(next);
    if (rejectName) {
      setRejected('مرفوض: ' + rejectName + ' — الحد ' + ar(MAX_FILES) + ' ملفات، وكل ملف لحد ٢٠ م.ب.');
      window.setTimeout(() => setRejected(''), 5000);
    }
  }

  function removePending(id) {
    const item = pending.find((entry) => entry.id === id);
    if (item?.status === 'uploading') {
      try {
        xhrRef.current?.abort();
      } catch {
        // nothing to abort
      }
    }
    setPending((prev) => prev.filter((entry) => entry.id !== id));
  }

  function uploadOne(item, conversationId, onProgress) {
    return new Promise((resolve, reject) => {
      const form = new FormData();
      form.append('file', item.file);
      form.append('conversationId', conversationId || '');
      const xhr = new XMLHttpRequest();
      xhrRef.current = xhr;
      xhr.open('POST', '/api/documents');
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
      };
      xhr.onload = () => {
        xhrRef.current = null;
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            resolve(JSON.parse(xhr.responseText));
          } catch {
            resolve({});
          }
        } else {
          reject(new Error('فشل الرفع'));
        }
      };
      xhr.onerror = () => {
        xhrRef.current = null;
        reject(new Error('فشل الرفع'));
      };
      xhr.onabort = () => {
        xhrRef.current = null;
        reject(new Error('أُلغي الرفع'));
      };
      xhr.send(form);
    });
  }

  function feedback() {
    if (quiet) return;
    try {
      navigator.vibrate?.(12);
    } catch {
      // no haptics on this device
    }
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = 620;
      gain.gain.value = 0.03;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.05);
      window.setTimeout(() => ctx.close(), 400);
    } catch {
      // sound is a nicety, never a blocker
    }
  }

  function dictationSupported() {
    return typeof window !== 'undefined' && Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  }

  function startDictation() {
    const Ctor = typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition : null;
    if (!Ctor) return;
    const rec = new Ctor();
    rec.lang = 'ar-EG';
    rec.interimResults = true;
    rec.continuous = false;
    recRef.current = rec;
    setRecording(true);
    setRecordSeconds(0);
    rec.onresult = (event) => {
      let text = '';
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        text += event.results[index][0].transcript;
      }
      setInput((prev) => (prev ? prev + ' ' : '') + text.trim());
    };
    rec.onend = () => {
      setRecording(false);
      recRef.current = null;
    };
    rec.onerror = () => {
      setRecording(false);
      recRef.current = null;
      setHint('تعذر التسجيل من المتصفح. اكتب بدلها.');
      window.setTimeout(() => setHint(''), 4000);
    };
    try {
      rec.start();
    } catch {
      setRecording(false);
    }
  }

  function stopDictation() {
    try {
      recRef.current?.stop();
    } catch {
      // already stopped
    }
    setRecording(false);
  }

  async function exportPdf(text) {
    try {
      setError('');
      const firstUser = messages.find((m) => m.role === 'user');
      const res = await fetch('/api/export/answer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: (firstUser?.content || 'إجابة مِداد').slice(0, 60),
          markdown: text,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.url) throw new Error(data.error || 'فشل التصدير');
      window.location.href = data.url;
    } catch (err) {
      setError('تعذر تصدير PDF: ' + err.message);
    }
  }

  async function exportConversation(format = 'pdf') {
    if (!activeId) {
      setError('افتح محادثة أولاً لتصديرها.');
      return;
    }
    try {
      setError('');
      const res = await fetch('/api/export/conversation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: activeId, format }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.url) throw new Error(data.error || 'فشل التصدير');
      window.location.href = data.url;
    } catch (err) {
      setError('تعذر تصدير المحادثة: ' + err.message);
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
        const data = await res.json().catch(() => null);
        const failure = failureFrom(data);
        setMessages((prev) => {
          const next = prev.slice();
          next[next.length - 1] = { role: 'assistant', content: '', error: failure };
          return next;
        });
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let raw = '';
      const apply = (final) => {
        const parsed = readStream(raw, final);
        setMessages((prev) => {
          const next = prev.slice();
          next[next.length - 1] = {
            role: 'assistant',
            content: parsed.answer,
            progress: parsed.progress,
            error: parsed.error,
          };
          return next;
        });
      };
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        raw += decoder.decode(value, { stream: true });
        apply(false);
      }
      apply(true);
    } catch (err) {
      if (err.name !== 'AbortError') setError('تعذر إكمال الطلب، جرّب تاني.');
    } finally {
      abortRef.current = null;
      setBusy(false);
    }
  }

  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem('midad:model', model || '');
    window.localStorage.setItem('midad:model:' + (activeId || 'new'), model || '');
  }, [model, activeId]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const saved = window.localStorage.getItem('midad:model:' + (activeId || 'new'));
    if (saved !== null) setModel(saved);
  }, [activeId]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const stop = (event) => event.preventDefault();
    window.addEventListener('dragover', stop);
    window.addEventListener('drop', stop);
    return () => {
      window.removeEventListener('dragover', stop);
      window.removeEventListener('drop', stop);
    };
  }, []);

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
    if (event.key === 'Tab' && completion) {
      event.preventDefault();
      setInput(completion);
      return;
    }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      send();
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      send();
      return;
    }
    if (event.key === 'ArrowUp' && sentRef.current.length && (!input || historyIndex >= 0)) {
      event.preventDefault();
      const next = Math.min(historyIndex + 1, sentRef.current.length - 1);
      setHistoryIndex(next);
      setInput(sentRef.current[next]);
      requestAnimationFrame(() => {
        const el = taRef.current;
        if (el) el.setSelectionRange(el.value.length, el.value.length);
      });
      return;
    }
    if (event.key === 'ArrowDown' && historyIndex >= 0) {
      event.preventDefault();
      const next = historyIndex - 1;
      setHistoryIndex(next);
      setInput(next < 0 ? '' : sentRef.current[next]);
      return;
    }
    if (event.key === 'Escape' && input) {
      event.preventDefault();
      if (escArmed) {
        clearInput();
        setEscArmed(false);
      } else {
        setEscArmed(true);
      }
    }
  }

  async function saveDraft() {
    const text = input.trim();
    if (!text) return;
    try {
      const res = await fetch('/api/drafts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, conversationId: activeId || '' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'تعذر الحفظ');
      setInput('');
      if (typeof window !== 'undefined') window.localStorage.removeItem(draftKey(activeId));
      setHint('اتحفظت في المحادثة كمسودة.');
      window.setTimeout(() => setHint(''), 3500);
      if (data.conversationId && data.conversationId !== activeId) {
        setActiveId(data.conversationId);
        await openConversation(data.conversationId);
      } else if (activeId) {
        await openConversation(activeId);
      }
      loadConversations();
    } catch (error) {
      setHint('تعذر الحفظ: ' + error.message);
      window.setTimeout(() => setHint(''), 4000);
    }
  }

  async function assist(task) {
    const text = input.trim();
    if (!text || assisting) return;
    setAssisting(task);
    setHint(task === 'proofread' ? 'بصيغ السؤال…' : 'بترجم السؤال…');
    try {
      const res = await fetch('/api/assist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, task }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.text) throw new Error(data.error || 'فشل الطلب');
      setInput(String(data.text).slice(0, 4000));
      setHint('');
      requestAnimationFrame(() => {
        const el = taRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        }
      });
    } catch (error) {
      setHint('تعذر تنفيذ الطلب: ' + error.message);
      window.setTimeout(() => setHint(''), 4000);
    } finally {
      setAssisting('');
    }
  }

  function clearInput() {
    if (!input) return;
    const previous = input;
    setInput('');
    setUndoText(previous);
    setEscArmed(false);
    window.setTimeout(() => {
      setUndoText((current) => (current === previous ? null : current));
    }, 2000);
  }

  function undoClear() {
    const previous = undoText;
    setUndoText(null);
    if (previous) setInput(previous);
    taRef.current?.focus();
  }

  function reuseLastQuestion() {
    const last = [...messages].reverse().find((m) => m.role === 'user');
    if (!last) return;
    setInput(last.content || '');
    setHint('');
    requestAnimationFrame(() => {
      taRef.current?.focus();
      const el = taRef.current;
      if (el) el.setSelectionRange(el.value.length, el.value.length);
    });
  }

  function autoGrow(event) {
    const el = event.target;
    el.style.height = 'auto';
    // Five lines is the cap; past that the box scrolls inside itself.
    el.style.height = Math.max(52, Math.min(el.scrollHeight, 132)) + 'px';
  }

  return (
    <div className="app">
      <div className="topbar">
        <button className="icon-btn" onClick={() => setDrawer(true)} aria-label="المحادثات">
          ☰
        </button>
        <h1>مِداد</h1>
        <div className="spacer" />
        <button
          className="icon-btn"
          onClick={exportConversation}
          disabled={!activeId || busy}
          aria-label="تصدير المحادثة PDF"
          title="تصدير المحادثة PDF"
        >
          ⤓
        </button>
        <a className="icon-btn" href="/admin" aria-label="الإدارة">
          ⚙︎
        </a>
        <button className="icon-btn new-chat" onClick={newChat} aria-label="محادثة جديدة" title="محادثة جديدة">
          <span className="label">محادثة جديدة</span>
          <span className="plus">+</span>
        </button>
      </div>

      <div className="messages" ref={listRef} onScroll={trackScroll}>
        <div className="wrap">
          {messages.length === 0 && (
            <div className="empty">
              <strong>مِداد</strong>
              <p>مساحة هادئة للسؤال والكتابة.</p>
              <div className="starters">
                {STARTERS.map((starter) => (
                  <button
                    key={starter}
                    type="button"
                    onClick={() => {
                      setInput(starter);
                      taRef.current?.focus();
                    }}
                  >
                    {starter}
                  </button>
                ))}
              </div>
            </div>
          )}
          {messages.map((message, index) => {
            const day = dayOf(message.created_at);
            const showDay = day && day !== dayOf(messages[index - 1]?.created_at);
            const shown = splitMarkers(message.content);
            const wasCut = message.cut || shown.cut;
            const wasStopped = message.stopped || shown.stopped;
            return (
            <Fragment key={index}>
              {showDay && (
                <div className="daybreak">
                  <span>{dayLabel(message.created_at)}</span>
                </div>
              )}
            <div className={'msg ' + message.role}>
              <div className="avatar" aria-hidden="true">
                {message.role === 'user' ? 'أ' : 'م'}
              </div>
              <div
                className={
                  'bubble' +
                  (message.role === 'assistant' && busy && index === messages.length - 1 && message.content && !message.error
                    ? ' streaming'
                    : '')
                }
              >
                {message.meta && (
                  <div className="answer-meta">
                    {message.meta.model} · {message.meta.seconds} ث
                  </div>
                )}
                {message.attachments?.length > 0 && (
                  <div className="sent-files">
                    {(openFiles[index] ? message.attachments : message.attachments.slice(0, 3)).map((file) => {
                      const stored = chatFiles[file.name];
                      const url = stored
                        ? '/api/files/' + stored.path + '?name=' + encodeURIComponent(file.name)
                        : '';
                      const isImage = (file.type || stored?.type || '').startsWith('image/');
                      if (url && isImage) {
                        return (
                          <button
                            key={file.name}
                            type="button"
                            className="sent-thumb"
                            onClick={() => setPreview({ kind: 'image', url, title: file.name })}
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={url} alt={file.name} />
                          </button>
                        );
                      }
                      if (url) {
                        return (
                          <a
                            key={file.name}
                            className="sent-file link"
                            href={url}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {fileIcon(file.type, file.name)} {file.name}
                          </a>
                        );
                      }
                      return (
                        <span key={file.name} className="sent-file">
                          {fileIcon(file.type, file.name)} {file.name}
                        </span>
                      );
                    })}
                    {message.attachments.length > 3 && (
                      <button
                        type="button"
                        className="sent-more"
                        onClick={() => setOpenFiles((prev) => ({ ...prev, [index]: !prev[index] }))}
                      >
                        {openFiles[index]
                          ? 'أقل'
                          : '+' + ar(message.attachments.length - 3) + ' ملفات'}
                      </button>
                    )}
                  </div>
                )}
                {message.role === 'assistant' ? (
                  <>
                    {!message.progress && !message.error && !message.content && (
                      <div className="progress">
                        <span className="pulse" aria-hidden="true" />
                        بجهّز الرد…
                      </div>
                    )}
                    {message.progress && !message.error && !message.content && (
                      <div className="progress">
                        <span className="pulse" aria-hidden="true" />
                        {message.progress}
                      </div>
                    )}
                    {message.error ? (
                      <div className="failbox">
                        <p className="failhead">{message.error.arabic}</p>
                        <div className="failactions">
                          <button type="button" onClick={() => retryFrom(index)}>
                            جرّب تاني
                          </button>
                          {message.error.detail ? (
                            <button type="button" onClick={() => copyText(message.error.detail)}>
                              انسخ التفاصيل
                            </button>
                          ) : null}
                        </div>
                        {message.error.detail ? (
                          <details className="failmore">
                            <summary>التفاصيل</summary>
                            <pre dir="ltr">{message.error.detail}</pre>
                          </details>
                        ) : null}
                      </div>
                    ) : shown.text ? (
                      <Markdown
                        remarkPlugins={[remarkGfm]}
                        rehypePlugins={[rehypeSanitize]}
                        components={markdownComponents}
                      >
                        {normalizeMarkdown(shown.text)}
                      </Markdown>
                    ) : busy && index === messages.length - 1 ? (
                      <span className="dots" aria-label="جاري الكتابة">
                        <i />
                        <i />
                        <i />
                      </span>
                    ) : (
                      ''
                    )}
                  </>
                ) : (
                  message.content
                )}
                {shortTime(message.created_at) && (
                  <span className="msgtime">{shortTime(message.created_at)}</span>
                )}
                {message.role === 'assistant' && wasCut && (
                  <div className="cutline" role="status">
                    الرد اتقطع عند حد النموذج.
                  </div>
                )}
                {message.role === 'assistant' && wasStopped && (
                  <div className="stopline" role="status">
                    اتوقف الرد هنا.
                  </div>
                )}
                {message.role === 'assistant' && message.content && !busy && !message.error && (
                  <div className="actions">
                    <button type="button" onClick={() => copyText(shown.text)}>
                      {copiedIndex === index ? '✓ تم' : 'نسخ'}
                    </button>
                    <button type="button" onClick={() => exportPdf(shown.text)}>
                      PDF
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
            </Fragment>
            );
          })}
          <div ref={endRef} />
        </div>
      </div>

      {away && messages.length > 0 && (
        <button type="button" className="jump-down" onClick={jumpToLatest}>
          انزل لآخر رسالة
        </button>
      )}

      {offline && (
        <div className="err" role="status">
          لا يوجد اتصال بالإنترنت. الرسائل مش هتتبعت لحد ما الاتصال يرجع.
        </div>
      )}
      {error && <div className="err">{error}</div>}

      <div className="composer">
        {interrupted && !busy && (
          <div className="follow-ups">
            <button type="button" className="chip" onClick={() => send(null, 'كمّل الإجابة من حيث توقفت.')}>
              كمّل من حيث توقفت
            </button>
          </div>
        )}
        {followUps.length > 0 && !busy && (
          <div className="follow-ups">
            {followUps.map((item) => (
              <button key={item} type="button" className="chip" onClick={() => send(null, item)}>
                {item}
              </button>
            ))}
          </div>
        )}
        <form
          onSubmit={send}
          className={dragging ? 'dragging' : undefined}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
            // Show what is about to land, so a dropped image is never a surprise.
            if (!dragPreview) {
              const item = Array.from(event.dataTransfer?.items || []).find((entry) => entry.type.startsWith('image/'));
              const file = item?.getAsFile?.();
              if (file) setDragPreview(URL.createObjectURL(file));
            }
          }}
          onDragLeave={() => {
            setDragging(false);
            setDragPreview('');
          }}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            setDragPreview('');
            const dropped = event.dataTransfer?.files?.[0];
            if (dropped) uploadFileObject(dropped);
          }}
        >
          <div className="disclaimer">ردود تجريبية • قد يخطئ مِداد</div>
          <input
            ref={fileRef}
            type="file"
            accept=".pdf,.txt,.md,.csv,.json"
            onChange={uploadFileFromInput}
            style={{ display: 'none' }}
          />
          {dragPreview && (
            <div className="drag-preview">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={dragPreview} alt="" />
              <span>أفلت الصورة لإرفاقها</span>
            </div>
          )}
          {(pending.length > 0 || rejected) && (
            <div className="attach-row">
              {pending.map((item) => (
                <span key={item.id} className={'attach-chip' + (item.status === 'uploading' ? ' uploading' : '')}>
                  <span className="attach-icon" aria-hidden="true">{fileIcon(item.type, item.name)}</span>
                  <span className="attach-name">{item.name}</span>
                  <span className="attach-size">{humanSize(item.size)}</span>
                  {item.status === 'uploading' && <span className="attach-progress">{ar(item.progress)}٪</span>}
                  <button
                    type="button"
                    className="attach-x"
                    onClick={() => removePending(item.id)}
                    aria-label={'إزالة ' + item.name}
                  >
                    ×
                  </button>
                  {item.status === 'uploading' && <span className="attach-bar" style={{ width: item.progress + '%' }} />}
                </span>
              ))}
              {pending.length > 0 && (
                <span className="attach-count">{ar(pending.length)} من {ar(MAX_FILES)} ملفات</span>
              )}
              {rejected && <span className="attach-reject">{rejected}</span>}
            </div>
          )}
          <div className="composer-notes">
            {hint && <span className="note hint">{hint}</span>}
            {escArmed && <span className="note hint">اضغط Esc تاني للمسح.</span>}
            {undoText !== null && (
              <button type="button" className="note undo" onClick={undoClear}>
                تم المسح — تراجع
              </button>
            )}
            {slow && <span className="note hint">بجهّز الرد…</span>}
            {completion && <span className="note completion">Tab: {completion}</span>}
            {loneLink && <span className="note link-preview">رابط: {loneLink.replace(/^https?:\/\//, '').split('/')[0]}</span>}
            {input.length >= 1500 && (
              <span className={'note counter' + (input.length >= 4000 ? ' over' : '')}>
                {input.length} / 4000
              </span>
            )}
          </div>
          <div className="field">
            <textarea
              ref={taRef}
              value={input}
              maxLength={4000}
              onChange={(event) => {
                setInput(event.target.value);
                if (hint) setHint('');
                if (escArmed) setEscArmed(false);
              }}
              onKeyDown={onKeyDown}
              onInput={autoGrow}
              onPaste={(event) => {
                const clipboard = event.clipboardData;
                const imageItem = Array.from(clipboard?.items || []).find((item) => item.type.startsWith('image/'));
                if (imageItem) {
                  const file = imageItem.getAsFile();
                  if (file) {
                    event.preventDefault();
                    addFiles([file]);
                    return;
                  }
                }
                const html = clipboard?.getData('text/html');
                const raw = clipboard?.getData('text/plain');
                if (!raw) return;
                const text = raw.includes('\t') && raw.includes('\n') ? tsvToMarkdown(raw) : raw;
                if (!html && text === raw) return;
                event.preventDefault();
                const el = event.currentTarget;
                const next = (input.slice(0, el.selectionStart) + text + input.slice(el.selectionEnd)).slice(0, 4000);
                setInput(next);
              }}
              placeholder="اكتب رسالتك…"
              rows={1}
            />
            <div className="field-tools">
              {busy ? (
                <button
                  className={'send round stop' + (awaiting ? ' waiting' : '')}
                  type="button"
                  onClick={() => abortRef.current?.abort()}
                  aria-label={awaiting ? 'جاري الإرسال، اضغط للإيقاف' : 'إيقاف'}
                >
                  {awaiting ? (
                    <span className="spinner" aria-hidden="true" />
                  ) : (
                    <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor" /></svg>
                  )}
                </button>
              ) : (
                <button
                  className="send round"
                  type="submit"
                  disabled={uploading}
                  aria-label={uploading ? 'استنى لحد ما الملف يخلص رفع' : 'إرسال'}
                  title={uploading ? 'استنى لحد ما الملف يخلص رفع' : 'إرسال'}
                >
                  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" style={{ transform: 'scaleX(-1)' }}>
                    <path d="M3.4 20.4l17.5-8.4c.8-.4.8-1.6 0-2L3.4 1.6c-.7-.3-1.4.3-1.2 1l2 6.4c.1.4.5.7.9.7l9.6.3-9.6.3c-.4 0-.8.3-.9.7l-2 6.4c-.2.7.5 1.3 1.2 1z" fill="currentColor" />
                  </svg>
                </button>
              )}
              <span
                className={'conn-dot' + (offline ? ' off' : '')}
                title={offline ? 'لا يوجد اتصال' : 'متصل'}
                aria-label={offline ? 'لا يوجد اتصال' : 'متصل'}
              />
              {input.trim().length > 2 && (
                <button
                  className="tool-btn"
                  type="button"
                  onClick={() => assist('proofread')}
                  disabled={assisting}
                  aria-label="صياغة أفضل"
                  title="صياغة أفضل"
                >
                  {assisting === 'proofread' ? '…' : '✎'}
                </button>
              )}
              {input.trim().length > 2 && (
                <button
                  className="tool-btn"
                  type="button"
                  onClick={() => assist('translate')}
                  disabled={assisting}
                  aria-label="ترجم سؤالي"
                  title="ترجم سؤالي للإنجليزية"
                >
                  {assisting === 'translate' ? '…' : '🌐'}
                </button>
              )}
              {input && (
                <button className="tool-btn" type="button" onClick={clearInput} aria-label="امسح النص" title="امسح النص">
                  ✕
                </button>
              )}
              {!busy && messages.some((m) => m.role === 'user') && (
                <button className="tool-btn" type="button" onClick={reuseLastQuestion} aria-label="السؤال السابق" title="رجّع آخر سؤال للصندوق">
                  ⤺
                </button>
              )}
              <div className="plus-wrap">
                <button
                  className="tool-btn"
                  type="button"
                  onClick={() => setPlusOpen((open) => !open)}
                  disabled={uploading}
                  aria-label="إرفاق"
                  title="إرفاق ملف أو صورة"
                >
                  +
                </button>
                {plusOpen && (
                  <div className="plus-menu" role="menu">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setPlusOpen(false);
                        fileRef.current?.click();
                      }}
                    >
                      ملف (PDF أو نص)
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      disabled={!lastFile}
                      onClick={() => {
                        setPlusOpen(false);
                        if (lastFile) addFiles([lastFile]);
                      }}
                    >
                      إرفاق آخر ملف
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setPlusOpen(false);
                        setHint('الصق صورة داخل الصندوق مباشرة.');
                      }}
                    >
                      صورة من الحافظة
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      disabled={!input.trim()}
                      onClick={() => {
                        setPlusOpen(false);
                        saveDraft();
                      }}
                    >
                      احفظ النص كمسودة
                    </button>
                  </div>
                )}
              </div>
              {dictationSupported() && !recording && (
                <button className="tool-btn" type="button" onClick={startDictation} aria-label="إملاء صوتي" title="إملاء صوتي">
                  🎙
                </button>
              )}
              {recording && (
                <span className="rec">
                  <span className="rec-dot" aria-hidden="true" />
                  <span className="rec-time">
                    {Math.floor(recordSeconds / 60)}:{String(recordSeconds % 60).padStart(2, '0')}
                  </span>
                  <button type="button" className="rec-stop" onClick={stopDictation} aria-label="إيقاف التسجيل">
                    إيقاف
                  </button>
                </span>
              )}
              <button
                className="tool-btn"
                type="button"
                onClick={() => setQuiet((value) => !value)}
                aria-label={quiet ? 'تشغيل الصوت والاهتزاز' : 'إسكات الصوت والاهتزاز'}
                title={quiet ? 'الصوت والاهتزاز مطفأان' : 'الصوت والاهتزاز شغالان'}
              >
                {quiet ? '🔕' : '🔔'}
              </button>
              <select
                className="style-pick"
                value={style}
                onChange={(event) => setStyle(event.target.value)}
                aria-label="أسلوب الرد"
              >
                <option value="">أسلوب الرد</option>
                <option value="مختصر">مختصر</option>
                <option value="مفصّل">مفصّل</option>
              </select>
              <select
                className="model-pick"
                value={model}
                onChange={(event) => setModel(event.target.value)}
                aria-label="النموذج"
              >
                <option value="">النموذج الافتراضي</option>
                {(available || MODELS).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </form>
      </div>

      {preview && (
        <div className="preview-backdrop" onClick={() => setPreview(null)}>
          <div className="preview-sheet" onClick={(event) => event.stopPropagation()}>
            <header>
              <strong>{preview.title}</strong>
              <span className="preview-actions">
                <a href={preview.url.replace('inline=1', '')} download>
                  تحميل
                </a>
                <button type="button" onClick={() => setPreview(null)} aria-label="إغلاق">
                  ✕
                </button>
              </span>
            </header>
            <form
              className="preview-edit"
              onSubmit={(event) => {
                event.preventDefault();
                const request = editText.trim();
                if (!request) return;
                const title = preview.title.replace('معاينة ', '');
                setEditText('');
                setPreview(null);
                send(null, 'عدّل المستند السابق (' + title + '): ' + request + '. أنشئ نسخة جديدة بعد التعديل بنفس النوع.');
              }}
            >
              <input
                type="text"
                value={editText}
                onChange={(event) => setEditText(event.target.value)}
                placeholder="اطلب تعديلاً: غيّر العميل، أضف بنداً، بدّل التاريخ…"
                aria-label="تعديل المستند"
              />
              <button type="submit" disabled={!editText.trim()}>
                أعد التوليد
              </button>
            </form>
            <div className="preview-body">
              {preview.kind === 'image' ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img className="preview-image" src={preview.url} alt={preview.title} />
              ) : (
                <iframe src={preview.url} title={preview.title} />
              )}
            </div>
          </div>
        </div>
      )}

      {drawer && (
        <>
          <div className="drawer-backdrop" onClick={() => setDrawer(false)} />
          <aside className="drawer">
            <header>
              <strong style={{ flex: 1 }}>المحادثات</strong>
              <button className="icon-btn" onClick={() => setDrawer(false)} aria-label="إغلاق">
                ✕
              </button>
            </header>
            <div className="drawer-new">
              <button type="button" onClick={newChat}>
                محادثة جديدة
              </button>
            </div>
            <div className="search">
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
                .filter((c) => (c.message_count ?? 0) > 0)
                .filter((c) => !query.trim() || (c.title || '').includes(query.trim()))
                .map((conversation) => (
                <div key={conversation.id} className="row-wrap">
                  <button
                    type="button"
                    className={'item' + (conversation.id === activeId ? ' active' : '')}
                    onClick={() => openConversation(conversation.id)}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      setRowMenu(conversation.id);
                    }}
                    onPointerDown={() => {
                      clearTimeout(pressRef.current);
                      pressRef.current = setTimeout(() => setRowMenu(conversation.id), 550);
                    }}
                    onPointerUp={() => clearTimeout(pressRef.current)}
                    onPointerLeave={() => clearTimeout(pressRef.current)}
                  >
                    <span>{conversation.title || 'محادثة'}</span>
                    {conversation.updated_at && (
                      <small className="when">{shortDate(conversation.updated_at)}</small>
                    )}
                  </button>
                  {rowMenu === conversation.id && (
                    <div className="row-menu">
                      <button type="button" onClick={(event) => deleteConversation(conversation.id, event)}>
                        حذف المحادثة
                      </button>
                      <button type="button" onClick={() => setRowMenu(null)}>
                        إلغاء
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </aside>
        </>
      )}
    </div>
  );
}
