BEGIN;

CREATE FUNCTION public.check_saved_purchase_printed_amounts()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  printed_input text := btrim(coalesce(NEW.data->>'printedTotal', ''));
  printed_total numeric;
  printed_vat numeric;
  calculated_vat numeric;
BEGIN
  IF printed_input = '' THEN RETURN NEW; END IF;
  IF printed_input !~ '^([0-9]+([.][0-9]{0,2})?|[.][0-9]{1,2})$' THEN
    RAISE EXCEPTION 'Enter a valid printed invoice total';
  END IF;

  printed_total := printed_input::numeric;
  -- The printed total includes the standard 18% purchase VAT.
  printed_vat := round(printed_total * 18 / 118, 2);
  SELECT coalesce(sum((item->>'vat_amount')::numeric), 0)
  INTO calculated_vat
  FROM jsonb_array_elements(NEW.saved_invoice->'items') AS lines(item);

  IF printed_total IS DISTINCT FROM (NEW.saved_invoice->>'total')::numeric
    OR printed_vat IS DISTINCT FROM calculated_vat THEN
    RAISE EXCEPTION 'The printed invoice total and VAT must match the calculated amounts before saving the invoice';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.check_saved_purchase_printed_amounts() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER check_saved_purchase_printed_amounts
BEFORE INSERT OR UPDATE OF saved_invoice ON public.purchase_grn_drafts
FOR EACH ROW WHEN (NEW.saved_invoice IS NOT NULL)
EXECUTE FUNCTION public.check_saved_purchase_printed_amounts();

COMMIT;
