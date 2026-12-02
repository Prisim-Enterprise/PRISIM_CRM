import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { Check, ChevronDown, Clock, Megaphone, Search, Send, Undo2, Users } from 'lucide-react';
import { toast } from 'sonner';
import { api, errMsg } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDateTime } from '../lib/format';
import { Announcement, AnnouncementText } from '../components/AnnouncementGate';
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Modal, PageHeader, Spinner, Textarea } from '../components/ui';

interface Received extends Announcement { acknowledgedAt: string | null }
interface Person { id: string; name: string; roles: string[]; teams: string[] }
interface Sent extends Announcement { withdrawnAt: string | null; recipients: { id: string; name: string; acknowledgedAt: string | null }[] }

export default function Announcements() {
  const { me } = useAuth();
  const isSuper = !!me?.roles.includes('super_admin');
  return (
    <div className="space-y-5">
      <PageHeader title="Announcements" subtitle={isSuper ? 'Send a message everyone must acknowledge, and see who has.' : 'Announcements you have been sent.'} />
      {isSuper && <SuperAdminSection />}
      <ReceivedList heading={isSuper} />
    </div>
  );
}

function SuperAdminSection() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['announcements', 'sent'], queryFn: () => api.get<{ audience: number; items: Sent[] }>('/announcements'), refetchInterval: 15_000 });
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const everyoneList = useQuery({ queryKey: ['announcements', 'people'], queryFn: () => api.get<Person[]>('/announcements/people') });
  /** Everyone, or only the people ticked. */
  const [mode, setMode] = useState<'everyone' | 'choose'>('everyone');
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [find, setFind] = useState('');
  const all = useMemo(() => everyoneList.data ?? [], [everyoneList.data]);
  // Someone deactivated since the list loaded drops out of the choice, so the count shown is who it really goes to.
  const picked = all.filter((p) => chosen.has(p.id));
  const term = find.trim().toLowerCase();
  const shown = term ? all.filter((p) => [p.name, ...p.roles, ...p.teams].some((x) => x.toLowerCase().includes(term))) : all;
  const allShownPicked = shown.length > 0 && shown.every((p) => chosen.has(p.id));
  const toggle = (id: string) => setChosen((c) => { const n = new Set(c); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  /** Ticks, or unticks, everyone in the list as it is shown (all of them, or the search results). */
  const pickShown = (on: boolean) => setChosen((c) => { const n = new Set(c); for (const p of shown) { if (on) n.add(p.id); else n.delete(p.id); } return n; });
  const count = mode === 'everyone' ? all.length : picked.length;
  const people = `${count} ${count === 1 ? 'person' : 'people'}`;

  const send = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ id: string; recipients: number }>('/announcements', { title, message, ...(mode === 'choose' ? { userIds: picked.map((p) => p.id) } : {}) });
      toast.success(`Sent to ${r.recipients} ${r.recipients === 1 ? 'person' : 'people'}`);
      setTitle(''); setMessage(''); setConfirming(false); setOpen(r.id); setChosen(new Set()); setFind(''); setMode('everyone');
      await qc.invalidateQueries({ queryKey: ['announcements'] });
    } catch (e) { toast.error(errMsg(e)); void everyoneList.refetch(); } finally { setBusy(false); }
  };
  const withdraw = async (a: Sent) => {
    if (!confirm(`Withdraw "${a.title}"? People who haven't acknowledged it will stop being asked, and it is removed from everyone's alerts. This can't be undone.`)) return;
    try { await api.post(`/announcements/${a.id}/withdraw`); toast.success('Announcement withdrawn'); await qc.invalidateQueries({ queryKey: ['announcements'] }); }
    catch (e) { toast.error(errMsg(e)); }
  };

  return <>
    <Card title="New announcement">
      <div className="space-y-3 p-4">
        <Field label="Title"><Input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Office closed on Friday" /></Field>
        <Field label="Message" hint="Web addresses become links."><Textarea rows={5} value={message} maxLength={5000} onChange={(e) => setMessage(e.target.value)} /></Field>
        <div>
          <p className="mb-1 text-sm font-medium text-slate-700">Send to</p>
          <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Send to">
            {([['everyone', 'Everyone', `All ${all.length} people with an active account, except you`], ['choose', 'Choose people', 'Only the people you tick']] as const).map(([k, label, hint]) => (
              <button key={k} type="button" role="radio" aria-checked={mode === k} onClick={() => setMode(k)}
                className={clsx('rounded-xl border px-3 py-2 text-left transition', mode === k ? 'border-indigo-500 bg-indigo-50' : 'border-slate-300 hover:bg-slate-50')}>
                <span className={clsx('block text-sm font-medium', mode === k ? 'text-indigo-800' : 'text-slate-800')}>{label}</span>
                <span className="block text-xs text-slate-500">{hint}</span>
              </button>
            ))}
          </div>
        </div>
        {mode === 'choose' && (
          <div className="rounded-xl border border-slate-200">
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-2">
              <div className="relative min-w-[12rem] flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <Input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search name, team or role…" className="pl-9" aria-label="Search people" />
              </div>
              <Button size="sm" variant="secondary" onClick={() => pickShown(!allShownPicked)} disabled={!shown.length}>
                {allShownPicked ? (term ? 'Untick these' : 'Clear all') : (term ? `Select these ${shown.length}` : 'Select all')}
              </Button>
              {!!picked.length && !allShownPicked && <Button size="sm" variant="ghost" onClick={() => setChosen(new Set())}>Clear all</Button>}
            </div>
            {everyoneList.isLoading ? <Spinner /> : everyoneList.error ? <div className="p-3"><ErrorBox error={everyoneList.error} /></div> : (
              <ul className="scroll-thin max-h-72 divide-y divide-slate-50 overflow-y-auto" aria-label="People">
                {!shown.length && <li className="px-3 py-4 text-center text-sm text-slate-500">{all.length ? 'No one matches.' : 'There is no one else yet.'}</li>}
                {shown.map((p) => (
                  <li key={p.id}>
                    <label className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-slate-50">
                      <input type="checkbox" checked={chosen.has(p.id)} onChange={() => toggle(p.id)} className="h-4 w-4 accent-indigo-600" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-slate-900">{p.name}</span>
                        <span className="block truncate text-xs text-slate-500">{[...p.roles, ...p.teams].join(' · ') || 'No role or team'}</span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
            <p className="flex items-center gap-1.5 border-t border-slate-100 px-3 py-2 text-sm text-slate-600"><Users className="h-4 w-4" />{picked.length} of {all.length} chosen</p>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={() => setConfirming(true)} disabled={!title.trim() || !message.trim() || !count}><Send className="h-4 w-4" />{mode === 'everyone' ? 'Send to everyone' : `Send to ${people}`}</Button>
          {mode === 'choose' && !picked.length && <p className="text-sm text-slate-500">Tick at least one person.</p>}
          {everyoneList.data && !all.length && <p className="text-sm text-slate-500">There is no one else to send this to yet.</p>}
        </div>
      </div>
    </Card>

    <Card title="Sent announcements">
      {q.isLoading ? <Spinner /> : q.error ? <div className="p-4"><ErrorBox error={q.error} /></div> : !q.data?.items.length ? <Empty title="Nothing sent yet" icon={<Megaphone className="h-9 w-9" />} /> : (
        <ul className="divide-y divide-slate-100">
          {q.data.items.map((a) => {
            const yes = a.recipients.filter((r) => r.acknowledgedAt);
            const no = a.recipients.filter((r) => !r.acknowledgedAt);
            const isOpen = open === a.id;
            return (
              <li key={a.id} className={clsx(a.withdrawnAt && 'opacity-70')}>
                <button type="button" onClick={() => setOpen(isOpen ? null : a.id)} aria-expanded={isOpen} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-slate-50">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-slate-900">{a.title}</span>
                    <span className="block text-xs text-slate-500">{a.sender.fullName} · {fmtDateTime(a.createdAt)}</span>
                  </span>
                  {a.withdrawnAt && <Badge className="bg-slate-100 text-slate-600">Withdrawn</Badge>}
                  <Badge className={no.length && !a.withdrawnAt ? 'bg-amber-100 text-amber-800' : 'bg-green-100 text-green-800'}>{yes.length} of {a.recipients.length} acknowledged</Badge>
                  <ChevronDown className={clsx('h-4 w-4 shrink-0 text-slate-400 transition', isOpen && 'rotate-180')} />
                </button>
                {isOpen && (
                  <div className="space-y-4 border-t border-slate-100 bg-slate-50 px-4 py-4">
                    <AnnouncementText text={a.message} />
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div>
                        <p className="mb-1 flex items-center gap-1.5 text-sm font-semibold text-amber-800"><Clock className="h-4 w-4" />{a.withdrawnAt ? 'Had not acknowledged' : 'Waiting for'} ({no.length})</p>
                        {no.length ? <ul className="space-y-1 text-sm text-slate-700">{no.map((r) => <li key={r.id}>{r.name}</li>)}</ul> : <p className="text-sm text-slate-500">No one</p>}
                      </div>
                      <div>
                        <p className="mb-1 flex items-center gap-1.5 text-sm font-semibold text-green-800"><Check className="h-4 w-4" />Acknowledged ({yes.length})</p>
                        {yes.length ? <ul className="space-y-1 text-sm text-slate-700">{yes.map((r) => <li key={r.id}>{r.name} <span className="text-xs text-slate-500">· {fmtDateTime(r.acknowledgedAt)}</span></li>)}</ul> : <p className="text-sm text-slate-500">No one yet</p>}
                      </div>
                    </div>
                    {a.withdrawnAt ? <p className="text-xs text-slate-500">Withdrawn {fmtDateTime(a.withdrawnAt)}</p>
                      : <Button size="sm" variant="secondary" onClick={() => withdraw(a)}><Undo2 className="h-3.5 w-3.5" />Withdraw</Button>}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>

    <Modal open={confirming} onClose={() => !busy && setConfirming(false)} title={mode === 'everyone' ? `Send to everyone (${people}) now?` : `Send to ${people} now?`} footer={<>
      <Button variant="secondary" onClick={() => setConfirming(false)} disabled={busy}>Keep editing</Button>
      <Button onClick={send} loading={busy}><Send className="h-4 w-4" />Send now</Button>
    </>}>
      <p className="text-sm text-slate-600">It will cover their screen until they acknowledge it. It can't be edited after sending.</p>
      {mode === 'choose' && <p className="text-sm text-slate-700 [overflow-wrap:anywhere]"><span className="font-medium">To:</span> {picked.map((p) => p.name).join(', ')}</p>}
      <div className="scroll-thin max-h-[40vh] space-y-2 overflow-y-auto rounded-xl border-2 border-indigo-300 p-4">
        <p className="text-lg font-semibold text-slate-900 [overflow-wrap:anywhere]">{title.trim()}</p>
        <AnnouncementText text={message.trim()} />
      </div>
    </Modal>
  </>;
}

/** What this person has been sent. For Super Admins, that is what the other Super Admins sent. */
function ReceivedList({ heading }: { heading: boolean }) {
  const [params] = useSearchParams();
  const target = params.get('open');
  const q = useQuery({ queryKey: ['announcements', 'mine'], queryFn: () => api.get<Received[]>('/announcements/mine') });
  useEffect(() => {
    if (target && q.data) document.getElementById(`announcement-${target}`)?.scrollIntoView({ block: 'center' });
  }, [target, q.data]);
  if (heading && !q.data?.length) return null;
  return (
    <section className="space-y-3">
      {heading && <h2 className="text-lg font-semibold text-slate-900">Sent to you</h2>}
      {q.isLoading ? <Spinner /> : q.error ? <ErrorBox error={q.error} /> : !q.data?.length ? <Card><Empty title="No announcements yet" icon={<Megaphone className="h-9 w-9" />} /></Card> : q.data.map((a) => (
        <div key={a.id} id={`announcement-${a.id}`}>
          <Card className={clsx(a.id === target && 'ring-2 ring-indigo-500')} title={a.title}
            actions={a.acknowledgedAt && <Badge className="bg-green-100 text-green-800">You acknowledged {fmtDateTime(a.acknowledgedAt)}</Badge>}>
            <div className="space-y-2 p-4">
              <AnnouncementText text={a.message} />
              <p className="text-xs text-slate-500">From {a.sender.fullName} · {fmtDateTime(a.createdAt)}</p>
            </div>
          </Card>
        </div>
      ))}
    </section>
  );
}
