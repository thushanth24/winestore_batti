-- Sell the shopping bag from the POS at Rs 50.
--
-- The bag is an ordinary product row rather than a special case, so it flows
-- through pos_create_sale, the manager confirmation and the day's takings with
-- no POS code change. Two details make it land where the cashier expects it:
--   * no barcode  -> it stays in the manual touch grid
--   * an image_url -> it lands in the "Bottle Gallery" group, with the other
--                     pictured items rather than in the text-only catalog
--
-- The image is shipped with the web app (public/products/bag.svg), so the
-- root-relative path resolves on the POS and offline through the service
-- worker. A manager can replace it later from the product editor, which
-- uploads to the bar-products bucket like any other product photo.
--
-- Stock: the POS refuses to add a product with current_stock <= 0, so the bag
-- needs a stock figure to be sellable. It is seeded at 500 — correct it from
-- the Stock Update screen to the real count of bags on hand.
--
-- Run this in the Supabase SQL editor (or `supabase db push`) for the
-- regal-wine project. Re-running it is a no-op: it will not overwrite a price
-- or stock a manager has since changed.

insert into public.products (name, sku, barcode, price, current_stock, category_id, image_url)
select 'Shopping Bag', 'BAG-50', null, 50, 500, null, '/products/bag.svg'
where not exists (
  select 1 from public.products where sku = 'BAG-50'
);
