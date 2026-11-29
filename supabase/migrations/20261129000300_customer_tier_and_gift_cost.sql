-- 1. Hạng khách tự cập nhật theo tổng chi tiêu (trước đây chỉ đổi khi bấm "Tính lại hạng"
--    ở trang Marketing, nên khách mua nhiều vẫn nằm hạng Đồng).
--    Ngưỡng giữ như recalculate_customer_tiers: Vàng >= 5.000.000đ, Bạc >= 2.000.000đ.
-- 2. Báo cáo bán hàng: món tặng có thêm giá vốn (chi phí thật của quà) và khách được tặng.

create or replace function app.customer_tier_for(p_total_spent bigint)
returns app.customer_tier
language sql immutable as $$
  select case
           when coalesce(p_total_spent, 0) >= 5000000 then 'Vàng'::app.customer_tier
           when coalesce(p_total_spent, 0) >= 2000000 then 'Bạc'::app.customer_tier
           else 'Đồng'::app.customer_tier
         end
$$;

create or replace function app.sync_customer_tier() returns trigger
language plpgsql as $$
begin
  new.tier := app.customer_tier_for(new.total_spent);
  return new;
end;
$$;

drop trigger if exists customers_sync_tier on public.customers;
create trigger customers_sync_tier
  before insert or update of total_spent on public.customers
  for each row execute function app.sync_customer_tier();

-- Đồng bộ hạng hiện có (chỉ đổi cột tier, trigger chặn điểm/doanh số không bị đụng)
update public.customers
   set tier = app.customer_tier_for(total_spent)
 where tier is distinct from app.customer_tier_for(total_spent);

