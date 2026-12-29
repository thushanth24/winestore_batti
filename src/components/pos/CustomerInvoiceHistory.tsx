import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { supabase } from '@/integrations/supabase/client';
import { formatCash } from '@/lib/dailyCashWorksheet';
import { posCardTerminalLabels } from '@/lib/posCardTerminals';

interface InvoiceLine {
  id: string;
  name: string;
  quantity: number;
  unit_price: number;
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
  payments: { method: string; amount: number }[];
}

const pageSize = 20;
const readable = (value: string) => value.replace(/_/g, ' ');
const paymentLabel = (method: string) => method === 'seylan' || method === 'dfcc'
  ? posCardTerminalLabels[method] + ' card' : readable(method);

export function CustomerInvoiceHistory({ customerId, sessionId }: { customerId: string; sessionId: string }) {
  const [page, setPage] = useState(0);
  const invoices = useQuery({
    queryKey: ['pos-customer-invoices', sessionId, customerId, page],
    queryFn: async ({ signal }) => {
      if (!navigator.onLine) throw new Error('Reconnect to load this customer’s invoices.');
      const { data, error } = await supabase.rpc('pos_get_customer_invoices', {
        p_session_id: sessionId, p_customer_id: customerId, p_page: page,
      }).abortSignal(signal);
      if (error) throw new Error(error.message);
      return (data ?? []) as CustomerInvoice[];
    },
    networkMode: 'always',
    retry: false,
  });

  return (
    <div className="min-h-0 space-y-3 overflow-y-auto">
      {invoices.isPending ? <p role="status" className="text-sm">Loading invoices…</p>
        : invoices.isError ? (
          <div className="space-y-2">
            <p role="alert" className="text-sm text-destructive">{invoices.error.message}</p>
            <Button type="button" variant="outline" size="sm" disabled={invoices.isFetching}
              onClick={() => void invoices.refetch()}>Try again</Button>
          </div>
        ) : !invoices.data.length ? <p className="text-sm text-muted-foreground">No invoices found.</p> : (
          invoices.data.slice(0, pageSize).map(invoice => (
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
      {(page > 0 || (invoices.data?.length ?? 0) > pageSize) && (
        <div className="flex items-center justify-end gap-2">
          <span className="text-sm text-muted-foreground">Page {page + 1}</span>
          <Button type="button" variant="outline" size="sm" disabled={page === 0 || invoices.isFetching}
            onClick={() => setPage(value => value - 1)}>Previous</Button>
          <Button type="button" variant="outline" size="sm" disabled={invoices.isFetching || (invoices.data?.length ?? 0) <= pageSize}
            onClick={() => setPage(value => value + 1)}>Next</Button>
        </div>
      )}
    </div>
  );
}
