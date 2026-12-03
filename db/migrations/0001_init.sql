-- Safiri AI store, schema version 1.
--
-- Every collection of DBState (lib/db/store.ts) is one table of rows:
--   id   text primary key   the row's key (usually its "id" field)
--   pos  double precision   the row's place in the in-memory array
--   doc  json               the whole record, byte-for-byte as serialized
--   org_id                   generated from doc->>'orgId', for later queries
-- "json" (not "jsonb") is deliberate: it keeps the exact text and key order,
-- and the audit hash chain is computed over that serialization.
--
-- A new collection needs only a new migration that calls
--   select safiri_create_collection('<DBState key>', '<table>'[, '<key field>']);
-- and EXPECTED_SCHEMA_VERSION bumped in lib/db/postgres/constants.ts.

create table safiri_meta (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

insert into safiri_meta (key, value) values ('next_id', '1'::jsonb);

create table safiri_collections (
  collection text primary key,
  table_name text not null unique,
  key_field text not null default 'id',
  created_at timestamptz not null default now()
);

create function safiri_create_collection(p_collection text, p_table text, p_key_field text default 'id')
returns void
language plpgsql
as $$
begin
  if p_table !~ '^[a-z_][a-z0-9_]{0,50}$' then
    raise exception 'invalid collection table name: %', p_table;
  end if;
  execute format(
    'create table %I (
       id text primary key,
       pos double precision not null,
       doc json not null,
       org_id text generated always as (doc->>''orgId'') stored,
       created_at timestamptz not null default now(),
       updated_at timestamptz not null default now()
     )', p_table);
  execute format('create index %I on %I (org_id)', p_table || '_org_id_idx', p_table);
  insert into safiri_collections (collection, table_name, key_field)
  values (p_collection, p_table, p_key_field);
end;
$$;

select safiri_create_collection('organizations', 'organizations');
select safiri_create_collection('legalEntities', 'legal_entities');
select safiri_create_collection('users', 'users');
select safiri_create_collection('costCentres', 'cost_centres');
select safiri_create_collection('approvalFlows', 'approval_flows');
select safiri_create_collection('trips', 'trips');
select safiri_create_collection('receipts', 'receipts');
select safiri_create_collection('vatInvoices', 'vat_invoices');
select safiri_create_collection('aiTasks', 'ai_tasks');
select safiri_create_collection('aiAgentRuns', 'ai_agent_runs');
select safiri_create_collection('auditLog', 'audit_log');
select safiri_create_collection('onBehalfGrants', 'on_behalf_grants');
select safiri_create_collection('collectionSessions', 'collection_sessions', 'token');
select safiri_create_collection('credentials', 'user_credentials', 'userId');
select safiri_create_collection('authSessions', 'auth_sessions');

-- The audit log is append-only at the database level: no row may be
-- changed or removed, by the application or by anyone else.
create function safiri_audit_log_append_only()
returns trigger
language plpgsql
as $$
begin
  raise exception 'audit_log is append-only: % is not allowed', tg_op
    using errcode = 'SA001';
end;
$$;

create trigger audit_log_no_update_or_delete
  before update or delete on audit_log
  for each row execute function safiri_audit_log_append_only();

create trigger audit_log_no_truncate
  before truncate on audit_log
  for each statement execute function safiri_audit_log_append_only();
