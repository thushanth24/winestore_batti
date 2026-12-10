import type { ReactNode } from 'react';
import { TabsContent } from '@/components/ui/tabs';

export function ManagerTabPanel({ isManager, value, children }: {
  isManager: boolean;
  value: string;
  children: ReactNode;
}) {
  if (!isManager) return <>{children}</>;

  return (
    <TabsContent value={value} forceMount className="mt-0 data-[state=inactive]:hidden">
      {children}
    </TabsContent>
  );
}
