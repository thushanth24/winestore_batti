import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { RowsPerPage } from '@/components/ui/PaginationControls';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { supabase } from '@/integrations/supabase/client';
import { usePageSize } from '@/hooks/usePageSize';
import { formatCash } from '@/lib/dailyCashWorksheet';
import { posCardTerminalLabels } from '@/lib/posCardTerminals';

interface InvoiceLine {
  id: string;
  name: string;
  quantity: number;
  unit_price: number;
}

interface PaymentPart {
  method: string;
  amount: number;
}

interface CustomerInvoice {
  id: string;
  bill_reference: string | null;
  sale_date: string;
  kind: string;
  status: string;
  correction_state: string | null;
  total: number;
  discount_amount: number;
  cash_received: number | null;
  payment_method: string | null;
  items: (InvoiceLine & { line_type: 'sale' | 'return'; bottle_unit_price: number })[];
  bottles: InvoiceLine[];
  payments: PaymentPart[];
}

interface CustomerPayment {
  id: string;
  entry_date: string;
  amount: number;
  payments: PaymentPart[];
}

const serverPageSize = 20;
const readable = (value: string) => value.replace(/_/g, ' ');
const paymentLabel = (method: string) => method === 'seylan' || method === 'dfcc'
  ? posCardTerminalLabels[method] + ' card' : readable(method);

