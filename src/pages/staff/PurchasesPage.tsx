import { useState } from 'react';
import { Link } from 'react-router-dom';
import { PurchaseGrn } from '@/components/manager/PurchaseGrn';
import { SavedPurchaseDrafts } from '@/components/manager/SavedPurchaseDrafts';
import { SavedPurchaseInvoices } from '@/components/manager/SavedPurchaseInvoices';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { toast } from '@/hooks/use-toast';

export default function PurchasesPage() {
  const [tab, setTab] = useState('add');
  function invoiceSaved() {
    setTab('saved');
    toast({ title: 'Invoice saved', description: 'You can receive stock from Saved invoices.' });
  }
  return <section className="mx-auto w-full max-w-[96rem] space-y-4">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-semibold">Add Purchase</h1>
      <Button asChild variant="outline"><Link to="/dashboard/supplier-purchasing">Supplier Invoices</Link></Button>
    </header>
    <Tabs value={tab} onValueChange={setTab}>
      <TabsList aria-label="Purchase entry">
        <TabsTrigger value="add">Add Purchase</TabsTrigger>
        <TabsTrigger value="saved">Saved invoices</TabsTrigger>
        <TabsTrigger value="drafts">Saved drafts</TabsTrigger>
      </TabsList>
      <TabsContent value="add" forceMount className="data-[state=inactive]:hidden">
        <PurchaseGrn onInvoiceSaved={invoiceSaved} onDraftSaved={() => {
          setTab('drafts');
          toast({ title: 'Draft saved' });
        }} />
      </TabsContent>
      <TabsContent value="saved" forceMount className="data-[state=inactive]:hidden">
        <SavedPurchaseInvoices active={tab === 'saved'} />
      </TabsContent>
      <TabsContent value="drafts" forceMount className="data-[state=inactive]:hidden">
        <SavedPurchaseDrafts active={tab === 'drafts'} onInvoiceSaved={invoiceSaved} />
      </TabsContent>
    </Tabs>
  </section>;
}
