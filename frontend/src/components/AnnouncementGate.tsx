import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Megaphone } from 'lucide-react';
import { api, errMsg } from '../lib/api';
import { useAuth } from '../lib/auth';
import { playAlertSound } from '../lib/alertSound';
import { notifyDesktop } from '../lib/desktopNotify';
import { fmtDateTime } from '../lib/format';
import { Button } from './ui';

export interface Announcement { id: string; title: string; message: string; createdAt: string; sender: { id: string; fullName: string } }

/** Where the pending announcements are kept. ChatPopups refreshes it with every team chat check. */
export const PENDING_KEY = ['announcements-pending'];
/** How long the button waits, so a click or tap meant for the page underneath can't acknowledge it. */
const WAIT_MS = 1500;

/** The message as written, with web addresses made clickable. */
export function AnnouncementText({ text }: { text: string }) {
  return (
    <p className="whitespace-pre-wrap text-[15px] leading-relaxed text-slate-800 [overflow-wrap:anywhere]">
      {text.split(/(https?:\/\/[^\s<>"]*[^\s<>".,;:!?)\]}'])/g).map((part, i) => (i % 2
        ? <a key={i} href={part} target="_blank" rel="noopener noreferrer" className="font-medium text-indigo-700 underline">{part}</a>
        : part))}
    </p>
  );
}

/**
 * Covers the whole CRM while there is an announcement this person hasn't acknowledged, oldest first.
 * There is no way to close it except acknowledging. Anything they were typing underneath is kept.
 */
export function AnnouncementGate() {
  const qc = useQueryClient();
  const { logout } = useAuth();
  // Loaded once on opening and again on coming back to the tab; in between, ChatPopups keeps it up to date.
  const { data } = useQuery({ queryKey: PENDING_KEY, queryFn: () => api.get<Announcement[]>('/announcements/pending'), refetchOnWindowFocus: true, staleTime: 0 });
  /** Already acknowledged here, so a check that was on its way can't bring one back. */
  const [done, setDone] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [readyId, setReadyId] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const alerted = useRef(new Set<string>());

  const pending = (data ?? []).filter((a) => !done.has(a.id));
  const current = pending[0];
  const currentId = current?.id ?? '';

  useEffect(() => {
    const fresh = (data ?? []).filter((a) => !alerted.current.has(a.id));
    for (const a of fresh) {
      alerted.current.add(a.id);
      notifyDesktop(`Announcement: ${a.title}`, { body: a.message.slice(0, 200), tag: `announcement-${a.id}`, sticky: true });
    }
    if (fresh.length) playAlertSound();
  }, [data]);

  // Nothing behind it can be clicked, typed in or reached with Tab.
  const open = !!current;
  useEffect(() => {
    const root = document.getElementById('root');
    if (!open || !root) return;
    const before = document.activeElement as HTMLElement | null;
    root.inert = true;
    return () => { root.inert = false; before?.focus?.(); };
  }, [open]);

  useEffect(() => {
    if (!currentId) return;
    setError('');
    // The window takes the keyboard, not the button, so pressing Enter while typing doesn't acknowledge it.
    box.current?.focus();
    const t = window.setTimeout(() => setReadyId(currentId), WAIT_MS);
    return () => window.clearTimeout(t);
  }, [currentId]);

  if (!current) return null;
  const ready = readyId === current.id;

  const acknowledge = async () => {
    setBusy(true); setError('');
    try {
      await api.post(`/announcements/${current.id}/acknowledge`);
      setDone((d) => new Set(d).add(current.id));
      void qc.invalidateQueries({ queryKey: ['notifications'] });
      void qc.invalidateQueries({ queryKey: ['announcements'] });
    } catch (e) { setError(`Not recorded yet: ${errMsg(e)}. Please try again.`); } finally { setBusy(false); }
  };

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-4 print:hidden">
      <div ref={box} role="alertdialog" aria-modal="true" aria-labelledby="announcement-title" aria-describedby="announcement-text" tabIndex={-1}
        className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border-4 border-indigo-500 bg-surface shadow-2xl outline-none">
        <div className="flex items-center gap-3 bg-indigo-600 px-5 py-3 text-white">
          <Megaphone className="h-6 w-6 shrink-0" />
          <p className="text-sm font-bold uppercase tracking-wide">Important announcement</p>
          {pending.length > 1 && <span className="ml-auto shrink-0 rounded-full bg-white/20 px-2.5 py-0.5 text-xs font-semibold">{pending.length} to acknowledge</span>}
        </div>
        <div className="scroll-thin space-y-3 overflow-y-auto px-5 py-5">
          <h2 id="announcement-title" className="text-xl font-semibold text-slate-900 [overflow-wrap:anywhere]">{current.title}</h2>
          <div id="announcement-text"><AnnouncementText text={current.message} /></div>
          <p className="text-xs text-slate-500">From {current.sender.fullName} · {fmtDateTime(current.createdAt)}</p>
        </div>
        <div className="space-y-2 border-t border-slate-200 px-5 py-4">
          {error && <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800">{error}</p>}
          <Button className="w-full justify-center" onClick={acknowledge} loading={busy} disabled={!ready}><Check className="h-4 w-4" />I have read and acknowledge this</Button>
          <p className="text-center text-xs text-slate-500">
            Your name and the time are recorded. <button type="button" onClick={logout} className="underline hover:text-slate-800">Sign out instead</button>
          </p>
        </div>
      </div>
    </div>,
    document.body,
  );
}
