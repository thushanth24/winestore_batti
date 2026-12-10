import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { format, subDays } from 'date-fns';
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from 'recharts';
import { ArrowRight, ArrowUpRight, Boxes, CalendarDays, Download, FileChartColumnIncreasing, PackageSearch, TrendingUp, TriangleAlert, Wine } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { supabase } from '@/integrations/supabase/client';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { ChartContainer, ChartTooltip } from '@/components/ui/chart';
import { downloadPDF, generateDayClosingPDF } from '@/lib/pdfUtils';
import { fetchDayClosingReportData } from '@/lib/dayClosingReportData';

interface DailySalesData { date: string; sales: number }
interface PosRow { id: string; sale_date: string; total: number; gross_total: number; return_total: number }
interface InventoryOverview { products: number; lowStock: number; units: number }

const currency = new Intl.NumberFormat('en-LK', { style: 'currency', currency: 'LKR', maximumFractionDigits: 0 });
const number = new Intl.NumberFormat('en-LK');
const initialRange = () => ({ from: format(subDays(new Date(), 6), 'yyyy-MM-dd'), to: format(new Date(), 'yyyy-MM-dd') });

function dailyTotals(rows: PosRow[], from: string, to: string): DailySalesData[] {
  const totals = new Map<string, number>();
  for (const row of rows) {
    // Bottle credits affect payments, not product revenue.
    const revenue = Number(row.gross_total ?? row.total ?? 0) - Number(row.return_total ?? 0);
    totals.set(row.sale_date, (totals.get(row.sale_date) || 0) + revenue);
  }
  const days: DailySalesData[] = [];
  const date = new Date(`${from}T12:00:00`);
  const end = new Date(`${to}T12:00:00`);
  for (; date <= end; date.setDate(date.getDate() + 1)) {
    const key = format(date, 'yyyy-MM-dd');
    days.push({ date: format(date, 'd MMM'), sales: totals.get(key) || 0 });
  }
  return days;
}

