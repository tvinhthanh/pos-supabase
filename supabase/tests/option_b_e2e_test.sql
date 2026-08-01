begin;

select plan(14);

do $$
declare
  v_user_id uuid := '11111111-1111-1111-1111-111111111111';
  v_org_id bigint := 1;
  v_branch_id bigint := 1;
begin
  insert into auth.users (
    id, aud, role, email, encrypted_password,
    email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at,
    is_sso_user, is_anonymous
  ) values (
    v_user_id, 'authenticated', 'authenticated', 'owner@pos.local', crypt('ownerpassword', gen_salt('bf')),
    now(),
    '{}'::jsonb, jsonb_build_object('username', 'owner', 'full_name', 'Chu quan'),
    now(), now(),
    false, false
  )
  on conflict (id) do nothing;

  update public.profiles
     set username = 'owner',
         full_name = 'Chu quan',
         is_active = true,
         role = 'owner',
         organization_id = v_org_id,
         branch_id = v_branch_id
   where id = v_user_id;

  insert into public.user_assignments (user_id, organization_id, branch_id, role)
  values (v_user_id, v_org_id, null, 'owner')
  on conflict (user_id, organization_id, (coalesce(branch_id, -1))) do update
    set role = excluded.role;

  perform set_config(
    'request.jwt.claims',
    jsonb_build_object(
      'sub', v_user_id,
      'role', 'authenticated',
      'app_metadata', jsonb_build_object(
        'role', 'owner',
        'organization_id', v_org_id,
        'branch_id', v_branch_id,
        'branch_ids', jsonb_build_array(v_branch_id),
        'is_active', true
      )
    )::text,
    true
  );
end $$;

set local role authenticated;

select ok(exists(select 1 from public.branches where id = 1), 'owner can read seeded branch through RLS');

select public.open_shift(1, 100000, 'E2E open shift') as open_shift_result \gset
select ok((:'open_shift_result'::jsonb->>'shift_id')::bigint > 0, 'open_shift returns shift_id');

insert into public.ingredients (
  organization_id, branch_id, name, unit, min_stock
) values (
  1, 1, 'E2E Coffee Beans', 'g', 100
) returning id as ingredient_id \gset

insert into public.products (
  organization_id, branch_id, name, price, category
) values (
  1, 1, 'E2E Americano', 30000, 'Coffee'
) returning id as product_id \gset

insert into public.product_recipes (product_id, ingredient_id, quantity)
values (:'product_id', :'ingredient_id', 20);

select public.create_inventory_import(
  1,
  jsonb_build_object(
    'supplier_id', null,
    'paid_amount', 100000,
    'payment_method', 'cash',
    'items', jsonb_build_array(jsonb_build_object(
      'ingredient_id', :'ingredient_id'::bigint,
      'quantity', 1000,
      'unit_price', 100
    ))
  )
) as import_result \gset

select is((:'import_result'::jsonb->>'total_amount')::bigint, 100000::bigint, 'inventory import total amount is correct');
select is((select stock::numeric from public.ingredients where id = :'ingredient_id'), 1000::numeric, 'inventory import increases stock');

select public.create_sales_order(
  1,
  jsonb_build_object(
    'items', jsonb_build_array(jsonb_build_object('product_id', :'product_id'::bigint, 'quantity', 2)),
    'payments', jsonb_build_array(jsonb_build_object('method', 'cash', 'amount', 60000, 'transaction_ref', null)),
    'customer_id', null,
    'voucher_code', null,
    'points_to_redeem', 0,
    'table_id', null,
    'status', 'completed',
    'offline_ref', 'e2e-order-1'
  )
) as order_result \gset

select ok((:'order_result'::jsonb->>'order_id')::bigint > 0, 'create_sales_order returns order_id');
select is((:'order_result'::jsonb->>'final_amount')::bigint, 60000::bigint, 'create_sales_order final amount is correct');
select is((select stock::numeric from public.ingredients where id = :'ingredient_id'), 960::numeric, 'sale decrements recipe stock');
select is((select count(*)::int from public.cashbook where reference_type = 'sales_order'), 1, 'sale writes cashbook income');
select is((select count(*)::int from public.stock_movements where reference_type = 'sales_order'), 1, 'sale writes stock movement');

select public.create_expense(
  1,
  jsonb_build_object(
    'category_id', (select id from public.expense_categories where branch_id = 1 and code = 'operations' limit 1),
    'sub_category', 'E2E',
    'amount', 10000,
    'payment_method', 'cash',
    'description', 'E2E expense'
  )
) as expense_result \gset

select ok((:'expense_result'::jsonb->>'expense_id')::bigint > 0, 'create_expense returns expense_id');
select is((select count(*)::int from public.cashbook where reference_type = 'expense'), 1, 'expense writes cashbook outcome');

select public.refund_order(
  1,
  jsonb_build_object(
    'order_id', (:'order_result'::jsonb->>'order_id')::bigint,
    'payment_id', null,
    'amount', 30000,
    'reason', 'E2E refund'
  )
) as refund_result \gset

select ok((:'refund_result'::jsonb->>'refund_id')::bigint > 0, 'refund_order returns refund_id');
select is((select status::text from public.sales_orders where id = (:'order_result'::jsonb->>'order_id')::bigint), 'partially_refunded', 'order status becomes partially_refunded');

select public.close_shift(1, 120000, 'E2E close shift') as close_shift_result \gset
select is((:'close_shift_result'::jsonb->>'status'), 'closed', 'close_shift closes shift');

select * from finish();

rollback;
