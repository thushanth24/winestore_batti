import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { DashboardPagination } from '@/components/layout/DashboardPagination';
import { useDashboardPageSize } from '@/hooks/useDashboardPageSize';
import { usePagination } from '@/hooks/usePagination';
import { useRef, useState } from 'react';
import { parsePriceList } from '@/lib/priceListParser';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { FileSpreadsheet, Upload, ArrowRight, CheckCircle2, RefreshCw } from 'lucide-react';

interface DbProduct {
  id: string;
  name: string;
  price: number;
  category_id: string | null;
  categories: { name: string } | null;
}

// A product present in both the file and the DB whose price differs.
interface ChangedRow {
  productId: string;
  name: string;
  category: string;
  categoryId: string | null;
  oldPrice: number;
  newPrice: number;
  useNew: boolean;
}

// A product present in the file but not in the DB.
interface NewRow {
  name: string;
  category: string;
  price: number;
  include: boolean;
}

// A product in the DB that does not appear in the uploaded file.
interface MissingRow {
  name: string;
  category: string;
  oldPrice: number;
}

interface ComparisonResult {
  fileName: string;
  changed: ChangedRow[];
  added: NewRow[];
  missing: MissingRow[];
  unchangedCount: number;
  skipped: string[];
}

const normalize = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
const priceRowKey = (row: Pick<NewRow, 'name' | 'category'>) => JSON.stringify([normalize(row.name), normalize(row.category)]);

