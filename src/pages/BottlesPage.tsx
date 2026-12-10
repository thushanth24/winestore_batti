import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { DashboardPagination } from '@/components/layout/DashboardPagination';
import { useDashboardPageSize } from '@/hooks/useDashboardPageSize';
import { usePagination } from '@/hooks/usePagination';
import { useState, useEffect } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { supabase } from '@/integrations/supabase/client';


import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { format } from 'date-fns';
import { Calendar as CalendarIcon, Minus, Package } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Calendar } from '@/components/ui/calendar';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { useToast } from '@/hooks/use-toast';

interface BottleType {
  id: string;
  name: string;
  unit: string;
  price: number;
}

interface BottleLedgerRow {
  id: number;
  type: string;
  unit: string;
  price: number;
  quantity: number;
  operation_type: 'add' | 'clear';
}

interface BottleStockSummary {
  type: string;
  unit: string;
  price: number;
  totalQuantity: number;
  totalValue: number;
}

// Keep in sync with public.bottle_prices (see 20260726000000_replace_bottle_price_list.sql),
// which is what the POS bottle picker reads.
const BOTTLE_TYPES: BottleType[] = [
  { id: 'lion', name: 'Lion', unit: 'Bottle', price: 100 },
  { id: 'va_royal', name: 'VA Royal', unit: 'Bottle', price: 60 },
  { id: 'dcsl_750', name: 'DCSL 750', unit: 'Bottle', price: 60 },
  { id: 'heineken', name: 'Heineken', unit: 'Bottle', price: 100 },
  { id: 'gal', name: 'Gal', unit: 'Bottle', price: 20 },
  { id: 'dcsl_500', name: 'DCSL 500', unit: 'Bottle', price: 30 },
  { id: 'gl_180', name: 'GL 180', unit: 'Bottle', price: 8 },
];

