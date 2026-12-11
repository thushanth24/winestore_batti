ALTER TABLE public.day_closing_cash ADD COLUMN drawer_pay_ins jsonb;

CREATE FUNCTION public.save_counted_day_cash(p_date date, p_notes jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_cash numeric;
  v_pay_in numeric;
  v_drawers jsonb;
  v_valid boolean;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active
    AND role IN ('manager','admin','super_admin')) THEN
    RAISE EXCEPTION 'Only management can record closing cash' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  IF jsonb_typeof(p_notes) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Enter drawer pay-in amounts'; END IF;

  WITH sessions AS (
    SELECT s.id, s.closed_at, c.counted_cash,
      (SELECT coalesce(sum(key::numeric * value::numeric), 0)
       FROM jsonb_each_text(c.counts) WHERE key::numeric <= 10) AS coins,
      CASE WHEN jsonb_typeof(p_notes->s.id::text) = 'number'
        THEN (p_notes->>s.id::text)::numeric END AS notes
    FROM public.cashier_sessions s
    LEFT JOIN public.day_closing_drawer_counts c ON c.session_id = s.id
    WHERE COALESCE(s.closed_at, s.opened_at) >= p_date::timestamp AT TIME ZONE 'Asia/Colombo'
      AND COALESCE(s.closed_at, s.opened_at) < (p_date + 1)::timestamp AT TIME ZONE 'Asia/Colombo'
  )
  SELECT sum(counted_cash), sum(coins + notes),
    jsonb_object_agg(id, jsonb_build_object('coins', coins, 'notes', notes, 'total', coins + notes)),
    count(*) = (SELECT count(*) FROM jsonb_object_keys(p_notes)) AND
      bool_and(closed_at IS NOT NULL AND counted_cash IS NOT NULL AND notes IS NOT NULL
        AND notes >= 0 AND notes = round(notes, 2) AND notes + coins <= counted_cash)
  INTO v_cash, v_pay_in, v_drawers, v_valid FROM sessions;

  IF v_valid IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Count every closed drawer and keep each pay-in within its counted cash';
  END IF;

  PERFORM public.save_day_closing_cash(p_date, v_cash - v_pay_in, v_pay_in);
  UPDATE public.day_closing_cash SET drawer_pay_ins = v_drawers WHERE business_date = p_date;
END;
$$;

CREATE OR REPLACE FUNCTION public.save_day_closing_cash(p_date date, p_safe_cash numeric, p_next_day_pay_in numeric)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active
    AND role IN ('manager','admin','super_admin')) THEN
    RAISE EXCEPTION 'Only management can record closing cash' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('regal-wine-business-day', 0));
  IF p_date IS NULL OR p_date > (now() AT TIME ZONE 'Asia/Colombo')::date OR EXISTS (
    SELECT 1 FROM public.business_day_closures WHERE business_date = p_date
  ) THEN
    RAISE EXCEPTION 'Closing cash can only be saved for an open business date that has started';
  END IF;
  INSERT INTO public.day_closing_cash (business_date, safe_cash, next_day_pay_in)
  VALUES (p_date, p_safe_cash, p_next_day_pay_in)
  ON CONFLICT (business_date) DO UPDATE SET
    safe_cash = excluded.safe_cash, next_day_pay_in = excluded.next_day_pay_in, drawer_pay_ins = NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_day_closing_report(p_date date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE snapshot jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active
    AND role IN ('manager','admin','super_admin')) THEN
    RAISE EXCEPTION 'Only management can view day closing reports' USING ERRCODE = '42501';
  END IF;
  SELECT report INTO snapshot FROM public.day_closing_report_snapshots WHERE business_date = p_date;
  RETURN COALESCE(snapshot, public.build_day_closing_report(p_date))
    || jsonb_build_object('snapshot', snapshot IS NOT NULL, 'drawer_pay_ins',
      (SELECT drawer_pay_ins FROM public.day_closing_cash WHERE business_date = p_date));
END;
$$;