export default function PriceImportPage() {
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [analyzing, setAnalyzing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [result, setResult] = useState<ComparisonResult | null>(null);
  const [done, setDone] = useState(false);

  const handleFile = async (file: File) => {
    setAnalyzing(true);
    setDone(false);
    setResult(null);
    try {
      const { rows: excelRows, skipped } = parsePriceList(await file.arrayBuffer());
      if (excelRows.length === 0) {
        toast({ title: 'No products found', description: 'The file has no product rows under its "Item"/"Price" header.', variant: 'destructive' });
        return;
      }

      const products: DbProduct[] = [];
      for (let offset = 0; ; offset += 500) {
        const { data, error } = await supabase.from('products')
          .select('id, name, price, category_id, categories(name)')
          .order('id').range(offset, offset + 499)
          .overrideTypes<DbProduct[], { merge: false }>();
        if (error) throw error;
        const page = data ?? [];
        products.push(...page);
        if (page.length < 500) break;
      }

      const dbByName = new Map<string, DbProduct[]>();
      for (const product of products) {
        const key = normalize(product.name);
        const matches = dbByName.get(key) ?? [];
        matches.push(product);
        dbByName.set(key, matches);
      }
      const fileCounts = new Map<string, number>();
      for (const row of excelRows) {
        const key = priceRowKey(row);
        fileCounts.set(key, (fileCounts.get(key) ?? 0) + 1);
      }

      const changed: ChangedRow[] = [];
      const added: NewRow[] = [];
      let unchangedCount = 0;
      const matchedIds = new Set<string>();
      const matchesById = new Map<string, number>();

      const compared = excelRows.map(row => {
        const named = dbByName.get(normalize(row.name)) ?? [];
        const candidates = normalize(row.category) === 'uncategorized'
          ? named
          : named.filter(product => normalize(product.categories?.name ?? 'Uncategorized') === normalize(row.category));
        candidates.forEach(product => matchedIds.add(product.id));
        const existing = candidates.length === 1 ? candidates[0] : undefined;
        if (existing) matchesById.set(existing.id, (matchesById.get(existing.id) ?? 0) + 1);
        return { row, named, existing };
      });

      for (const { row, named, existing } of compared) {
        const label = `${row.category} / ${row.name}`;
        if ((fileCounts.get(priceRowKey(row)) ?? 0) > 1 || (existing && (matchesById.get(existing.id) ?? 0) > 1)) {
          skipped.push(`${label} matches more than one row in the file.`);
          continue;
        }
        if (!existing && named.length > 0) {
          skipped.push(`${label} could not be matched to one catalog product. Check the name and category.`);
          continue;
        }
        if (existing) {
          if (Number(existing.price) !== row.price) {
            changed.push({
              productId: existing.id,
              name: existing.name,
              category: existing.categories?.name ?? 'Uncategorized',
              categoryId: existing.category_id,
              oldPrice: Number(existing.price),
              newPrice: row.price,
              useNew: true,
            });
          } else {
            unchangedCount++;
          }
        } else {
          added.push({ name: row.name, category: row.category, price: row.price, include: true });
        }
      }

      const missing: MissingRow[] = products
        .filter((p) => !matchedIds.has(p.id))
        .map((p) => ({ name: p.name, category: p.categories?.name || 'Uncategorized', oldPrice: Number(p.price) }))
        .sort((a, b) => a.name.localeCompare(b.name));

      setResult({ fileName: file.name, changed, added, missing, unchangedCount, skipped });
    } catch (error: any) {
      toast({ title: 'Error', description: error.message || 'Failed to analyse file', variant: 'destructive' });
    } finally {
      setAnalyzing(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const setAllChanged = (useNew: boolean) => {
    setResult((r) => r && { ...r, changed: r.changed.map((c) => ({ ...c, useNew })) });
  };

  const toggleChanged = (productId: string, useNew: boolean) => {
    setResult((r) => r && { ...r, changed: r.changed.map((c) => (c.productId === productId ? { ...c, useNew } : c)) });
  };

  const setAllAdded = (include: boolean) => {
    setResult((r) => r && { ...r, added: r.added.map((a) => ({ ...a, include })) });
  };

  const toggleAdded = (key: string, include: boolean) => {
    setResult((r) => r && { ...r, added: r.added.map((a) => (priceRowKey(a) === key ? { ...a, include } : a)) });
  };

  const toApplyCount = result ? result.changed.filter((c) => c.useNew).length + result.added.filter((a) => a.include).length : 0;

  const handleApply = async () => {
    if (!result) return;
    setApplying(true);
    try {
      const updates = result.changed.filter((c) => c.useNew);
      const inserts = result.added.filter((a) => a.include);
      const { error } = await supabase.rpc('apply_catalog_price_import', {
        p_updates: updates.map(row => ({ id: row.productId, name: row.name, category_id: row.categoryId, old_price: row.oldPrice, price: row.newPrice })),
        p_additions: inserts.map(row => ({ name: row.name, category: row.category, price: row.price })),
      });
      if (error) throw error;

      toast({
        title: 'Import applied',
        description: `${updates.length} price${updates.length === 1 ? '' : 's'} updated, ${inserts.length} product${inserts.length === 1 ? '' : 's'} added.`,
      });
      setDone(true);
      setResult(null);
    } catch (error: any) {
      toast({ title: 'Error', description: error.message || 'Failed to apply changes', variant: 'destructive' });
    } finally {
      setApplying(false);
    }
  };

  const { pageSize } = useDashboardPageSize(12, 360, 76, 175);
  const skippedPage = usePagination({ data: result?.skipped ?? [], itemsPerPage: pageSize });
  const changedPage = usePagination({ data: result?.changed ?? [], itemsPerPage: pageSize });
  const addedPage = usePagination({ data: result?.added ?? [], itemsPerPage: pageSize });
  const missingPage = usePagination({ data: result?.missing ?? [], itemsPerPage: pageSize });

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Price List Import</h1>
          <p className="text-sm text-slate-500">Upload a price list Excel file, compare it with the current products, and choose which changes to apply.</p>
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept=".xlsx,.xls"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) handleFile(file);
          }}
        />
        <Button onClick={() => fileInputRef.current?.click()} disabled={analyzing} className="bg-violet-600 hover:bg-violet-700">
          {analyzing ? <RefreshCw className="h-4 w-4 mr-2 animate-spin" /> : <Upload className="h-4 w-4 mr-2" />}
          {analyzing ? 'Analysing...' : 'Upload Excel File'}
        </Button>
      </div>

      {!result && !analyzing && (
        <Card>
          <CardContent className="py-16 flex flex-col items-center text-slate-400">
            {done ? (
              <>
                <CheckCircle2 className="h-12 w-12 mb-3 text-emerald-500" />
                <p className="font-medium text-slate-600">Changes applied</p>
                <p className="text-sm">Upload another file to run a new comparison.</p>
              </>
            ) : (
              <>
                <FileSpreadsheet className="h-12 w-12 mb-3" />
                <p className="font-medium text-slate-600">No file uploaded yet</p>
                <p className="text-sm">Format: a header row with "Item" and "Price" columns; items as CATEGORY:Product Name. Columns are detected automatically.</p>
              </>
            )}
          </CardContent>
        </Card>
      )}

      {result && (
        <Tabs defaultValue={result.changed.length ? 'changed' : result.added.length ? 'added' : 'summary'} className="space-y-3">
          <TabsList className="h-auto max-w-full flex-wrap justify-start">
            <TabsTrigger value="changed" disabled={result.changed.length === 0}>Price changes</TabsTrigger>
            <TabsTrigger value="added" disabled={result.added.length === 0}>New products</TabsTrigger>
            <TabsTrigger value="missing" disabled={result.missing.length === 0}>Missing products</TabsTrigger>
            <TabsTrigger value="skipped" disabled={result.skipped.length === 0}>Skipped rows</TabsTrigger>
            <TabsTrigger value="summary">Summary</TabsTrigger>
          </TabsList>

          <TabsContent value="summary">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            <Card>
              <CardContent className="pt-6">
                <div className="text-sm text-slate-500">Price Changes</div>
                <div className="text-2xl font-bold text-amber-600">{result.changed.length}</div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-6">
                <div className="text-sm text-slate-500">New Products</div>
                <div className="text-2xl font-bold text-blue-600">{result.added.length}</div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-6">
                <div className="text-sm text-slate-500">Unchanged</div>
                <div className="text-2xl font-bold text-emerald-600">{result.unchangedCount}</div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-6">
                <div className="text-sm text-slate-500">In DB, not in file</div>
                <div className="text-2xl font-bold text-slate-500">{result.missing.length}</div>
              </CardContent>
            </Card>
          </div>

          </TabsContent>
          <TabsContent value="skipped">
          {result.skipped.length > 0 && (
            <Card className="border-amber-200 bg-amber-50">
              <CardContent className="py-4">
                <p className="text-sm font-semibold text-amber-800 mb-1">
                  {result.skipped.length} row{result.skipped.length === 1 ? '' : 's'} skipped
                </p>
                <ul className="text-xs text-amber-700 space-y-0.5">
                  {skippedPage.currentData.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ul>
                <DashboardPagination page={skippedPage} />
              </CardContent>
            </Card>
          )}

          </TabsContent>
          <TabsContent value="changed">
          {result.changed.length > 0 && (
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0">
                <CardTitle className="text-base">Price Changes — {result.fileName}</CardTitle>
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" onClick={() => setAllChanged(false)}>Keep All Old</Button>
                  <Button variant="outline" size="sm" onClick={() => setAllChanged(true)}>Use All New</Button>
                </div>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Product</TableHead>
                      <TableHead>Category</TableHead>
                      <TableHead className="text-right">Old Price</TableHead>
                      <TableHead className="text-right">New Price</TableHead>
                      <TableHead className="text-center">Decision</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {changedPage.currentData.map((c) => (
                      <TableRow key={c.productId}>
                        <TableCell className="font-medium">{c.name}</TableCell>
                        <TableCell className="text-slate-500">{c.category}</TableCell>
                        <TableCell className={`text-right ${c.useNew ? 'text-slate-400 line-through' : 'font-semibold text-slate-900'}`}>
                          Rs{c.oldPrice.toFixed(2)}
                        </TableCell>
                        <TableCell className={`text-right ${c.useNew ? 'font-semibold' : 'text-slate-400'}`}>
                          <span className={c.useNew ? (c.newPrice > c.oldPrice ? 'text-red-600' : 'text-emerald-600') : ''}>
                            Rs{c.newPrice.toFixed(2)}
                          </span>
                        </TableCell>
                        <TableCell>
                          <div className="flex justify-center">
                            <div className="inline-flex rounded-lg border border-slate-200 p-0.5">
                              <button
                                onClick={() => toggleChanged(c.productId, false)}
                                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                                  !c.useNew ? 'bg-slate-700 text-white' : 'text-slate-500 hover:bg-slate-100'
                                }`}
                              >
                                Keep Old
                              </button>
                              <button
                                onClick={() => toggleChanged(c.productId, true)}
                                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                                  c.useNew ? 'bg-violet-600 text-white' : 'text-slate-500 hover:bg-slate-100'
                                }`}
                              >
                                Use New
                              </button>
                            </div>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                <DashboardPagination page={changedPage} />
              </CardContent>
            </Card>
          )}

          </TabsContent>
          <TabsContent value="added">
          {result.added.length > 0 && (
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0">
                <CardTitle className="text-base">In Uploaded File, Not in Database</CardTitle>
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" onClick={() => setAllAdded(false)}>Skip All</Button>
                  <Button variant="outline" size="sm" onClick={() => setAllAdded(true)}>Add All</Button>
                </div>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-10">Add</TableHead>
                      <TableHead>Product</TableHead>
                      <TableHead>Category</TableHead>
                      <TableHead className="text-right">Old Price</TableHead>
                      <TableHead className="text-right">New Price</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {addedPage.currentData.map((a) => (
                      <TableRow key={priceRowKey(a)}>
                        <TableCell>
                          <input
                            type="checkbox"
                            className="h-4 w-4 accent-violet-600 cursor-pointer"
                            checked={a.include}
                            onChange={(e) => toggleAdded(priceRowKey(a), e.target.checked)}
                          />
                        </TableCell>
                        <TableCell className="font-medium">{a.name}</TableCell>
                        <TableCell className="text-slate-500">{a.category}</TableCell>
                        <TableCell className="text-right text-slate-300">—</TableCell>
                        <TableCell className="text-right font-semibold text-blue-600">Rs{a.price.toFixed(2)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                <DashboardPagination page={addedPage} />
              </CardContent>
            </Card>
          )}

          </TabsContent>
          <TabsContent value="missing">
          {result.missing.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">In Database, Not in Uploaded File</CardTitle>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Product</TableHead>
                      <TableHead>Category</TableHead>
                      <TableHead className="text-right">Old Price</TableHead>
                      <TableHead className="text-right">New Price</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {missingPage.currentData.map((m) => (
                      <TableRow key={m.name}>
                        <TableCell className="font-medium">{m.name}</TableCell>
                        <TableCell className="text-slate-500">{m.category}</TableCell>
                        <TableCell className="text-right font-semibold text-slate-900">Rs{m.oldPrice.toFixed(2)}</TableCell>
                        <TableCell className="text-right text-slate-300">—</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                <DashboardPagination page={missingPage} />
              </CardContent>
            </Card>
          )}

          </TabsContent>
          {result.changed.length === 0 && result.added.length === 0 ? (
            <Card>
              <CardContent className="py-10 flex flex-col items-center text-slate-500">
                <CheckCircle2 className="h-10 w-10 mb-2 text-emerald-500" />
                <p>All {result.unchangedCount} matched products already have the same prices — nothing to apply.</p>
              </CardContent>
            </Card>
          ) : (
            <div className="flex justify-end">
              <Button
                data-confirm-action="Apply price import" data-confirm-description="The selected product additions and price changes will be applied to the catalog." onClick={handleApply}
                disabled={applying || toApplyCount === 0}
                className="bg-emerald-600 hover:bg-emerald-700"
              >
                {applying ? <RefreshCw className="h-4 w-4 mr-2 animate-spin" /> : <ArrowRight className="h-4 w-4 mr-2" />}
                {applying ? 'Applying...' : `Apply ${toApplyCount} Change${toApplyCount === 1 ? '' : 's'}`}
              </Button>
            </div>
          )}
        </Tabs>
      )}
    </div>
  );
}
