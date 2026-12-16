-- Trần tiền cộng thêm của một nhóm tùy chọn, có thể chỉ áp khi chọn một mục khác.
-- Ví dụ: Gà viên size M chọn bao nhiêu sốt thì tiền sốt cũng tối đa 15.000đ
-- (25.000 + 15.000 = 40.000đ cho 5 sốt). Size L vẫn cộng đủ +5.000đ mỗi sốt.
--
-- Tiền trần được chia vào snapshot của từng mục theo thứ tự hiển thị (mục đầu đủ giá,
-- mục sau phần còn lại, hết trần thì 0đ), nên Σ price_delta_snapshot luôn bằng số
-- tiền thật đã thu và báo cáo "tiền tùy chọn" không lệch.

create table public.option_group_price_caps (
  id                  bigint generated always as identity primary key,
  group_id            bigint not null references public.option_groups(id) on delete cascade,
  -- null = luôn áp; có giá trị = chỉ áp khi mục này cũng được chọn trên dòng món
  when_option_item_id bigint references public.option_items(id) on delete cascade,
  max_total_delta     bigint not null check (max_total_delta >= 0),
  created_at          timestamptz not null default now()
);
create unique index option_group_price_caps_uc
  on public.option_group_price_caps (group_id, coalesce(when_option_item_id, 0));

alter table public.option_group_price_caps enable row level security;
create policy option_group_price_caps_select on public.option_group_price_caps
  for select to authenticated
  using (exists (select 1 from public.option_groups g
                 where g.id = group_id and app.can_access_branch(g.branch_id)));
grant select on public.option_group_price_caps to authenticated;

-- Tiền cộng thêm thật của từng mục khi chọn cùng nhau (đã áp trần).
create or replace function app.option_deltas(p_ids bigint[])
returns table (option_item_id bigint, price_delta bigint)
language sql stable security definer set search_path = '' as $$
  with picked as (
    select oi.id, oi.group_id, oi.price_delta,
           row_number() over (order by og.sort_order, og.id, oi.sort_order, oi.id) as ord
    from public.option_items oi
    join public.option_groups og on og.id = oi.group_id
    where oi.id = any(coalesce(p_ids, '{}'))
  ),
  caps as (
    select c.group_id, min(c.max_total_delta) as cap
    from public.option_group_price_caps c
    where c.when_option_item_id is null or c.when_option_item_id = any(coalesce(p_ids, '{}'))
    group by c.group_id
  ),
  running as (
    select p.id, p.price_delta, cp.cap,
           coalesce(sum(p.price_delta) over (partition by p.group_id order by p.ord
                      rows between unbounded preceding and 1 preceding), 0) as before
    from picked p
    left join caps cp on cp.group_id = p.group_id
  )
  select r.id,
         case when r.cap is null then r.price_delta
              else greatest(0, least(r.price_delta, r.cap - r.before)) end
  from running r
$$;
revoke all on function app.option_deltas(bigint[]) from public, anon;

-- Vá 2 chỗ tính giá (giữ nguyên phần còn lại của hàm).
do $$
declare
  v_def text;
  v_old text;
begin
  v_def := pg_get_functiondef('app.resolve_order_lines(bigint, jsonb)'::regprocedure);
  v_old := 'select sum(oi.price_delta) from public.option_items oi
                where oi.id = any(v_ids))';
  if position(v_old in v_def) = 0 then
    raise exception 'resolve_order_lines: không tìm thấy chỗ vá';
  end if;
  execute replace(v_def, v_old, 'select sum(d.price_delta) from app.option_deltas(v_ids) d)');

  v_def := pg_get_functiondef('app.insert_order_lines(bigint, jsonb, app.order_item_status)'::regprocedure);
  v_old := 'select v_item_id, oi.id, og.name, oi.name, oi.price_delta,';
  if position(v_old in v_def) = 0 then
    raise exception 'insert_order_lines: không tìm thấy chỗ vá';
  end if;
  execute replace(v_def, v_old,
    'select v_item_id, oi.id, og.name, oi.name,
           (select d.price_delta from app.option_deltas(array(
              select y::bigint from jsonb_array_elements_text(v_line->''option_ids'') y)) d
            where d.option_item_id = oi.id),');
end $$;

-- Gà viên: size M thì tiền sốt tối đa 15.000đ
insert into public.option_group_price_caps (group_id, when_option_item_id, max_total_delta)
select sauce.id, size_m.id, 15000
from public.option_groups sauce
join public.option_groups size on size.branch_id = sauce.branch_id and size.name = 'Size gà viên'
join public.option_items size_m on size_m.group_id = size.id and size_m.name = 'M' and size_m.is_active
where sauce.name = 'Sốt gà viên' and sauce.is_active and size.is_active
on conflict do nothing;
