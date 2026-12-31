import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from '@/components/ui/pagination';
import { Button } from '@/components/ui/button';
import type { PageSizeControl } from '@/hooks/usePageSize';

const pageSizes = [5, 10, 15, 20, 25, 50, 100];

export function RowsPerPage({ pageSize, selectedSize, chooseSize, maxSize = 100 }: PageSizeControl & { maxSize?: number }) {
  return (
    <label className="inline-flex items-center gap-2 whitespace-nowrap text-sm text-muted-foreground">
      Rows per page
      <select
        className="h-8 rounded-md border border-input bg-background px-2 text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        value={selectedSize ?? 'auto'}
        onChange={event => chooseSize(event.target.value === 'auto' ? null : Number(event.target.value))}
      >
        <option value="auto">Auto{selectedSize === null && ` (${pageSize})`}</option>
        {pageSizes.filter(size => size <= maxSize).map(size => <option key={size} value={size}>{size}</option>)}
      </select>
    </label>
  );
}

interface PaginationControlsProps {
  currentPage: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  canGoNext: boolean;
  canGoPrevious: boolean;
  sizeControl: PageSizeControl;
  compact?: boolean;
}

export function PaginationControls({
  currentPage,
  totalPages,
  onPageChange,
  canGoNext,
  canGoPrevious,
  sizeControl,
  compact = false,
}: PaginationControlsProps) {
  if (totalPages === 0) return null;
  if (totalPages === 1) return <RowsPerPage {...sizeControl} />;

  if (compact) {
    return (
      <nav className="flex flex-wrap items-center justify-between gap-2" aria-label="Pagination">
        <RowsPerPage {...sizeControl} />
        <div className="flex items-center gap-2">
          <Button type="button" size="sm" variant="outline" disabled={!canGoPrevious} onClick={() => onPageChange(currentPage - 1)}>
            Previous
          </Button>
          <span className="text-sm text-muted-foreground" aria-live="polite">{currentPage} / {totalPages}</span>
          <Button type="button" size="sm" variant="outline" disabled={!canGoNext} onClick={() => onPageChange(currentPage + 1)}>
            Next
          </Button>
        </div>
      </nav>
    );
  }


  const getVisiblePages = () => {
    const pages: (number | string)[] = [];
    const showEllipsis = totalPages > 7;

    if (!showEllipsis) {
      // Show all pages if 7 or fewer
      for (let i = 1; i <= totalPages; i++) {
        pages.push(i);
      }
    } else {
      // Always show first page
      pages.push(1);

      if (currentPage > 4) {
        pages.push('...');
      }

      // Show pages around current page
      const start = Math.max(2, currentPage - 1);
      const end = Math.min(totalPages - 1, currentPage + 1);

      for (let i = start; i <= end; i++) {
        if (i !== 1 && i !== totalPages) {
          pages.push(i);
        }
      }

      if (currentPage < totalPages - 3) {
        pages.push('...');
      }

      // Always show last page
      if (totalPages > 1) {
        pages.push(totalPages);
      }
    }

    return pages;
  };

  const visiblePages = getVisiblePages();

  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <RowsPerPage {...sizeControl} />
        <p className="text-sm text-muted-foreground" aria-live="polite">Page {currentPage} of {totalPages}</p>
      </div>
      
      <Pagination>
        <PaginationContent>
          <PaginationItem>
            <PaginationPrevious 
              onClick={() => canGoPrevious && onPageChange(currentPage - 1)}
              className={!canGoPrevious ? 'pointer-events-none opacity-50' : 'cursor-pointer'}
            />
          </PaginationItem>

          {visiblePages.map((page, index) => (
            <PaginationItem key={index}>
              {page === '...' ? (
                <PaginationEllipsis />
              ) : (
                <PaginationLink
                  onClick={() => onPageChange(page as number)}
                  isActive={currentPage === page}
                  className="cursor-pointer"
                >
                  {page}
                </PaginationLink>
              )}
            </PaginationItem>
          ))}

          <PaginationItem>
            <PaginationNext 
              onClick={() => canGoNext && onPageChange(currentPage + 1)}
              className={!canGoNext ? 'pointer-events-none opacity-50' : 'cursor-pointer'}
            />
          </PaginationItem>
        </PaginationContent>
      </Pagination>
    </div>
  );
}
