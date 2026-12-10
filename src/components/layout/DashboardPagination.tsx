import { PaginationControls } from '@/components/ui/PaginationControls';

export function DashboardPagination({ page }: {
  page: {
    currentPage: number;
    totalPages: number;
    goToPage: (page: number) => void;
    canGoNext: boolean;
    canGoPrevious: boolean;
  };
}) {
  return (
    <PaginationControls
      compact
      currentPage={page.currentPage}
      totalPages={page.totalPages}
      onPageChange={page.goToPage}
      canGoNext={page.canGoNext}
      canGoPrevious={page.canGoPrevious}
    />
  );
}
