begin;

set search_path = public, extensions, app;

select extensions.plan(14);
select extensions.skip(
  14,
  'E2E flow mutates auth and business data; run it only against a local reset database with dev seed.'
);
select * from extensions.finish();

rollback;
