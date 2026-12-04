-- Product fields used by the barcode scanner and product image uploader.
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS barcode TEXT,
  ADD COLUMN IF NOT EXISTS image_url TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS products_barcode_unique
  ON public.products (barcode)
  WHERE barcode IS NOT NULL;

-- Product images are public so POS screens can render them without signed URLs.
INSERT INTO storage.buckets (id, name, public)
VALUES ('bar-products', 'bar-products', true)
ON CONFLICT (id) DO UPDATE SET public = EXCLUDED.public;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'Authenticated users can view product images') THEN
    CREATE POLICY "Authenticated users can view product images"
      ON storage.objects FOR SELECT TO authenticated
      USING (bucket_id = 'bar-products');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'Staff can upload product images') THEN
    CREATE POLICY "Staff can upload product images"
      ON storage.objects FOR INSERT TO authenticated
      WITH CHECK (bucket_id = 'bar-products');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'Staff can update product images') THEN
    CREATE POLICY "Staff can update product images"
      ON storage.objects FOR UPDATE TO authenticated
      USING (bucket_id = 'bar-products')
      WITH CHECK (bucket_id = 'bar-products');
  END IF;
END $$;
