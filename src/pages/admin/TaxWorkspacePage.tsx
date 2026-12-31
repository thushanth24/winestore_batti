import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { DashboardPagination } from '@/components/layout/DashboardPagination';
import { RowsPerPage } from '@/components/ui/PaginationControls';
import { usePageSize } from '@/hooks/usePageSize';
import { usePagination } from '@/hooks/usePagination';
import { supabase } from '@/integrations/supabase/client';

type SourceKind = 'sale' | 'purchase' | 'adjustment';
const maxSourcePageSize = 25;
type Direction = 'input' | 'output';
type Treatment = 'taxable' | 'exempt' | 'zero_rated' | 'unclassified';
type Summary = {
  taxable_sales: number;
  exempt_sales: number;
  zero_rated_sales: number;
  output_vat: number;
  input_vat_invoiced: number;
  input_vat: number;
  opening_credit: number;
  opening_from_month: string | null;
  vat_payable: number;
  carry_forward: number;
  sscl_turnover: number;
  sscl_due: number;
  sscl_quarter_to_date: number;
  filed_at: string | null;
  has_unposted_sources: boolean;
};
type Source = { id: string; source_date: string; reference: string; counterparty: string; amount: number; vat: number | null };
type TaxLine = {
  id: string;
  description: string;
  quantity: number | null;
  vat_treatment: Treatment;
  net_amount: number;
  vat_amount: number;
  sscl_turnover: number;
  sscl_amount: number;
  original_line_id: string | null;
  rule_id: string | null;
};
type Document = {
  id: string;
  tax_date: string;
  direction: Direction;
  kind: 'sale' | 'purchase' | 'return' | 'credit_note' | 'debit_note';
  reference: string;
  counterparty: string | null;
  claim_vat: number;
  note: string;
  original_id: string | null;
  original: { reference: string } | null;
  pos_transaction_id: string | null;
  supplier_invoice_id: string | null;
  created_at: string;
  created_by: string;
  tax_register_lines: TaxLine[];
};
type Rule = {
  id: string;
  effective_from: string;
  vat_rate: number;
  pos_vat_inclusive: boolean;
  sscl_rate: number;
  sscl_turnover_share: number;
  reference: string;
};
type Classification = { id: string; effective_from: string; vat_treatment: Treatment; sscl_applicable: boolean };
type Product = { id: string; name: string; sku: string | null };
type Editor =
  | { type: 'sale' | 'purchase'; id: string; source: Source }
  | { type: 'adjustment'; id: string; original: Document };

const selectClass = 'h-10 w-full rounded-md border border-input bg-background px-3 text-sm';
const moneyInput = { type: 'number', min: 0, step: '0.01', max: '999999999999.99' } as const;
const percentageInput = { type: 'number', min: 0, max: 100, step: '0.0001', required: true } as const;
const treatmentNames: Record<Treatment, string> = {
  taxable: 'Taxable', exempt: 'Exempt', zero_rated: 'Zero-rated', unclassified: 'Unclassified',
};
const docLabels: Record<Document['kind'], string> = {
  sale: 'POS sale', purchase: 'Supplier invoice', return: 'Return', credit_note: 'Credit note', debit_note: 'Debit note',
};
const sourceLabels: Record<SourceKind, string> = {
  sale: 'POS sales', purchase: 'Supplier invoices', adjustment: 'POS returns & reversals',
};
const today = () => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Colombo', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());
const nextMonth = (month: string) => {
  const date = new Date(month + '-01T00:00:00Z');
  date.setUTCMonth(date.getUTCMonth() + 1);
  return date.toISOString().slice(0, 10);
};
const money = (value: number) => 'Rs ' + value.toLocaleString('en-LK', {
  minimumFractionDigits: 2, maximumFractionDigits: 2,
});
const message = (error: unknown) => (error as { message?: string })?.message || 'Unable to complete the request.';