export default function BottlesPage() {
  const { profile } = useAuth();
  const { toast } = useToast();
  const [stockSummary, setStockSummary] = useState<BottleStockSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [formData, setFormData] = useState({
    type: '',
    unit: '',
    price: '',
    quantity: '1',
    date: '',
  });
  const [selectedBottle, setSelectedBottle] = useState<BottleType | null>(null);
  const [date, setDate] = useState<Date | null>(null);
  const [isSubmitting, setSubmitting] = useState(false);
  
  const resetForm = () => {
    setFormData({
      type: '',
      unit: '',
      price: '',
      quantity: '1',
      date: '',
    });
    setSelectedBottle(null);
    setDate(null);
  };

  useEffect(() => {
    fetchBottles();
  }, []);

  const fetchBottles = async () => {
    try {
      setLoading(true);
      
      // public.bottles is the canonical bottle stock ledger. POS approvals
      // write add rows here, and admin removals/write-offs write clear rows.
      const ledgerRows: BottleLedgerRow[] = [];
      const pageSize = 1000;

      for (let from = 0; ; from += pageSize) {
        const { data: page, error } = await supabase
          .from('bottles')
          .select('id, type, unit, price, quantity, operation_type')
          .order('id', { ascending: true })
          .range(from, from + pageSize - 1)
          .overrideTypes<BottleLedgerRow[], { merge: false }>();

        if (error) throw error;
        ledgerRows.push(...(page || []));
        if (!page || page.length < pageSize) break;
      }
      
      if (ledgerRows.length === 0) {
        setStockSummary([]);
        return;
      }
      
      // Calculate stock summary
      const summaryMap = new Map<string, BottleStockSummary>();
      
      ledgerRows.forEach(bottle => {
        // Physical stock is one balance per bottle type/unit. Historical price
        // changes must not split the same bottle into multiple stock rows.
        const listedBottle = BOTTLE_TYPES.find(item =>
          item.name.toLowerCase() === bottle.type.toLowerCase() &&
          item.unit.toLowerCase() === bottle.unit.toLowerCase()
        );
        if (!listedBottle) return;

        const key = `${bottle.type}_${bottle.unit}`.toLowerCase();
        const displayPrice = listedBottle.price;
        
        if (!summaryMap.has(key)) {
          summaryMap.set(key, {
            type: bottle.type,
            unit: bottle.unit,
            price: displayPrice,
            totalQuantity: 0,
            totalValue: 0
          });
        }
        
        const summary = summaryMap.get(key)!;
        const recordedQuantity = Math.abs(Number(bottle.quantity) || 0);
        summary.totalQuantity += bottle.operation_type === 'clear' ? -recordedQuantity : recordedQuantity;
        summary.totalValue = summary.totalQuantity * summary.price;
      });
      
      // Convert map to array, filter out zero quantities, and sort by type
      const summaryArray = Array.from(summaryMap.values())
        .filter(item => item.totalQuantity > 0) // Only show items with positive quantity
        .sort((a, b) => a.type.localeCompare(b.type));
      
      setStockSummary(summaryArray);
    } catch (error) {
      toast({
        title: 'Error',
        description: 'Failed to fetch bottles',
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    setFormData(prev => ({
      ...prev,
      [name]: value,
    }));
  };

  const handleBottleSelect = (bottleId: string) => {
    const selected = stockSummary
      .filter(item => item.totalQuantity > 0)
      .map(item => ({
        id: `${item.type.toLowerCase()}::${item.unit.toLowerCase()}`,
        name: item.type,
        unit: item.unit,
        price: item.price,
      }))
      .find(bottle => bottle.id === bottleId);
    if (selected) {
      setSelectedBottle(selected);
      setFormData(prev => ({
        ...prev,
        type: selected.name,
        unit: selected.unit,
        price: selected.price.toString(),
      }));
    } else {
      setSelectedBottle(null);
      setFormData(prev => ({
        ...prev,
        type: '',
        unit: '',
        price: '',
      }));
    }
  };

  const getAvailableStock = (bottle: BottleType) => stockSummary.find(item =>
    item.type.toLowerCase() === bottle.name.toLowerCase() &&
    item.unit.toLowerCase() === bottle.unit.toLowerCase()
  )?.totalQuantity || 0;

  const clearableBottleTypes: BottleType[] = stockSummary.map(item => ({
    id: `${item.type.toLowerCase()}::${item.unit.toLowerCase()}`,
    name: item.type,
    unit: item.unit,
    price: item.price,
  }));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile || !selectedBottle) return;

    try {
      setSubmitting(true);
      if (!date) {
        toast({
          title: 'Date Required',
          description: 'Please select a date',
          variant: 'destructive',
        });
        return;
      }
      
      const quantity = parseInt(formData.quantity, 10);
      const availableStock = stockSummary.find(item =>
        item.type.toLowerCase() === formData.type.toLowerCase() &&
        item.unit.toLowerCase() === formData.unit.toLowerCase()
      )?.totalQuantity || 0;

      if (!Number.isInteger(quantity) || quantity <= 0) {
        throw new Error('Enter a valid quantity to clear');
      }

      if (quantity > availableStock) {
        throw new Error(`Only ${availableStock} bottles are currently available to clear`);
      }

      const { error } = await supabase
        .from('bottles')
        .insert([
          {
            type: formData.type.trim(),
            unit: formData.unit.trim(),
            price: parseFloat(formData.price),
            quantity,
            date: formData.date || format(date, 'yyyy-MM-dd'),
            user_id: profile.id,
            operation_type: 'clear',
          },
        ])
        .select();

      if (error) throw error;

      toast({
        title: 'Success',
        description: `${quantity} bottles cleared from stock successfully`,
      });

      // Reset form
      resetForm();

      // Refresh the list
      fetchBottles();
    } catch (error) {
      console.error('Error clearing bottles:', error);
      toast({
        title: 'Error',
        description: error instanceof Error ? error.message : 'Failed to clear bottles',
        variant: 'destructive',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const { pageSize } = useDashboardPageSize(12, 280, 64, 90);
  const stockSummaryPage = usePagination({ data: stockSummary, itemsPerPage: pageSize });

  return (
    <Tabs defaultValue="stock" className="w-full space-y-3">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center mb-6 gap-2">
        <div>
          <h1 className="text-2xl font-bold">Bottle Stock</h1>
          <p className="text-sm text-muted-foreground">Empty bottles received through staff POS.</p>
        </div>
      </div>
      
      <TabsList className="h-auto max-w-full flex-wrap justify-start">
        <TabsTrigger value="stock">Stock summary</TabsTrigger>
        <TabsTrigger value="clear">Clear stock</TabsTrigger>
      </TabsList>
      <TabsContent value="clear">
      <div className="bg-white rounded-lg shadow-md p-3 sm:p-4">
        <div className="mb-4 flex items-center gap-2 border-b pb-4">
          <div className="rounded-md bg-red-50 p-2 text-red-600">
            <Minus className="h-4 w-4" />
          </div>
          <div>
            <h2 className="font-semibold text-gray-900">Clear Bottle Stock</h2>
            <p className="text-sm text-gray-500">Record bottles removed from the current empty-bottle stock.</p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="col-span-2 space-y-2">
                  <Label>Bottle Type</Label>
                  <Select onValueChange={handleBottleSelect} value={selectedBottle?.id || ''}>
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="Select a bottle type" />
                    </SelectTrigger>
                    <SelectContent>
                      {clearableBottleTypes.map((bottle) => (
                        <SelectItem
                          key={bottle.id}
                          value={bottle.id}
                          disabled={getAvailableStock(bottle) <= 0}
                        >
                          {bottle.name} — {getAvailableStock(bottle)} available
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                
                <div className="space-y-2">
                  <Label htmlFor="unit">Unit</Label>
                  <Input
                    id="unit"
                    name="unit"
                    value={formData.unit}
                    onChange={handleInputChange}
                    placeholder="e.g., 500ml, 1L"
                    required
                    readOnly
                  />
                </div>
                
                <div className="space-y-2">
                  <Label htmlFor="price">Price per Unit (LKR)</Label>
                  <Input
                    id="price"
                    name="price"
                    type="number"
                    min="0"
                    step="0.01"
                    value={formData.price}
                    onChange={handleInputChange}
                    placeholder="0.00"
                    required
                    readOnly
                  />
                </div>
                
                <div className="space-y-2">
                  <Label htmlFor="quantity">Quantity</Label>
                  <Input
                    id="quantity"
                    name="quantity"
                    type="number"
                    min="1"
                    value={formData.quantity}
                    onChange={handleInputChange}
                    required
                  />
                </div>
                
                <div className="space-y-2">
                  <Label>Date</Label>
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button
                        variant="outline"
                        className={cn(
                          'w-full justify-start text-left font-normal',
                          !date && 'text-muted-foreground'
                        )}
                      >
                        <CalendarIcon className="mr-2 h-4 w-4" />
                        {date ? format(date, 'PPP') : <span>Pick a date</span>}
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-auto p-0">
                      <Calendar
                        mode="single"
                        selected={date}
                        onSelect={(newDate) => {
                          setDate(newDate || null);
                          setFormData(prev => ({
                            ...prev,
                            date: newDate ? format(newDate, 'yyyy-MM-dd') : '',
                          }));
                        }}
                        initialFocus
                      />
                    </PopoverContent>
                  </Popover>
                </div>
              </div>
              
              <div className="flex justify-end pt-2 gap-2">
                <Button 
                  type="button" 
                  variant="outline" 
                  onClick={resetForm}
                  disabled={isSubmitting}
                >
                  Reset
                </Button>
                <Button 
                  type="submit" 
                  variant="destructive"
                  disabled={isSubmitting || !selectedBottle || !date}
                >
                  {isSubmitting ? 'Processing...' : 'Clear from Stock'}
                </Button>
              </div>
            </form>
      </div>
      
      </TabsContent>
      <TabsContent value="stock">
      <div className="bg-white rounded-lg shadow-md p-4 sm:p-6">
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center mb-4 gap-3">
          <h2 className="text-lg sm:text-xl font-semibold">Bottles Stock Summary</h2>
          <div className="w-full sm:w-auto flex justify-end">
            <Button 
              variant="outline" 
              size="sm" 
              onClick={fetchBottles}
              disabled={loading}
              className="w-full sm:w-auto"
            >
              {loading ? 'Refreshing...' : 'Refresh'}
            </Button>
          </div>
        </div>
        
        {loading ? (
          <div className="text-center py-8">
            <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-500 mx-auto mb-4"></div>
            <p>Loading stock data...</p>
          </div>
        ) : stockSummary.length === 0 ? (
          <div className="text-center py-8 text-gray-500">
            <Package className="h-12 w-12 text-gray-300 mx-auto mb-4" />
            <p className="text-lg font-medium">No bottle stock data available</p>
            <p className="text-sm mt-2">Bottle returns confirmed in staff POS will appear here.</p>
          </div>
        ) : (
          <div className="overflow-x-auto -mx-2 sm:mx-0">
            <div className="inline-block min-w-full py-2 align-middle">
              <div className="overflow-hidden shadow-sm ring-1 ring-black ring-opacity-5 rounded-lg">
                <table className="min-w-full divide-y divide-gray-300">
                  <thead className="bg-gray-50">
                    <tr>
                      <th scope="col" className="py-3 pl-4 pr-3 text-left text-xs font-medium text-gray-500 uppercase sm:pl-6">Bottle</th>
                      <th scope="col" className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase hidden sm:table-cell">Unit</th>
                      <th scope="col" className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase hidden md:table-cell">Price</th>
                      <th scope="col" className="px-3 py-3 text-center text-xs font-medium text-gray-500 uppercase">Qty</th>
                      <th scope="col" className="px-3 py-3 text-right text-xs font-medium text-gray-500 uppercase">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200 bg-white">
                    {stockSummaryPage.currentData.map((item, index) => (
                      <tr key={index} className="hover:bg-gray-50">
                        <td className="whitespace-nowrap py-4 pl-4 pr-3 text-sm font-medium text-gray-900 sm:pl-6">
                          <div className="font-medium">{item.type}</div>
                          <div className="text-gray-500 text-xs sm:hidden">{item.unit} • LKR {item.price.toFixed(2)}</div>
                        </td>
                        <td className="whitespace-nowrap px-3 py-4 text-sm text-gray-500 hidden sm:table-cell">
                          {item.unit}
                        </td>
                        <td className="whitespace-nowrap px-3 py-4 text-sm text-gray-500 hidden md:table-cell">
                          LKR {item.price.toFixed(2)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-4 text-sm text-center text-gray-500">
                          {item.totalQuantity}
                        </td>
                        <td className="whitespace-nowrap px-3 py-4 text-sm text-right font-medium">
                          LKR {item.totalValue.toFixed(2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="bg-gray-50 border-t border-gray-200">
                    <tr>
                      <th scope="row" colSpan={3} className="hidden pl-6 pr-3 pt-4 text-right text-sm font-semibold text-gray-900 sm:table-cell sm:pl-6">
                        Grand Total:
                      </th>
                      <th scope="row" className="pl-6 pr-3 pt-4 text-left text-sm font-semibold text-gray-900 sm:hidden">
                        Total:
                      </th>
                      <td className="px-3 pt-4 text-center text-sm font-semibold text-gray-900">
                        {stockSummary.reduce((sum, item) => sum + item.totalQuantity, 0)}
                      </td>
                      <td className="px-3 pt-4 text-right text-sm font-semibold text-gray-900">
                        LKR {stockSummary.reduce((sum, item) => sum + item.totalValue, 0).toFixed(2)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          </div>
        )}
        <DashboardPagination page={stockSummaryPage} />
      </div>
      </TabsContent>
    </Tabs>
  );
}
