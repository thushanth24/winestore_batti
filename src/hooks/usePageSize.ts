import { useState } from 'react';

export interface PageSizeControl {
  pageSize: number;
  selectedSize: number | null;
  chooseSize: (size: number | null) => void;
}

export function usePageSize(defaultSize: number, resetPage: () => void): PageSizeControl {
  const [selectedSize, setSelectedSize] = useState<number | null>(null);

  return {
    pageSize: selectedSize ?? defaultSize,
    selectedSize,
    chooseSize: size => {
      setSelectedSize(size);
      resetPage();
    },
  };
}
