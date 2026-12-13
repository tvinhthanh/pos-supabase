-- =============================================================================
-- Sửa 3 lỗi kho (12/2026)
--
-- 1. Hủy / hoàn HẾT đơn đã thanh toán → trả nguyên liệu về kho. Khôi phục đơn → trừ lại.
--    Làm bằng trigger trên sales_orders.status nên không phải viết lại refund_order /
--    restore_order (giữ nguyên các bản vá của hai hàm đó).
--    Hoàn MỘT PHẦN không hoàn kho (không biết món nào bị trả) — giữ quy tắc cũ.
-- 2. Chi tiền nhập kho / trả nợ NCC bằng tiền mặt phải tính vào CA đang mở. Trước đây
--    phiếu chi có shift_id = null nên đóng ca không trừ → két báo thiếu tiền.
-- 3. Phiếu điều chỉnh kho: dấu phải khớp loại (FOUND tăng, còn lại giảm).
-- =============================================================================
set client_encoding = 'UTF8';

-- ---------------------------------------------------------------------------
-- 1. Hoàn kho khi đơn bị hoàn hết, trừ lại khi khôi phục
-- ---------------------------------------------------------------------------
-- Mọi biến động kho của một đơn đều ghi stock_movements (reference sales_order, id đơn):
--   sale (−), kitchen_cancelled (+), refund (+ khi hoàn, − khi khôi phục).
-- Hoàn hết  → trả về đúng lượng đơn ĐANG giữ = −Σ mọi biến động của đơn.
-- Khôi phục → trừ lại đúng lượng đã trả = Σ biến động 'refund' của đơn.
create or replace function app.sync_order_stock_on_status()
returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_prev_flag text := coalesce(current_setting('app.ledger_write', true), 'off');
  r           record;
begin
  if new.status = 'refunded' then
    -- Khóa nguyên liệu theo thứ tự id (cùng thứ tự với lúc bán → không deadlock)
    perform 1 from public.ingredients i
    where i.id in (select m.ingredient_id from public.stock_movements m
                   where m.reference_type = 'sales_order' and m.reference_id = new.id)
    order by i.id
    for update;

    perform set_config('app.ledger_write', 'on', true);
    for r in
      select m.ingredient_id, -sum(m.quantity_delta) as qty
      from public.stock_movements m
      where m.reference_type = 'sales_order' and m.reference_id = new.id
      group by m.ingredient_id
      having -sum(m.quantity_delta) > 0
      order by m.ingredient_id
    loop
      update public.ingredients set stock = stock + r.qty where id = r.ingredient_id;
      insert into public.stock_movements (
        organization_id, branch_id, ingredient_id, movement_type,
        quantity_delta, reference_type, reference_id
      ) values (
        new.organization_id, new.branch_id, r.ingredient_id, 'refund',
        r.qty, 'sales_order', new.id
      );
    end loop;
    perform set_config('app.ledger_write', v_prev_flag, true);
    perform app.recalc_product_availability(new.organization_id, new.branch_id);

  elsif old.status = 'refunded' and new.status in ('completed', 'partially_refunded') then
    perform 1 from public.ingredients i
    where i.id in (select m.ingredient_id from public.stock_movements m
                   where m.reference_type = 'sales_order' and m.reference_id = new.id
                     and m.movement_type = 'refund')
    order by i.id
    for update;

    select i.name, i.unit, i.stock, x.qty into r
    from (
      select m.ingredient_id, sum(m.quantity_delta) as qty
      from public.stock_movements m
      where m.reference_type = 'sales_order' and m.reference_id = new.id
        and m.movement_type = 'refund'
      group by m.ingredient_id
      having sum(m.quantity_delta) > 0
    ) x
    join public.ingredients i on i.id = x.ingredient_id
    where i.stock < x.qty
    limit 1;
    if found then
      raise exception 'Kho không đủ % để khôi phục đơn (cần % %, còn % %). Nhập kho hoặc điều chỉnh kho trước.',
        r.name, r.qty, r.unit, r.stock, r.unit using errcode = '22023';
    end if;

    perform set_config('app.ledger_write', 'on', true);
    for r in
      select m.ingredient_id, sum(m.quantity_delta) as qty
      from public.stock_movements m
      where m.reference_type = 'sales_order' and m.reference_id = new.id
        and m.movement_type = 'refund'
      group by m.ingredient_id
      having sum(m.quantity_delta) > 0
      order by m.ingredient_id
    loop
      update public.ingredients set stock = stock - r.qty where id = r.ingredient_id;
      insert into public.stock_movements (
        organization_id, branch_id, ingredient_id, movement_type,
        quantity_delta, reference_type, reference_id
      ) values (
        new.organization_id, new.branch_id, r.ingredient_id, 'refund',
        -r.qty, 'sales_order', new.id
      );
    end loop;
    perform set_config('app.ledger_write', v_prev_flag, true);
    perform app.recalc_product_availability(new.organization_id, new.branch_id);
  end if;

  return null;
