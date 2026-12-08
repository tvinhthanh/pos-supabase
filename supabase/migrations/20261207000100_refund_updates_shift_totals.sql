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
