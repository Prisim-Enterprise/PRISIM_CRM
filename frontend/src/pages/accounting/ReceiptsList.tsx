import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { FileText, Plus } from 'lucide-react';
import { api } from '../../lib/api';
import { Badge, Button, Card, Empty, ErrorBox, Input, Spinner, Table, Td, Th } from '../../components/ui';
import { dayLabel, PurchaseReceipt, rupees } from './shared';

/** The Purchase receipts tab on the Invoices page. */
export function ReceiptsList() {
  const [search, setSearch] = useState('');
  const q = useQuery({ queryKey: ['acct-receipts'], queryFn: () => api.get<PurchaseReceipt[]>('/accounting/purchase-receipts') });
  const term = search.trim().toLowerCase();
  const list = (q.data ?? []).filter((r) => !term || [r.number, r.clientName].some((x) => x.toLowerCase().includes(term)));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search number or client…" className="w-64" aria-label="Search receipts" />
        <p className="text-xs text-slate-500">Receipts have no GST and are not counted in invoice totals or reports.</p>
      </div>
      <Card>
        {q.isLoading ? <Spinner /> : q.error ? <div className="p-4"><ErrorBox error={q.error} /></div> : !list.length ? (
          <Empty title={term ? 'No receipts match' : 'No purchase receipts yet'} icon={<FileText className="h-9 w-9" />}>
            {!term && <Link to="/accounting/purchase-receipts/new"><Button className="mt-3"><Plus className="h-4 w-4" />New Purchase Receipt</Button></Link>}
          </Empty>
        ) : (
          <Table>
            <thead><tr><Th>Number</Th><Th>Client</Th><Th>Date</Th><Th className="text-right">Total</Th><Th>Created by</Th></tr></thead>
            <tbody>
              {list.map((r) => (
                <tr key={r.id} className={clsx('hover:bg-slate-50', r.cancelled && 'opacity-60')}>
                  <Td>
                    <span className="flex items-center gap-1.5">
                      <Link to={`/accounting/purchase-receipts/${r.id}`} className="font-mono font-medium text-indigo-700 hover:underline">{r.number}</Link>
                      {r.cancelled && <Badge className="bg-slate-100 text-slate-600">Cancelled</Badge>}
                    </span>
                  </Td>
                  <Td><Link to={`/accounting/purchase-receipts/${r.id}`} className="font-medium text-slate-900 hover:underline">{r.clientName}</Link></Td>
                  <Td className="whitespace-nowrap">{dayLabel(r.date)}</Td>
                  <Td className="text-right font-medium tabular-nums">{rupees(r.total)}</Td>
                  <Td>{r.createdBy.fullName}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </div>
  );
}
