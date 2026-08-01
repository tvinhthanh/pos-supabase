-- =============================================================================
-- Seed bootstrap cho mo hinh 1 quan / 1 chi nhanh.
--
-- Cach dung:
--   1. Chay migrations truoc.
--   2. Tao owner trong Supabase Auth.
--   3. Cap nhat bien o block "owner_user" bang UUID auth.users.id cua owner.
--   4. Chay file nay tren database dev/prod lan dau.
--
-- File idempotent: co the chay lai de dam bao org/branch/subscription/default data.
-- =============================================================================

do $$
declare
  v_owner_user_id uuid := null; -- TODO: dien auth.users.id cua owner sau khi tao user
  v_plan_id       bigint;
  v_org_id        bigint;
  v_branch_id     bigint;
  v_area_id       bigint;
  v_owner_exists  boolean;
begin
  insert into public.subscription_plans (
    name, price, max_branches, max_users, service_codes, is_active
  ) values (
    'single_restaurant',
    0,
    1,
    10,
    array[
      'pos_fb'::app.service_code,
      'inventory'::app.service_code,
      'cashbook'::app.service_code,
      'crm_loyalty'::app.service_code
    ],
    true
  )
  on conflict (name) do update set
    price = excluded.price,
    max_branches = excluded.max_branches,
    max_users = excluded.max_users,
    service_codes = excluded.service_codes,
    is_active = true
  returning id into v_plan_id;

  insert into public.organizations (name, plan_id, isolation_mode, is_active)
  select 'Quan mac dinh', v_plan_id, 'shared', true
  where not exists (
    select 1 from public.organizations where name = 'Quan mac dinh'
  );

  select id into v_org_id
  from public.organizations
  where name = 'Quan mac dinh'
  order by id
  limit 1;

  update public.organizations
     set plan_id = v_plan_id,
         is_active = true
   where id = v_org_id;

  insert into public.branches (organization_id, name, address, phone, is_active)
  select v_org_id, 'Chi nhanh chinh', null, null, true
  where not exists (
    select 1
    from public.branches
    where organization_id = v_org_id
      and name = 'Chi nhanh chinh'
  );

  select id into v_branch_id
  from public.branches
  where organization_id = v_org_id
    and name = 'Chi nhanh chinh'
  order by id
  limit 1;

  insert into public.subscriptions (
    organization_id, branch_id, service_code, status, plan, expires_at
  )
  select v_org_id, v_branch_id, service_code, 'active', 'single_restaurant', now() + interval '10 years'
  from unnest(array[
    'pos_fb'::app.service_code,
    'inventory'::app.service_code,
    'cashbook'::app.service_code,
    'crm_loyalty'::app.service_code
  ]) as service_code
  on conflict (organization_id, (coalesce(branch_id, -1)), service_code) do update set
    status = 'active',
    plan = 'single_restaurant',
    expires_at = excluded.expires_at;

  insert into public.areas (organization_id, branch_id, name)
  select v_org_id, v_branch_id, 'Tang 1'
  where not exists (
    select 1
    from public.areas
    where branch_id = v_branch_id
      and name = 'Tang 1'
  );

  select id into v_area_id
  from public.areas
  where branch_id = v_branch_id
    and name = 'Tang 1'
  order by id
  limit 1;

  insert into public.tables (organization_id, branch_id, area_id, name, is_active)
  select v_org_id, v_branch_id, v_area_id, table_name, true
  from unnest(array['Ban 1', 'Ban 2', 'Ban 3', 'Mang ve']) as table_name
  where not exists (
    select 1
    from public.tables t
    where t.branch_id = v_branch_id
      and t.area_id = v_area_id
      and lower(t.name) = lower(table_name)
  );

  insert into public.expense_categories (
    organization_id, branch_id, code, name, sub_categories
  ) values
    (v_org_id, v_branch_id, 'ingredients', 'Nguyen lieu', array['Nhap bo sung', 'Van chuyen']),
    (v_org_id, v_branch_id, 'operations', 'Van hanh', array['Dien', 'Nuoc', 'Internet', 'Thue mat bang']),
    (v_org_id, v_branch_id, 'payroll', 'Nhan su', array['Luong', 'Thuong', 'Phu cap']),
    (v_org_id, v_branch_id, 'marketing', 'Marketing', array['Quang cao', 'Khuyen mai']),
    (v_org_id, v_branch_id, 'others', 'Khac', array['Khac'])
  on conflict (branch_id, code) do update set
    name = excluded.name,
    sub_categories = excluded.sub_categories;

  insert into public.approval_rules (
    organization_id, branch_id, action_type,
    auto_approve_under, manager_approve_above, owner_approve_above, is_enabled
  ) values
    (v_org_id, v_branch_id, 'refund', 100000, 100000, 500000, true),
    (v_org_id, v_branch_id, 'opex_limit', 200000, 200000, 1000000, true),
    (v_org_id, v_branch_id, 'price_change', null, 0, 500000, true),
    (v_org_id, v_branch_id, 'inventory_adjustment', 100000, 100000, 500000, true),
    (v_org_id, v_branch_id, 'kitchen_cancel', 100000, 100000, 500000, true)
  on conflict (branch_id, action_type) do update set
    auto_approve_under = excluded.auto_approve_under,
    manager_approve_above = excluded.manager_approve_above,
    owner_approve_above = excluded.owner_approve_above,
    is_enabled = excluded.is_enabled;

  if v_owner_user_id is not null then
    select exists (
      select 1 from auth.users where id = v_owner_user_id
    ) into v_owner_exists;

    if not v_owner_exists then
      raise exception 'Owner auth user % khong ton tai. Tao user trong Supabase Auth truoc.', v_owner_user_id
        using errcode = '22023';
    end if;

    insert into public.profiles (
      id, username, full_name, is_active, role, organization_id, branch_id
    ) values (
      v_owner_user_id, 'owner', 'Chu quan', true, 'owner', v_org_id, v_branch_id
    )
    on conflict (id) do update set
      is_active = true,
      role = 'owner',
      organization_id = v_org_id,
      branch_id = v_branch_id,
      updated_at = now();

    insert into public.user_assignments (
      user_id, organization_id, branch_id, role
    ) values (
      v_owner_user_id, v_org_id, null, 'owner'
    )
    on conflict (user_id, organization_id, (coalesce(branch_id, -1))) do update set
      role = 'owner';
  end if;

  raise notice 'Bootstrap complete: organization_id=%, branch_id=%, owner_user_id=%',
    v_org_id, v_branch_id, v_owner_user_id;
end $$;
