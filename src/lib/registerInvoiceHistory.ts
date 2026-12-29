import type { RegisterReceipt } from '@/components/pos/RegisterBill';
import { supabase } from '@/integrations/supabase/client';
import { drawerDate } from '@/lib/cashierDrawerDate';

export interface InvoiceSummary {
  id: string;
  bill_reference: string | null;
  sale_date: string;
  total: number;
  status: string;
  kind: string;
  correction_state: string;
}

export interface RegisterHistoryInvoice {
  summary: (InvoiceSummary & { bill_reference_date: string | null; client_operation_id: string | null }) | null;
  receipt: RegisterReceipt;
}

export type InvoiceHistoryRequest =
  | { reference: string }
  | { direction: 'older' | 'newer'; from: RegisterHistoryInvoice };

interface InvoiceDetails extends InvoiceSummary {
  bill_reference_date: string | null;
  created_at: string;
  client_operation_id: string | null;
  terminal_id: string | null;
  cash_received: number | null;
  discount_amount: number | null;
  payment_method: string | null;
  credit_customers: { name: string } | null;
  sale_transaction_items: {
    id: string;
    quantity: number;
    unit_price: number;
    bottle_unit_price: number | null;
    line_type: 'sale' | 'return';
    products: { name: string; sku: string; barcode: string | null } | null;
  }[];
  sale_transaction_bottles: { id: string; type: string; unit: string; quantity: number; unit_price: number }[];
  sale_transaction_payments: { method: string; amount: number }[];
}

export function invoiceCanBeRefunded(invoice: InvoiceSummary) {
  return invoice.status === 'completed' && invoice.correction_state !== 'reversed'
    && ['sale', 'exchange'].includes(invoice.kind) && Number(invoice.total) > 0;
}

function invoiceReferenceMatches(billReference: string | undefined, reference: string) {
  if (!billReference) return false;
  if (/^\d+$/.test(reference)) {
    return billReference.match(/\d+$/)?.[0] === reference.replace(/^0+(?=\d)/, '');
  }
  return billReference === reference;
}

export function selectRegisterHistoryInvoice(
  day: string,
  request: InvoiceHistoryRequest | null,
  stored: RegisterHistoryInvoice | null | undefined,
  local: RegisterReceipt | null,
): RegisterHistoryInvoice | null {
  if (!request) return null;
  const previous = 'from' in request ? request.from : null;
  const previousDay = previous?.summary?.bill_reference_date ?? previous?.summary?.sale_date
    ?? (previous ? drawerDate(new Date(previous.receipt.date)) : null);
  const anchor = previousDay === day ? previous : null;
  if (!local || drawerDate(new Date(local.date)) !== day || stored?.summary?.client_operation_id === local.id) {
    return stored ?? anchor;
  }

  const localTime = Date.parse(local.date);
  const storedTime = stored ? Date.parse(stored.receipt.date) : null;
  let showLocal = false;
  if ('reference' in request) {
    showLocal = request.reference
      ? !stored && invoiceReferenceMatches(local.billReference, request.reference)
      : storedTime === null || localTime > storedTime;
  } else if (anchor && !local.synced && local.id !== anchor.receipt.id && local.id !== anchor.summary?.client_operation_id) {
    const anchorTime = Date.parse(anchor.receipt.date);
    showLocal = request.direction === 'newer'
      ? localTime > anchorTime && (storedTime === null || localTime < storedTime)
      : localTime < anchorTime && (storedTime === null || localTime > storedTime);
  }
  return showLocal ? { summary: null, receipt: local } : stored ?? anchor;
}

export async function fetchRegisterHistoryInvoice(
  cashierId: string,
  day: string,
  clerk: string,
  request: InvoiceHistoryRequest,
  signal: AbortSignal,
): Promise<RegisterHistoryInvoice | null> {
  const query = supabase.from('sale_transactions').select(
    'id,bill_reference,bill_reference_date,sale_date,created_at,client_operation_id,terminal_id,total,status,kind,correction_state,cash_received,discount_amount,payment_method,credit_customers(name),sale_transaction_items(id,quantity,unit_price,bottle_unit_price,line_type,products(name,sku,barcode)),sale_transaction_bottles(id,type,unit,quantity,unit_price),sale_transaction_payments(method,amount)',
  ).eq('cashier_id', cashierId).in('kind', ['sale', 'return', 'exchange', 'bottle_purchase'])
    .or(`bill_reference_date.eq.${day},and(bill_reference_date.is.null,sale_date.eq.${day})`);

  const ascending = 'direction' in request && request.direction === 'newer';
  if ('direction' in request) {
    const op = ascending ? 'gt' : 'lt';
    const { receipt, summary } = request.from;
    query.or(`created_at.${op}.${receipt.date},and(created_at.eq.${receipt.date},id.${op}.${summary?.id ?? receipt.id})`);
    if (!summary) query.or(`client_operation_id.is.null,client_operation_id.neq.${receipt.id}`);
  } else if (request.reference) {
    if (!/^[A-Z0-9-]+$/.test(request.reference)) return null;
    if (/^\d+$/.test(request.reference)) {
      const number = request.reference.replace(/^0+(?=\d)/, '');
      query.or(`bill_reference.eq.S${number},bill_reference.eq.L${number},bill_reference.like.T*-${number}`);
    } else {
      query.eq('bill_reference', request.reference);
    }
  }

  const { data, error } = await query.order('created_at', { ascending }).order('id', { ascending })
    .limit(1).abortSignal(signal).maybeSingle().overrideTypes<InvoiceDetails | null, { merge: false }>();
  if (error) throw error;
  if (!data) return null;
  const total = Number(data.total);
  const payments = data.sale_transaction_payments.map(payment => ({ ...payment, amount: Number(payment.amount) }));
  if (!payments.length && data.payment_method) payments.push({ method: data.payment_method, amount: total });

  return {
    summary: data,
    receipt: {
      id: data.id,
      billReference: data.bill_reference ?? undefined,
      date: data.created_at,
      clerk,
      terminalId: data.terminal_id ?? '',
      synced: true,
      lines: [
        ...data.sale_transaction_items.map(line => ({
          key: line.id, code: line.products?.barcode || line.products?.sku || '',
          name: line.products?.name ?? 'Unavailable product', kind: line.line_type,
          quantity: line.quantity, unitPrice: Number(line.unit_price),
          bottleUnitPrice: line.bottle_unit_price ? Number(line.bottle_unit_price) : undefined,
        })),
        ...data.sale_transaction_bottles.map(bottle => ({
          key: bottle.id, code: '', name: bottle.type + ' ' + bottle.unit, kind: 'bottle' as const,
          quantity: bottle.quantity, unitPrice: Number(bottle.unit_price),
        })),
      ],
      payments,
      discount: Number(data.discount_amount ?? 0),
      total,
      cashTendered: data.cash_received === null ? null : Number(data.cash_received),
      customer: data.credit_customers?.name ?? null,
    },
  };
}