export function CustomerLookupHistory({ customerId, sessionId }: { customerId: string; sessionId: string }) {
  const [tab, setTab] = useState('invoices');
  const [page, setPage] = useState(0);
  const sizeControl = usePageSize(serverPageSize, () => setPage(0));
  const pageSize = sizeControl.pageSize;
  const history = useQuery({
    queryKey: ['pos-customer-history', sessionId, customerId, tab, page, pageSize],
    queryFn: async ({ signal }) => {
      if (!navigator.onLine) throw new Error('Reconnect to load customer history.');
      const offset = page * pageSize;
      const firstServerPage = Math.floor(offset / serverPageSize);
      const lastServerPage = Math.floor((offset + pageSize - 1) / serverPageSize);
      const request = tab === 'payments' ? 'pos_get_customer_payments' : 'pos_get_customer_invoices';
      const batches = await Promise.all(Array.from({ length: lastServerPage - firstServerPage + 1 }, async (_, index) => {
        const { data, error } = await supabase.rpc(request, {
          p_session_id: sessionId, p_customer_id: customerId, p_page: firstServerPage + index,
        }).abortSignal(signal);
        if (error) throw new Error(error.message);
        return (data ?? []) as (CustomerInvoice | CustomerPayment)[];
      }));
      // Every batch includes one look-ahead row, which also starts the next batch.
      const start = offset % serverPageSize;
      const rows = batches.flatMap((batch, index) => index === batches.length - 1 ? batch : batch.slice(0, serverPageSize))
        .slice(start, start + pageSize + 1);
      return tab === 'payments'
        ? { type: 'payments' as const, rows: rows as CustomerPayment[] }
        : { type: 'invoices' as const, rows: rows as CustomerInvoice[] };
    },
    networkMode: 'always',
    retry: false,
  });
  const hasNextPage = (history.data?.rows.length ?? 0) > pageSize;

  return (
    <Tabs value={tab} onValueChange={value => { setTab(value); setPage(0); }} className="flex min-h-0 flex-col">
      <TabsList aria-label="Customer history" className="shrink-0 self-start">
        <TabsTrigger value="invoices">Invoices</TabsTrigger>
        <TabsTrigger value="payments">Payments</TabsTrigger>
      </TabsList>
      <TabsContent value={tab} className="min-h-0 space-y-3 overflow-y-auto">
        {history.isPending ? <p role="status" className="text-sm">Loading {tab}…</p>
          : history.isError ? (
            <div className="space-y-2">
              <p role="alert" className="text-sm text-destructive">{history.error.message}</p>
              <Button type="button" variant="outline" size="sm" disabled={history.isFetching}
                onClick={() => void history.refetch()}>Try again</Button>
            </div>
          ) : !history.data.rows.length ? <p className="text-sm text-muted-foreground">No {tab} found.</p>
          : history.data.type === 'payments' ? (
            <ul className="divide-y rounded-lg border text-sm">
              {history.data.rows.slice(0, pageSize).map(payment => (
                <li key={payment.id} className="p-3">
                  <div className="flex justify-between gap-3">
                    <time dateTime={payment.entry_date}>{payment.entry_date}</time>
                    <strong className="tabular-nums">{formatCash(payment.amount)}</strong>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">
                    {payment.payments.map(part => (
                      <span key={part.method}><span className="capitalize">{paymentLabel(part.method)}</span>
                        {payment.payments.length > 1 && ` ${formatCash(part.amount)}`}
                      </span>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            history.data.rows.slice(0, pageSize).map(invoice => (
              <details key={invoice.id} className="rounded-lg border">
                <summary className="cursor-pointer rounded-lg p-3 text-sm hover:bg-muted">
                  <span className="inline-flex flex-wrap items-baseline gap-x-2 gap-y-1 align-middle">
                    <strong>{invoice.bill_reference ?? invoice.id.slice(0, 8)}</strong>
                    <span>{invoice.sale_date}</span>
                    <span className="capitalize text-muted-foreground">
                      {readable(invoice.kind)} · {invoice.correction_state === 'reversed' ? 'reversed' : readable(invoice.status)}
                    </span>
                    <strong className="tabular-nums">{formatCash(invoice.total)}</strong>
                  </span>
                </summary>
                <div className="space-y-3 border-t p-3">
                  {!!(invoice.items.length || invoice.bottles.length) && (
                    <table className="w-full text-left text-sm">
                      <thead><tr>
                        <th scope="col" className="pb-1">Item</th>
                        <th scope="col" className="px-2 pb-1 text-right">Qty</th>
                        <th scope="col" className="pb-1 text-right">Amount</th>
                      </tr></thead>
                      <tbody className="divide-y">
                        {invoice.items.map(item => (
                          <tr key={item.id}>
                            <td className="py-1.5">
                              {item.name}{item.line_type === 'return' ? ' · Returned' : ''}
                              <p className="text-xs text-muted-foreground">
                                {formatCash(item.unit_price - item.bottle_unit_price)} each
                                {item.bottle_unit_price > 0 && ' + ' + formatCash(item.bottle_unit_price) + ' bottle charge'}
                              </p>
                            </td>
                            <td className="px-2 text-right tabular-nums">{item.quantity}</td>
                            <td className="whitespace-nowrap text-right tabular-nums">
                              {formatCash(item.unit_price * item.quantity * (item.line_type === 'return' ? -1 : 1))}
                            </td>
                          </tr>
                        ))}
                        {invoice.bottles.map(bottle => (
                          <tr key={bottle.id}>
                            <td className="py-1.5">
                              {bottle.name} · Empty bottles
                              <p className="text-xs text-muted-foreground">{formatCash(bottle.unit_price)} each</p>
                            </td>
                            <td className="px-2 text-right tabular-nums">{bottle.quantity}</td>
                            <td className="whitespace-nowrap text-right tabular-nums">{formatCash(-bottle.unit_price * bottle.quantity)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                  <dl className="space-y-1 border-t pt-2 text-sm">
                    {invoice.discount_amount > 0 && (
                      <div className="flex justify-between gap-2"><dt>Discount</dt><dd>{formatCash(invoice.discount_amount)}</dd></div>
                    )}
                    {(invoice.payments.length ? invoice.payments
                      : invoice.payment_method ? [{ method: invoice.payment_method, amount: invoice.total }] : []).map(payment => (
                      <div key={payment.method} className="flex justify-between gap-2">
                        <dt className="capitalize">{paymentLabel(payment.method)}</dt><dd>{formatCash(payment.amount)}</dd>
                      </div>
                    ))}
                    {invoice.cash_received !== null && (
                      <div className="flex justify-between gap-2"><dt>Cash received</dt><dd>{formatCash(invoice.cash_received)}</dd></div>
                    )}
                  </dl>
                </div>
              </details>
            ))
          )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <RowsPerPage {...sizeControl} />
          {(page > 0 || hasNextPage) && <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground">Page {page + 1}</span>
            <Button type="button" variant="outline" size="sm" disabled={page === 0 || history.isFetching}
              onClick={() => setPage(value => value - 1)}>Previous</Button>
            <Button type="button" variant="outline" size="sm" disabled={history.isFetching || !hasNextPage}
              onClick={() => setPage(value => value + 1)}>Next</Button>
          </div>}
        </div>
      </TabsContent>
    </Tabs>
  );
}
