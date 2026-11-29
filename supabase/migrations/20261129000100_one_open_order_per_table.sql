-- Một bàn chỉ có MỘT đơn đang mở (draft), kể cả khi nhiều máy / nhiều tab gọi món cùng lúc.
--
-- Trước đây create_sales_order không kiểm tra bàn: hai máy cùng "Báo bếp" cho bàn trống
-- sẽ tạo 2 đơn nháp cho 1 bàn, máy mở bàn chỉ thấy 1 đơn → sót món / sót tiền.
--
-- Giờ:
--   * Khóa dòng bàn (FOR UPDATE) → mọi lệnh tạo đơn cho cùng 1 bàn chạy tuần tự.
--   * Bàn đã có đơn mở + lệnh là draft (Lưu bàn / Báo bếp) → GỘP món vào đơn đang mở
--     qua complete_draft_order (giữ khách / voucher của đơn cũ nếu lệnh không gửi).
--   * Bàn đã có đơn mở + lệnh là thanh toán thẳng → từ chối, máy đó phải tải lại bàn
--     (thanh toán phải tính trên toàn bộ đơn của bàn).
--   * Báo bếp cho đơn mới được ghi trong cùng transaction (không còn update rời ở client
--     làm đổi trạng thái cả món đã ra).
--   * Unique index một draft / bàn làm chốt chặn cuối ở DB.

do $$
begin
  if exists (
    select 1 from public.sales_orders
     where status = 'draft' and table_id is not null
     group by table_id having count(*) > 1
  ) then
    raise notice 'Có bàn đang có nhiều hơn 1 đơn nháp — bỏ qua unique index, cần gộp/hủy tay rồi chạy lại.';
  else
    create unique index if not exists sales_orders_one_draft_per_table
      on public.sales_orders (table_id)
      where status = 'draft' and table_id is not null;
  end if;
end;
$$;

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
