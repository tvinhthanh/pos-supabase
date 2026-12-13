-- Cập nhật DB bản thật: MoMo QR + mã đơn theo ngày + hủy đơn trừ doanh số ca + khôi phục đơn đã hủy.
-- Dán toàn bộ vào Supabase Dashboard → SQL Editor → Run.
-- Chạy lại nhiều lần vẫn an toàn (if not exists / create or replace).
-- Gồm 4 migration:
--   20261206000100_branch_momo_qr
--   20261206000200_daily_order_code
--   20261207000100_refund_updates_shift_totals
--   20261207000200_restore_cancelled_order

begin;

-- ===================================================================
-- 20261206000100_branch_momo_qr
-- ===================================================================
set client_encoding = 'UTF8';

-- Mã QR MoMo của quán. Lưu NỘI DUNG mã (chuỗi EMV/VietQR), không lưu ảnh:
-- trình duyệt đọc mã từ ảnh chủ quán tải lên, màn thanh toán vẽ lại mã sắc nét.
alter table public.branches
  add column if not exists momo_qr_payload text;

alter table public.branches
  drop constraint if exists branches_momo_qr_payload_format;
alter table public.branches
  add constraint branches_momo_qr_payload_format
  check (momo_qr_payload is null
         or (length(momo_qr_payload) <= 512 and momo_qr_payload ~ '^000201.*6304[0-9A-Fa-f]{4}$'));

-- CRC16-CCITT (0xFFFF) theo chuẩn EMV QR: 4 ký tự cuối của mã là checksum của phần trước nó.
create or replace function app.emv_crc16(p_text text) returns text
language plpgsql immutable set search_path = '' as $$
declare
  v_crc   integer := 65535;
  v_bytes bytea := convert_to(p_text, 'UTF8');
  i integer;
  j integer;