create or replace function public.get_sales_breakdown(
  p_branch_id bigint,
  p_from      timestamptz default null,
  p_to        timestamptz default null
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_from timestamptz := coalesce(p_from, '-infinity'::timestamptz);
  v_to   timestamptz := coalesce(p_to, 'infinity'::timestamptz);
  v_result jsonb;
begin
  perform app.assert_branch_access(p_branch_id);
  perform app.assert_role(array[
    'owner'::app.user_role,
    'manager'::app.user_role,
    'superadmin'::app.user_role
  ]);
  perform app.assert_service(p_branch_id, 'pos_fb');

  with lines as (
    select i.id, i.order_id, i.product_id, i.quantity,
           i.product_name_snapshot as product_name,
           i.unit_price_snapshot   as unit_price,
           i.cost_snapshot         as unit_cost,
           coalesce(nullif(btrim(p.category), ''), 'Khác') as category,
           (o.date at time zone 'Asia/Ho_Chi_Minh')::date as day,
           i.is_comp, i.comp_value, i.comp_reason, i.comp_by_id, o.date as sold_at,
           o.customer_id, o.customer_name
    from public.sales_order_items i
    join public.sales_orders o on o.id = i.order_id
    left join public.products p on p.id = i.product_id
    where o.branch_id = p_branch_id
      and o.date between v_from and v_to
      and o.status in ('completed', 'partially_refunded')
      and i.status not in ('kitchen_cancelled', 'refunded')
  ),
  orders as (
    select o.id, o.final_amount, o.discount_amount,
           (o.date at time zone 'Asia/Ho_Chi_Minh')::date as day
    from public.sales_orders o
    where o.branch_id = p_branch_id
      and o.date between v_from and v_to
      and o.status in ('completed', 'partially_refunded')
  ),
  -- Mọi ngày trong khoảng chọn (kể cả ngày không bán) khi khoảng có giới hạn,
  -- tối đa 400 ngày; không giới hạn thì chỉ các ngày có bán.
  day_list as (
    select d::date as day
    from generate_series(
           (v_from at time zone 'Asia/Ho_Chi_Minh')::date,
           (v_to at time zone 'Asia/Ho_Chi_Minh')::date,
           interval '1 day') d
    where p_from is not null and p_to is not null
      and (v_to - v_from) <= interval '400 days'
    union
    select day from orders
  ),
  day_top as (
    select distinct on (day) day, product_name, sum(quantity) as qty
    from lines
    group by day, product_name
    order by day, sum(quantity) desc, product_name
  ),
  opts as (
    select l.product_name, l.quantity,
           so.group_name_snapshot  as group_name,
           so.option_name_snapshot as option_name,
           so.price_delta_snapshot as price_delta
    from lines l
    join public.sales_order_item_options so on so.order_item_id = l.id
  )
  select jsonb_build_object(
    'from', nullif(v_from, '-infinity'::timestamptz),
    'to',   nullif(v_to, 'infinity'::timestamptz),
    'totals', (
      select jsonb_build_object(
        'orders',        count(distinct order_id),
        'quantity',      coalesce(sum(quantity), 0),
        'revenue',       coalesce(sum(quantity * unit_price), 0),
        'cost',          coalesce(sum(quantity * unit_cost), 0),
        'comp_quantity', coalesce(sum(quantity) filter (where is_comp), 0),
        'comp_value',    coalesce(sum(quantity * comp_value) filter (where is_comp), 0),
        -- Chi phí thật của quà = giá vốn (nguyên liệu) của các phần đã tặng
        'comp_cost',     coalesce(sum(quantity * unit_cost) filter (where is_comp), 0),
        'comp_orders',   count(distinct order_id) filter (where is_comp),
        'comp_customers', count(distinct customer_id) filter (where is_comp)
      ) from lines
    ),
    -- Món tặng: từng lần tặng (ai, lúc nào, món gì, lý do) để kiểm tra
    'comps', coalesce((
      select jsonb_agg(t order by t.sold_at desc)
      from (
        select l.sold_at, l.order_id, l.product_name, l.quantity,
               (l.quantity * l.comp_value)::bigint as value,
               (l.quantity * l.unit_cost)::bigint  as cost,
               l.comp_reason as reason,
               coalesce(pr.full_name, pr.username, 'Không rõ') as given_by,
               case when l.customer_id is not null then coalesce(c.name, l.customer_name) end as customer_name,
               c.tier::text as customer_tier,
               (select string_agg(so.option_name_snapshot, ', ' order by so.id)
                  from public.sales_order_item_options so where so.order_item_id = l.id) as options
        from lines l
        left join public.profiles pr on pr.id = l.comp_by_id
        left join public.customers c on c.id = l.customer_id
        where l.is_comp
        order by l.sold_at desc
        limit 300
      ) t
    ), '[]'::jsonb),
    'days', coalesce((
      select jsonb_agg(t order by t.day desc)
      from (
        select dl.day,
               coalesce((select count(*) from orders o where o.day = dl.day), 0)::bigint           as orders,
               coalesce((select sum(final_amount) from orders o where o.day = dl.day), 0)::bigint  as revenue,
               coalesce((select sum(discount_amount) from orders o where o.day = dl.day), 0)::bigint as discount,
               coalesce((select sum(quantity) from lines l where l.day = dl.day), 0)::bigint       as quantity,
               dt.product_name as top_product,
               coalesce(dt.qty, 0)::bigint as top_quantity
        from day_list dl
        left join day_top dt on dt.day = dl.day
      ) t
    ), '[]'::jsonb),
    'products', coalesce((
      select jsonb_agg(t order by t.quantity desc, t.revenue desc)
      from (
        select product_name, category,
               sum(quantity)::bigint              as quantity,
               sum(quantity * unit_price)::bigint as revenue,
               sum(quantity * unit_cost)::bigint  as cost,
               count(distinct order_id)::bigint   as orders
        from lines
        group by product_name, category
      ) t
    ), '[]'::jsonb),
    'categories', coalesce((
      select jsonb_agg(t order by t.revenue desc)
      from (
        select category,
               sum(quantity)::bigint              as quantity,
               sum(quantity * unit_price)::bigint as revenue
        from lines
        group by category
      ) t
    ), '[]'::jsonb),
    -- Tùy chọn gộp trên mọi món (VD "Sốt kem mayo" bán bao nhiêu phần tất cả)
    'options', coalesce((
      select jsonb_agg(t order by t.group_name, t.quantity desc)
      from (
        select group_name, option_name,
               sum(quantity)::bigint               as quantity,
               sum(quantity * price_delta)::bigint as extra_revenue
        from opts
        group by group_name, option_name
      ) t
    ), '[]'::jsonb),
    -- Tùy chọn theo từng món (VD Gà viên: size L bao nhiêu, sốt nào bao nhiêu)
    'product_options', coalesce((
      select jsonb_agg(t order by t.product_name, t.group_name, t.quantity desc)
      from (
        select product_name, group_name, option_name,
               sum(quantity)::bigint               as quantity,
               sum(quantity * price_delta)::bigint as extra_revenue
        from opts
        group by product_name, group_name, option_name
      ) t
    ), '[]'::jsonb)
  ) into v_result;

  return v_result;
end;
$$;
