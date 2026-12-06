import { ArrowLeft, Check, MessageSquare, Send } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { MESSAGE_TEXT_LIMIT, type MessagePage, type MessageThread, type MessagingRole, type ThreadMessage } from '../../../../packages/shared/src/messaging';
import './messaging.css';

const POLL_MS = 12_000;
const dateTime = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const textBytes = (value: string) => new TextEncoder().encode(value).length;
type MessageRequest = <T>(path: string, init?: RequestInit) => Promise<T>;

export interface MessagingProps {
  accessToken: string;
  role: MessagingRole;
  onlyThreadId?: string;
  onUnreadChange?: (count: number) => void;
}

function usePoll(load: (signal: AbortSignal) => Promise<void>) {
  useEffect(() => {
    const controller = new AbortController();
    let loading = false;
    async function update() {
      if (loading || document.visibilityState === 'hidden') return;
      loading = true;
      try { await load(controller.signal); }
      finally { loading = false; }
    }
    void update();
    const timer = window.setInterval(() => { void update(); }, POLL_MS);
    document.addEventListener('visibilitychange', update);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [load]);
}

function mergeMessages(current: ThreadMessage[], received: ThreadMessage[]) {
  const merged = new Map(current.map((message) => [message.id, message]));
  for (const message of received) {
    const previous = merged.get(message.id);
    merged.set(message.id, previous?.seen ? { ...message, seen: true } : message);
  }
  return [...merged.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export function Messaging({ accessToken, role, onlyThreadId, onUnreadChange }: MessagingProps) {
  const [threads, setThreads] = useState<MessageThread[]>();
  const [selectedId, setSelectedId] = useState<string>();
  const [error, setError] = useState('');
  const [mobileInbox, setMobileInbox] = useState(true);
  const request: MessageRequest = useCallback(async <T,>(path: string, init?: RequestInit) => {
    const response = await fetch(`/api/v1/threads${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${accessToken}`, 'X-Active-Role': role, ...(init?.body && { 'Content-Type': 'application/json' }) },
      cache: 'no-store',
    });
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      if (response.status === 401) throw new Error('Your session is refreshing. Try again in a moment.');
      if (response.status < 500 && typeof data?.error?.message === 'string') throw new Error(data.error.message);
      throw new Error('Messaging is temporarily unavailable.');
    }
    return (response.status === 204 ? undefined : await response.json()) as T;
  }, [accessToken, role]);

  const operation = useRef(0);
  const refreshInbox = useCallback(async (signal?: AbortSignal) => {
    const version = ++operation.current;
    try {
      const result = onlyThreadId
        ? [ (await request<{ thread: MessageThread }>(`/${encodeURIComponent(onlyThreadId)}`, { signal })).thread ]
        : (await request<{ threads: MessageThread[] }>('', { signal })).threads;
      if (signal?.aborted || version !== operation.current) return;
      setThreads(result);
      setError('');
    } catch (error) {
      if (!signal?.aborted && version === operation.current) setError(error instanceof Error ? error.message : 'Could not load conversations.');
    }
  }, [request, onlyThreadId]);
  usePoll(refreshInbox);
  useEffect(() => { if (threads) onUnreadChange?.(threads.reduce((total, thread) => total + thread.unreadCount, 0)); }, [onUnreadChange, threads]);

  const selected = threads?.find((thread) => thread.id === (onlyThreadId ?? selectedId));
  if (onlyThreadId) return <section className="tn-messaging tn-messaging--focused" aria-label="Buyer conversation">
    {error && <div className="tn-messaging-error" role="alert">{error} <button type="button" onClick={() => { void refreshInbox(); }}>Try again</button></div>}
    {!selected && !error && <p className="tn-messaging-inbox-status" role="status">Loading conversation…</p>}
    {selected && <Conversation key={selected.id} thread={selected} request={request} refreshInbox={refreshInbox} />}
  </section>;
  return <section className={`tn-messaging ${mobileInbox ? 'tn-messaging--inbox' : 'tn-messaging--thread'}`} aria-label="Messages">
    <aside className="tn-messaging-inbox">
      <header className="tn-messaging-header"><h2>Messages</h2>{threads?.length ? <span>{threads.length} {threads.length === 1 ? 'conversation' : 'conversations'}</span> : null}</header>
      {error && <div className="tn-messaging-error" role="alert">{error} <button type="button" onClick={() => { void refreshInbox(); }}>Try again</button></div>}
      {!threads && !error && <p className="tn-messaging-inbox-status" role="status">Loading conversations…</p>}
      {threads?.length === 0 && <div className="tn-messaging-inbox-status"><strong>No conversations yet</strong><p>{role === 'BUYER' ? 'Your conversation will appear when you’re paired with a Realtor.' : 'Conversations will appear when buyers are paired with you.'}</p></div>}
      {threads && threads.length > 0 && <ul className="tn-messaging-threads" aria-label="Conversations">
        {threads.map((thread) => <li key={thread.id}>
          <button type="button" aria-current={thread.id === selected?.id ? 'true' : undefined} onClick={() => { setSelectedId(thread.id); setMobileInbox(false); }}>
            <span className="tn-messaging-thread-title"><strong>{thread.title}</strong>{thread.unreadCount > 0 && <span className="tn-messaging-unread" aria-label={`${thread.unreadCount} unread`}>{thread.unreadCount}</span>}</span>
            <span>{thread.lastMessagePreview || 'Start the conversation'}</span>
            {thread.lastMessageAt && <time dateTime={thread.lastMessageAt}>{dateTime.format(new Date(thread.lastMessageAt))}</time>}
          </button>
        </li>)}
      </ul>}
    </aside>
    {selected ? <Conversation key={selected.id} thread={selected} request={request} refreshInbox={refreshInbox} onBack={() => { setSelectedId(undefined); setMobileInbox(true); }} /> : <div className="tn-messaging-placeholder">
      <MessageSquare size={30} aria-hidden="true" />
      <p>{threads?.length ? 'Select a conversation to read and reply.' : 'Your conversations will appear here.'}</p>
      {!mobileInbox && <button type="button" className="tn-messaging-back" onClick={() => setMobileInbox(true)}>Return to inbox</button>}
    </div>}
  </section>;
}