CREATE TABLE public.manager_cash_ledger (
  id uuid PRIMARY KEY,
  entry_date date NOT NULL,
  category text NOT NULL,
  description text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('opening','debit','credit')),
  amount numeric(14,2) NOT NULL,
  recorded_by uuid NOT NULL REFERENCES public.profiles(id),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CHECK (kind = 'opening' OR amount > 0)
);
CREATE UNIQUE INDEX manager_cash_ledger_opening ON public.manager_cash_ledger(category) WHERE kind = 'opening';
CREATE INDEX manager_cash_ledger_history ON public.manager_cash_ledger(category, entry_date, recorded_at, id);
ALTER TABLE public.manager_cash_ledger ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.manager_cash_ledger FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.record_manager_cash_ledger(p_id uuid, p_date date, p_category text, p_description text,
  p_kind text, p_amount numeric) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_category text := upper(btrim(p_category)); v_description text := btrim(p_description);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active
    AND role IN ('manager','admin','super_admin')) THEN
    RAISE EXCEPTION 'Only management can record cash ledger entries' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR p_date IS NULL OR p_date > (now() AT TIME ZONE 'Asia/Colombo')::date
    OR NOT coalesce(length(v_category) BETWEEN 1 AND 80 AND length(v_description) BETWEEN 1 AND 300, false)
    OR NOT coalesce(p_kind IN ('opening','debit','credit') AND abs(p_amount) < 1000000000000
      AND p_amount = round(p_amount,2) AND (p_kind = 'opening' OR p_amount > 0), false) THEN
    RAISE EXCEPTION 'Enter a valid date, category, description and amount';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('manager-cash-ledger:' || v_category, 0));
  IF EXISTS (SELECT 1 FROM public.manager_cash_ledger WHERE id = p_id AND entry_date = p_date AND category = v_category
    AND description = v_description AND kind = p_kind AND amount = p_amount) THEN RETURN; END IF;
  IF EXISTS (
    SELECT 1 FROM public.manager_cash_ledger WHERE category = v_category AND
      ((p_kind = 'opening' AND (kind = 'opening' OR entry_date < p_date)) OR
       (p_kind <> 'opening' AND kind = 'opening' AND entry_date > p_date))
  ) THEN RAISE EXCEPTION 'The opening balance must be dated on or before the first entry and recorded once'; END IF;
  INSERT INTO public.manager_cash_ledger(id, entry_date, category, description, kind, amount, recorded_by)
  VALUES (p_id, p_date, v_category, v_description, p_kind, p_amount, auth.uid());
END;
$$;

CREATE FUNCTION public.get_manager_cash_ledger(p_category text, p_from date, p_to date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE ledger jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_active
    AND role IN ('manager','admin','super_admin')) THEN
    RAISE EXCEPTION 'Only management can view the cash ledger' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN RAISE EXCEPTION 'Select a valid date range'; END IF;
  WITH entries AS (
    SELECT id, entry_date, description, kind, amount,
      sum(CASE WHEN kind = 'debit' THEN -amount ELSE amount END)
        OVER (ORDER BY entry_date, (kind <> 'opening'), recorded_at, id) AS balance,
      row_number() OVER (ORDER BY entry_date, (kind <> 'opening'), recorded_at, id) AS sequence
    FROM public.manager_cash_ledger WHERE category = upper(btrim(p_category)) AND entry_date <= p_to
  )
  SELECT jsonb_build_object(
    'opening', coalesce((SELECT balance FROM entries WHERE entry_date < p_from ORDER BY sequence DESC LIMIT 1), 0),
    'rows', coalesce((SELECT jsonb_agg(to_jsonb(entries) - 'sequence' ORDER BY sequence) FROM entries WHERE entry_date >= p_from),'[]'::jsonb),
    'categories', coalesce((SELECT jsonb_agg(category ORDER BY category) FROM (SELECT DISTINCT category FROM public.manager_cash_ledger) c),'[]'::jsonb)
  ) INTO ledger;
  RETURN ledger;
END;
$$;

REVOKE ALL ON FUNCTION public.save_counted_day_cash(date,jsonb),
  public.record_manager_cash_ledger(uuid,date,text,text,text,numeric), public.get_manager_cash_ledger(text,date,date)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_counted_day_cash(date,jsonb),
  public.record_manager_cash_ledger(uuid,date,text,text,text,numeric), public.get_manager_cash_ledger(text,date,date)
  TO authenticated;

CREATE FUNCTION public.clear_changed_drawer_pay_ins() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE public.day_closing_cash SET safe_cash = NULL, next_day_pay_in = NULL, drawer_pay_ins = NULL
  WHERE drawer_pay_ins ? NEW.session_id::text
    AND NOT EXISTS (SELECT 1 FROM public.business_day_closures WHERE business_date = day_closing_cash.business_date);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.clear_changed_drawer_pay_ins() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER clear_drawer_pay_ins_after_count
  AFTER INSERT OR UPDATE OF counts ON public.day_closing_drawer_counts
  FOR EACH ROW EXECUTE FUNCTION public.clear_changed_drawer_pay_ins();
