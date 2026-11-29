-- Một bàn chỉ có một đơn đang mở, kể cả khi nhiều máy cùng gọi món cho bàn đó:
--   máy 2 "Báo bếp" cho bàn mà máy 1 vừa mở đơn → gộp vào đơn của máy 1
--   máy 2 thanh toán thẳng bàn đang có đơn mở → bị từ chối (phải tải lại bàn)
--   báo bếp ghi trong cùng transaction, không đụng món đã ra
-- Mọi thay đổi bị rollback ở cuối.
begin;

set search_path = public, extensions, app;

select extensions.plan(10);

create temp table t_ctx as
with org as (
  insert into public.organizations (name, plan_id, isolation_mode, is_active)
  select 'TEST table org', id, 'shared', true
  from public.subscription_plans where name = 'single_restaurant'
  returning id
), br as (
  insert into public.branches (organization_id, name, is_active)
  select id, 'TEST table branch', true from org
  returning id, organization_id
)
select br.organization_id as org_id, br.id as branch_id, gen_random_uuid() as staff_id
from br;
grant select on t_ctx to authenticated;

insert into public.subscriptions (organization_id, branch_id, service_code, status, plan, expires_at)
select org_id, branch_id, s, 'active', 'single_restaurant', now() + interval '1 year'
from t_ctx, unnest(array['pos_fb','inventory','cashbook','crm_loyalty']::app.service_code[]) s;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
select staff_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'staff-' || staff_id || '@test.local', '', now(), now(), now(), '{}', '{}'
from t_ctx;

insert into public.profiles (id, organization_id, username, full_name, role, is_active)
select staff_id, org_id, 'staff_' || replace(staff_id::text, '-', ''), 'Test staff', 'staff', true
from t_ctx
on conflict (id) do update set organization_id = excluded.organization_id, role = excluded.role, is_active = true;

insert into public.user_assignments (user_id, organization_id, branch_id, role)
select staff_id, org_id, branch_id, 'staff' from t_ctx;

insert into public.products (organization_id, branch_id, name, price, category)
select org_id, branch_id, 'Gà TEST bàn', 40000, 'Gà' from t_ctx;

insert into public.areas (organization_id, branch_id, name)
select org_id, branch_id, 'Khu TEST' from t_ctx;
insert into public.tables (organization_id, branch_id, area_id, name)
select org_id, branch_id, (select id from public.areas where name = 'Khu TEST' and branch_id = t_ctx.branch_id), 'Bàn TEST 1'
from t_ctx;

create temp table t_ids as
select (select id from public.products where name = 'Gà TEST bàn') as product_id,
       (select id from public.tables where name = 'Bàn TEST 1') as table_id;
grant select on t_ids to authenticated;

create or replace function pg_temp.login() returns void language plpgsql as $$
declare v t_ctx;
begin
  select * into v from t_ctx;
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', v.staff_id,
    'role', 'authenticated',
    'app_metadata', jsonb_build_object('role', 'staff', 'organization_id', v.org_id,
                                       'branch_ids', jsonb_build_array(v.branch_id), 'is_active', true)
  )::text, true);
end $$;
grant execute on function pg_temp.login() to authenticated;

-- Payload "Báo bếp" cho bàn TEST 1, n phần gà
create or replace function pg_temp.kitchen_payload(n int) returns jsonb language sql as $$
  select jsonb_build_object(
    'items', jsonb_build_array(jsonb_build_object('product_id', (select product_id from t_ids), 'quantity', n)),
    'payments', '[]'::jsonb,
    'table_id', (select table_id from t_ids),
    'status', 'draft',
    'send_to_kitchen', true
  )
$$;
grant execute on function pg_temp.kitchen_payload(int) to authenticated;

select pg_temp.login();
set local role authenticated;

select lives_ok(
  format('select public.open_shift(%s, 0, null)', (select branch_id from t_ctx)),
  'Mở ca'
);

-- Máy 1 báo bếp 1 phần cho bàn trống
create temp table t_first as
select public.create_sales_order((select branch_id from t_ctx), pg_temp.kitchen_payload(1)) as r;

select is(
  (select status::text from public.sales_order_items where order_id = (select (r->>'order_id')::bigint from t_first)),
  'sent_to_kitchen', 'Báo bếp đơn mới: món vào bếp ngay trong cùng transaction'
);

-- Bếp ra món đó
reset role;
update public.sales_order_items set status = 'served'
 where order_id = (select (r->>'order_id')::bigint from t_first);
set local role authenticated;

-- Máy 2 (chưa thấy đơn của máy 1) báo bếp 2 phần cho cùng bàn
create temp table t_second as
select public.create_sales_order((select branch_id from t_ctx), pg_temp.kitchen_payload(2)) as r;

select is(
  (select (r->>'merged_into_order')::bigint from t_second),
  (select (r->>'order_id')::bigint from t_first),
  'Máy 2 báo bếp bàn đang có đơn → gộp vào đơn của máy 1'
);

select is(
  (select count(*)::int from public.sales_orders
    where table_id = (select table_id from t_ids) and status = 'draft'),
  1, 'Bàn vẫn chỉ có 1 đơn đang mở'
);

select is(
  (select sum(quantity)::int from public.sales_order_items
    where order_id = (select (r->>'order_id')::bigint from t_first)),
  3, 'Đơn của bàn có đủ 3 phần từ cả hai máy'
);

select is(
  (select final_amount from public.sales_orders where id = (select (r->>'order_id')::bigint from t_first)),
  120000::bigint, 'Tổng tiền tính lại trên toàn bộ món của bàn'
);

select is(
  (select count(*)::int from public.sales_order_items
    where order_id = (select (r->>'order_id')::bigint from t_first) and status = 'served'),
  1, 'Món đã ra của máy 1 không bị đổi lại thành đang làm'
);

-- Máy 3 thanh toán thẳng 1 phần cho bàn đang có đơn mở → từ chối
select throws_ok(
  format('select public.create_sales_order(%s, %L::jsonb)', (select branch_id from t_ctx), jsonb_build_object(
    'items', jsonb_build_array(jsonb_build_object('product_id', (select product_id from t_ids), 'quantity', 1)),
    'payments', jsonb_build_array(jsonb_build_object('method', 'cash', 'amount', 40000)),
    'table_id', (select table_id from t_ids),
    'status', 'completed')),
  '22023', null, 'Thanh toán thẳng bàn đang có đơn mở bị từ chối'
);

-- Thanh toán đúng đơn của bàn → bàn trống, lần gọi sau tạo đơn mới
select lives_ok(
  format('select public.complete_draft_order(%s, %s, %L::jsonb)',
    (select branch_id from t_ctx), (select (r->>'order_id')::bigint from t_first),
    jsonb_build_object('items', '[]'::jsonb, 'status', 'completed',
      'payments', jsonb_build_array(jsonb_build_object('method', 'cash', 'amount', 120000)))),
  'Thanh toán đơn của bàn'
);

create temp table t_next as
select public.create_sales_order((select branch_id from t_ctx), pg_temp.kitchen_payload(1)) as r;

select isnt(
  (select (r->>'order_id')::bigint from t_next),
  (select (r->>'order_id')::bigint from t_first),
  'Bàn đã thanh toán → lần gọi món sau mở đơn mới'
);

select * from finish();
rollback;
