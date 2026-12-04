-- Apply once in the Supabase SQL editor BEFORE deploying these Python files.
-- No existing records or table columns are changed. Only the service-role backend can call this function.
BEGIN;

CREATE OR REPLACE FUNCTION public.docutrack_book_pickup(
    p_id text, p_uid uuid, p_expected jsonb, p_changes jsonb
) RETURNS SETOF public.requests
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    booking public.requests%ROWTYPE;
    settings public.pickup_settings%ROWTYPE;
    chosen date;
    used integer;
BEGIN
    -- Serialize student bookings across instances before checking the last available slot.
    SELECT * INTO settings FROM public.pickup_settings WHERE id = 1 FOR UPDATE;
    IF NOT FOUND THEN RETURN; END IF;
    SELECT * INTO booking FROM public.requests WHERE id = p_id AND uid = p_uid FOR UPDATE;
    IF NOT FOUND OR booking.status <> 'Ready for pickup' THEN RETURN; END IF;
    IF jsonb_build_object('status', booking.status, 'files', booking.files,
                         'history', booking.history, 'pickup', booking.pickup)
       IS DISTINCT FROM p_expected THEN RETURN; END IF;
    IF p_changes->>'status' IS DISTINCT FROM booking.status THEN RETURN; END IF;
    BEGIN
        chosen := (p_changes->'pickup'->>'date')::date;
    EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
        RETURN;
    END;
    IF chosen IS NULL OR chosen <= (now() AT TIME ZONE 'Asia/Manila')::date THEN RETURN; END IF;
    IF COALESCE(settings.closed, '[]'::jsonb) @> to_jsonb(ARRAY[chosen::text])
       OR NOT (COALESCE(settings.days, '[]'::jsonb) @> jsonb_build_array(EXTRACT(DOW FROM chosen)::integer)
               OR COALESCE(settings.extra, '[]'::jsonb) @> to_jsonb(ARRAY[chosen::text])) THEN
        RETURN;
    END IF;
    SELECT count(*) INTO used FROM public.requests
      WHERE status = 'Ready for pickup' AND id <> p_id AND pickup->>'date' = chosen::text;
    IF settings."limit" IS NULL OR used >= settings."limit" THEN RETURN; END IF;

    RETURN QUERY UPDATE public.requests AS r SET
        pickup = jsonb_build_object('date', chosen::text, 'auto', false,
                                   'at', floor(EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint),
        status = booking.status,
        history = p_changes->'history', files = p_changes->'files',
        purpose = COALESCE(p_changes->>'purpose', booking.purpose),
        copies = COALESCE((p_changes->>'copies')::integer, booking.copies)
      WHERE r.id = p_id AND r.uid = p_uid RETURNING r.*;
END;
$$;

REVOKE ALL ON FUNCTION public.docutrack_book_pickup(text, uuid, jsonb, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.docutrack_book_pickup(text, uuid, jsonb, jsonb) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.docutrack_book_pickup(text, uuid, jsonb, jsonb) TO service_role;

-- Registrar assignments use normal table updates. Share the same capacity lock with those writes.
CREATE OR REPLACE FUNCTION public.docutrack_pickup_capacity_guard()
RETURNS trigger LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    capacity integer;
    used integer;
BEGIN
    IF NEW.status <> 'Ready for pickup' OR NEW.pickup->>'date' IS NULL THEN RETURN NEW; END IF;
    IF TG_OP = 'UPDATE' THEN
        IF OLD.status = 'Ready for pickup' AND OLD.pickup->>'date' = NEW.pickup->>'date' THEN
            RETURN NEW;
        END IF;
    END IF;
    SELECT "limit" INTO capacity FROM public.pickup_settings WHERE id = 1 FOR UPDATE;
    SELECT count(*) INTO used FROM public.requests
      WHERE status = 'Ready for pickup' AND id <> NEW.id
        AND pickup->>'date' = NEW.pickup->>'date';
    IF capacity IS NULL OR used >= capacity THEN
        RAISE EXCEPTION 'Pickup date is full. Choose another day.' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS docutrack_pickup_capacity ON public.requests;
CREATE TRIGGER docutrack_pickup_capacity
BEFORE INSERT OR UPDATE OF status, pickup ON public.requests
FOR EACH ROW EXECUTE FUNCTION public.docutrack_pickup_capacity_guard();

COMMIT;
NOTIFY pgrst, 'reload schema';
