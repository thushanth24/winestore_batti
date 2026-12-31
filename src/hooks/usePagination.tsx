import { useState, useMemo } from 'react';
import { usePageSize, type PageSizeControl } from '@/hooks/usePageSize';

interface UsePaginationProps<T> {
  data: T[];
  itemsPerPage?: number;
}

interface UsePaginationReturn<T> {
  currentData: T[];
  currentPage: number;
  totalPages: number;
  totalItems: number;
  itemsPerPage: number;
  sizeControl: PageSizeControl;
  goToPage: (page: number) => void;
  nextPage: () => void;
  previousPage: () => void;
  canGoNext: boolean;
  canGoPrevious: boolean;
}

export function usePagination<T>({ 
  data, 
  itemsPerPage: defaultSize = 10
}: UsePaginationProps<T>): UsePaginationReturn<T> {
  const [requestedPage, setCurrentPage] = useState(1);
  const sizeControl = usePageSize(defaultSize, () => setCurrentPage(1));
  const itemsPerPage = sizeControl.pageSize;

  const totalPages = Math.ceil(data.length / itemsPerPage);
  const totalItems = data.length;
  const currentPage = Math.min(requestedPage, Math.max(1, totalPages));

  const currentData = useMemo(() => {
    const startIndex = (currentPage - 1) * itemsPerPage;
    const endIndex = startIndex + itemsPerPage;
    return data.slice(startIndex, endIndex);
  }, [data, currentPage, itemsPerPage]);

  const goToPage = (page: number) => {
    if (page >= 1 && page <= Math.max(1, totalPages)) {
      setCurrentPage(page);
    }
  };

  const nextPage = () => {
    if (currentPage < totalPages) {
      setCurrentPage(currentPage + 1);
    }
  };

  const previousPage = () => {
    if (currentPage > 1) {
      setCurrentPage(currentPage - 1);
    }
  };

  const canGoNext = currentPage < totalPages;
  const canGoPrevious = currentPage > 1;

  return {
    currentData,
    currentPage,
    totalPages,
    totalItems,
    itemsPerPage,
    sizeControl,
    goToPage,
    nextPage,
    previousPage,
    canGoNext,
    canGoPrevious,
  };
}
