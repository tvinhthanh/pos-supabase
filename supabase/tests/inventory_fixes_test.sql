-- Kho (20261208000100_inventory_fixes):
--   hủy / hoàn hết đơn → trả nguyên liệu; khôi phục → trừ lại; hoàn một phần → không đổi kho
--   chi tiền mặt nhập kho / trả nợ NCC → tính vào ca đang mở
--   phiếu điều chỉnh: dấu khớp loại; phiếu nhập không được trùng nguyên liệu
-- Mọi thay đổi bị rollback ở cuối.
begin;

set search_path = public, extensions, app;

select extensions.plan(16);

create temp table t_ctx as
with org as (
  insert into public.organizations (name, plan_id, isolation_mode, is_active)
  select 'TEST inv org', id, 'shared', true
  from public.subscription_plans where name = 'single_restaurant'
  returning id
), br as (
  insert into public.branches (organization_id, name, is_active)
  select id, 'TEST inv branch', true from org
  returning id, organization_id
)
select br.organization_id as org_id, br.id as branch_id, gen_random_uuid() as owner_id
from br;
grant select on t_ctx to authenticated;

insert into public.subscriptions (organization_id, branch_id, service_code, status, plan, expires_at)
select org_id, branch_id, s, 'active', 'single_restaurant', now() + interval '1 year'
from t_ctx, unnest(array['pos_fb','inventory','cashbook','crm_loyalty']::app.service_code[]) s;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
select owner_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'owner-' || owner_id || '@test.local', '', now(), now(), now(), '{}', '{}'
from t_ctx;

insert into public.profiles (id, organization_id, username, full_name, role, is_active)
select owner_id, org_id, 'owner_' || replace(owner_id::text, '-', ''), 'Test owner', 'owner', true
from t_ctx
on conflict (id) do update set organization_id = excluded.organization_id, role = excluded.role, is_active = true;

insert into public.user_assignments (user_id, organization_id, branch_id, role)
select owner_id, org_id, branch_id, 'owner' from t_ctx;

insert into public.products (organization_id, branch_id, name, price, category)
select org_id, branch_id, 'Gà rán KHO TEST', 50000, 'Gà' from t_ctx;

insert into public.suppliers (organization_id, branch_id, name)
select org_id, branch_id, 'NCC KHO TEST' from t_ctx;

select set_config('request.jwt.claims', jsonb_build_object(
  'sub', owner_id, 'role', 'authenticated',
  'app_metadata', jsonb_build_object('role', 'owner', 'organization_id', org_id,
                                     'branch_ids', jsonb_build_array(branch_id), 'is_active', true)
)::text, true) from t_ctx;
set local role authenticated;

select public.open_shift((select branch_id from t_ctx), 500000, null);

create temp table t_ing as
select (public.create_ingredient((select branch_id from t_ctx),
  '{"name": "Gà KHO TEST", "unit": "g", "opening_stock": 1000, "cost_price": 100}'::jsonb)->>'ingredient_id')::bigint as id;

select public.set_product_recipe(
  (select id from public.products where name = 'Gà rán KHO TEST'),
  jsonb_build_array(jsonb_build_object('ingredient_id', (select id from t_ing), 'quantity', 200)));

create or replace function pg_temp.stock() returns numeric language sql as $$
  select stock from public.ingredients where id = (select id from t_ing)
$$;

-- ---------------------------------------------------------------------------
-- 1. Hoàn kho khi hủy đơn, trừ lại khi khôi phục
-- ---------------------------------------------------------------------------
create temp table t_sale as
select (public.create_sales_order((select branch_id from t_ctx), jsonb_build_object(
  'items', jsonb_build_array(jsonb_build_object(
    'product_id', (select id from public.products where name = 'Gà rán KHO TEST'), 'quantity', 2)),
  'payments', jsonb_build_array(jsonb_build_object('method', 'cash', 'amount', 100000))
))->>'order_id')::bigint as id;

select is(pg_temp.stock(), 600::numeric, 'Bán 2 phần × 200g: kho 1000 → 600');

select public.refund_order((select branch_id from t_ctx), jsonb_build_object(
  'order_id', (select id from t_sale), 'amount', 30000, 'reason', 'Khách trả 1 phần'));
select is(pg_temp.stock(), 600::numeric, 'Hoàn một phần: không đổi kho');

select public.refund_order((select branch_id from t_ctx), jsonb_build_object(
  'order_id', (select id from t_sale), 'amount', 70000, 'reason', 'Hủy đơn'));
select is(pg_temp.stock(), 1000::numeric, 'Hoàn hết: trả 400g về kho');

select is(
  (select sum(quantity_delta) from public.stock_movements
    where reference_type = 'sales_order' and reference_id = (select id from t_sale) and movement_type = 'refund'),
  400::numeric, 'Sổ kho ghi biến động refund +400'
);

select public.restore_order((select branch_id from t_ctx), (select id from t_sale), 'Hủy nhầm');
select is(pg_temp.stock(), 600::numeric, 'Khôi phục đơn: trừ lại 400g');

select public.refund_order((select branch_id from t_ctx), jsonb_build_object(
  'order_id', (select id from t_sale), 'amount', 100000, 'reason', 'Hủy lần 2'));
