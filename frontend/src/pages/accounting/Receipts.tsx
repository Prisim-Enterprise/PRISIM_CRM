import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Ban, RotateCcw, Save, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { api, errMsg } from '../../lib/api';
import { Badge, Button, Card, ErrorBox, Field, Input, Select, Spinner, Textarea } from '../../components/ui';
import {
  type Copy, ExtraFields, type Form, InvoiceCopies, InvoicePrint, ItemsEditor, NO_DETAILS, NO_SHIP, PrintButtons, type SheetInvoice, StateSelect, toBody, totals, usePrinting,
} from './Invoices';
import { AccountingGate, PurchaseReceipt, todayIso, useSettings } from './shared';

const LIST = '/accounting/invoices?tab=receipts';

/** The invoice form with everything a receipt doesn't have (GST, discount, due date, terms) left empty. */
const blankForm = (number: string, date: string, hsn: string): Form => ({
  number, date, dueDate: '', clientId: '', clientName: '', details: { ...NO_DETAILS }, sameShip: true, ship: { ...NO_SHIP }, extra: {},
  items: [{ description: '', hsn, qty: '1', unit: '', rate: '' }],
  discount: '', gstRate: 0, notes: '', terms: '', preparedBy: '', projectId: '',
});
const toForm = (r: PurchaseReceipt): Form => ({
  ...blankForm(r.number, r.date, ''), clientId: r.clientId ?? '', clientName: r.clientName,
  details: { ...NO_DETAILS, ...r.clientDetails, stateCode: r.clientDetails.stateCode ?? '' },
  sameShip: !r.shipTo, ship: { ...NO_SHIP, ...(r.shipTo ?? {}) }, extra: { ...(r.extra ?? {}) }, notes: r.notes ?? '',
  items: r.items.map((x) => ({ description: x.description, hsn: x.hsn ?? '', qty: String(x.qty), unit: x.unit ?? '', rate: String(x.rate) })),
});
/** Only the fields a receipt saves. */
const toReceipt = ({ number, date, clientId, clientName, clientDetails, shipTo, extra, items, notes }: ReturnType<typeof toBody>) =>
  ({ number, date, clientId, clientName, clientDetails, shipTo, extra, items, notes });

export function ReceiptPage() {
  return <AccountingGate><ReceiptEditor /></AccountingGate>;
}

