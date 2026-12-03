-- Store the agreed floor independently of the catalog and the unit rate.
ALTER TABLE public.estimate_items
  ADD COLUMN minimum_price numeric(12,2) CHECK (minimum_price >= 0);

CREATE OR REPLACE FUNCTION public.save_estimate_atomic(
  p_estimate_id uuid,
  p_company_id uuid,
  p_expected_updated_at timestamptz,
  p_header jsonb,
  p_sections jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_sent_at            timestamptz;
  v_client_response     text;
  v_is_current          boolean;
  v_project_id          uuid;
  v_previous_total      numeric;
  v_locked_updated_at   timestamptz;
  v_has_signature       boolean;
  v_new_updated_at      timestamptz;
  v_project_total       numeric;
  v_section             jsonb;
  v_item                jsonb;
  v_section_id          uuid;
  v_item_id             uuid;
  v_section_is_new      boolean;
  v_item_idx            integer;
  v_item_sort_order     integer;
  v_incoming_section_ids uuid[] := '{}';
  v_incoming_item_ids    uuid[];
  v_id_map               jsonb := '{}'::jsonb;
BEGIN
  -- Step 1: row lock + snapshot. FOR UPDATE serializes concurrent saves on
  -- this estimate (a second caller blocks here until the first's transaction
  -- commits or rolls back, then re-reads the LATEST committed row via
  -- EvalPlanQual) — so v_locked_updated_at below is always the locked
  -- snapshot's value, never a stale read racing a concurrent writer.
  SELECT sent_at, client_response, is_current, project_id, total, updated_at
    INTO v_sent_at, v_client_response, v_is_current, v_project_id, v_previous_total, v_locked_updated_at
    FROM public.estimates
    WHERE id = p_estimate_id
    FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'estimate_not_found' USING ERRCODE = 'P0004';
  END IF;

  -- Step 1b: the company the caller acts for must own this estimate. Every
  -- child row below is written with p_company_id; RLS alone would accept a
  -- member of two companies tagging children with the other company's id.
  IF NOT EXISTS (
    SELECT 1 FROM public.estimates WHERE id = p_estimate_id AND company_id = p_company_id
  ) THEN
    RAISE EXCEPTION 'estimate_foreign_row' USING ERRCODE = 'P0021';
  END IF;

  -- Step 2: freeze-on-send/sign guard (TRUST-02 semantics, now enforced
  -- INSIDE the transaction instead of via a separate pre-UPDATE SELECT that
  -- races the write it's guarding). Signed-but-unresponded window: an
  -- estimate_signatures row can exist even when sent_at/client_response are
  -- still both null (app/api/estimates/[id]/sign/route.ts inserts the
  -- signature before calling respondToEstimate and swallows a respond
  -- failure) — so the signature-existence check is required in ADDITION to
  -- the sent_at/client_response check, not redundant with it.
  SELECT EXISTS(
    SELECT 1 FROM public.estimate_signatures WHERE estimate_id = p_estimate_id
  ) INTO v_has_signature;

  IF v_has_signature OR v_client_response IS NOT NULL THEN
    RAISE EXCEPTION 'estimate_locked' USING ERRCODE = 'P0001';
  END IF;

  -- Step 3: server-side is_current guard (new — closes B3: previously only
  -- the client's stale editor state stood between a superseded version and a
  -- silent write).
  IF v_is_current IS NOT TRUE THEN
    RAISE EXCEPTION 'estimate_not_current' USING ERRCODE = 'P0003';
  END IF;

  -- Step 4: optimistic-concurrency compare-and-set. p_expected_updated_at is
  -- NULL for non-editor callers (skips the check, matching today's
  -- back-compat `if (estimateData.expectedUpdatedAt)` branch). Compares
  -- against v_locked_updated_at — the value read INSIDE this transaction's
  -- row lock (step 1), not a separately-fetched value that could already be
  -- stale by the time this statement runs.
  IF p_expected_updated_at IS NOT NULL AND v_locked_updated_at <> p_expected_updated_at THEN
    RAISE EXCEPTION 'estimate_conflict' USING ERRCODE = 'P0002';
  END IF;

  -- Step 5: header UPDATE. updated_at is DELIBERATELY OMITTED — the
  -- trg_estimates_set_updated_at trigger (20260717000005) owns it, firing on
  -- this exact UPDATE. presentation_settings uses the jsonb `->` accessor
  -- (not `->>`) so a JSON null value round-trips correctly.
  UPDATE public.estimates
  SET
    summary             = p_header->>'summary',
    notes                = p_header->>'notes',
    timeline             = p_header->>'timeline',
    payment_terms        = p_header->>'payment_terms',
    warranty_terms       = p_header->>'warranty_terms',
    discount_type        = p_header->>'discount_type',
    discount_value       = (p_header->>'discount_value')::numeric,
    discount_amount      = (p_header->>'discount_amount')::numeric,
    estimate_date        = (p_header->>'estimate_date')::date,
    estimate_number      = p_header->>'estimate_number',
    tax_rate             = (p_header->>'tax_rate')::numeric,
    tax_amount           = (p_header->>'tax_amount')::numeric,
    subtotal             = (p_header->>'subtotal')::numeric,
    total                = (p_header->>'total')::numeric,
    deposit_type         = COALESCE(p_header->>'deposit_type', 'none'),
    deposit_value        = (p_header->>'deposit_value')::numeric,
    balance_due          = (p_header->>'balance_due')::numeric,
    presentation_settings = p_header->'presentation_settings'
  WHERE id = p_estimate_id
  RETURNING updated_at INTO v_new_updated_at;

  -- Step 6: section/item upsert + orphan deletes, in payload array order.
  -- Reproduces the CURRENT JS semantics exactly: for a NEW section (temp- id)
  -- every one of its items is unconditionally INSERTed (mirrors
  -- lib/actions/estimate.ts's "Insert items for new section" branch, which
  -- never checks isNewItem on an item belonging to a brand-new section); for
  -- an EXISTING section, each item is checked individually (temp- -> INSERT,
  -- real id -> UPDATE).
  --
  -- sort_order asymmetry (load-bearing, verified against the current JS
  -- byte-for-byte): a NEW section's items are inserted with sort_order = the
  -- item's POSITIONAL INDEX in the payload array (`section.items.map((item,
  -- idx) => ({ ..., sort_order: idx }))` — the client-sent item.sort_order is
  -- IGNORED for a brand-new section's items). An EXISTING section's items
  -- (whether newly inserted into it or updated) use the client-supplied
  -- item.sort_order verbatim. v_item_idx reproduces the array-index counter.
  FOR v_section IN SELECT * FROM jsonb_array_elements(p_sections)
  LOOP
    v_section_is_new := (v_section->>'id') LIKE 'temp-%';
    v_item_idx := 0;

    IF v_section_is_new THEN
      INSERT INTO public.estimate_sections (estimate_id, company_id, title, sort_order, subtotal)
      VALUES (
        p_estimate_id, p_company_id, v_section->>'title',
        (v_section->>'sort_order')::integer, (v_section->>'subtotal')::numeric
      )
      RETURNING id INTO v_section_id;

      v_id_map := v_id_map || jsonb_build_object(v_section->>'id', v_section_id::text);
    ELSE
      v_section_id := (v_section->>'id')::uuid;

      UPDATE public.estimate_sections
      SET title = v_section->>'title',
          sort_order = (v_section->>'sort_order')::integer,
          subtotal = (v_section->>'subtotal')::numeric
      WHERE id = v_section_id
        AND estimate_id = p_estimate_id;

      -- A section id that exists but belongs to ANOTHER estimate is refused:
      -- without this, a payload carrying a locked or signed estimate's section
      -- ids would rewrite that estimate's rows (the lock guard above only
      -- inspects p_estimate_id) and the orphan-item delete below would empty
      -- its sections. A section id that no longer exists at all keeps the old
      -- behaviour (the UPDATE matches nothing).
      IF NOT FOUND AND EXISTS (
        SELECT 1 FROM public.estimate_sections WHERE id = v_section_id
      ) THEN
        RAISE EXCEPTION 'estimate_foreign_row' USING ERRCODE = 'P0021';
      END IF;
    END IF;

    v_incoming_section_ids := v_incoming_section_ids || v_section_id;
    v_incoming_item_ids := '{}';

    FOR v_item IN SELECT * FROM jsonb_array_elements(COALESCE(v_section->'items', '[]'::jsonb))
    LOOP
      -- sort_order asymmetry (see comment above the outer loop): a brand-new
      -- section's items get the positional array index; an existing
      -- section's items (new or updated) get the client-supplied value.
      v_item_sort_order := CASE
        WHEN v_section_is_new THEN v_item_idx
        ELSE (v_item->>'sort_order')::integer
      END;

      IF v_section_is_new OR (v_item->>'id') LIKE 'temp-%' THEN
        INSERT INTO public.estimate_items (
          section_id, company_id, description, quantity, unit, unit_price, total,
          sort_order, price_source, taxable, tax_category, discount, cost, markup_pct, minimum_price
        ) VALUES (
          v_section_id, p_company_id, v_item->>'description', (v_item->>'quantity')::numeric,
          v_item->>'unit', (v_item->>'unit_price')::numeric, (v_item->>'total')::numeric,
          v_item_sort_order, v_item->>'price_source',
          COALESCE((v_item->>'taxable')::boolean, true), v_item->>'tax_category',
          COALESCE((v_item->>'discount')::numeric, 0), (v_item->>'cost')::numeric,
          (v_item->>'markup_pct')::numeric, (v_item->>'minimum_price')::numeric
        )
        RETURNING id INTO v_item_id;

        v_id_map := v_id_map || jsonb_build_object(v_item->>'id', v_item_id::text);
      ELSE
        v_item_id := (v_item->>'id')::uuid;

        UPDATE public.estimate_items
        SET description  = v_item->>'description',
            quantity      = (v_item->>'quantity')::numeric,
            unit          = v_item->>'unit',
            unit_price    = (v_item->>'unit_price')::numeric,
            total         = (v_item->>'total')::numeric,
            sort_order    = v_item_sort_order,
            price_source  = v_item->>'price_source',
            taxable       = COALESCE((v_item->>'taxable')::boolean, true),
            tax_category  = v_item->>'tax_category',
            discount      = COALESCE((v_item->>'discount')::numeric, 0),
            cost          = (v_item->>'cost')::numeric,
            markup_pct    = (v_item->>'markup_pct')::numeric,
            minimum_price = (v_item->>'minimum_price')::numeric
        WHERE id = v_item_id
          AND section_id = v_section_id;

        -- Same rule for items: an item id that exists under another section
        -- (of this or any other estimate) is refused; a vanished id keeps the
        -- old no-op behaviour. The editor never moves an item between
        -- sections (REORDER_ITEMS is per section; refine merges per section).
        IF NOT FOUND AND EXISTS (
          SELECT 1 FROM public.estimate_items WHERE id = v_item_id
        ) THEN
          RAISE EXCEPTION 'estimate_foreign_row' USING ERRCODE = 'P0021';
        END IF;
      END IF;

      v_incoming_item_ids := v_incoming_item_ids || v_item_id;
      v_item_idx := v_item_idx + 1;
    END LOOP;

    -- Per-section orphan item delete. `<> ALL(array)` (NOT `NOT IN (...)`) is
    -- load-bearing: an empty v_incoming_item_ids ('{}') makes `id <> ALL('{}')`
    -- evaluate to TRUE for every row (deletes everything left in the
    -- section), exactly reproducing today's JS behavior when a kept section
    -- is emptied of all items. A `NOT IN ('{}')`-style empty-list comparison
    -- would instead evaluate to NULL/false for every row and silently
    -- SUPPRESS the delete (Opus nit #6).
    DELETE FROM public.estimate_items
    WHERE section_id = v_section_id
      AND id <> ALL(v_incoming_item_ids);
  END LOOP;

  -- Estimate-level orphan section delete (items cascade via FK ON DELETE
  -- CASCADE — no separate item cleanup needed here). Same `<> ALL(array)`
  -- empty-list discipline as above: an estimate saved with zero sections
  -- deletes every existing section.
  DELETE FROM public.estimate_sections
  WHERE estimate_id = p_estimate_id
    AND id <> ALL(v_incoming_section_ids);

  -- Step 7: project total (persist-only — v_project_total is the SAME
  -- already-computed p_header->>'total' the header UPDATE just wrote, not a
  -- recomputation).
  v_project_total := (p_header->>'total')::numeric;

  IF v_project_id IS NOT NULL THEN
    UPDATE public.projects SET total = v_project_total WHERE id = v_project_id;
  END IF;

  -- Step 7b: re-read the version token. The header UPDATE in step 5 restamps
  -- updated_at only when a header column changed; a save that edits ONLY
  -- sections or items is stamped afterwards by the child-row triggers
  -- (20261121130000), so the value captured in step 5 can already be stale.
  -- Returning the final value keeps the editor's compare-and-set token equal to
  -- the row, so its next save does not see a false conflict.
  SELECT updated_at INTO v_new_updated_at FROM public.estimates WHERE id = p_estimate_id;

  -- Step 8: return the new version token, the id remap for every newly
  -- inserted section/item, and the totals/ids the caller needs WITHOUT a
  -- re-fetch (project_id + previous_total replace the pre-UPDATE SELECT this
  -- function's transactional guard makes obsolete — the calling action's
  -- post-RPC estimate_updated activity insert has a NOT-NULL project_id and
  -- needs both for its total_delta + revalidatePath).
  RETURN jsonb_build_object(
    'updated_at', v_new_updated_at,
    'project_total', v_project_total,
    'project_id', v_project_id,
    'previous_total', v_previous_total,
    'id_map', v_id_map
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.save_estimate_atomic(uuid, uuid, timestamptz, jsonb, jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.whatsapp_commit_estimate_item_edit(
  p_command_id uuid, p_attempt_id uuid, p_expected_updated_at timestamptz, p_operation text,
  p_section_id uuid, p_item jsonb, p_totals jsonb, p_sections jsonb, p_items jsonb
) RETURNS void LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_command public.whatsapp_estimate_commands%ROWTYPE;
  v_item_id uuid := (p_item->>'id')::uuid;
  v_count integer;
BEGIN
  v_command := public.whatsapp_require_estimate_command(p_command_id, p_attempt_id, 'edit');
  IF p_expected_updated_at IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.estimates WHERE id = v_command.estimate_id AND updated_at = p_expected_updated_at
  ) THEN
    RAISE EXCEPTION 'whatsapp_estimate_changed';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.estimate_sections WHERE id = p_section_id
    AND estimate_id = v_command.estimate_id AND company_id = v_command.company_id) THEN
    RAISE EXCEPTION 'whatsapp_estimate_changed';
  END IF;

  IF p_operation = 'add' THEN
    INSERT INTO public.estimate_items (id, section_id, company_id, description, quantity, unit,
      unit_price, total, sort_order, price_source)
      VALUES (v_item_id, p_section_id, v_command.company_id, p_item->>'description',
        (p_item->>'quantity')::numeric, NULL, (p_item->>'unit_price')::numeric, 0,
        (p_item->>'sort_order')::integer, NULL);
  ELSIF p_operation = 'update' THEN
    UPDATE public.estimate_items SET description = p_item->>'description', quantity = (p_item->>'quantity')::numeric,
      markup_pct = (p_item->>'markup_pct')::numeric,
      minimum_price = CASE WHEN (p_item->>'manual_price')::boolean THEN NULL ELSE minimum_price END,
      price_source = CASE WHEN (p_item->>'manual_price')::boolean THEN NULL ELSE price_source END
      WHERE id = v_item_id AND section_id = p_section_id AND company_id = v_command.company_id;
  ELSIF p_operation = 'remove' THEN
    DELETE FROM public.estimate_items WHERE id = v_item_id AND section_id = p_section_id AND company_id = v_command.company_id;
  ELSE
    RAISE EXCEPTION 'invalid_whatsapp_estimate_item_operation';
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'whatsapp_estimate_changed'; END IF;

  UPDATE public.estimate_items AS i SET unit_price = payload.unit_price, total = payload.total
    FROM jsonb_to_recordset(p_items) AS payload(id uuid, unit_price numeric, total numeric), public.estimate_sections AS s
    WHERE i.id = payload.id AND i.company_id = v_command.company_id AND s.id = i.section_id
      AND s.company_id = v_command.company_id AND s.estimate_id = v_command.estimate_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> jsonb_array_length(p_items) OR v_count <> (
    SELECT count(*) FROM public.estimate_items i JOIN public.estimate_sections s ON s.id = i.section_id
      WHERE s.estimate_id = v_command.estimate_id
  ) THEN RAISE EXCEPTION 'whatsapp_estimate_changed'; END IF;

  UPDATE public.estimate_sections AS s SET subtotal = payload.subtotal
    FROM jsonb_to_recordset(p_sections) AS payload(id uuid, subtotal numeric)
    WHERE s.id = payload.id AND s.company_id = v_command.company_id AND s.estimate_id = v_command.estimate_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> jsonb_array_length(p_sections) OR v_count <> (
    SELECT count(*) FROM public.estimate_sections WHERE estimate_id = v_command.estimate_id
  ) THEN RAISE EXCEPTION 'whatsapp_estimate_changed'; END IF;

  UPDATE public.estimates SET subtotal = (p_totals->>'subtotal')::numeric,
    discount_amount = (p_totals->>'discount_amount')::numeric, tax_amount = (p_totals->>'tax_amount')::numeric,
    total = (p_totals->>'total')::numeric, balance_due = (p_totals->>'balance_due')::numeric
    WHERE id = v_command.estimate_id AND company_id = v_command.company_id;
  UPDATE public.projects SET total = (p_totals->>'total')::numeric
    WHERE id = v_command.project_id AND company_id = v_command.company_id;
  PERFORM public.whatsapp_finish_estimate_command(p_command_id, p_attempt_id);
END;
$$;
