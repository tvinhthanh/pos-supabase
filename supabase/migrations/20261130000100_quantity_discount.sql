-- =============================================================================
-- Giảm giá theo số lượng món (VD: 2 cây phô mai que giảm 5.000đ).
--
-- Mỗi món có thể đặt 1 quy tắc: cứ đủ bulk_min_qty phần thì giảm bulk_discount
-- đồng. Lặp theo bộ: rule "2 phần -5k" → 2 phần -5k, 3 phần -5k, 4 phần -10k.
--   * Đếm theo món (gộp mọi dòng/tùy chọn của món đó), bỏ dòng tặng và dòng đã hủy.
--   * Tiền giảm cộng vào discount_amount của đơn (cùng chỗ với voucher/đổi điểm).
--   * Chỉ chốt lúc THANH TOÁN (status = completed). Đơn nháp không ghi giảm để
--     vẫn hủy món được (cancel_order_item chặn đơn nháp có discount_amount).
-- Quản lý/chủ quán sửa quy tắc trực tiếp trên bảng products (RLS products_write).
-- =============================================================================
set client_encoding = 'UTF8';

alter table public.products
  add column if not exists bulk_min_qty  integer check (bulk_min_qty >= 2),
  add column if not exists bulk_discount bigint not null default 0 check (bulk_discount >= 0);

alter table public.products drop constraint if exists products_bulk_discount_consistent;
alter table public.products
  add constraint products_bulk_discount_consistent check (
    (bulk_min_qty is null and bulk_discount = 0)
    or (bulk_min_qty is not null and bulk_discount > 0)
  );

comment on column public.products.bulk_min_qty is
  'Giảm theo số lượng: cứ đủ số phần này (>= 2) thì giảm bulk_discount. NULL = không áp dụng.';
comment on column public.products.bulk_discount is
  'Số tiền giảm cho mỗi bộ bulk_min_qty phần (VND).';

-- p_lines: mảng {product_id, quantity, is_comp}
create or replace function app.quantity_discount(p_branch_id bigint, p_lines jsonb)
returns bigint
language sql stable security definer set search_path = '' as $$
  select coalesce(sum((q.qty / p.bulk_min_qty) * p.bulk_discount), 0)::bigint
  from (
    select (l->>'product_id')::bigint as product_id,
           sum((l->>'quantity')::int)  as qty
    from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) l
    where not coalesce((l->>'is_comp')::boolean, false)
    group by 1
  ) q
  join public.products p on p.id = q.product_id and p.branch_id = p_branch_id
  where p.bulk_min_qty is not null and p.bulk_discount > 0;
$$;
revoke all on function app.quantity_discount(bigint, jsonb) from public, anon;

