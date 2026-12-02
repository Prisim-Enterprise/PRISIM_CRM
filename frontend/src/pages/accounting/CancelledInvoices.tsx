import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Ban } from 'lucide-react';
import { toast } from 'sonner';
import { errMsg } from '../../lib/api';
import { Button, Card, Empty, ErrorBox, Field, Input, Modal, Spinner, Table, Td, Textarea, Th } from '../../components/ui';
import { dayLabel, Invoice, rupees } from './shared';

const NO_REASON = 'No reason recorded';

/** The reason under a cancelled invoice's status, in lists that mix live and cancelled invoices. */
export function CancelReason({ inv }: { inv: Pick<Invoice, 'cancelled' | 'cancelReason'> }) {
  if (!inv.cancelled) return null;
  return <p className="mt-0.5 max-w-[18rem] whitespace-pre-line break-words text-xs text-slate-500">{inv.cancelReason ?? NO_REASON}</p>;
}

/** The Cancelled invoices tab. No totals here on purpose: cancelled invoices don't count towards anything. */
export function CancelledInvoices({ invoices, loading, error, period }: { invoices: Invoice[]; loading: boolean; error: unknown; period: string }) {
  const [search, setSearch] = useState('');
  const term = search.trim().toLowerCase();
  const list = invoices.filter((i) => !term || [i.number, i.clientName, i.cancelReason].some((x) => x?.toLowerCase().includes(term)));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search number, client or reason…" className="w-72" aria-label="Search cancelled invoices" />
        <p className="text-xs text-slate-500">Cancelled invoices are kept on record but not counted in any totals.</p>
      </div>
      <Card>
        {loading ? <Spinner /> : error ? <div className="p-4"><ErrorBox error={error} /></div> : !list.length ? (
          <Empty title={`${term ? 'No cancelled invoices match' : 'No cancelled invoices'}${period}`} icon={<Ban className="h-9 w-9" />} />
        ) : (
          <Table>
            <thead><tr><Th>Number</Th><Th>Client</Th><Th>Invoice date</Th><Th className="text-right">Amount</Th><Th>Cancelled on</Th><Th>Reason</Th></tr></thead>
            <tbody>
              {list.map((i) => (
                <tr key={i.id} className="hover:bg-slate-50">
                  <Td><Link to={`/accounting/invoices/${i.id}`} className="font-mono font-medium text-indigo-700 hover:underline">{i.number}</Link></Td>
                  <Td><Link to={`/accounting/invoices/${i.id}`} className="font-medium text-slate-900 hover:underline">{i.clientName}</Link></Td>
                  <Td className="whitespace-nowrap">{dayLabel(i.date)}</Td>
                  <Td className="text-right tabular-nums text-slate-400 line-through">{rupees(i.total)}</Td>
                  <Td className="whitespace-nowrap">{dayLabel(i.cancelledAt)}</Td>
                  <Td>{i.cancelReason
                    ? <p className="max-w-md whitespace-pre-line break-words text-slate-800">{i.cancelReason}</p>
                    : <Link to={`/accounting/invoices/${i.id}`} className="text-amber-700 hover:underline">{NO_REASON}</Link>}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </div>
  );
}

/** Asks why an invoice is being cancelled, or corrects the reason on one already cancelled. */
export function CancelInvoiceModal({ inv, onClose, onSave }: { inv: Invoice; onClose: () => void; onSave: (reason: string) => Promise<void> }) {
  const [reason, setReason] = useState(inv.cancelReason ?? '');
  const [busy, setBusy] = useState(false);
  const close = () => { if (!busy) onClose(); };
  const save = async () => {
    setBusy(true);
    try { await onSave(reason.trim()); onClose(); } catch (e) { toast.error(errMsg(e)); setBusy(false); }
  };
  return (
    <Modal open onClose={close} title={inv.cancelled ? `Cancellation reason · ${inv.number}` : `Cancel invoice ${inv.number}`} footer={<>
      <Button variant="secondary" onClick={close} disabled={busy}>{inv.cancelled ? 'Close' : 'Keep invoice'}</Button>
      <Button onClick={save} loading={busy} disabled={!reason.trim()}>{inv.cancelled ? 'Save reason' : 'Confirm cancellation'}</Button>
    </>}>
      {!inv.cancelled && <p className="text-sm text-slate-600">It stays on record under Cancelled invoices, but no longer counts in any totals.</p>}
      {!inv.cancelled && inv.paid > 0 && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">{rupees(inv.paid)} has been received on this invoice. It will no longer count as income either.</p>
      )}
      <Field label="Reason for cancelling (required)">
        <Textarea rows={3} maxLength={500} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Wrong amount, replaced by a new invoice" />
      </Field>
    </Modal>
  );
}