function Conversation({ thread, request, refreshInbox, onBack }: { thread: MessageThread; request: MessageRequest; refreshInbox: () => Promise<void>; onBack?: () => void }) {
  const [messages, setMessages] = useState<ThreadMessage[]>();
  const [nextCursor, setNextCursor] = useState<string | null>();
  const [error, setError] = useState('');
  const [draft, setDraft] = useState('');
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [sending, setSending] = useState(false);
  const [filter, setFilter] = useState('');
  const draftId = useRef<{ text: string; id: string }>();
  const readId = useRef<string>();
  const viewport = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);
  const path = `/${encodeURIComponent(thread.id)}`;

  const loadLatest = useCallback(async (signal?: AbortSignal) => {
    try {
      const page = await request<MessagePage>(`${path}/messages`, { signal });
      if (signal?.aborted) return;
      setMessages((previous) => mergeMessages(previous ?? [], page.messages));
      setNextCursor((previous) => previous === undefined ? page.nextCursor : previous);
      setError('');
      const latest = page.messages[0];
      if (!latest || document.visibilityState === 'hidden' || (readId.current && readId.current >= latest.id)) return;
      await request<void>(`${path}/read`, { method: 'POST', body: JSON.stringify({ lastReadMsgId: latest.id }), signal });
      if (signal?.aborted) return;
      readId.current = latest.id;
      await refreshInbox();
    } catch (error) {
      if (!signal?.aborted) setError(error instanceof Error ? error.message : 'Could not load messages.');
    }
  }, [path, refreshInbox, request]);
  usePoll(loadLatest);
  useEffect(() => {
    if (messages?.length && followLatest.current && viewport.current) viewport.current.scrollTop = viewport.current.scrollHeight;
  }, [messages?.length]);

  async function loadOlder() {
    if (!nextCursor || loadingOlder) return;
    const area = viewport.current;
    const oldHeight = area?.scrollHeight ?? 0;
    setLoadingOlder(true);
    followLatest.current = false;
    try {
      const page = await request<MessagePage>(`${path}/messages?cursor=${encodeURIComponent(nextCursor)}`);
      setMessages((previous) => mergeMessages(previous ?? [], page.messages));
      setNextCursor(page.nextCursor);
      requestAnimationFrame(() => { if (area) area.scrollTop += area.scrollHeight - oldHeight; });
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not load older messages.');
    } finally {
      setLoadingOlder(false);
    }
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = draft.trim();
    if (!thread.canSend || !text || sending || textBytes(text) > MESSAGE_TEXT_LIMIT) return;
    if (draftId.current?.text !== text) draftId.current = { text, id: crypto.randomUUID() };
    setSending(true);
    setError('');
    try {
      const message = await request<ThreadMessage>(`${path}/messages`, { method: 'POST', body: JSON.stringify({ text, clientMsgId: draftId.current.id }) });
      followLatest.current = true;
      setMessages((previous) => mergeMessages(previous ?? [], [message]));
      setDraft('');
      draftId.current = undefined;
      await refreshInbox();
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not send the message. Try again.');
    } finally {
      setSending(false);
    }
  }

  const visible = messages?.filter((message) => !filter || message.text.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()));
  const tooLong = textBytes(draft.trim()) > MESSAGE_TEXT_LIMIT;
  return <div className="tn-messaging-conversation">
    <header className="tn-messaging-header">
      {onBack && <button type="button" className="tn-messaging-back" onClick={onBack}><ArrowLeft size={17} aria-hidden="true" /> Inbox</button>}
      <div><h2>{thread.title}</h2><p>{thread.participants.map(({ userId, name, role }) => thread.participants.some((person) => person.userId === userId && person.role !== role)
        ? `${name} (${role === 'BUYER' ? 'Buyer' : 'Realtor'})` : name).join(', ')}</p></div>
    </header>
    <div className="tn-messaging-history" ref={viewport} onScroll={(event) => {
      const area = event.currentTarget;
      followLatest.current = area.scrollHeight - area.scrollTop - area.clientHeight < 70;
    }}>
      {nextCursor && <button type="button" className="tn-messaging-older" disabled={loadingOlder} onClick={() => { void loadOlder(); }}>{loadingOlder ? 'Loading…' : 'Load older messages'}</button>}
      {!messages && !error && <p role="status">Loading messages…</p>}
      {messages?.length === 0 && <p>No messages in this conversation yet.</p>}
      {messages && messages.length > 0 && visible?.length === 0 && <p>No matches in the messages loaded so far.</p>}
      {visible && visible.length > 0 && <ol className="tn-messaging-bubbles" aria-label="Conversation history">
        {visible.map((message) => <li className={message.isMine ? 'tn-messaging-mine' : undefined} key={message.id}>
          <div className="tn-messaging-bubble">
            <p className="tn-messaging-sender">{message.isMine ? 'You' : message.senderName}</p>
            <p>{message.text}</p>
          </div>
          <div className="tn-messaging-meta"><time dateTime={message.createdAt}>{dateTime.format(new Date(message.createdAt))}</time>{message.isMine && <span><Check size={13} aria-hidden="true" /> {message.seen ? 'Seen' : 'Sent'}</span>}</div>
        </li>)}
      </ol>}
    </div>
    {error && <div className="tn-messaging-error" role="alert">{error}{!messages && <button type="button" onClick={() => { void loadLatest(); }}>Try again</button>}</div>}
    {!thread.canSend ? <p className="tn-messaging-read-only">This conversation is read-only.</p> : <form className="tn-messaging-composer" onSubmit={send}>
      <label htmlFor="tn-message-draft">Message {thread.title}</label>
      <div><textarea id="tn-message-draft" value={draft} onChange={(event) => setDraft(event.target.value)} rows={2} disabled={sending} placeholder="Write a message…" aria-invalid={tooLong} aria-describedby={tooLong ? 'tn-message-length' : undefined} />
        <button type="submit" disabled={sending || !draft.trim() || tooLong}><Send size={16} aria-hidden="true" /> {sending ? 'Sending…' : 'Send'}</button></div>
      {tooLong && <p className="tn-messaging-error" id="tn-message-length">Keep your message under 8 KB.</p>}
    </form>}
    {messages && messages.length > 0 && <label className="tn-messaging-search">Search loaded messages<input type="search" value={filter} onChange={(event) => setFilter(event.target.value)} /></label>}
  </div>;
}