export default function Dashboard() {
  const { profile } = useAuth();
  const navigate = useNavigate();
  const { toast } = useToast();
  const [dateRange, setDateRange] = useState(initialRange);
  const [dailySales, setDailySales] = useState<DailySalesData[]>([]);
  const [inventory, setInventory] = useState<InventoryOverview>({ products: 0, lowStock: 0, units: 0 });
  const [loading, setLoading] = useState(true);
  const [inventoryLoading, setInventoryLoading] = useState(true);
  const [isGeneratingPDF, setIsGeneratingPDF] = useState(false);
  const validRange = Boolean(dateRange.from && dateRange.to && dateRange.from <= dateRange.to);

  const fetchSales = useCallback(async (from: string, to: string) => {
    setLoading(true);
    try {
      const rows: PosRow[] = [];
      const pageSize = 1000;
      for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await supabase.from('sale_transactions')
          .select('id, sale_date, total, gross_total, return_total')
          .eq('status', 'completed').gte('sale_date', from).lte('sale_date', to)
          .order('id', { ascending: true }).range(offset, offset + pageSize - 1)
          .overrideTypes<PosRow[], { merge: false }>();
        if (error) throw error;
        rows.push(...(data || []));
        if (!data || data.length < pageSize) break;
      }
      setDailySales(dailyTotals(rows, from, to));
    } catch (error) {
      console.error('Error fetching dashboard sales:', error);
      toast({ title: 'Sales unavailable', description: 'Could not load the selected sales period.', variant: 'destructive' });
    } finally { setLoading(false); }
  }, [toast]);

  useEffect(() => {
    const range = initialRange();
    void fetchSales(range.from, range.to);
  }, [fetchSales]);

  useEffect(() => {
    let active = true;
    const fetchInventory = async () => {
      try {
        const rows: Array<{ current_stock: number | null }> = [];
        const pageSize = 1000;
        for (let offset = 0; ; offset += pageSize) {
          const { data, error } = await supabase.from('products').select('current_stock').range(offset, offset + pageSize - 1);
          if (error) throw error;
          rows.push(...(data || []));
          if (!data || data.length < pageSize) break;
        }
        if (active) setInventory({ products: rows.length, lowStock: rows.filter((item) => Number(item.current_stock || 0) <= 10).length, units: rows.reduce((sum, item) => sum + Number(item.current_stock || 0), 0) });
      } catch (error) { console.error('Error fetching inventory overview:', error); }
      finally { if (active) setInventoryLoading(false); }
    };
    void fetchInventory();
    return () => { active = false; };
  }, []);

  const exportReport = async () => {
    if (!validRange) return;
    try {
      setIsGeneratingPDF(true);
      const report = await fetchDayClosingReportData(dateRange.from, dateRange.to, profile?.full_name);
      downloadPDF(generateDayClosingPDF(report), `day-closing-${dateRange.from}${dateRange.from === dateRange.to ? '' : `-to-${dateRange.to}`}`);
      toast({ title: 'Report ready', description: 'The day closing PDF has been downloaded.' });
    } catch (error) {
      console.error('Error exporting dashboard PDF:', error);
      toast({ title: 'Export failed', description: 'Could not generate the PDF report.', variant: 'destructive' });
    } finally { setIsGeneratingPDF(false); }
  };

  const totalSales = dailySales.reduce((sum, day) => sum + day.sales, 0);
  const bestDay = dailySales.reduce<DailySalesData | null>((best, day) => !best || day.sales > best.sales ? day : best, null);
  const rangeLabel = dateRange.from === dateRange.to ? dateRange.from : `${dateRange.from} — ${dateRange.to}`;
  const metrics = [
    { label: 'Net product sales', value: loading ? '—' : currency.format(totalSales), detail: 'Completed POS bills', icon: TrendingUp, tone: 'teal' },
    { label: 'Products on shelf', value: inventoryLoading ? '—' : number.format(inventory.products), detail: `${number.format(inventory.units)} units in stock`, icon: Boxes, tone: 'navy' },
    { label: 'Needs a restock', value: inventoryLoading ? '—' : number.format(inventory.lowStock), detail: '10 units or fewer', icon: TriangleAlert, tone: 'amber' },
    { label: 'Best sales day', value: loading ? '—' : bestDay && bestDay.sales > 0 ? bestDay.date : 'No sales yet', detail: bestDay && bestDay.sales > 0 ? currency.format(bestDay.sales) : 'In this period', icon: ArrowUpRight, tone: 'cream' },
  ];
  const shortcuts = [
    { label: 'Check shelf stock', detail: 'Browse products and quantities', path: '/dashboard/stock-overview', icon: PackageSearch },
    { label: 'Record a damaged item', detail: 'Keep inventory accurate', path: '/dashboard/damages', icon: TriangleAlert },
    { label: 'Review store reports', detail: 'See sales and performance', path: '/dashboard/reports', icon: FileChartColumnIncreasing },
  ];

  return <Tabs defaultValue="overview" className="mx-auto w-full max-w-[1500px] space-y-3">
    <section className="relative overflow-hidden rounded-[2rem] bg-[#102c39] px-4 py-3 text-white shadow-[0_24px_60px_-30px_rgba(16,44,57,0.7)] sm:px-6">
      <div className="pointer-events-none absolute -right-12 -top-24 size-72 rounded-full border border-white/10" />
      <div className="pointer-events-none absolute -right-2 -top-16 size-56 rounded-full border border-white/10" />
      <div className="relative flex flex-col gap-2 lg:flex-row lg:items-end lg:justify-between">
        <div><p className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-[0.24em] text-[#e5bf77]"><Wine className="size-4" /> WineStore / Store pulse</p><h1 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">Good to see you, {profile?.full_name?.split(' ')[0] || 'team'}.</h1></div>
        <span className="inline-flex w-fit items-center gap-2 rounded-full border border-white/15 bg-white/10 px-4 py-2 text-xs font-semibold text-white/85"><CalendarDays className="size-4 text-[#e5bf77]" />{rangeLabel}</span>
      </div>
    </section>

    <TabsList className="h-auto max-w-full flex-wrap justify-start">
      <TabsTrigger value="overview">Overview</TabsTrigger>
      <TabsTrigger value="dates">Date range & export</TabsTrigger>
      <TabsTrigger value="shortcuts">Shortcuts</TabsTrigger>
    </TabsList>
    <TabsContent value="dates">
    <Card className="border-[#e8e1d3] bg-white/90"><CardContent className="flex flex-col gap-4 p-5 lg:flex-row lg:items-end lg:justify-between"><div><p className="text-xs font-bold uppercase tracking-[0.18em] text-[#397c7c]">Reporting period</p><p className="mt-1 text-sm text-muted-foreground">Choose the days to inspect or export.</p></div><div className="flex flex-wrap items-end gap-3"><div className="min-w-[150px] flex-1 space-y-1.5"><Label htmlFor="from-date">From</Label><Input id="from-date" type="date" value={dateRange.from} onChange={(event) => setDateRange((range) => ({ ...range, from: event.target.value }))} /></div><div className="min-w-[150px] flex-1 space-y-1.5"><Label htmlFor="to-date">To</Label><Input id="to-date" type="date" value={dateRange.to} onChange={(event) => setDateRange((range) => ({ ...range, to: event.target.value }))} /></div><Button disabled={!validRange || loading} onClick={() => void fetchSales(dateRange.from, dateRange.to)}>{loading ? 'Loading…' : 'Apply dates'}<ArrowRight className="size-4" /></Button><Button variant="outline" disabled={!validRange || isGeneratingPDF} onClick={() => void exportReport()}><Download className="size-4" />{isGeneratingPDF ? 'Preparing…' : 'Export PDF'}</Button></div></CardContent></Card>

    </TabsContent>
    <TabsContent value="overview" className="space-y-3">
    <section aria-label="Store overview" className="grid grid-cols-2 gap-2 lg:grid-cols-4">{metrics.map((metric) => { const Icon = metric.icon; return <Card key={metric.label} className={`store-metric store-metric--${metric.tone} border-0`}><CardContent className="flex h-full flex-col justify-between p-3 sm:p-4"><div className="flex items-start justify-between gap-3"><span className="text-xs font-bold uppercase tracking-[0.15em] opacity-75">{metric.label}</span><span className="flex size-8 shrink-0 items-center justify-center rounded-2xl bg-white/15"><Icon className="size-5" /></span></div><div className="mt-2"><p className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">{metric.value}</p><p className="mt-2 text-xs font-medium opacity-70">{metric.detail}</p></div></CardContent></Card>; })}</section>

      <Card className="min-w-0 border-[#e8e1d3]"><CardContent className="p-2 sm:p-5"><div className="mb-2 flex flex-wrap items-start justify-between gap-2"><div><h2 className="font-display text-xl font-semibold text-[#102c39]">Sales Trend</h2><p className="mt-1 text-sm text-muted-foreground">Completed sales after product returns</p></div><span className="rounded-full bg-[#e8f4ef] px-3 py-1.5 text-xs font-semibold text-[#176a63]">{dailySales.length} days</span></div><div className="h-36 min-w-0 sm:h-[clamp(145px,25dvh,270px)]">{loading ? <div className="flex h-full items-center justify-center text-sm text-muted-foreground">Loading sales trend…</div> : <ChartContainer className="h-full min-w-0 aspect-auto" config={{ sales: { label: 'Net sales', color: '#188b84' } }}><AreaChart data={dailySales} margin={{ top: 14, right: 10, left: 0, bottom: 0 }}><defs><linearGradient id="store-sales-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#188b84" stopOpacity={0.28} /><stop offset="100%" stopColor="#188b84" stopOpacity={0.01} /></linearGradient></defs><CartesianGrid vertical={false} stroke="#e9e5da" strokeDasharray="4 5" /><XAxis dataKey="date" axisLine={false} tickLine={false} tick={{ fill: '#71818a', fontSize: 11 }} /><YAxis axisLine={false} tickLine={false} tick={{ fill: '#71818a', fontSize: 11 }} tickFormatter={(value: number) => value >= 1000 ? `${Math.round(value / 1000)}k` : String(value)} width={44} /><ChartTooltip content={({ active, payload }) => active && payload?.length ? <div className="rounded-2xl border border-[#e8e1d3] bg-white px-4 py-3 text-sm shadow-lg"><p className="text-muted-foreground">{payload[0].payload.date}</p><p className="mt-1 font-bold text-[#176a63]">{currency.format(Number(payload[0].value || 0))}</p></div> : null} /><Area type="monotone" dataKey="sales" stroke="#188b84" strokeWidth={3} fill="url(#store-sales-fill)" activeDot={{ r: 5, fill: '#e5bf77', stroke: '#102c39', strokeWidth: 2 }} /></AreaChart></ChartContainer>}</div></CardContent></Card>
    </TabsContent>
    <TabsContent value="shortcuts">
      <Card className="border-[#e8e1d3]"><CardContent className="p-5 sm:p-7"><p className="text-xs font-bold uppercase tracking-[0.18em] text-[#397c7c]">Store shortcuts</p><h2 className="mt-2 font-display text-2xl font-semibold text-[#102c39]">What needs attention</h2><p className="mt-1 text-sm text-muted-foreground">Jump into daily store operations.</p><div className="mt-6 space-y-2">{shortcuts.map((action) => { const Icon = action.icon; return <button key={action.path} type="button" onClick={() => navigate(action.path)} className="group flex w-full items-center gap-3 rounded-[1.2rem] border border-[#eee9df] bg-[#fbfaf6] px-3 py-3 text-left transition hover:border-[#b5d6ce] hover:bg-[#edf6f2] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#188b84]"><span className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-white text-[#176a63] shadow-sm"><Icon className="size-5" /></span><span className="min-w-0 flex-1"><span className="block text-sm font-semibold text-[#102c39]">{action.label}</span><span className="block text-xs text-muted-foreground">{action.detail}</span></span><ArrowRight className="size-4 text-[#397c7c] transition-transform group-hover:translate-x-1" /></button>; })}</div></CardContent></Card>
    </TabsContent>
  </Tabs>;
}