create or replace function public.create_sales_order(
  p_branch_id bigint,
  p_payload   jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_org         bigint;
  v_status      app.order_status := coalesce((p_payload->>'status')::app.order_status, 'completed');
  v_shift       record;
  v_order_id    bigint;
  v_total       bigint := 0;
  v_discount    bigint := 0;
  v_final       bigint;
  v_paid        bigint := 0;
  v_voucher     record;
  v_voucher_id  bigint;
  v_customer    record;
  v_customer_id bigint;
  v_cust_name   text   := 'Khách vãng lai';
  v_redeem      bigint := coalesce((p_payload->>'points_to_redeem')::bigint, 0);
  v_offline_ref text   := p_payload->>'offline_ref';
  v_existing    bigint;
  v_lines       jsonb;
  v_pay         jsonb;
  v_table_id    bigint := nullif(p_payload->>'table_id', '')::bigint;
  v_kitchen     boolean := coalesce((p_payload->>'send_to_kitchen')::boolean, false);
  v_draft       record;
  v_merge       jsonb;
begin
  -- ---- 0. Xác thực & gác dịch vụ -----------------------------------------
  perform app.assert_branch_access(p_branch_id);
  perform app.assert_service(p_branch_id, 'pos_fb');

  select organization_id into v_org from public.branches where id = p_branch_id;

  if v_offline_ref is not null then
    select id into v_existing from public.sales_orders
     where branch_id = p_branch_id and offline_ref = v_offline_ref;
    if found then
      return jsonb_build_object('order_id', v_existing, 'idempotent', true, 'kitchen_handled', true);
    end if;
  end if;

  -- ---- 0b. Một bàn một đơn mở: khóa bàn rồi mới kiểm tra ------------------
  if v_table_id is not null then
    perform 1 from public.tables
     where id = v_table_id and branch_id = p_branch_id
     for update;
    if not found then
      raise exception 'Bàn không tồn tại trong chi nhánh.' using errcode = '22023';
    end if;

    select * into v_draft from public.sales_orders
     where branch_id = p_branch_id and table_id = v_table_id and status = 'draft'
     order by id desc
     limit 1
     for update;

    if found then
      if v_status <> 'draft' then
        raise exception 'Bàn này đang có đơn mở #% (vừa gọi từ máy khác). Đã tải lại bàn — kiểm tra lại món rồi thanh toán.',
          v_draft.id using errcode = '22023';
      end if;

      -- Gộp món vào đơn đang mở; lệnh không gửi khách / voucher thì giữ của đơn cũ
      v_merge := p_payload - 'table_id' - 'offline_ref';
      if coalesce(p_payload->>'customer_id', '') = '' and v_draft.customer_id is not null then
        v_merge := v_merge || jsonb_build_object('customer_id', v_draft.customer_id);
      end if;
      if coalesce(p_payload->>'voucher_code', '') = '' and v_draft.voucher_id is not null then
        v_merge := v_merge || jsonb_build_object(
          'voucher_code', (select code from public.vouchers where id = v_draft.voucher_id));
      end if;

      return public.complete_draft_order(p_branch_id, v_draft.id, v_merge)
        || jsonb_build_object('merged_into_order', v_draft.id, 'kitchen_handled', true);
    end if;
  end if;

  -- ---- 1. Ca làm việc -----------------------------------------------------
  select * into v_shift from public.shifts
   where branch_id = p_branch_id and status = 'open'
   order by id desc for update;
  if not found then
    raise exception 'Vui lòng mở ca làm việc trước khi thanh toán đơn hàng.'
      using errcode = '22023';
  end if;

  -- ---- 2. Dòng món: kiểm tra món + tùy chọn, tính giá/giá vốn ở DB --------
  if coalesce(jsonb_array_length(p_payload->'items'), 0) = 0 then
    raise exception 'Đơn hàng phải có ít nhất 1 dòng món.' using errcode = '22023';
  end if;

  v_lines := app.resolve_order_lines(p_branch_id, p_payload->'items');

  select coalesce(sum((l->>'unit_price')::bigint * (l->>'quantity')::int), 0)
    into v_total
  from jsonb_array_elements(v_lines) l;

  -- ---- 5. Voucher ---------------------------------------------------------
  if coalesce(p_payload->>'voucher_code', '') <> '' then
    select * into v_voucher from public.vouchers
     where branch_id = p_branch_id
       and upper(code) = upper(p_payload->>'voucher_code')
       and is_active
     for update;
    if not found then
      raise exception 'Mã voucher % không hợp lệ hoặc đã hết hạn.',
        p_payload->>'voucher_code' using errcode = '22023';
    end if;
    if v_total < v_voucher.min_order_value then
      raise exception 'Đơn hàng chưa đạt giá trị tối thiểu để áp dụng voucher (Cần %đ).',
        v_voucher.min_order_value using errcode = '22023';
    end if;
    if v_voucher.usage_limit is not null and v_voucher.used_count >= v_voucher.usage_limit then
      raise exception 'Mã voucher đã hết lượt sử dụng.' using errcode = '22023';
    end if;

    v_discount := case v_voucher.discount_type
                    when 'amount'     then least(v_voucher.value, v_total)
                    when 'percentage' then floor(v_total * v_voucher.value / 100.0)::bigint
                  end;
    v_voucher_id := v_voucher.id;
  end if;

  -- ---- 5b. Giảm theo số lượng món (chỉ chốt khi thanh toán) ---------------
  if v_status = 'completed' then
    v_discount := v_discount + app.quantity_discount(p_branch_id, v_lines);
  end if;

  -- ---- 6. Khách hàng & đổi điểm -------------------------------------------
  if (p_payload->>'customer_id') is not null then
    select * into v_customer from public.customers
     where id = (p_payload->>'customer_id')::bigint and branch_id = p_branch_id
     for update;
    if not found then
      raise exception 'Khách hàng không tồn tại.' using errcode = '22023';
    end if;
    v_customer_id := v_customer.id;
    v_cust_name := v_customer.name;

    if v_redeem > 0 then
      if v_customer.points < v_redeem then
        raise exception 'Điểm tích lũy không đủ. Khách hàng có % điểm.',
          v_customer.points using errcode = '22023';
      end if;
      v_discount := v_discount + (v_redeem * 100);
    end if;
  elsif v_redeem > 0 then
    raise exception 'Phải chọn khách hàng mới đổi được điểm.' using errcode = '22023';
  end if;

  v_discount := least(v_discount, v_total);
  v_final    := v_total - v_discount;

  -- ---- 7. Đối chiếu thanh toán -------------------------------------------
  select coalesce(sum((e->>'amount')::bigint), 0) into v_paid
  from jsonb_array_elements(coalesce(p_payload->'payments', '[]'::jsonb)) e;

  if v_status = 'completed' and v_paid <> v_final then
    raise exception 'Tổng thanh toán phải bằng số tiền cuối cùng của đơn hàng (% ≠ %).',
      v_paid, v_final using errcode = '22023';
  end if;
  if v_status = 'draft' and v_paid > 0 then
    raise exception 'Đơn nháp không được ghi nhận thanh toán.' using errcode = '22023';
  end if;

  -- ---- 8. Ghi đơn ---------------------------------------------------------
  insert into public.sales_orders (
    organization_id, branch_id, customer_id, customer_name,
    total_amount, discount_amount, final_amount, payment_method,
    status, table_id, shift_id, voucher_id, created_by_id, offline_ref
  ) values (
    v_org, p_branch_id, v_customer_id, v_cust_name,
    v_total, v_discount, v_final,
    (p_payload->'payments'->0->>'method')::app.payment_method,
    v_status, v_table_id, v_shift.id,
    v_voucher_id, auth.uid(), v_offline_ref
  ) returning id into v_order_id;

  perform app.insert_order_lines(
    v_order_id, v_lines,
    case
      when v_status <> 'draft' then 'served'
      when v_kitchen then 'sent_to_kitchen'
      else 'pending'
    end::app.order_item_status
  );

  -- ---- 9. Khóa, kiểm tồn, trừ kho + sổ cái kho (gồm định lượng tùy chọn) --
  perform app.consume_order_lines_stock(v_org, p_branch_id, v_order_id, v_lines);

  -- Bật cờ ghi sổ cho bước 10 (thanh toán, sổ quỹ, điểm khách, voucher, ca).
  -- Không dựa vào hàm trừ kho: đơn toàn món không có công thức thì hàm đó
  -- thoát sớm và không bật cờ.
  perform set_config('app.ledger_write', 'on', true);

  -- ---- 10. Thanh toán + sổ quỹ + loyalty (chỉ khi completed) --------------
  if v_status = 'completed' then
    for v_pay in select value from jsonb_array_elements(p_payload->'payments') loop
      insert into public.payments (
        organization_id, branch_id, order_id, shift_id,
        method, amount, status, transaction_ref
      ) values (
        v_org, p_branch_id, v_order_id, v_shift.id,
        (v_pay->>'method')::app.payment_method,
        (v_pay->>'amount')::bigint, 'paid', v_pay->>'transaction_ref'
      );

      perform app.log_cashbook(
        v_org, p_branch_id, 'thu', 'Bán hàng',
        (v_pay->>'amount')::bigint,
        (v_pay->>'method')::app.payment_method,
        format('Thu tiền đơn bán hàng POS #%s - PT: %s', v_order_id, v_pay->>'method'),
        v_shift.id, 'sales_order', v_order_id
      );
    end loop;

    if v_customer_id is not null then
      update public.customers
         set points      = points - v_redeem + floor(v_final / 1000)::bigint,
             total_spent = total_spent + v_final
       where id = v_customer_id;
    end if;

    if v_voucher_id is not null then
      update public.vouchers set used_count = used_count + 1 where id = v_voucher_id;
    end if;

    update public.shifts
       set total_sales  = total_sales + v_final,
           total_orders = total_orders + 1
     where id = v_shift.id;

  elsif v_redeem > 0 then
    update public.customers set points = points - v_redeem where id = v_customer_id;
  end if;

  perform set_config('app.ledger_write', 'off', true);

  -- ---- 11. Hậu xử lý ------------------------------------------------------
  perform app.recalc_product_availability(v_org, p_branch_id);

  if v_status = 'completed' then
    perform app.emit_event(v_org, p_branch_id, 'OrderCompleted',
      jsonb_build_object('order_id', v_order_id, 'final_amount', v_final));

    if v_final >= 1000000 then
      perform app.emit_event(v_org, p_branch_id, 'HighValueOrder',
        jsonb_build_object('order_id', v_order_id, 'final_amount', v_final,
                           'customer_name', v_cust_name));
    end if;
  end if;

  return jsonb_build_object(
    'order_id',        v_order_id,
    'total_amount',    v_total,
    'discount_amount', v_discount,
    'final_amount',    v_final,
    'shift_id',        v_shift.id,
    'status',          v_status,
    'kitchen_handled', true
  );
end;
$$;

comment on function public.create_sales_order(bigint, jsonb) is
  'Tạo đơn POS. Đơn gắn bàn: khóa bàn, gộp vào đơn đang mở nếu có (draft) hoặc từ chối thanh toán thẳng khi bàn đang có đơn mở.';

create or replace function public.complete_draft_order(
  p_branch_id bigint,
  p_order_id  bigint,
  p_payload   jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_org          bigint;
  v_status       app.order_status := coalesce((p_payload->>'status')::app.order_status, 'completed');
  v_order        record;
  v_shift        record;
  v_total        bigint := 0;
  v_discount     bigint := 0;
  v_final        bigint := 0;
  v_paid         bigint := 0;
  v_voucher      record;
  v_voucher_id   bigint;
  v_customer     record;
  v_customer_id  bigint;
  v_customer_name text := 'Khach vang lai';
  v_redeem       bigint := coalesce((p_payload->>'points_to_redeem')::bigint, 0);
  v_items_count  integer := coalesce(jsonb_array_length(p_payload->'items'), 0);
  v_lines        jsonb;
  v_pay          jsonb;
begin
  perform app.assert_branch_access(p_branch_id);
  perform app.assert_service(p_branch_id, 'pos_fb');

  if v_status not in ('draft', 'completed') then
    raise exception 'Draft order can only be updated as draft or completed.' using errcode = '22023';
  end if;

  select * into v_order
  from public.sales_orders
  where id = p_order_id
    and branch_id = p_branch_id
    and status = 'draft'
  for update;
  if not found then
    raise exception 'Open draft order was not found for this branch.' using errcode = '22023';
  end if;

  v_org := v_order.organization_id;

  select * into v_shift
  from public.shifts
  where branch_id = p_branch_id and status = 'open'
  order by id desc
  for update;
  if not found then
    raise exception 'Please open a shift before updating or completing an order.' using errcode = '22023';
  end if;

  if v_items_count > 0 then
    v_lines := app.resolve_order_lines(p_branch_id, p_payload->'items');

    perform app.consume_order_lines_stock(v_org, p_branch_id, p_order_id, v_lines);

    perform app.insert_order_lines(
      p_order_id, v_lines,
      case
        when v_status = 'completed' then 'served'
        when coalesce((p_payload->>'send_to_kitchen')::boolean, false) then 'sent_to_kitchen'
        else 'pending'
      end::app.order_item_status
    );

    perform set_config('app.ledger_write', 'off', true);
  end if;

  select coalesce(sum(quantity * unit_price_snapshot), 0) into v_total
  from public.sales_order_items
  where order_id = p_order_id
    and status not in ('kitchen_cancelled', 'refunded');

  if p_payload ? 'voucher_code' and coalesce(p_payload->>'voucher_code', '') <> '' then
    select * into v_voucher
    from public.vouchers
    where branch_id = p_branch_id
      and upper(code) = upper(p_payload->>'voucher_code')
      and is_active
    for update;
    if not found then
      raise exception 'Voucher code is invalid or inactive.' using errcode = '22023';
    end if;
    if v_total < v_voucher.min_order_value then
      raise exception 'Order total does not meet voucher minimum value.' using errcode = '22023';
    end if;
    if v_status = 'completed'
       and v_voucher.usage_limit is not null
       and v_voucher.used_count >= v_voucher.usage_limit then
      raise exception 'Voucher usage limit has been reached.' using errcode = '22023';
    end if;

    v_discount := case v_voucher.discount_type
                    when 'amount' then least(v_voucher.value, v_total)
                    when 'percentage' then floor(v_total * v_voucher.value / 100.0)::bigint
                  end;
    v_voucher_id := v_voucher.id;
  end if;

  -- Giảm theo số lượng món: đếm trên toàn bộ món còn hiệu lực của đơn
  if v_status = 'completed' then
    v_discount := v_discount + app.quantity_discount(p_branch_id, (
      select coalesce(jsonb_agg(jsonb_build_object(
               'product_id', product_id, 'quantity', quantity, 'is_comp', is_comp)), '[]'::jsonb)
      from public.sales_order_items
      where order_id = p_order_id
        and status not in ('kitchen_cancelled', 'refunded')));
  end if;

  if p_payload ? 'customer_id' and coalesce(p_payload->>'customer_id', '') <> '' then
    select * into v_customer
    from public.customers
    where id = (p_payload->>'customer_id')::bigint
      and branch_id = p_branch_id
    for update;
    if not found then
      raise exception 'Customer does not exist.' using errcode = '22023';
    end if;
    v_customer_id := v_customer.id;
    v_customer_name := v_customer.name;

    if v_redeem > 0 then
      if v_customer.points < v_redeem then
        raise exception 'Customer does not have enough points.' using errcode = '22023';
      end if;
      v_discount := v_discount + (v_redeem * 100);
    end if;
  elsif v_redeem > 0 then
    raise exception 'A customer is required to redeem points.' using errcode = '22023';
  end if;

  v_discount := least(v_discount, v_total);
  v_final := v_total - v_discount;

  select coalesce(sum((e->>'amount')::bigint), 0) into v_paid
  from jsonb_array_elements(coalesce(p_payload->'payments', '[]'::jsonb)) e;

  if v_status = 'completed' and v_paid <> v_final then
    raise exception 'Payment total must equal final order amount (% <> %).',
      v_paid, v_final using errcode = '22023';
  end if;
  if v_status = 'draft' and v_paid > 0 then
    raise exception 'Draft orders cannot record payments.' using errcode = '22023';
  end if;

  update public.sales_orders
     set customer_id = v_customer_id,
         customer_name = coalesce(v_customer_name, 'Khach vang lai'),
         total_amount = v_total,
         discount_amount = v_discount,
         final_amount = v_final,
         payment_method = case
           when v_status = 'completed' and jsonb_array_length(coalesce(p_payload->'payments', '[]'::jsonb)) > 0
             then (p_payload->'payments'->0->>'method')::app.payment_method
           else null
         end,
         status = v_status,
         shift_id = v_shift.id,
         voucher_id = v_voucher_id
   where id = p_order_id;

  if v_status = 'completed' then
    perform set_config('app.ledger_write', 'on', true);

    for v_pay in select value from jsonb_array_elements(coalesce(p_payload->'payments', '[]'::jsonb)) loop
      insert into public.payments (
        organization_id, branch_id, order_id, shift_id,
        method, amount, status, transaction_ref
      ) values (
        v_org, p_branch_id, p_order_id, v_shift.id,
        (v_pay->>'method')::app.payment_method,
        (v_pay->>'amount')::bigint, 'paid', v_pay->>'transaction_ref'
      );

      perform app.log_cashbook(
        v_org, p_branch_id, 'thu', 'Ban hang',
        (v_pay->>'amount')::bigint,
        (v_pay->>'method')::app.payment_method,
        format('Thu tien don ban hang POS #%s - PT: %s', p_order_id, v_pay->>'method'),
        v_shift.id, 'sales_order', p_order_id
      );
    end loop;

    if v_customer_id is not null then
      update public.customers
         set points = points - v_redeem + floor(v_final / 1000)::bigint,
             total_spent = total_spent + v_final
       where id = v_customer_id;
    end if;

    if v_voucher_id is not null then
      update public.vouchers
         set used_count = used_count + 1
       where id = v_voucher_id;
    end if;

    update public.shifts
       set total_sales = total_sales + v_final,
           total_orders = total_orders + 1
     where id = v_shift.id;

    perform set_config('app.ledger_write', 'off', true);

    update public.sales_order_items
       set status = 'served'
     where order_id = p_order_id
       and status in ('pending', 'sent_to_kitchen');

    perform app.emit_event(v_org, p_branch_id, 'OrderCompleted',
      jsonb_build_object('order_id', p_order_id, 'final_amount', v_final));
  end if;

  perform app.recalc_product_availability(v_org, p_branch_id);

  return jsonb_build_object(
    'order_id', p_order_id,
    'total_amount', v_total,
    'discount_amount', v_discount,
    'final_amount', v_final,
    'shift_id', v_shift.id,
    'status', v_status
  );
end;
$$;

revoke all on function public.complete_draft_order(bigint, bigint, jsonb) from public, anon;
grant execute on function public.complete_draft_order(bigint, bigint, jsonb) to authenticated;
comment on function public.complete_draft_order(bigint, bigint, jsonb) is
  'Append new items to an open dine-in draft or complete it atomically with payments, cashbook, voucher usage, quantity discounts, loyalty, and shift totals.';
