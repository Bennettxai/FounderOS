-- FounderOS one box (W15-12): the extensions the migrations need, created
-- once by the superuser on an empty volume, so the server's migrator never
-- needs to create one. Runs in POSTGRES_DB (founderos).
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
