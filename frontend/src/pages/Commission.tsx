import { useMemo, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { format } from 'date-fns';
import { Check, Eye, HandCoins, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { api, errMsg } from '../lib/api';
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Modal, PageHeader, Select, Spinner, StatCard, Table, Td, Textarea, Th } from '../components/ui';
import { dayLabel, monthLabel, rupees, todayIso } from './accounting/shared';

type Source = 'META_ADS' | 'GOOGLE_ADS' | 'DIRECT';
type Kind = 'CLIENT' | 'DEAL' | 'MONTHLY';
type Status = 'PENDING' | 'PAID';
interface Commission {
  id: string; clientId: string; salespersonId: string; leadId: string | null; source: Source; kind: Kind; period: string | null;
  dealDate: string; dealValue: number; rate: number; amount: number; note: string | null; status: Status; paidOn: string | null;
  client: { id: string; name: string }; salesperson: { id: string; fullName: string }; lead: { id: string; fullName: string; source: { name: string } } | null;
}
interface ListResult { canManage: boolean; items: Commission[]; totals: { count: number; dealValue: number; amount: number; paid: number; pending: number } }
interface Options {
  clients: { id: string; name: string; status: string }[]; people: { id: string; fullName: string }[]; rates: Record<Source, number>;
  leads: { id: string; fullName: string; campaignName: string | null; source: { key: string; name: string }; assignedUser: { id: string; fullName: string } | null }[];
}

export const SOURCES: Record<Source, string> = { META_ADS: 'Meta ads', GOOGLE_ADS: 'Google ads', DIRECT: 'Closed directly' };
const KINDS: Record<Kind, string> = { CLIENT: 'Client onboarded (once)', DEAL: 'Deal', MONTHLY: 'Monthly' };
const RATE_HINT: Record<Source, number> = { META_ADS: 5, GOOGLE_ADS: 5, DIRECT: 10 };
const amountOf = (value: number, rate: number) => Math.round(value * rate) / 100;

/** Whether this person may open the tab, and change it. Used by the menu as well. */
export const useCommissionAccess = () => useQuery({ queryKey: ['commission-access'], queryFn: () => api.get<{ canView: boolean; canManage: boolean }>('/commission/access'), staleTime: 60_000 });

export default function CommissionPage() {
  const access = useCommissionAccess();
  if (access.isLoading) return <Spinner />;
  if (!access.data?.canView) return <Navigate to="/" replace />;
  return <CommissionList canManage={access.data.canManage} />;
}

function CommissionList({ canManage }: { canManage: boolean }) {
  const qc = useQueryClient();
  /** "2026-12", or '' for all time. */
  const [month, setMonth] = useState(format(new Date(), 'yyyy-MM'));
  const [salespersonId, setSalespersonId] = useState('');
  const [status, setStatus] = useState<Status | ''>('');
  const [editing, setEditing] = useState<Commission | 'new' | null>(null);
  const range = month ? { from: `${month}-01`, to: format(new Date(Number(month.slice(0, 4)), Number(month.slice(5)), 0), 'yyyy-MM-dd') } : {};
  const q = useQuery({ queryKey: ['commission', month, salespersonId, status], queryFn: () => api.get<ListResult>('/commission', { ...range, salespersonId, status }) });
  const options = useQuery({ queryKey: ['commission-options'], queryFn: () => api.get<Options>('/commission/options'), enabled: canManage, staleTime: 30_000 });
  const refresh = () => qc.invalidateQueries({ queryKey: ['commission'] });
  const t = q.data?.totals;

  const markPaid = async (c: Commission) => {
    try { await api.patch(`/commission/${c.id}`, { ...toBody(c), status: 'PAID', paidOn: todayIso() }); await refresh(); toast.success('Marked as paid'); }
    catch (e) { toast.error(errMsg(e)); }
  };
  const remove = async (c: Commission) => {
    if (!confirm(`Delete the commission of ${rupees(c.amount)} for ${c.salesperson.fullName} (${c.client.name})? This cannot be undone.`)) return;
    try { await api.del(`/commission/${c.id}`); await refresh(); toast.success('Deleted'); } catch (e) { toast.error(errMsg(e)); }
  };

  return (
    <div className="space-y-4">
      <PageHeader title={canManage ? 'Commission' : 'My commission'}
        subtitle={canManage ? 'Commission for each salesperson: 5% on deals from Meta or Google ads, 10% on deals closed directly. Always on the amount before GST.' : 'Commission you have earned. Only Super Admins can change it.'}
        actions={canManage && <Button onClick={() => setEditing('new')}><Plus className="h-4 w-4" />Add commission</Button>} />

      <div className="flex flex-wrap items-center gap-2">
        <Input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="w-44" aria-label="Month" />
        <Button variant={month ? 'ghost' : 'secondary'} onClick={() => setMonth('')}>{month ? 'All time' : 'Showing all time'}</Button>
        {canManage && (
          <Select value={salespersonId} onChange={(e) => setSalespersonId(e.target.value)} className="w-52" aria-label="Salesperson">
            <option value="">All salespeople</option>
            {options.data?.people.map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}
          </Select>
        )}
        <Select value={status} onChange={(e) => setStatus(e.target.value as Status | '')} className="w-40" aria-label="Status">
          <option value="">Paid and pending</option><option value="PENDING">Pending</option><option value="PAID">Paid</option>
        </Select>
        <span className="text-xs text-slate-500">By deal date</span>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Commission" value={rupees(t?.amount ?? 0)} sub={`${t?.count ?? 0} record${t?.count === 1 ? '' : 's'}${month ? ` · ${monthLabel(month, true)}` : ''}`} />
        <StatCard label="Paid" value={rupees(t?.paid ?? 0)} tone="good" />
        <StatCard label="Pending" value={rupees(t?.pending ?? 0)} tone={t?.pending ? 'warn' : 'default'} />
        <StatCard label="Deal value (before GST)" value={rupees(t?.dealValue ?? 0)} />
      </div>

      <Card>
        {q.isLoading ? <Spinner /> : q.error ? <div className="p-4"><ErrorBox error={q.error} /></div> : !q.data?.items.length ? (
          <Empty title={month ? `No commission in ${monthLabel(month, true)}` : 'No commission yet'} icon={<HandCoins className="h-9 w-9" />}>
            {canManage && <Button className="mt-3" onClick={() => setEditing('new')}><Plus className="h-4 w-4" />Add commission</Button>}
          </Empty>
        ) : (
          <Table>
            <thead><tr>
              <Th>Deal date</Th><Th>Client</Th>{canManage && <Th>Salesperson</Th>}<Th>How it came in</Th><Th>Type</Th>
              <Th className="text-right">Deal value</Th><Th className="text-right">Rate</Th><Th className="text-right">Commission</Th><Th>Status</Th>{canManage && <Th />}
            </tr></thead>
            <tbody>
              {q.data.items.map((c) => (
                <tr key={c.id} className="align-top hover:bg-slate-50">
                  <Td className="whitespace-nowrap">{dayLabel(c.dealDate)}</Td>
                  <Td><p className="font-medium text-slate-900">{c.client.name}</p>{c.lead && <p className="text-xs text-slate-500">Lead: {c.lead.fullName}</p>}{c.note && <p className="max-w-xs whitespace-pre-line text-xs text-slate-500">{c.note}</p>}</Td>
                  {canManage && <Td>{c.salesperson.fullName}</Td>}
                  <Td>{SOURCES[c.source]}</Td>
                  <Td className="whitespace-nowrap">{c.kind === 'MONTHLY' && c.period ? `Monthly · ${monthLabel(c.period, true)}` : KINDS[c.kind]}</Td>
                  <Td className="text-right tabular-nums">{rupees(c.dealValue)}</Td>
                  <Td className="text-right tabular-nums">{c.rate}%</Td>
                  <Td className="text-right font-semibold tabular-nums">{rupees(c.amount)}</Td>
                  <Td>{c.status === 'PAID' ? <Badge className="bg-green-100 text-green-800">Paid {dayLabel(c.paidOn)}</Badge> : <Badge className="bg-amber-100 text-amber-800">Pending</Badge>}</Td>
                  {canManage && (
                    <Td className="whitespace-nowrap text-right">
                      {c.status === 'PENDING' && <button className="rounded p-1 text-slate-400 hover:bg-green-50 hover:text-green-700" title="Mark as paid today" aria-label="Mark as paid" onClick={() => void markPaid(c)}><Check className="h-4 w-4" /></button>}
                      <button className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" title="Edit" aria-label="Edit" onClick={() => setEditing(c)}><Pencil className="h-4 w-4" /></button>
                      <button className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600" title="Delete" aria-label="Delete" onClick={() => void remove(c)}><Trash2 className="h-4 w-4" /></button>
                    </Td>
                  )}
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      {canManage && <ViewersCard people={options.data?.people ?? []} />}
      {editing && options.data && <CommissionModal c={editing === 'new' ? null : editing} options={options.data} onClose={() => setEditing(null)} onSaved={refresh} />}
    </div>
  );
}

const toBody = (c: Commission) => ({
  clientId: c.clientId, salespersonId: c.salespersonId, leadId: c.leadId, source: c.source, kind: c.kind, period: c.period,
  dealDate: c.dealDate, dealValue: c.dealValue, note: c.note, status: c.status, paidOn: c.paidOn,
});

function CommissionModal({ c, options, onClose, onSaved }: { c: Commission | null; options: Options; onClose: () => void; onSaved: () => Promise<unknown> }) {
  const [f, setF] = useState({
    clientId: c?.clientId ?? '', salespersonId: c?.salespersonId ?? '', leadId: c?.leadId ?? '', source: c?.source ?? ('META_ADS' as Source),
    kind: c?.kind ?? ('CLIENT' as Kind), period: c?.period ?? format(new Date(), 'yyyy-MM'), dealDate: c?.dealDate ?? todayIso(),
    dealValue: c ? String(c.dealValue) : '', note: c?.note ?? '', status: c?.status ?? ('PENDING' as Status), paidOn: c?.paidOn ?? todayIso(),
  });
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  // The rate recorded stays when editing, unless how the deal came in changes (the server does the same).
  const rate = c && c.source === f.source ? c.rate : RATE_HINT[f.source];
  const value = Number(f.dealValue) || 0;
  const leadsById = useMemo(() => new Map(options.leads.map((l) => [l.id, l])), [options.leads]);
  /** Linking a lead fills in who closed it and, for ad leads, where it came from. */
  const pickLead = (id: string) => {
    const l = leadsById.get(id);
    const key = l?.source.key.toLowerCase() ?? '';
    set({ leadId: id, ...(l?.assignedUser ? { salespersonId: l.assignedUser.id } : {}), ...(key.includes('meta') ? { source: 'META_ADS' as Source } : key.includes('google') ? { source: 'GOOGLE_ADS' as Source } : {}) });
  };
  const save = async () => {
    if (!f.clientId) return toast.error('Choose the client');
    if (!f.salespersonId) return toast.error('Choose the salesperson');
    if (!(value > 0)) return toast.error('Enter the deal value before GST');
    setBusy(true);
    const body = { ...f, leadId: f.leadId || null, period: f.kind === 'MONTHLY' ? f.period : null, dealValue: Math.round(value * 100) / 100, note: f.note.trim() || null, paidOn: f.status === 'PAID' ? f.paidOn : null };
    try {
      if (c) await api.patch(`/commission/${c.id}`, body); else await api.post('/commission', body);
      await onSaved(); toast.success(c ? 'Saved' : 'Commission added'); onClose();
    } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <Modal open wide onClose={() => !busy && onClose()} title={c ? 'Edit commission' : 'Add commission'} footer={<>
      <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
      <Button onClick={save} loading={busy}>{c ? 'Save' : 'Add commission'}</Button>
    </>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Client">
          <Select value={f.clientId} onChange={(e) => set({ clientId: e.target.value })}>
            <option value="">Choose the client</option>
            {options.clients.map((x) => <option key={x.id} value={x.id}>{x.name}{x.status !== 'ACTIVE' ? ` (${x.status.toLowerCase().replace('_', ' ')})` : ''}</option>)}
          </Select>
        </Field>
        <Field label="Converted lead (optional)" hint="Fills in the salesperson and, for ad leads, where it came from.">
          <Select value={f.leadId} onChange={(e) => pickLead(e.target.value)}>
            <option value="">Not linked</option>
            {options.leads.map((l) => <option key={l.id} value={l.id}>{l.fullName} · {l.source.name}{l.assignedUser ? ` · ${l.assignedUser.fullName}` : ''}</option>)}
          </Select>
        </Field>
        <Field label="Salesperson">
          <Select value={f.salespersonId} onChange={(e) => set({ salespersonId: e.target.value })}>
            <option value="">Choose who closed it</option>
            {options.people.map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}
          </Select>
        </Field>
        <Field label="Date closed or onboarded"><Input type="date" value={f.dealDate} onChange={(e) => set({ dealDate: e.target.value })} /></Field>
      </div>
      <div>
        <p className="mb-1 text-sm font-medium text-slate-700">How the deal came in</p>
        <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="How the deal came in">
          {(Object.keys(SOURCES) as Source[]).map((s) => (
            <button key={s} type="button" role="radio" aria-checked={f.source === s} onClick={() => set({ source: s })}
              className={clsx('rounded-xl border px-3 py-2 text-left text-sm transition', f.source === s ? 'border-indigo-500 bg-indigo-50 text-indigo-800' : 'border-slate-300 text-slate-700 hover:bg-slate-50')}>
              <span className="block font-medium">{SOURCES[s]}</span><span className="text-xs text-slate-500">{RATE_HINT[s]}% commission</span>
            </button>
          ))}
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Type">
          <Select value={f.kind} onChange={(e) => set({ kind: e.target.value as Kind })}>
            {(Object.keys(KINDS) as Kind[]).map((k) => <option key={k} value={k}>{KINDS[k]}</option>)}
          </Select>
        </Field>
        {f.kind === 'MONTHLY' && <Field label="For the month"><Input type="month" value={f.period} onChange={(e) => set({ period: e.target.value })} /></Field>}
        <Field label="Deal value before GST (₹)"><Input type="number" min={0} step="0.01" value={f.dealValue} onChange={(e) => set({ dealValue: e.target.value })} /></Field>
      </div>
      <p className="rounded-xl bg-indigo-50 px-3 py-2 text-sm text-indigo-900">Commission: <span className="font-semibold">{rupees(amountOf(value, rate))}</span> ({rate}% of {rupees(value)})</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Status">
          <Select value={f.status} onChange={(e) => set({ status: e.target.value as Status })}><option value="PENDING">Pending</option><option value="PAID">Paid</option></Select>
        </Field>
        {f.status === 'PAID' && <Field label="Paid on"><Input type="date" value={f.paidOn} onChange={(e) => set({ paidOn: e.target.value })} /></Field>}
      </div>
      <Field label="Note (optional)"><Textarea rows={2} maxLength={1000} value={f.note} onChange={(e) => set({ note: e.target.value })} /></Field>
    </Modal>
  );
}

/** Super Admins choose who else may open the Commission tab. They only ever see their own. */
function ViewersCard({ people }: { people: Options['people'] }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['commission-viewers'], queryFn: () => api.get<{ id: string; name: string; active: boolean }[]>('/commission/viewers') });
  const [editing, setEditing] = useState(false);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [find, setFind] = useState('');
  const [busy, setBusy] = useState(false);
  const term = find.trim().toLowerCase();
  const shown = term ? people.filter((p) => p.fullName.toLowerCase().includes(term)) : people;
  const allShown = shown.length > 0 && shown.every((p) => chosen.has(p.id));
  const start = () => { setChosen(new Set((q.data ?? []).map((v) => v.id))); setFind(''); setEditing(true); };
  const toggle = (id: string) => setChosen((c) => { const n = new Set(c); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const save = async () => {
    setBusy(true);
    try { await api.put('/commission/viewers', { userIds: [...chosen] }); await qc.invalidateQueries({ queryKey: ['commission-viewers'] }); setEditing(false); toast.success('Saved'); }
    catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <Card title={<span className="flex items-center gap-2"><Eye className="h-4 w-4" />Who can see Commission</span>} actions={!editing && <Button size="sm" variant="secondary" onClick={start}>Change</Button>}>
      <div className="space-y-3 p-4">
        <p className="text-sm text-slate-600">Super Admins always see and change everything. The people below can open this tab, but <span className="font-medium">only see their own commission</span> and can't change anything.</p>
        {!editing ? (
          q.isLoading ? <Spinner /> : !q.data?.length ? <p className="text-sm text-slate-500">No one else yet.</p> : (
            <div className="flex flex-wrap gap-2">{q.data.map((v) => <Badge key={v.id} className="bg-slate-100 text-slate-700">{v.name}{v.active ? '' : ' (inactive)'}</Badge>)}</div>
          )
        ) : (
          <div className="rounded-xl border border-slate-200">
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-2">
              <div className="relative min-w-[12rem] flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <Input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search people…" className="pl-9" aria-label="Search people" />
              </div>
              <Button size="sm" variant="secondary" disabled={!shown.length} onClick={() => setChosen((c) => { const n = new Set(c); for (const p of shown) { if (allShown) n.delete(p.id); else n.add(p.id); } return n; })}>
                {allShown ? (term ? 'Untick these' : 'Clear all') : (term ? `Select these ${shown.length}` : 'Select all')}
              </Button>
            </div>
            <ul className="scroll-thin max-h-64 divide-y divide-slate-50 overflow-y-auto" aria-label="People who can see Commission">
              {shown.map((p) => (
                <li key={p.id}><label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-slate-50">
                  <input type="checkbox" checked={chosen.has(p.id)} onChange={() => toggle(p.id)} className="h-4 w-4 accent-indigo-600" />{p.fullName}
                </label></li>
              ))}
            </ul>
            <div className="flex items-center justify-end gap-2 border-t border-slate-100 p-2">
              <span className="mr-auto text-sm text-slate-600">{chosen.size} chosen</span>
              <Button size="sm" variant="secondary" onClick={() => setEditing(false)} disabled={busy}>Cancel</Button>
              <Button size="sm" onClick={save} loading={busy}>Save</Button>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}
