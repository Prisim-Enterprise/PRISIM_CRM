import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { Check, ChevronDown, Clock, Megaphone, Send, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import { api, errMsg } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDateTime } from '../lib/format';
import { Announcement, AnnouncementText } from '../components/AnnouncementGate';
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Modal, PageHeader, Spinner, Textarea } from '../components/ui';

interface Received extends Announcement { acknowledgedAt: string | null }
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
  const audience = q.data?.audience ?? 0;
  const people = `${audience} ${audience === 1 ? 'person' : 'people'}`;

  const send = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ id: string; recipients: number }>('/announcements', { title, message });
      toast.success(`Sent to ${r.recipients} ${r.recipients === 1 ? 'person' : 'people'}`);
      setTitle(''); setMessage(''); setConfirming(false); setOpen(r.id);
      await qc.invalidateQueries({ queryKey: ['announcements'] });
    } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); }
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
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={() => setConfirming(true)} disabled={!title.trim() || !message.trim() || !audience}><Send className="h-4 w-4" />Send to everyone</Button>
          {q.data && <p className="text-sm text-slate-500">{audience ? `Goes to ${people}: everyone with an active account except you.` : 'There is no one else to send this to yet.'}</p>}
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

    <Modal open={confirming} onClose={() => !busy && setConfirming(false)} title={`Send to ${people} now?`} footer={<>
      <Button variant="secondary" onClick={() => setConfirming(false)} disabled={busy}>Keep editing</Button>
      <Button onClick={send} loading={busy}><Send className="h-4 w-4" />Send now</Button>
    </>}>
      <p className="text-sm text-slate-600">It will cover their screen until they acknowledge it. It can't be edited after sending.</p>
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
