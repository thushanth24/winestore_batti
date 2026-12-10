import type { ReactNode } from 'react';
import { TabsContent } from '@/components/ui/tabs';

export function DashboardTabPanel({ compact, value, children }: {
  compact: boolean;
  value: string;
  children: ReactNode;
}) {
  if (!compact) return <>{children}</>;

  return (
    <TabsContent value={value} forceMount className="mt-0 data-[state=inactive]:hidden">
      {children}
    </TabsContent>
  );
}
