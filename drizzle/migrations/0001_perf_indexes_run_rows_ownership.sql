CREATE INDEX IF NOT EXISTS attribution_run_rows_run_match_id_idx ON public.attribution_run_rows (run_id, match_type, id);
CREATE INDEX IF NOT EXISTS creator_ownership_country_id_idx ON public.creator_ownership (country, id);
ANALYZE public.attribution_run_rows;
ANALYZE public.creator_ownership;