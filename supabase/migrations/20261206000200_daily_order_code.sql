-- =============================================================================
-- Mã đơn theo ngày: DDMMYY-STT (VD 061226-001 = đơn thứ 1 của ngày 06/12/2026).
--
-- Mã id tự tăng không nói được đơn của ngày nào → khó đối chiếu. Mã mới:
--   * Ngày = NGÀY BÁN HÀNG giờ Việt Nam, bắt đầu 6h sáng (giống báo cáo "hôm nay"
--     ở POS): đơn lúc 1h đêm 07/12 vẫn thuộc ngày 06/12.
--   * STT đếm lại từ 001 mỗi ngày, riêng từng chi nhánh, cấp lúc TẠO đơn (đơn nháp
--     lưu bàn cũng có mã ngay). Đơn hủy vẫn giữ số → không có hai đơn cùng mã.
--   * id vẫn là khóa chính; order_code chỉ để hiển thị / tìm.
-- =============================================================================
set client_encoding = 'UTF8';

create or replace function app.business_date(p_at timestamptz)
returns date
language sql stable as $$
  select ((p_at at time zone 'Asia/Ho_Chi_Minh') - interval '6 hours')::date;
$$;

-- Bộ đếm STT theo chi nhánh + ngày (khóa dòng khi tăng → không trùng khi bán song song)
create table if not exists app.order_day_counters (
  branch_id     bigint not null references public.branches(id) on delete cascade,
  business_date date   not null,
  last_no       integer not null,
  primary key (branch_id, business_date)
);
revoke all on app.order_day_counters from public, anon, authenticated;

alter table public.sales_orders
  add column if not exists business_date date,
  add column if not exists daily_no      integer,
  add column if not exists order_code    text;

-- ---- Đánh mã cho đơn cũ: theo thứ tự thời gian trong từng ngày --------------
with numbered as (
  select id,
         app.business_date(date) as bd,
         row_number() over (partition by branch_id, app.business_date(date) order by date, id) as no
  from public.sales_orders
  where order_code is null
)
update public.sales_orders o
   set business_date = n.bd,
       daily_no      = n.no,
       order_code    = to_char(n.bd, 'DDMMYY') || '-' || lpad(n.no::text, 3, '0')
  from numbered n
 where o.id = n.id;

insert into app.order_day_counters (branch_id, business_date, last_no)
select branch_id, business_date, max(daily_no)
from public.sales_orders
group by branch_id, business_date
on conflict (branch_id, business_date) do update
  set last_no = greatest(app.order_day_counters.last_no, excluded.last_no);

create or replace function app.assign_order_code() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.order_code is not null then
    return new;
  end if;
  new.business_date := app.business_date(coalesce(new.date, now()));
  insert into app.order_day_counters as c (branch_id, business_date, last_no)
  values (new.branch_id, new.business_date, 1)
  on conflict (branch_id, business_date) do update set last_no = c.last_no + 1
  returning last_no into new.daily_no;
  new.order_code := to_char(new.business_date, 'DDMMYY') || '-' || lpad(new.daily_no::text, 3, '0');
  return new;
end;
$$;

drop trigger if exists sales_orders_assign_code on public.sales_orders;
create trigger sales_orders_assign_code
  before insert on public.sales_orders
  for each row execute function app.assign_order_code();

alter table public.sales_orders
  alter column business_date set not null,
  alter column daily_no      set not null,
  alter column order_code    set not null;

create unique index if not exists sales_orders_branch_order_code
  on public.sales_orders (branch_id, order_code);

comment on column public.sales_orders.order_code is
  'Mã đơn hiển thị: DDMMYY-STT theo ngày bán hàng (6h sáng giờ VN), đếm lại mỗi ngày từng chi nhánh.';
