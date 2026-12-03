-- Existing PostgREST installations can grant EXECUTE directly to anon
-- through default privileges, independently of PostgreSQL's PUBLIC grant.
REVOKE EXECUTE ON FUNCTION public.adjust_price_book_folder(uuid, uuid, numeric) FROM anon;