begin
  for i in 0 .. length(v_bytes) - 1 loop
    v_crc := v_crc # (get_byte(v_bytes, i) << 8);
    for j in 1 .. 8 loop
      if (v_crc & 32768) <> 0 then
        v_crc := ((v_crc << 1) # 4129) & 65535;
      else
        v_crc := (v_crc << 1) & 65535;
      end if;
    end loop;
  end loop;
  return upper(lpad(to_hex(v_crc), 4, '0'));
end;
$$;

create or replace function public.update_branch_profile(
  p_branch_id bigint,
  p_payload   jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_branch record;
  -- Chuỗi rỗng → null; giới hạn độ dài để bill không vỡ khổ giấy
  v_clean  jsonb;
  v_qr     text;
begin
  perform app.assert_branch_access(p_branch_id);
  perform app.assert_role(array['owner'::app.user_role, 'superadmin'::app.user_role]);

  select jsonb_object_agg(k, nullif(left(btrim(p_payload->>k), lim), ''))
    into v_clean
  from (values
    ('receipt_name', 60), ('receipt_tagline', 60), ('address', 160),
    ('receipt_landmark', 120), ('phone', 30), ('receipt_footer', 300),
    ('receipt_slogan', 60), ('logo_url', 500),
    ('bank_bin', 8), ('bank_account_no', 30), ('bank_account_name', 60),
    ('momo_qr_payload', 512)
  ) f(k, lim)
  where p_payload ? k;

  if v_clean ? 'logo_url' and (v_clean->>'logo_url') !~* '^(https://|/)' then
    raise exception 'Logo phải là đường dẫn https:// hoặc /brand/...' using errcode = '22023';
  end if;

  if coalesce(v_clean->>'bank_bin', '') !~ '^([0-9]{6})?$' then
    raise exception 'Mã ngân hàng phải là 6 chữ số (mã BIN NAPAS).' using errcode = '22023';
  end if;
  if coalesce(v_clean->>'bank_account_no', '') !~ '^[0-9A-Za-z]*$' then
    raise exception 'Số tài khoản chỉ gồm chữ và số, không dấu cách.' using errcode = '22023';
  end if;

  v_qr := v_clean->>'momo_qr_payload';
  if v_qr is not null then
    if v_qr !~ '^000201.*6304[0-9A-Fa-f]{4}$'
       or upper(right(v_qr, 4)) <> app.emv_crc16(left(v_qr, length(v_qr) - 4)) then
      raise exception 'Ảnh không phải mã QR thanh toán hợp lệ (MoMo/VietQR).' using errcode = '22023';
    end if;
  end if;

  update public.branches b
     set receipt_name      = case when v_clean ? 'receipt_name'      then v_clean->>'receipt_name'      else b.receipt_name end,
         receipt_tagline   = case when v_clean ? 'receipt_tagline'   then v_clean->>'receipt_tagline'   else b.receipt_tagline end,
         address           = case when v_clean ? 'address'           then v_clean->>'address'           else b.address end,
         receipt_landmark  = case when v_clean ? 'receipt_landmark'  then v_clean->>'receipt_landmark'  else b.receipt_landmark end,
         phone             = case when v_clean ? 'phone'             then v_clean->>'phone'             else b.phone end,
         receipt_footer    = case when v_clean ? 'receipt_footer'    then v_clean->>'receipt_footer'    else b.receipt_footer end,
         receipt_slogan    = case when v_clean ? 'receipt_slogan'    then v_clean->>'receipt_slogan'    else b.receipt_slogan end,
         logo_url          = case when v_clean ? 'logo_url'          then v_clean->>'logo_url'          else b.logo_url end,
         bank_bin          = case when v_clean ? 'bank_bin'          then v_clean->>'bank_bin'          else b.bank_bin end,
         bank_account_no   = case when v_clean ? 'bank_account_no'   then v_clean->>'bank_account_no'   else b.bank_account_no end,
         bank_account_name = case when v_clean ? 'bank_account_name' then upper(v_clean->>'bank_account_name') else b.bank_account_name end,
         momo_qr_payload   = case when p_payload ? 'momo_qr_payload' then v_qr                           else b.momo_qr_payload end
   where b.id = p_branch_id
  returning * into v_branch;

  perform app.write_audit(v_branch.organization_id, p_branch_id, 'BranchProfileUpdated',
    'Cập nhật thông tin quán trên hóa đơn');

  return to_jsonb(v_branch);
end;
$$;
revoke all on function public.update_branch_profile(bigint, jsonb) from public, anon;
grant execute on function public.update_branch_profile(bigint, jsonb) to authenticated;

-- ===================================================================
-- 20261206000200_daily_order_code
-- ===================================================================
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

-- ===================================================================
-- 20261207000100_refund_updates_shift_totals
-- ===================================================================
set client_encoding = 'UTF8';

-- Hủy / hoàn tiền đơn phải trừ luôn doanh số của ca đang mở.
-- Trước đây refund_order chỉ ghi sổ quỹ (két vẫn đúng) nhưng shifts.total_sales /
-- total_orders không giảm → màn Ca vẫn cộng tiền đơn đã hủy, lệch với trang Tổng quan.
-- Ca đã chốt giữ nguyên số liệu lúc chốt.

create or replace function public.refund_order(
  p_branch_id bigint,
  p_payload   jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_org              bigint;
  v_order            record;
  v_payment          record;
  v_refund_id        bigint;
  v_amount           bigint := (p_payload->>'amount')::bigint;
  v_payment_id       bigint := nullif(p_payload->>'payment_id', '')::bigint;
  v_reason           text := p_payload->>'reason';
  v_total_refunded   bigint;
  v_order_refunded   bigint;
begin
  perform app.assert_branch_access(p_branch_id);
  perform app.assert_role(array[
    'owner'::app.user_role,
    'manager'::app.user_role,
    'superadmin'::app.user_role
  ]);
  perform app.assert_service(p_branch_id, 'pos_fb');

  if v_amount <= 0 then
    raise exception 'So tien hoan phai lon hon 0.' using errcode = '22023';
  end if;

  select * into v_order
  from public.sales_orders
  where id = (p_payload->>'order_id')::bigint
    and branch_id = p_branch_id
  for update;

  if not found then
    raise exception 'Don hang khong ton tai trong chi nhanh.' using errcode = '22023';
  end if;

  if v_order.status not in ('completed', 'partially_refunded') then
    raise exception 'Chi co the hoan tien don hang da hoan tat.' using errcode = '22023';
  end if;

  select coalesce(sum(amount), 0) into v_order_refunded
  from public.refunds
  where order_id = v_order.id;

  if v_order_refunded + v_amount > v_order.final_amount then
    raise exception 'Tong tien hoan vuot qua gia tri don hang con lai.' using errcode = '22023';
  end if;

  if v_payment_id is not null then
    select * into v_payment
    from public.payments
    where id = v_payment_id
      and order_id = v_order.id
      and status in ('paid', 'refunded')
    for update;
  else
    select * into v_payment
    from public.payments
    where order_id = v_order.id
      and status in ('paid', 'refunded')
      and amount - refunded_amount >= v_amount
    order by id
    limit 1
    for update;
  end if;

  if not found then
    raise exception 'Khong tim thay khoan thanh toan phu hop de hoan.' using errcode = '22023';
  end if;

  if v_payment.amount - v_payment.refunded_amount < v_amount then
    raise exception 'So tien hoan vuot qua so tien con lai cua payment.' using errcode = '22023';
  end if;

  v_org := v_order.organization_id;

  insert into public.refunds (
    organization_id, branch_id, order_id, payment_id, amount,
    reason, created_by_id, approved_by_id
  ) values (
    v_org, p_branch_id, v_order.id, v_payment.id, v_amount,
    v_reason, auth.uid(), auth.uid()
  )
  returning id into v_refund_id;

  update public.payments
     set refunded_amount = refunded_amount + v_amount,
         status = case
           when refunded_amount + v_amount = amount then 'refunded'::app.payment_status
           else status
         end
   where id = v_payment.id;

  select coalesce(sum(amount), 0) into v_total_refunded
  from public.refunds
  where order_id = v_order.id;

  update public.sales_orders
     set status = case
       when v_total_refunded >= final_amount then 'refunded'::app.order_status
       else 'partially_refunded'::app.order_status
     end
   where id = v_order.id;

  if v_order.shift_id is not null then
    update public.shifts
       set total_sales  = greatest(0, total_sales - v_amount),
           total_orders = case
             when v_total_refunded >= v_order.final_amount then greatest(0, total_orders - 1)
             else total_orders
           end
     where id = v_order.shift_id
       and status = 'open';
  end if;

  perform app.log_cashbook(
    v_org, p_branch_id, 'chi', 'Hoan tien', v_amount, v_payment.method,
    coalesce(v_reason, format('Hoan tien don hang #%s', v_order.id)),
    v_order.shift_id, 'refund', v_refund_id
  );

  if v_order.customer_id is not null then
    perform set_config('app.ledger_write', 'on', true);
    update public.customers
       set points = greatest(0, points - floor(v_amount / 1000)::bigint),
           total_spent = greatest(0, total_spent - v_amount)
     where id = v_order.customer_id;
    perform set_config('app.ledger_write', 'off', true);
  end if;

  perform app.emit_event(v_org, p_branch_id, 'OrderRefunded',
    jsonb_build_object(
      'order_id', v_order.id,
      'refund_id', v_refund_id,
      'amount', v_amount,
      'total_refunded', v_total_refunded
    ));

  return jsonb_build_object(
    'refund_id', v_refund_id,
    'order_id', v_order.id,
    'amount', v_amount,
    'total_refunded', v_total_refunded,
    'order_status', case
      when v_total_refunded >= v_order.final_amount then 'refunded'
      else 'partially_refunded'
    end
  );
end;
$$;

revoke all on function public.refund_order(bigint, jsonb) from public, anon;
grant execute on function public.refund_order(bigint, jsonb) to authenticated;

-- ===================================================================
-- 20261207000200_restore_cancelled_order
-- ===================================================================
set client_encoding = 'UTF8';

-- Khôi phục đơn đã hủy (chủ quán / quản lý).
-- refunds và cashbook là sổ cái append-only nên không xóa khoản hoàn: ghi một dòng
-- refund_reversals đánh dấu khoản hoàn đã bị đảo, và ghi sổ quỹ một khoản THU tương ứng.
-- Mọi chỗ cộng tiền hoàn (refund_order, get_financial_report) bỏ qua khoản đã đảo.

create table if not exists public.refund_reversals (
  id              bigint generated always as identity primary key,
  organization_id bigint not null references public.organizations(id) on delete cascade,
  branch_id       bigint not null references public.branches(id) on delete cascade,
  refund_id       bigint not null unique references public.refunds(id) on delete cascade,
  order_id        bigint not null references public.sales_orders(id) on delete cascade,
  reason          text,
  created_by_id   uuid references public.profiles(id) on delete set null,
  created_at      timestamptz not null default now()
);
create index if not exists refund_reversals_order_idx on public.refund_reversals (order_id);

alter table public.refund_reversals enable row level security;
drop policy if exists refund_reversals_select on public.refund_reversals;
create policy refund_reversals_select on public.refund_reversals
  for select to authenticated using (app.can_access_branch(branch_id));
revoke all on public.refund_reversals from anon, authenticated;
grant select on public.refund_reversals to authenticated;

drop trigger if exists refund_reversals_append_only on public.refund_reversals;
create trigger refund_reversals_append_only
  before update or delete on public.refund_reversals
  for each row execute function app.forbid_mutation();

-- Số tiền đang bị hoàn của một đơn (bỏ khoản đã khôi phục)
create or replace function app.order_active_refunds(p_order_id bigint) returns bigint
language sql stable set search_path = '' as $$
  select coalesce(sum(r.amount), 0)::bigint
  from public.refunds r
  where r.order_id = p_order_id
    and not exists (select 1 from public.refund_reversals v where v.refund_id = r.id);
$$;

-- Dựng lại doanh số ca đang mở từ các đơn của ca (đơn còn hiệu lực, trừ phần đang hoàn).
-- Tự sửa luôn số ca bị lệch do hủy đơn trước đây hoặc sửa tay trong DB.
create or replace function app.recalc_shift_totals(p_shift_id bigint) returns void
language plpgsql set search_path = '' as $$
begin
  if p_shift_id is null then
    return;
  end if;
  update public.shifts s
     set total_sales  = t.sales,
         total_orders = t.orders
    from (
      select coalesce(sum(o.final_amount - app.order_active_refunds(o.id)), 0)::bigint as sales,
             count(*)::integer as orders
      from public.sales_orders o
      where o.shift_id = p_shift_id
        and o.status in ('completed', 'partially_refunded')
    ) t
   where s.id = p_shift_id
     and s.status = 'open';
end;
$$;

create or replace function public.refund_order(
  p_branch_id bigint,
  p_payload   jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_org              bigint;
  v_order            record;
  v_payment          record;
  v_refund_id        bigint;
  v_amount           bigint := (p_payload->>'amount')::bigint;
  v_payment_id       bigint := nullif(p_payload->>'payment_id', '')::bigint;
  v_reason           text := p_payload->>'reason';
  v_total_refunded   bigint;
  v_order_refunded   bigint;
begin
  perform app.assert_branch_access(p_branch_id);
  perform app.assert_role(array[
    'owner'::app.user_role,
    'manager'::app.user_role,
    'superadmin'::app.user_role
  ]);
  perform app.assert_service(p_branch_id, 'pos_fb');

  if v_amount <= 0 then
    raise exception 'So tien hoan phai lon hon 0.' using errcode = '22023';
  end if;

  select * into v_order
  from public.sales_orders
  where id = (p_payload->>'order_id')::bigint
    and branch_id = p_branch_id
  for update;

  if not found then
    raise exception 'Don hang khong ton tai trong chi nhanh.' using errcode = '22023';
  end if;

  if v_order.status not in ('completed', 'partially_refunded') then
    raise exception 'Chi co the hoan tien don hang da hoan tat.' using errcode = '22023';
  end if;

  v_order_refunded := app.order_active_refunds(v_order.id);

  if v_order_refunded + v_amount > v_order.final_amount then
    raise exception 'Tong tien hoan vuot qua gia tri don hang con lai.' using errcode = '22023';
  end if;

  if v_payment_id is not null then
    select * into v_payment
    from public.payments
    where id = v_payment_id
      and order_id = v_order.id
      and status in ('paid', 'refunded')
    for update;
  else
    select * into v_payment
    from public.payments
    where order_id = v_order.id
      and status in ('paid', 'refunded')
      and amount - refunded_amount >= v_amount
    order by id
    limit 1
    for update;
  end if;

  if not found then
    raise exception 'Khong tim thay khoan thanh toan phu hop de hoan.' using errcode = '22023';
  end if;

  if v_payment.amount - v_payment.refunded_amount < v_amount then
    raise exception 'So tien hoan vuot qua so tien con lai cua payment.' using errcode = '22023';
  end if;

  v_org := v_order.organization_id;

  insert into public.refunds (
    organization_id, branch_id, order_id, payment_id, amount,
    reason, created_by_id, approved_by_id
  ) values (
    v_org, p_branch_id, v_order.id, v_payment.id, v_amount,
    v_reason, auth.uid(), auth.uid()
  )
  returning id into v_refund_id;

  update public.payments
     set refunded_amount = refunded_amount + v_amount,
         status = case
           when refunded_amount + v_amount = amount then 'refunded'::app.payment_status
           else status
         end
   where id = v_payment.id;

  v_total_refunded := app.order_active_refunds(v_order.id);

  update public.sales_orders
     set status = case
       when v_total_refunded >= final_amount then 'refunded'::app.order_status
       else 'partially_refunded'::app.order_status
     end
   where id = v_order.id;

  perform app.recalc_shift_totals(v_order.shift_id);

  perform app.log_cashbook(
    v_org, p_branch_id, 'chi', 'Hoan tien', v_amount, v_payment.method,
    coalesce(v_reason, format('Hoan tien don hang #%s', v_order.id)),
    v_order.shift_id, 'refund', v_refund_id
  );

  if v_order.customer_id is not null then
    perform set_config('app.ledger_write', 'on', true);
    update public.customers
       set points = greatest(0, points - floor(v_amount / 1000)::bigint),
           total_spent = greatest(0, total_spent - v_amount)
     where id = v_order.customer_id;
    perform set_config('app.ledger_write', 'off', true);
  end if;

  perform app.emit_event(v_org, p_branch_id, 'OrderRefunded',
    jsonb_build_object(
      'order_id', v_order.id,
      'refund_id', v_refund_id,
      'amount', v_amount,
      'total_refunded', v_total_refunded
    ));

  return jsonb_build_object(
    'refund_id', v_refund_id,
    'order_id', v_order.id,
    'amount', v_amount,
    'total_refunded', v_total_refunded,
    'order_status', case
      when v_total_refunded >= v_order.final_amount then 'refunded'
      else 'partially_refunded'
    end
  );
end;
$$;

revoke all on function public.refund_order(bigint, jsonb) from public, anon;
grant execute on function public.refund_order(bigint, jsonb) to authenticated;

create or replace function public.get_financial_report(
  p_branch_id bigint,
  p_from      timestamptz default null,
  p_to        timestamptz default null
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_from        timestamptz := coalesce(p_from, '-infinity'::timestamptz);
  v_to          timestamptz := coalesce(p_to, 'infinity'::timestamptz);
  v_gross       bigint := 0;
  v_orders      integer := 0;
  v_refunds     bigint := 0;
  v_cogs        bigint := 0;
  v_expenses    bigint := 0;
  v_revenue     bigint;
  v_gross_profit bigint;
  v_by_category jsonb;
begin
  perform app.assert_branch_access(p_branch_id);
  perform app.assert_role(array[
    'owner'::app.user_role,
    'manager'::app.user_role,
    'superadmin'::app.user_role
  ]);
  perform app.assert_service(p_branch_id, 'cashbook');

  select coalesce(sum(o.final_amount), 0), count(*)
    into v_gross, v_orders
  from public.sales_orders o
  where o.branch_id = p_branch_id
    and o.date between v_from and v_to
    and o.status in ('completed', 'partially_refunded', 'refunded');

  select coalesce(sum(r.amount), 0)
    into v_refunds
  from public.refunds r
  where r.branch_id = p_branch_id
    and r.created_at between v_from and v_to
    and not exists (select 1 from public.refund_reversals v where v.refund_id = r.id);

  select coalesce(sum(i.cost_snapshot * i.quantity), 0)
    into v_cogs
  from public.sales_order_items i
  join public.sales_orders o on o.id = i.order_id
  where o.branch_id = p_branch_id
    and o.date between v_from and v_to
    and o.status in ('completed', 'partially_refunded')
    and i.status <> 'kitchen_cancelled';

  select coalesce(sum(e.amount), 0)
    into v_expenses
  from public.expenses e
  where e.branch_id = p_branch_id
    and e.date between v_from and v_to;

  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb)
    into v_by_category
  from (
    select e.category_name as category, sum(e.amount)::bigint as amount
    from public.expenses e
    where e.branch_id = p_branch_id
      and e.date between v_from and v_to
    group by e.category_name
    order by sum(e.amount) desc
  ) t;

  v_revenue      := v_gross - v_refunds;
  v_gross_profit := v_revenue - v_cogs;

  return jsonb_build_object(
    'from',              nullif(v_from, '-infinity'::timestamptz),
    'to',                nullif(v_to,  'infinity'::timestamptz),
    'gross_revenue',     v_gross,
    'refunds',           v_refunds,
    'revenue',           v_revenue,
    'cogs',              v_cogs,
    'gross_profit',      v_gross_profit,
    'total_expenses',    v_expenses,
    'net_profit',        v_gross_profit - v_expenses,
    'estimated_tax',     round(v_revenue * 0.015)::bigint,
    'orders_count',      v_orders,
    'average_order_value',
      case when v_orders > 0 then round(v_revenue::numeric / v_orders)::bigint else 0 end,
    'expenses_by_category', v_by_category
  );
end;
$$;

revoke all on function public.get_financial_report(bigint, timestamptz, timestamptz) from public, anon;
grant execute on function public.get_financial_report(bigint, timestamptz, timestamptz) to authenticated;

-- ---------------------------------------------------------------------------
-- RPC: Khôi phục đơn đã hủy / đã hoàn tiền về "Hoàn tất"
-- ---------------------------------------------------------------------------
create or replace function public.restore_order(
  p_branch_id bigint,
  p_order_id  bigint,
  p_reason    text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_order   record;
  v_pay     record;
  v_refund  record;
  v_amount  bigint := 0;
  v_reason  text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  perform app.assert_branch_access(p_branch_id);
  perform app.assert_role(array[
    'owner'::app.user_role,
    'manager'::app.user_role,
    'superadmin'::app.user_role
  ]);
  perform app.assert_service(p_branch_id, 'pos_fb');

  if v_reason is null then
    raise exception 'Nhập lý do khôi phục đơn.' using errcode = '22023';
  end if;

  select * into v_order
  from public.sales_orders
  where id = p_order_id and branch_id = p_branch_id
  for update;

  if not found then
    raise exception 'Đơn hàng không tồn tại trong chi nhánh.' using errcode = '22023';
  end if;

  -- 'completed' + còn khoản hoàn: đơn đã bị sửa tay trạng thái trong DB
  if v_order.status not in ('refunded', 'partially_refunded', 'completed') then
    raise exception 'Chỉ khôi phục được đơn đã hủy / đã hoàn tiền.' using errcode = '22023';
  end if;

  for v_refund in
    select r.* from public.refunds r
    where r.order_id = v_order.id
      and not exists (select 1 from public.refund_reversals v where v.refund_id = r.id)
    order by r.id
  loop
    insert into public.refund_reversals (organization_id, branch_id, refund_id, order_id, reason, created_by_id)
    values (v_order.organization_id, p_branch_id, v_refund.id, v_order.id, v_reason, auth.uid());
    v_amount := v_amount + v_refund.amount;
  end loop;

  if v_amount = 0 then
    raise exception 'Đơn này không có khoản hủy / hoàn tiền nào để khôi phục.' using errcode = '22023';
  end if;

  -- Trả lại tiền vào từng khoản thanh toán + ghi sổ quỹ khoản thu (két nhận lại tiền)
  for v_pay in
    select * from public.payments
    where order_id = v_order.id and refunded_amount > 0
    order by id
    for update
  loop
    update public.payments
       set refunded_amount = 0,
           status = 'paid'::app.payment_status
     where id = v_pay.id;

    perform app.log_cashbook(
      v_order.organization_id, p_branch_id, 'thu', 'Khôi phục đơn', v_pay.refunded_amount, v_pay.method,
      format('Khôi phục đơn #%s: %s', v_order.id, v_reason),
      v_order.shift_id, 'order_restore', v_order.id
    );
  end loop;

  update public.sales_orders set status = 'completed' where id = v_order.id;

  perform app.recalc_shift_totals(v_order.shift_id);

  if v_order.customer_id is not null then
    perform set_config('app.ledger_write', 'on', true);
    update public.customers
       set points = points + floor(v_amount / 1000)::bigint,
           total_spent = total_spent + v_amount
     where id = v_order.customer_id;
    perform set_config('app.ledger_write', 'off', true);
  end if;

  perform app.write_audit(v_order.organization_id, p_branch_id, 'OrderRestored',
    format('Khôi phục đơn #%s (%s đ): %s', v_order.id, v_amount, v_reason));
  perform app.emit_event(v_order.organization_id, p_branch_id, 'OrderRestored',
    jsonb_build_object('order_id', v_order.id, 'amount', v_amount));

  return jsonb_build_object('order_id', v_order.id, 'restored_amount', v_amount, 'order_status', 'completed');
end;
$$;
revoke all on function public.restore_order(bigint, bigint, text) from public, anon;
grant execute on function public.restore_order(bigint, bigint, text) to authenticated;

-- Ghi nhận đã chạy, để sau này `supabase db push` không chạy lại
do $$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    insert into supabase_migrations.schema_migrations (version, name) values
      ('20261206000100', 'branch_momo_qr'),
      ('20261206000200', 'daily_order_code'),
      ('20261207000100', 'refund_updates_shift_totals'),
      ('20261207000200', 'restore_cancelled_order')
    on conflict (version) do nothing;
  end if;
end $$;

commit;

-- PostgREST nạp lại schema (cột / bảng / hàm mới)
notify pgrst, 'reload schema';

-- Kiểm tra: phải ra 4 cột true
select to_regclass('public.refund_reversals') is not null                    as co_bang_khoi_phuc,
       exists (select 1 from information_schema.columns
               where table_schema = 'public' and table_name = 'branches'
                 and column_name = 'momo_qr_payload')                         as co_cot_momo,
       to_regprocedure('public.restore_order(bigint,bigint,text)') is not null as co_ham_khoi_phuc,
       exists (select 1 from information_schema.columns
               where table_schema = 'public' and table_name = 'sales_orders'
                 and column_name = 'order_code')                              as co_ma_don_theo_ngay;
