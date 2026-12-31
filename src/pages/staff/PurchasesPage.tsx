import { Link } from 'react-router-dom';
import { PurchaseGrn } from '@/components/manager/PurchaseGrn';
import { Button } from '@/components/ui/button';

export default function PurchasesPage() {
  return <section className="mx-auto w-full max-w-[96rem] space-y-4">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-semibold">Add Purchase</h1>
      <Button asChild variant="outline"><Link to="/dashboard/supplier-purchasing">Supplier Invoices</Link></Button>
    </header>
    <PurchaseGrn />
  </section>;
}