end;
$$;
revoke all on function app.sync_order_stock_on_status() from public, anon, authenticated;

drop trigger if exists sales_orders_sync_stock on public.sales_orders;
create trigger sales_orders_sync_stock
  after update of status on public.sales_orders
  for each row
  when (old.status is distinct from new.status)
  execute function app.sync_order_stock_on_status();

-- ---------------------------------------------------------------------------
-- 2. Phiếu chi nhập kho / trả nợ NCC → gắn vào ca đang mở
-- ---------------------------------------------------------------------------
-- close_shift tính két = đầu ca + thu − chi của các dòng sổ quỹ TIỀN MẶT có shift_id
-- của ca. create_inventory_import / pay_supplier_debt ghi shift_id = null nên tiền
-- lấy trong két trả NCC không bị trừ → đóng ca báo thiếu tiền.
create or replace function app.cashbook_attach_open_shift()
returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.shift_id is null and new.reference_type in ('import', 'supplier_debt') then
    select s.id into new.shift_id
    from public.shifts s
    where s.branch_id = new.branch_id and s.status = 'open'
    order by s.id desc
    limit 1;
  end if;
  return new;
end;
$$;
revoke all on function app.cashbook_attach_open_shift() from public, anon, authenticated;

drop trigger if exists cashbook_attach_open_shift on public.cashbook;
create trigger cashbook_attach_open_shift
  before insert on public.cashbook
  for each row execute function app.cashbook_attach_open_shift();

-- ---------------------------------------------------------------------------
-- 3. Dấu của phiếu điều chỉnh khớp loại
-- ---------------------------------------------------------------------------
-- Trước đây chọn "Hư hỏng" mà nhập 5 thì kho TĂNG 5. Phiếu cũ sai dấu (nếu có) giữ
-- nguyên (not valid), phiếu mới bị chặn.
alter table public.inventory_adjustments
  drop constraint if exists inventory_adjustments_sign_matches_type;
alter table public.inventory_adjustments
  add constraint inventory_adjustments_sign_matches_type
  check ((type = 'FOUND') = (quantity_delta > 0)) not valid;

-- Phiếu nhập trùng nguyên liệu trên 2 dòng làm giá vốn bình quân tính sai (vòng lặp
-- đọc tồn cũ cho cả 2 dòng). Giao diện đã gộp, DB chặn luôn.
create or replace function app.guard_import_duplicate_lines()
returns trigger
language plpgsql set search_path = '' as $$
begin
  if exists (
    select 1 from public.inventory_import_items
    where import_id = new.import_id and ingredient_id = new.ingredient_id and id <> new.id
  ) then
    raise exception 'Phiếu nhập có 2 dòng cùng một nguyên liệu. Gộp thành một dòng.'
      using errcode = '22023';
  end if;
  return new;
end;
$$;

drop trigger if exists inventory_import_items_no_duplicate on public.inventory_import_items;
create trigger inventory_import_items_no_duplicate
  after insert on public.inventory_import_items
  for each row execute function app.guard_import_duplicate_lines();