function exportCsv(name: string, rows: (string | number)[][]) {
  const contents = rows.map(row => row.map(value => {
    const text = typeof value === 'string' && /^\s*[=+@-]|^[\t\r\n]/.test(value) ? "'" + value : String(value);
    return '"' + text.replace(/"/g, '""') + '"';
  }).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([contents], { type: 'text/csv;charset=utf-8' }));
  const link = window.document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function TaxSettings() {
  const [rules, setRules] = useState<Rule[]>([]);
  const [query, setQuery] = useState('');
  const [products, setProducts] = useState<Product[]>([]);
  const [product, setProduct] = useState('');
  const [classifications, setClassifications] = useState<Classification[]>([]);
  const [saved, setSaved] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true;
    void supabase.from('tax_workspace_rules')
      .select('id,effective_from,vat_rate,pos_vat_inclusive,sscl_rate,sscl_turnover_share,reference')
      .order('effective_from', { ascending: false }).order('created_at', { ascending: false }).limit(12)
      .then(({ data, error: failure }) => {
        if (!active) return;
        if (failure) setError(failure.message);
        else setRules(data ?? []);
      });
    return () => { active = false; };
  }, [reload]);

  useEffect(() => {
    let active = true;
    const value = query.trim();
    const timer = setTimeout(() => {
      let request = supabase.from('products').select('id,name,sku').order('name').limit(40);
      if (value) request = request.ilike('name', '%' + value.replace(/[%_]/g, '') + '%');
      void request.then(({ data, error: failure }) => {
        if (!active) return;
        if (failure) setError(failure.message);
        else setProducts(data ?? []);
      });
    }, 200);
    return () => { active = false; clearTimeout(timer); };
  }, [query]);

  useEffect(() => {
    let active = true;
    setClassifications([]);
    if (!product) return;
    void supabase.from('tax_product_classifications').select('id,effective_from,vat_treatment,sscl_applicable')
      .eq('product_id', product).order('effective_from', { ascending: false })
      .order('created_at', { ascending: false }).limit(6).then(({ data, error: failure }) => {
        if (!active) return;
        if (failure) setError(failure.message);
        else setClassifications(data ?? []);
      });
    return () => { active = false; };
  }, [product, reload]);

  async function save(event: FormEvent<HTMLFormElement>, type: 'rule' | 'product') {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const val = (name: string) => String(fields.get(name) ?? '');
    setBusy(true);
    setError('');
    setSaved('');
    try {
      const { error: failure } = type === 'rule'
        ? await supabase.from('tax_workspace_rules').insert({
          effective_from: val('date'), vat_rate: Number(val('vat')), pos_vat_inclusive: val('basis') === 'inclusive',
          sscl_rate: Number(val('sscl')), sscl_turnover_share: Number(val('share')), reference: val('reference'),
        })
        : await supabase.from('tax_product_classifications').insert({
          product_id: product, effective_from: val('date'), vat_treatment: val('treatment'),
          sscl_applicable: val('levy') === 'yes',
        });
      if (failure) throw failure;
      setSaved(type === 'rule' ? 'Tax rule saved.' : 'Product classification saved.');
      setReload(value => value + 1);
      if (type === 'rule') form.reset();
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  }

  return <div className="space-y-4">
    {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
    {saved && <p className="text-sm" role="status">{saved}</p>}
    <Card>
      <CardHeader><CardTitle>Effective tax rules</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <form onSubmit={event => void save(event, 'rule')}>
          <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-3">
            <Label className="grid gap-1.5">Effective date<Input type="date" name="date" defaultValue={today()} required /></Label>
            <Label className="grid gap-1.5">VAT rate (%)<Input name="vat" {...percentageInput} /></Label>
            <Label className="grid gap-1.5">POS prices
              <select name="basis" className={selectClass} defaultValue="" required>
                <option value="" disabled>Select price basis</option>
                <option value="inclusive">Include VAT</option><option value="exclusive">Exclude VAT</option>
              </select>
            </Label>
            <Label className="grid gap-1.5">SSCL rate (%)<Input name="sscl" {...percentageInput} /></Label>
            <Label className="grid gap-1.5">SSCL liable share of net turnover (%)<Input name="share" {...percentageInput} /></Label>
            <Label className="grid gap-1.5">Rule reference<Input name="reference" required /></Label>
            <div><Button type="submit">Save rule</Button></div>
          </fieldset>
        </form>
        {rules.length > 0 && <ul className="divide-y text-sm">
          {rules.map(rule => <li className="py-2" key={rule.id}>
            <strong>{rule.effective_from}</strong> · VAT {rule.vat_rate}% ({rule.pos_vat_inclusive ? 'inclusive' : 'exclusive'})
            {' · SSCL '}{rule.sscl_rate}% on {rule.sscl_turnover_share}% · {rule.reference}
          </li>)}
        </ul>}
      </CardContent>
    </Card>
    <Card>
      <CardHeader><CardTitle>Product classification</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <form onSubmit={event => void save(event, 'product')}>
          <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-3">
            <Label className="grid gap-1.5">Find product
              <Input value={query} onChange={event => { setQuery(event.target.value); setProduct(''); }} />
            </Label>
            <Label className="grid gap-1.5 sm:col-span-2">Product
              <select className={selectClass} value={product} onChange={event => setProduct(event.target.value)} required>
                <option value="" disabled>Select product</option>
                {products.map(item => <option key={item.id} value={item.id}>{item.name}{item.sku ? ' · ' + item.sku : ''}</option>)}
              </select>
            </Label>
            <Label className="grid gap-1.5">Effective date<Input type="date" name="date" defaultValue={today()} required /></Label>
            <Label className="grid gap-1.5">VAT treatment
              <select className={selectClass} name="treatment" defaultValue="" required>
                <option value="" disabled>Select treatment</option>
                <option value="taxable">Taxable</option><option value="exempt">Exempt</option><option value="zero_rated">Zero-rated</option>
              </select>
            </Label>
            <Label className="grid gap-1.5">SSCL applies
              <select className={selectClass} name="levy" defaultValue="" required>
                <option value="" disabled>Select applicability</option>
                <option value="yes">Yes</option><option value="no">No</option>
              </select>
            </Label>
            <div><Button type="submit" disabled={!product}>Save classification</Button></div>
          </fieldset>
        </form>
        {classifications.length > 0 && <ul className="divide-y text-sm">
          {classifications.map(item => <li className="py-2" key={item.id}>
            {item.effective_from} · {treatmentNames[item.vat_treatment]} · SSCL {item.sscl_applicable ? 'applies' : 'exempt'}
          </li>)}
        </ul>}
      </CardContent>
    </Card>
  </div>;
}

export default function TaxWorkspacePage() {
  const [month, setMonth] = useState(() => today().slice(0, 7));
  const [tab, setTab] = useState('summary');
  const [direction, setDirection] = useState<Direction>('output');
  const [sourceKind, setSourceKind] = useState<SourceKind>('sale');
  const [sourcePage, setSourcePage] = useState(0);
  const sourceSize = usePageSize(maxSourcePageSize, () => setSourcePage(0));
  const sourcePageSize = sourceSize.pageSize;
  const [sources, setSources] = useState<Source[]>([]);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [sourceError, setSourceError] = useState('');
  const [documents, setDocuments] = useState<Document[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [opening, setOpening] = useState('0');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [reload, setReload] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [bulkIssues, setBulkIssues] = useState<string[]>([]);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [detail, setDetail] = useState<Document | null>(null);
  const [posAdjustment, setPosAdjustment] = useState<Source | null>(null);
  const [noteKind, setNoteKind] = useState<'return' | 'credit_note' | 'debit_note'>('credit_note');
  const [finalize, setFinalize] = useState(false);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);

  const filtered = documents.filter(doc => doc.direction === direction);
  const registerPage = usePagination({ data: filtered, itemsPerPage: 12 });
  const summaryRows: [string, number][] = summary ? [
    ['Taxable sales', summary.taxable_sales],
    ['Exempt sales', summary.exempt_sales],
    ['Zero-rated sales', summary.zero_rated_sales],
    ['Output VAT', summary.output_vat],
    ['Invoiced input VAT', summary.input_vat_invoiced],
    ['Eligible input VAT', summary.input_vat],
    ['Opening VAT credit', summary.filed_at || summary.opening_from_month ? summary.opening_credit : Number(opening)],
    ['VAT payable', Math.max(0, summary.output_vat - summary.input_vat -
      (summary.filed_at || summary.opening_from_month ? summary.opening_credit : Number(opening)))],
    ['VAT credit carried forward', Math.max(0, summary.input_vat - summary.output_vat +
      (summary.filed_at || summary.opening_from_month ? summary.opening_credit : Number(opening)))],
    ['SSCL liable turnover', summary.sscl_turnover],
    ['Monthly SSCL', summary.sscl_due],
    ['SSCL quarter to date', summary.sscl_quarter_to_date],
  ] : [];

  useEffect(() => {
    if (tab !== 'sources') return;
    let active = true;
    setSourceLoading(true);
    setSourceError('');
    void supabase.rpc('tax_source_inbox', { p_month: month + '-01', p_kind: sourceKind, p_offset: sourcePage * sourcePageSize })
      .then(({ data, error: failure }) => {
        if (!active) return;
        if (failure) setSourceError(failure.message);
        else setSources(data ?? []);
        setSourceLoading(false);
      });
    return () => { active = false; };
  }, [month, sourceKind, sourcePage, sourcePageSize, tab, reload]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError('');
    async function load() {
      const { data, error: failure } = await supabase.rpc('get_tax_month_summary', { p_month: month + '-01' });
      if (!active) return;
      if (failure) {
        setLoadError(failure.message);
        setLoading(false);
        return;
      }
      setSummary(data as Summary);
      const items: Document[] = [];
      const size = 100;
      while (active) {
        const { data: rows, error: queryError } = await supabase.from('tax_register_documents')
          .select('id,tax_date,direction,kind,reference,counterparty,claim_vat,note,original_id,original:tax_register_documents!original_id(reference),pos_transaction_id,supplier_invoice_id,created_at,created_by,tax_register_lines(id,description,quantity,vat_treatment,net_amount,vat_amount,sscl_turnover,sscl_amount,original_line_id,rule_id)')
          .gte('tax_date', month + '-01').lt('tax_date', nextMonth(month))
          .order('tax_date').order('id').range(items.length, items.length + size - 1)
          .overrideTypes<Document[], { merge: false }>();
        if (!active) return;
        if (queryError) {
          setLoadError(queryError.message);
          setDocuments([]);
          break;
        }
        items.push(...rows);
        if (rows.length < size) {
          setDocuments(items);
          break;
        }
      }
      if (active) setLoading(false);
    }
    void load();
    return () => { active = false; };
  }, [month, reload]);

  async function work(action: () => Promise<void>) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (failure) {
      setError(message(failure));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  function postBatch() {
    void work(async () => {
      const { data, error: failure } = await supabase.rpc('post_tax_sales_batch', {
        p_ids: sources.slice(0, sourcePageSize).map(row => row.id),
      });
      if (failure) throw failure;
      const result = data as { source_id: string; posted: boolean; issue: string }[];
      setBulkIssues(result.filter(row => !row.posted).map(row => row.source_id.slice(0, 8) + ' · ' + row.issue));
      setNotice(result.filter(row => row.posted).length + ' sales posted.');
      setSourcePage(0);
      setReload(value => value + 1);
    });
  }

  function record(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor) return;
    const fields = new FormData(event.currentTarget);
    const val = (name: string) => String(fields.get(name) ?? '');
    void work(async () => {
      const lineItems = editor.type === 'adjustment' ? editor.original.tax_register_lines.map(line => ({
        line_id: line.id,
        net: Number(val('net-' + line.id)),
        vat: Number(val('vat-' + line.id)),
        treatment: val('treatment-' + line.id) || null,
      })).filter(line => line.net || line.vat) : [];
      const { error: failure } = await supabase.rpc('post_tax_register_document', {
        p_id: editor.id,
        p_kind: editor.type === 'adjustment' ? noteKind : editor.type,
        p_reference: val('reference'),
        p_date: val('date'),
        p_source: 'source' in editor ? editor.source.id : posAdjustment?.id ?? null,
        p_original: editor.type === 'adjustment' ? editor.original.id : null,
        p_claim_vat: Number(val('claim')),
        p_note: val('note'),
        p_line_items: lineItems,
      });
      if (failure) throw failure;
      if (editor.type === 'adjustment') setPosAdjustment(null);
      setEditor(null);
      setNotice('Posted to the tax register.');
      setSourcePage(0);
      setReload(value => value + 1);
    });
  }

  function finalizeMonth() {
    void work(async () => {
      const { data, error: failure } = await supabase.rpc('get_tax_month_summary', {
        p_month: month + '-01', p_opening: Number(opening), p_finalize: true,
      });
      if (failure) throw failure;
      setSummary(data as Summary);
      setFinalize(false);
      setNotice('Tax month finalized.');
    });
  }

  function exportRegister() {
    exportCsv(direction + '-vat-' + month + '.csv', [
      ['Document ID', 'Date', 'Type', 'Reference', 'Supplier', 'POS transaction', 'Supplier invoice ID', 'Original document',
        'Item', 'Quantity', 'VAT treatment', 'Net', 'VAT', 'Gross', 'Eligible input VAT (document)',
        'SSCL liable turnover', 'SSCL', 'Rule ID', 'Original line ID', 'Administrator', 'Posted at', 'Reason'],
      ...filtered.flatMap(doc => doc.tax_register_lines.map((line, index) => [
        doc.id, doc.tax_date, docLabels[doc.kind], doc.reference, doc.counterparty ?? '', doc.pos_transaction_id ?? '',
        doc.supplier_invoice_id ?? '', doc.original_id ?? '', line.description, line.quantity ?? '',
        treatmentNames[line.vat_treatment], line.net_amount, line.vat_amount, (Number(line.net_amount) + Number(line.vat_amount)).toFixed(2),
        doc.direction === 'input' && index === 0 ? doc.claim_vat : '', line.sscl_turnover, line.sscl_amount,
        line.rule_id ?? '', line.original_line_id ?? '', doc.created_by, doc.created_at, doc.note,
      ])),
    ]);
  }

  return (
    <section className="mx-auto max-w-7xl space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-2xl font-semibold">VAT &amp; SSCL</h1>
        <Label className="grid gap-1.5">Tax month
          <Input type="month" value={month} max={today().slice(0, 7)} disabled={busy}
            onChange={event => {
              const value = event.target.value;
              if (!/^\d{4}-\d{2}$/.test(value) || value === month || value > today().slice(0, 7)) return;
              setLoading(true);
              setSummary(null);
              setDocuments([]);
              setOpening('0');
              setSourcePage(0);
              setBulkIssues([]);
              setNotice('');
              registerPage.goToPage(1);
              setMonth(value);
            }} />
        </Label>
      </header>
      {notice && <p className="text-sm" role="status">{notice}</p>}
      {error && !editor && !finalize && <div className="flex items-center gap-3">
        <p className="text-sm text-destructive" role="alert">{error}</p>
      </div>}
      {loadError && (tab === 'summary' || tab === 'register') && <div className="flex items-center gap-3">
        <p className="text-sm text-destructive" role="alert">{loadError}</p>
        <Button variant="outline" onClick={() => setReload(value => value + 1)}>Retry</Button>
      </div>}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="flex h-auto flex-wrap justify-start">
          <TabsTrigger value="summary">Monthly summary</TabsTrigger>
          <TabsTrigger value="register">VAT registers</TabsTrigger>
          <TabsTrigger value="sources">Review sources</TabsTrigger>
          <TabsTrigger value="settings">Tax setup</TabsTrigger>
        </TabsList>
        <TabsContent value="summary">
          {loading ? <p role="status">Loading summary…</p> : summary && !loadError && <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
              <div>
                <CardTitle>Monthly filing summary</CardTitle>
                <p className="mt-1 text-sm text-muted-foreground">{summary.filed_at ? 'Finalized' : 'Draft · Posted register entries only'}</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" disabled={busy} onClick={() => exportCsv('tax-filing-' + month + '.csv', [
                  ['Month', 'Status', 'Measure', 'Amount (LKR)'],
                  ...summaryRows.map(([label, value]) => [month, summary.filed_at ? 'Finalized' : 'Draft', label, value.toFixed(2)]),
                ])}>Export filing CSV</Button>
                {!summary.filed_at && <Button disabled={busy || nextMonth(month) > today()} onClick={() => {
                  setError('');
                  setFinalize(true);
                }}>Finalize month</Button>}
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              {summary.has_unposted_sources && <p className="text-sm text-muted-foreground">
                {summary.filed_at ? 'Some source records were unposted when this month was finalized.' : 'Some source records are still unposted.'}
              </p>}
              {!summary.filed_at && !summary.opening_from_month && <Label className="grid max-w-xs gap-1.5">
                Opening VAT credit for first filing (Rs)
                <Input {...moneyInput} value={opening} onChange={event => setOpening(event.target.value)} />
              </Label>}
              {summary.opening_from_month && <p className="text-sm text-muted-foreground">
                Opening credit carried forward from {summary.opening_from_month.slice(0, 7)}.
              </p>}
              <dl className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-4">
                {summaryRows.map(([label, value]) => <div className="rounded-md bg-muted/50 p-3" key={label}>
                  <dt className="text-sm text-muted-foreground">{label}</dt>
                  <dd className="font-semibold tabular-nums">{money(value)}</dd>
                </div>)}
              </dl>
            </CardContent>
          </Card>}
        </TabsContent>
        <TabsContent value="register">
          <Card>
            <CardHeader className="flex flex-row flex-wrap items-end justify-between gap-3">
              <div>
                <CardTitle>VAT registers</CardTitle>
                <Label className="mt-2 grid gap-1.5">Register
                  <select className={selectClass} value={direction} onChange={event => {
                    setDirection(event.target.value as Direction);
                    registerPage.goToPage(1);
                  }}>
                    <option value="output">Output VAT</option><option value="input">Input VAT</option>
                  </select>
                </Label>
              </div>
              <Button variant="outline" disabled={loading || !filtered.length} onClick={exportRegister}>Export register CSV</Button>
            </CardHeader>
            <CardContent className="space-y-3">
              {posAdjustment && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted p-3 text-sm">
                  <p>Matching POS adjustment {posAdjustment.reference.slice(0, 8)}. Find the original invoice and open its breakdown.</p>
                  <Button size="sm" variant="outline" onClick={() => setPosAdjustment(null)}>Clear match</Button>
                </div>
              )}
              {loading ? <p role="status">Loading register…</p> : !filtered.length ? (
                <p className="text-sm text-muted-foreground">No registered documents for this month.</p>
              ) : <ul className="divide-y">
                {registerPage.currentData.map(doc => <li key={doc.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                  <div className="min-w-0">
                    <p className="break-all font-medium">{docLabels[doc.kind]} · {doc.reference}</p>
                    <p className="text-muted-foreground">{doc.tax_date}{doc.counterparty ? ' · ' + doc.counterparty : ''}
                      {doc.original ? ' · Adjusts ' + doc.original.reference : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    <span>VAT {money(doc.tax_register_lines.reduce((sum, line) => sum + Number(line.vat_amount), 0))}</span>
                    <Button size="sm" variant="outline" onClick={() => setDetail(doc)}>Breakdown</Button>
                  </div>
                </li>)}
              </ul>}
              <DashboardPagination page={registerPage} />
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="sources">
          <Card>
            <CardHeader className="flex flex-row flex-wrap items-end justify-between gap-3">
              <div>
                <CardTitle>Unposted source records</CardTitle>
                <Label className="mt-2 grid gap-1.5">Source
                  <select className={selectClass} value={sourceKind} onChange={event => {
                    setSourceKind(event.target.value as SourceKind);
                    setSourcePage(0);
                    setBulkIssues([]);
                  }}>{Object.entries(sourceLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
                </Label>
              </div>
              {sourceKind === 'sale' && <Button variant="outline" onClick={postBatch}
                disabled={busy || sourceLoading || !!sourceError || !!summary?.filed_at || !sources.length}>
                Post listed sales
              </Button>}
            </CardHeader>
            <CardContent className="space-y-3">
              {bulkIssues.length > 0 && <details open className="rounded-md bg-muted p-3 text-sm">
                <summary className="cursor-pointer font-medium">{bulkIssues.length} sales need review</summary>
                <ul className="mt-2 space-y-1">{bulkIssues.map(issue => <li key={issue}>{issue}</li>)}</ul>
              </details>}
              {sourceLoading ? <p role="status">Loading sources…</p> : sourceError ? <p role="alert" className="text-destructive">{sourceError}</p>
                : !sources.length ? <p className="text-sm text-muted-foreground">No unposted records for this source and month.</p>
                : <ul className="divide-y">
                  {sources.slice(0, sourcePageSize).map(source => <li key={source.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
                    <div className="min-w-0">
                      <p className="break-all font-medium">{source.reference}</p>
                      <p className="text-muted-foreground">{source.source_date} · {source.counterparty}
                        {' · '}{money(Number(source.amount))}{source.vat != null ? ' before VAT · VAT ' + money(Number(source.vat)) : ' POS total'}
                      </p>
                    </div>
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => {
                      setError('');
                      if (sourceKind === 'adjustment') {
                        setPosAdjustment(source);
                        setDirection('output');
                        setTab('register');
                      } else setEditor({ type: sourceKind, id: crypto.randomUUID(), source });
                    }}>{sourceKind === 'adjustment' ? 'Match original' : 'Review & post'}</Button>
                  </li>)}
                </ul>}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <RowsPerPage {...sourceSize} maxSize={maxSourcePageSize} />
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" disabled={sourcePage === 0 || sourceLoading || busy}
                    onClick={() => setSourcePage(value => value - 1)}>Previous</Button>
                  <Button size="sm" variant="outline" disabled={sources.length <= sourcePageSize || sourceLoading || busy}
                    onClick={() => setSourcePage(value => value + 1)}>Next</Button>
                </div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="settings"><TaxSettings /></TabsContent>
      </Tabs>

      <Dialog open={!!detail} onOpenChange={open => { if (!open) setDetail(null); }}>
        {detail && <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>Invoice tax breakdown</DialogTitle>
            <DialogDescription>{detail.tax_date} · {detail.reference}{detail.counterparty ? ' · ' + detail.counterparty : ''}</DialogDescription>
          </DialogHeader>
          <div className="overflow-x-auto">
            <table className="w-full whitespace-nowrap text-left text-sm">
              <thead className="bg-muted"><tr>{['Item', 'VAT treatment', 'Net', 'VAT', 'SSCL'].map(label =>
                <th scope="col" className="p-2" key={label}>{label}</th>)}</tr></thead>
              <tbody>{detail.tax_register_lines.map(line => <tr key={line.id} className="border-b">
                <td className="p-2">{line.description}</td><td className="p-2">{treatmentNames[line.vat_treatment]}</td>
                <td className="p-2">{money(Number(line.net_amount))}</td><td className="p-2">{money(Number(line.vat_amount))}</td>
                <td className="p-2">{money(Number(line.sscl_amount))}</td>
              </tr>)}</tbody>
            </table>
          </div>
          {detail.direction === 'input' && <p className="text-sm">Eligible VAT · {money(Number(detail.claim_vat))}</p>}
          {detail.original && <p className="break-all text-sm">Original document · {detail.original.reference}</p>}
          {detail.note && <p className="text-sm">{detail.note}</p>}
          {!detail.original_id && <div><Button onClick={() => {
            setError('');
            setNoteKind(posAdjustment && posAdjustment.counterparty !== 'reversal' ? 'return' : 'credit_note');
            setEditor({ type: 'adjustment', id: crypto.randomUUID(), original: detail });
            setDetail(null);
          }}>Add tax adjustment</Button></div>}
        </DialogContent>}
      </Dialog>

      <Dialog open={!!editor} onOpenChange={open => { if (!open && !saving.current) { setEditor(null); setError(''); } }}>
        {editor && <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{editor.type === 'adjustment' ? 'Record tax adjustment' : editor.type === 'sale' ? 'Post POS sale' : 'Post supplier invoice'}</DialogTitle>
            <DialogDescription>{'source' in editor ? editor.source.reference : 'Original · ' + editor.original.reference}</DialogDescription>
          </DialogHeader>
          <form onSubmit={record} className="space-y-3">
            <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
              <Label className="grid gap-1.5">Tax date
                <Input type="date" name="date" required max={today()}
                  min={'source' in editor ? editor.source.source_date : editor.original.tax_date}
                  defaultValue={'source' in editor ? editor.source.source_date : posAdjustment?.source_date ?? today()}
                  readOnly={editor.type === 'sale' || (editor.type === 'adjustment' && !!posAdjustment)} />
              </Label>
              <Label className="grid gap-1.5">Document reference
                <Input name="reference" maxLength={160} required
                  defaultValue={'source' in editor ? editor.source.reference : posAdjustment?.reference ?? ''} />
              </Label>
              {editor.type === 'adjustment' && <Label className="grid gap-1.5">Adjustment type
                <select className={selectClass} value={noteKind} onChange={event =>
                  setNoteKind(event.target.value as typeof noteKind)}>
                  <option value="credit_note">Credit note</option>
                  <option value="return">Return</option>
                  <option value="debit_note">Debit note / correction</option>
                </select>
              </Label>}
              {(editor.type === 'purchase' || (editor.type === 'adjustment' && editor.original.direction === 'input')) &&
                <Label className="grid gap-1.5">{editor.type === 'purchase' ? 'Eligible input VAT (Rs)' : 'Eligible input VAT change (Rs)'}
                  <Input name="claim" {...moneyInput} required max={editor.type === 'purchase' ? editor.source.vat ?? 0 : moneyInput.max} />
                </Label>}
              <Label className="grid gap-1.5 sm:col-span-2">{editor.type === 'adjustment' ? 'Reason' : 'Review note'}
                <Input name="note" required={editor.type === 'adjustment'} />
              </Label>
              {editor.type === 'adjustment' && <div className="space-y-3 sm:col-span-2">
                {editor.original.tax_register_lines.map(line => <div key={line.id} className="grid gap-2 rounded-md border p-3 sm:grid-cols-2">
                  <p className="text-sm font-medium sm:col-span-2">{line.description} · Net {money(Number(line.net_amount))}
                    {' · VAT '}{money(Number(line.vat_amount))}
                  </p>
                  <Label className="grid gap-1.5">Net change (Rs)<Input name={'net-' + line.id} {...moneyInput} /></Label>
                  <Label className="grid gap-1.5">VAT change (Rs)<Input name={'vat-' + line.id} {...moneyInput} /></Label>
                  {noteKind === 'debit_note' && <Label className="grid gap-1.5 sm:col-span-2">VAT treatment
                    <select className={selectClass} name={'treatment-' + line.id} defaultValue="">
                      <option value="">Keep original treatment</option><option value="taxable">Taxable</option>
                      <option value="exempt">Exempt</option><option value="zero_rated">Zero-rated</option>
                    </select>
                  </Label>}
                </div>)}
              </div>}
            </fieldset>
            {editor.type === 'sale' && <p className="text-sm text-muted-foreground">The register uses the rules and product classifications effective on the sale date.</p>}
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <Button type="submit" disabled={busy}>{busy ? 'Posting…' : 'Post to register'}</Button>
          </form>
        </DialogContent>}
      </Dialog>

      <Dialog open={finalize} onOpenChange={open => { if (!open && !saving.current) { setFinalize(false); setError(''); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Finalize {month}?</DialogTitle>
            <DialogDescription>
              {summary?.has_unposted_sources && 'Some source records are still unposted. '}
              Finalizing locks this month and carries its remaining VAT credit to the next one.
            </DialogDescription>
          </DialogHeader>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <Button onClick={finalizeMonth} disabled={busy}>Confirm finalization</Button>
        </DialogContent>
      </Dialog>
    </section>
  );
}
