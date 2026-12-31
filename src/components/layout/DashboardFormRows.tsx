import { useEffect, useRef, type ReactNode } from 'react';
import { DashboardPagination } from '@/components/layout/DashboardPagination';
import { usePagination } from '@/hooks/usePagination';

export function DashboardFormRows<T>({ rows, pageSize, rowKey, children }: {
  rows: T[];
  pageSize: number;
  rowKey: (row: T, index: number) => string | number;
  children: (row: T, index: number) => ReactNode;
}) {
  const page = usePagination({ data: rows, itemsPerPage: pageSize });
  const previousCount = useRef(rows.length);

  useEffect(() => {
    if (rows.length > previousCount.current) page.goToPage(page.totalPages);
    previousCount.current = rows.length;
  }, [rows.length, page]);

  return (
    <div className="space-y-2">
      {rows.map((row, index) => {
        const rowPage = Math.floor(index / page.itemsPerPage) + 1;
        const visible = rowPage === page.currentPage;
        return (
          <div
            key={rowKey(row, index)}
            hidden={!visible}
            onInvalidCapture={(event) => {
              if (visible || !(event.target instanceof HTMLInputElement)) return;
              const input = event.target;
              event.preventDefault();
              if (input.form?.querySelector(':invalid') !== input) return;
              page.goToPage(rowPage);
              requestAnimationFrame(() => input.reportValidity());
            }}
          >
            {children(row, index)}
          </div>
        );
      })}
      <DashboardPagination page={page} />
    </div>
  );
}