function ReceiptEditor() {
  const { id } = useParams();
  const isNew = !id || id === 'new';
  const nav = useNavigate();
  const qc = useQueryClient();
  const settings = useSettings();
  const { printing, paper, setPaper, printCopies } = usePrinting();
  const existing = useQuery({ queryKey: ['acct-receipt', id], queryFn: () => api.get<PurchaseReceipt>(`/accounting/purchase-receipts/${id}`), enabled: !isNew });
  // Never reused from the cache, so a new receipt can't start with a number that was just taken.
  const next = useQuery({ queryKey: ['acct-receipt-next'], queryFn: () => api.get<{ number: string }>('/accounting/purchase-receipts/next-number'), enabled: isNew, gcTime: 0 });
  const clients = useQuery({ queryKey: ['client-directory'], queryFn: () => api.get<{ id: string; name: string }[]>('/clients/directory'), staleTime: 60_000 });
  const [f, setF] = useState<Form | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (f) return;
    if (!isNew && existing.data) setF(toForm(existing.data));
    if (isNew && next.data && settings.data) setF(blankForm(next.data.number, todayIso(), settings.data.defaultHsn));
  }, [existing.data, next.data, settings.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const body = useMemo(() => (f ? toBody(f) : null), [f]);
  const error = existing.error ?? next.error ?? settings.error;
  if (!f || !body || !settings.data) return error ? <ErrorBox error={error} /> : <Spinner />;
  const rec = isNew ? undefined : existing.data;
  const set = (c: Partial<Form>) => setF({ ...f, ...c });
  const setDetails = (c: Partial<Form['details']>) => set({ details: { ...f.details, ...c } });
  const setShip = (c: Partial<Form['ship']>) => set({ ship: { ...f.ship, ...c } });
  const dirty = !rec || JSON.stringify(toReceipt(toBody(toForm(rec)))) !== JSON.stringify(toReceipt(body));
  const refresh = () => qc.invalidateQueries({ queryKey: ['acct-receipts'] });

  const pickClient = async (clientId: string) => {
    if (!clientId) { set({ clientId: '' }); return; }
    try {
      const c = await api.get<{ name: string; contactName: string | null; phone: string | null; email: string | null }>(`/clients/${clientId}`);
      setF((cur) => cur && { ...cur, clientId, clientName: c.name, details: { ...cur.details, contactPerson: c.contactName ?? '', phone: c.phone ?? '', email: c.email ?? '' } });
    } catch {
      const name = clients.data?.find((c) => c.id === clientId)?.name;
      setF((cur) => cur && { ...cur, clientId, clientName: name ?? cur.clientName });
    }
  };

  const save = async (): Promise<PurchaseReceipt | null> => {
    if (body.clientName.length < 2) { toast.error('Add the buyer name'); return null; }
    if (!body.items.length) { toast.error('Add at least one item'); return null; }
    if (!f.sameShip && !f.ship.name.trim()) { toast.error('Add the consignee name, or tick “Same as buyer”'); return null; }
    setSaving(true);
    try {
      const data = toReceipt(body);
      const saved = isNew ? await api.post<PurchaseReceipt>('/accounting/purchase-receipts', data) : await api.patch<PurchaseReceipt>(`/accounting/purchase-receipts/${id}`, data);
      void refresh();
      qc.setQueryData(['acct-receipt', saved.id], saved);
      setF(toForm(saved));
      toast.success(isNew ? `Receipt ${saved.number} saved` : 'Saved');
      if (isNew) nav(`/accounting/purchase-receipts/${saved.id}`, { replace: true });
      return saved;
    } catch (e) { toast.error(errMsg(e)); return null; } finally { setSaving(false); }
  };
  const print = async (copies: readonly Copy[]) => {
    const saved = dirty ? await save() : rec;
    if (saved) printCopies(`Receipt ${saved.number}`, copies);
  };
  const setCancelled = async (cancelled: boolean) => {
    if (cancelled && !confirm(`Cancel receipt ${rec?.number}? It stays on record, marked as cancelled.`)) return;
    try {
      qc.setQueryData(['acct-receipt', id], await api.patch<PurchaseReceipt>(`/accounting/purchase-receipts/${id}`, { cancelled }));
      void refresh();
      toast.success(cancelled ? 'Receipt cancelled' : 'Receipt restored');
    } catch (e) { toast.error(errMsg(e)); }
  };
  const remove = async () => {
    if (!confirm(`Delete receipt ${rec?.number}? This cannot be undone.`)) return;
    try { await api.del(`/accounting/purchase-receipts/${id}`); void refresh(); toast.success('Deleted'); nav(LIST); } catch (e) { toast.error(errMsg(e)); }
  };

  // Same-state totals with no GST, so the amount is just the sum of the items.
  const sheet: SheetInvoice = { ...body, number: f.number, cancelled: !!rec?.cancelled, receipt: true, ...totals(body.items, 0, 0, '', settings.data.stateCode, 0) };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        <Link to={LIST} className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-700"><ArrowLeft className="h-4 w-4" />Purchase receipts</Link>
        <h1 className="ml-2 text-xl font-semibold text-slate-900">{rec ? rec.number : 'New Purchase Receipt'}</h1>
        {rec?.cancelled && <Badge className="bg-slate-100 text-slate-600">Cancelled</Badge>}
        <div className="ml-auto flex flex-wrap gap-2">
          {rec && <Button variant="ghost" className="text-rose-600 hover:bg-rose-50" onClick={remove}><Trash2 className="h-4 w-4" />Delete</Button>}
          {rec && (rec.cancelled
            ? <Button variant="secondary" onClick={() => setCancelled(false)}><RotateCcw className="h-4 w-4" />Restore</Button>
            : <Button variant="secondary" onClick={() => setCancelled(true)}><Ban className="h-4 w-4" />Cancel receipt</Button>)}
          <PrintButtons paper={paper} setPaper={setPaper} print={print} />
          <Button loading={saving} onClick={save}><Save className="h-4 w-4" />Save</Button>
        </div>
      </div>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,27rem)_minmax(0,1fr)]">
        <div className="print:hidden">
          <Card>
            <div className="space-y-3 p-4">
              <div className="grid grid-cols-2 gap-3">
                <Field label="Receipt No." hint="Printed as “Invoice No.”"><Input value={f.number} onChange={(e) => set({ number: e.target.value })} /></Field>
                <Field label="Dated"><Input type="date" value={f.date} onChange={(e) => set({ date: e.target.value })} /></Field>
              </div>
              <Field label="Mode / terms of payment"><Input value={f.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>

              <p className="pt-1 text-sm font-semibold text-slate-800">Buyer (bill to)</p>
              <Field label="CRM client" hint="Fills in the name and contact details.">
                <Select value={f.clientId} onChange={(e) => void pickClient(e.target.value)}>
                  <option value="">Not linked</option>
                  {clients.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
              </Field>
              <Field label="Buyer name"><Input value={f.clientName} onChange={(e) => set({ clientName: e.target.value })} /></Field>
              <Field label="Address"><Textarea rows={3} value={f.details.address} onChange={(e) => setDetails({ address: e.target.value })} /></Field>
              <StateSelect label="State" gstin="" value={f.details.stateCode} onChange={(stateCode) => setDetails({ stateCode })} />
              <div className="grid grid-cols-2 gap-3">
                <Field label="Contact person"><Input value={f.details.contactPerson} onChange={(e) => setDetails({ contactPerson: e.target.value })} /></Field>
                <Field label="Phone"><Input value={f.details.phone} onChange={(e) => setDetails({ phone: e.target.value })} /></Field>
              </div>

              <label className="flex items-center gap-2 pt-1 text-sm font-semibold text-slate-800">
                <input type="checkbox" checked={f.sameShip} onChange={(e) => set({ sameShip: e.target.checked, ship: e.target.checked ? f.ship : { ...f.ship, name: f.ship.name || f.clientName, address: f.ship.address || f.details.address } })} />
                Consignee (ship to) same as buyer
              </label>
              {!f.sameShip && (
                <div className="space-y-3 rounded-xl border border-slate-200 p-3">
                  <Field label="Consignee name"><Input value={f.ship.name} onChange={(e) => setShip({ name: e.target.value })} /></Field>
                  <Field label="Address"><Textarea rows={2} value={f.ship.address} onChange={(e) => setShip({ address: e.target.value })} /></Field>
                  <StateSelect label="State" gstin="" value={f.ship.stateCode} onChange={(stateCode) => setShip({ stateCode })} />
                </div>
              )}

              <ItemsEditor items={f.items} onChange={(items) => set({ items })} defaultHsn={settings.data.defaultHsn} />
              <ExtraFields extra={f.extra} onChange={(extra) => set({ extra })} />
            </div>
          </Card>
        </div>

        <div className="overflow-x-auto print:hidden"><InvoiceCopies inv={sheet} s={settings.data} printing={printing} /></div>
        <InvoicePrint inv={sheet} s={settings.data} copies={printing} paper={paper} />
      </div>
    </div>
  );
}