select is(pg_temp.stock(), 1000::numeric, 'Hủy lại lần 2: trả đúng 400g, không trả trùng');

select is(
  (select sum(quantity_delta) from public.stock_movements where ingredient_id = (select id from t_ing)),
  pg_temp.stock(), 'Tồn kho khớp tổng sổ kho'
);

-- Hết hàng thì không khôi phục được (kho không được âm)
create temp table t_adj as
with a as (
  insert into public.inventory_adjustments (organization_id, branch_id, ingredient_id, quantity_delta, type, reason, status, created_by_id)
  select org_id, branch_id, (select id from t_ing), -1000, 'LOSS', 'Đổ bỏ', 'PENDING', owner_id from t_ctx
  returning id
)
select id from a;
select public.approve_inventory_adjustment((select id from t_adj), true, null);

select throws_ok(
  format('select public.restore_order(%s, %s, %L)', (select branch_id from t_ctx), (select id from t_sale), 'Thử'),
  '22023', null, 'Kho không đủ thì chặn khôi phục, báo rõ'
);
select is(
  (select status::text from public.sales_orders where id = (select id from t_sale)),
  'refunded', 'Khôi phục bị chặn: đơn vẫn là đã hoàn'
);

-- ---------------------------------------------------------------------------
-- 2. Chi tiền mặt nhập kho / trả nợ NCC gắn vào ca đang mở
-- ---------------------------------------------------------------------------
create temp table t_import as
select (public.create_inventory_import((select branch_id from t_ctx), jsonb_build_object(
  'supplier_id', (select id from public.suppliers where name = 'NCC KHO TEST'),
  'items', jsonb_build_array(jsonb_build_object('ingredient_id', (select id from t_ing), 'quantity', 2000, 'unit_price', 120)),
  'paid_amount', 100000, 'payment_method', 'cash'))->>'import_id')::bigint as id;

select is(
  (select shift_id from public.cashbook where reference_type = 'import' and reference_id = (select id from t_import)),
  (select id from public.shifts where branch_id = (select branch_id from t_ctx) and status = 'open'),
  'Phiếu chi nhập kho thuộc ca đang mở'
);

select public.pay_supplier_debt((select branch_id from t_ctx), jsonb_build_object(
  'supplier_id', (select id from public.suppliers where name = 'NCC KHO TEST'),
  'amount', 40000, 'payment_method', 'cash'));

select is(
  (select shift_id from public.cashbook where reference_type = 'supplier_debt' order by id desc limit 1),
  (select id from public.shifts where branch_id = (select branch_id from t_ctx) and status = 'open'),
  'Phiếu chi trả nợ NCC thuộc ca đang mở'
);

-- Két: 500.000 đầu ca + 100.000 bán − 30.000 − 70.000 hoàn + 100.000 khôi phục − 100.000 hủy lại
--      − 100.000 nhập kho − 40.000 trả nợ NCC = 360.000
select is(
  (public.close_shift((select branch_id from t_ctx), 360000, null)->>'difference')::bigint,
  0::bigint, 'Đóng ca: két lý thuyết đã trừ tiền nhập kho và trả nợ NCC'
);

-- ---------------------------------------------------------------------------
-- 3. Phiếu điều chỉnh: dấu khớp loại; phiếu nhập không trùng nguyên liệu
-- ---------------------------------------------------------------------------
select throws_ok(
  format($q$insert into public.inventory_adjustments (organization_id, branch_id, ingredient_id, quantity_delta, type, reason, created_by_id)
            values (%s, %s, %s, 5, 'DAMAGED', 'Hư', %L)$q$,
         (select org_id from t_ctx), (select branch_id from t_ctx), (select id from t_ing), (select owner_id from t_ctx)),
  '23514', null, 'Hư hỏng mà số dương bị chặn'
);

select throws_ok(
  format($q$insert into public.inventory_adjustments (organization_id, branch_id, ingredient_id, quantity_delta, type, reason, created_by_id)
            values (%s, %s, %s, -5, 'FOUND', 'Kiểm', %L)$q$,
         (select org_id from t_ctx), (select branch_id from t_ctx), (select id from t_ing), (select owner_id from t_ctx)),
  '23514', null, 'Kiểm dư mà số âm bị chặn'
);

select lives_ok(
  format($q$insert into public.inventory_adjustments (organization_id, branch_id, ingredient_id, quantity_delta, type, reason, created_by_id)
            values (%s, %s, %s, -5, 'EXPIRED', 'Hết hạn', %L)$q$,
         (select org_id from t_ctx), (select branch_id from t_ctx), (select id from t_ing), (select owner_id from t_ctx)),
  'Hết hạn với số âm hợp lệ'
);

select throws_ok(
  format('select public.create_inventory_import(%s, %L::jsonb)', (select branch_id from t_ctx), jsonb_build_object(
    'items', jsonb_build_array(
      jsonb_build_object('ingredient_id', (select id from t_ing), 'quantity', 10, 'unit_price', 100),
      jsonb_build_object('ingredient_id', (select id from t_ing), 'quantity', 20, 'unit_price', 200)))),
  '22023', null, 'Phiếu nhập trùng nguyên liệu bị chặn'
);

select * from extensions.finish();

rollback;
