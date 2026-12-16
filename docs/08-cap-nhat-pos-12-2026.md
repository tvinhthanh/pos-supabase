# 08 — Cập nhật POS 12/2026

Tiếp theo [07](07-cap-nhat-pos-11-2026.md). Các thay đổi trên nhánh
`claude/custom-quantity-discount-b17405` (PR #6, #8, #9, #12), phần MoMo QR của PR #7,
và các thay đổi hủy / khôi phục đơn ngày 07/12.

Trạng thái trên Supabase production (10/12/2026):

| Migration | Production |
|---|---|
| `20261130000100` → `20261207000200` | Đã chạy |
| `20261207000300_refund_reason_required` | Đã chạy ngày 08/12/2026 (`db push`) |
| `20261208000100_inventory_fixes` | Đã chạy ngày 10/12/2026 (`db push`). Trước đó thử trong transaction rollback, 16/16 test đạt |

---

## 1. Thay đổi nghiệp vụ

| # | Trước | Sau |
|---|---|---|
| 1 | Không có khuyến mãi theo số lượng | **Giảm theo SL từng món**: "Mua N giảm Xđ", tính theo bội số (mua 4 phô mai que, quy tắc mua 2 giảm 5k → giảm 10k) |
| 2 | Món chọn cho bàn chỉ nằm trên máy đó đến khi bấm Lưu bàn → máy khác không thấy đơn | **Tự lưu bàn khi rời**: đổi sang bàn khác, rời màn POS hoặc có mạng lại thì món của bàn tự lưu thành đơn nháp |
| 3 | Đơn hiển thị bằng id (`#64`): không biết của ngày nào, khó đối chiếu | **Mã đơn theo ngày** `DDMMYY-STT`, ví dụ `061226-001` |
| 4 | Thanh toán MoMo dùng ảnh QR cố định | Chủ quán **tải ảnh mã QR MoMo** ở Thông tin quán. Mã VietQR thì **điền sẵn số tiền + mã đơn** khi thanh toán |
| 5 | Thu tiền mặt phải tự nhẩm tiền thối | Bấm Thanh toán (tiền mặt) → **nhập tiền khách đưa**, thấy ngay **tiền thối**. Hóa đơn in cả hai |
| 6 | Hủy đơn không trừ doanh số ca → màn Ca lệch với Tổng quan | Hủy / hoàn tiền **trừ luôn doanh số ca đang mở**. Tổng quan tự tải lại |
| 7 | Hủy nhầm thì không lấy lại được | Chủ quán / quản lý **khôi phục đơn đã hủy** về Hoàn tất |
| 8 | Hủy đơn có lý do mặc định "Yêu cầu từ nhân viên" | **Bắt buộc nhập lý do** hủy, hộp thoại ghi rõ đơn nào |
| 9 | Hủy / hoàn hết đơn đã thanh toán **không trả nguyên liệu** về kho (trái với tài liệu nghiệp vụ) | Hoàn hết → trả đúng lượng đơn đang giữ. Khôi phục → trừ lại, kho không đủ thì chặn |
| 10 | Trả tiền mặt nhập kho / nợ NCC không gắn ca → đóng ca **báo thiếu tiền** | Phiếu chi tự gắn vào ca đang mở |
| 11 | Phiếu điều chỉnh: chọn "Hư hỏng" mà nhập số dương thì kho **tăng** | Chỉ nhập số lượng, dấu theo loại (Kiểm dư tăng, còn lại giảm). Có nút **Từ chối** |

### Quy tắc chốt

**Giảm theo số lượng**

- Cấu hình trên từng món: `bulk_min_qty` (≥ 2) và `bulk_discount` (> 0). Tắt thì cả hai về rỗng hoặc 0.
- Mức giảm của món là `floor(tổng SL của món trong đơn / bulk_min_qty) × bulk_discount`. Món tặng (`is_comp`) không tính.
- Thứ tự cộng: voucher → giảm SL → đổi điểm, tổng **không vượt** tiền hàng:
  ```
  discount = min(voucher + giảm SL + điểm đổi, total_amount)
  ```
- Chỉ áp khi đơn **thanh toán** (`completed`). Đơn nháp chưa trừ, nên khách gọi thêm cho đủ số lượng vẫn được giảm.
- Giỏ hàng POS hiện riêng từng dòng "Giảm SL: tên món ×SL" và dòng "Giảm giá voucher". Thẻ món có nhãn quy tắc.

**Tự lưu bàn**

- Chỉ áp cho giỏ của **bàn** (`table:<id>`). Mang về và đơn đang mở không tự lưu.
- Lưu bằng lệnh draft thường (`send_to_kitchen: false`), nên **không báo bếp**. Nếu bàn đã có đơn mở thì gộp vào đơn đó (quy tắc một bàn một đơn ở 07).
- Lỗi (mất mạng, hết ca…) thì món **vẫn giữ trên máy**, báo "Chưa lưu được …". Có mạng lại sẽ thử lại.

**Mã đơn**

- Ngày là **ngày bán hàng** giờ Việt Nam, bắt đầu 6h sáng, giống "hôm nay" ở POS. Đơn lúc 1h đêm 07/12 vẫn là `061226-…`.
- STT đếm lại từ 001 mỗi ngày, **riêng từng chi nhánh**.
- Mã được cấp lúc **tạo** đơn, nên đơn nháp lưu bàn cũng có mã.
- Đơn hủy hoặc bị xóa vẫn giữ số đã cấp: STT có thể nhảy cóc, nhưng không bao giờ trùng.
- `id` vẫn là khóa chính. `order_code` chỉ để hiển thị và tìm. Thiếu mã thì giao diện hiện `#id`.

**QR MoMo điền sẵn tiền**

- Chỉ áp cho mã **VietQR** (NAPAS, AID `A000000727`). Mã MoMo "nhận tiền từ ngân hàng" thường là loại này.
- Mã loại khác (mã ví riêng) giữ nguyên. Khách tự nhập số tiền như cũ, màn hình ghi rõ.

**Tiền khách đưa / tiền thối**

- Chỉ hiện khi hình thức là **Tiền mặt**. Chuyển khoản và MoMo thanh toán thẳng như cũ.
- Có nút chọn nhanh: "Vừa đủ", tổng làm tròn lên bội số 10k / 50k / 100k / 200k / 500k (tối đa 5 nút). Để trống ô nghĩa là khách đưa vừa đủ.
- Đưa thiếu thì hiện "Còn thiếu X" màu đỏ và **không cho xác nhận**.
- Tiền thối tính lại theo `final_amount` server trả về, không theo số trên giỏ. Tiền thối hiện trong thông báo và in trên hóa đơn.
- **Không lưu vào DB.** Tiền khách đưa chỉ in trên hóa đơn. Sổ quỹ và `payments` vẫn ghi đúng số tiền của đơn.

**Hủy và khôi phục đơn**

- Hủy (hoàn tiền) phải có **lý do không rỗng**. Cả giao diện và DB (`refund_order`) đều chặn.
- Doanh số ca (`shifts.total_sales`, `total_orders`) được **dựng lại từ các đơn của ca** sau mỗi lần hủy hoặc khôi phục, nên cũng tự sửa số lệch từ trước. Ca đã chốt giữ nguyên số lúc chốt.
- Khôi phục: chỉ **owner / manager**, chỉ đơn đã hủy / đã hoàn, phải nhập lý do. `refunds` và sổ quỹ chỉ được ghi thêm, nên khôi phục **không xóa** khoản hoàn mà:
  - ghi một dòng `refund_reversals` (append-only) đánh dấu khoản hoàn đã bị đảo;
  - trả tiền lại vào `payments` và ghi sổ quỹ một khoản **thu** (`order_restore`);
  - đặt đơn về `completed` và cộng lại điểm cho khách.
- Mọi chỗ cộng tiền hoàn (`refund_order`, `get_financial_report`) **bỏ qua khoản đã đảo**.

**Kho khi hủy / khôi phục đơn**

- Mọi biến động kho của đơn ghi `stock_movements` với `reference_type = 'sales_order'`:
  `sale` (−), `kitchen_cancelled` (+), `refund` (+ khi hoàn, − khi khôi phục).
- Đơn chuyển sang `refunded` (hoàn hết) → trả về `−Σ` mọi biến động của đơn, tức đúng lượng đơn đang giữ.
  Hủy rồi khôi phục rồi hủy lại cũng không trả trùng.
- Đơn rời `refunded` (khôi phục) → trừ lại `Σ` biến động `refund`. Kho không đủ thì báo
  "Kho không đủ … để khôi phục đơn" và không khôi phục.
- Hoàn **một phần** không đổi kho (không biết món nào bị trả). Hoàn nốt phần còn lại thì trả kho cả đơn.

---

## 2. Database

### 2.1 `20261130000100_quantity_discount.sql`

- `products.bulk_min_qty integer check (>= 2)` và `products.bulk_discount bigint default 0`. Constraint `products_bulk_discount_consistent`: bật thì có cả hai, tắt thì không có cái nào.
- `app.quantity_discount(p_branch_id, p_lines jsonb) returns bigint`: gộp SL theo món, bỏ dòng comp, cộng mức giảm.
- Viết lại `create_sales_order` và `complete_draft_order` (bản mới nhất của hai hàm là ở đây). Giảm SL chỉ cộng khi `completed`. `complete_draft_order` tính trên `sales_order_items` còn hiệu lực (bỏ `kitchen_cancelled` và dòng đã hoàn).
- Không cần RPC riêng để sửa quy tắc. Manager trở lên được update trực tiếp bảng `products` (policy `products_write` có sẵn). Trigger `products_price_guard` chỉ chặn đổi **giá**, nên không chặn hai cột này.

### 2.2 `20261206000100_branch_momo_qr.sql` (PR #7)

- `branches.momo_qr_payload text`: lưu **nội dung** mã QR (chuỗi EMV), không lưu ảnh. Check: ≤ 512 ký tự, dạng `000201…6304XXXX`.
- `app.emv_crc16(text)`: checksum EMV. `update_branch_profile` nhận `momo_qr_payload` và từ chối mã sai checksum.

### 2.3 `20261206000200_daily_order_code.sql`

- `app.business_date(timestamptz) returns date`: `(giờ VN − 6 tiếng)::date`.
- Bảng `app.order_day_counters(branch_id, business_date, last_no)`. Không cấp quyền cho `anon` / `authenticated`.
- Cột mới `sales_orders.business_date`, `daily_no`, `order_code`, đều `NOT NULL`. Unique `(branch_id, order_code)`.
- Đơn cũ được đánh mã theo thứ tự thời gian trong từng ngày. Bộ đếm được khởi tạo từ đó.
- Trigger `BEFORE INSERT` `sales_orders_assign_code` → `app.assign_order_code()` (security definer). Hàm upsert bộ đếm `last_no + 1 … returning`: khóa dòng, nên hai máy bán cùng lúc không bị trùng số. Client không phải gửi gì, bản web cũ vẫn tạo đơn được.
- File chạy lại an toàn: `if not exists`, chỉ đánh mã đơn còn thiếu, bộ đếm lấy `greatest`.

> **Sự cố version trùng (06/12).** Migration mã đơn ban đầu đặt số `20261206000100`,
> trùng với `branch_momo_qr` của PR #7. Job CI "Database" lỗi
> `duplicate key … schema_migrations_pkey`. Đã đổi tên thành `…000200`. Trên production
> đã chạy `supabase migration repair` (000200 → applied, 000100 → reverted), sau đó
> `db push --include-all` để chạy `branch_momo_qr` (trước đó chưa chạy).
> Trước khi đặt tên migration mới, chạy `ls supabase/migrations | tail` trên **main mới nhất**.

### 2.4 `20261207000100_refund_updates_shift_totals.sql`

- `refund_order` trừ số tiền hoàn khỏi `total_sales` của ca đang mở, và trừ 1 đơn khỏi `total_orders` khi hoàn hết.

### 2.5 `20261207000200_restore_cancelled_order.sql`

- Bảng `public.refund_reversals(refund_id unique, order_id, reason, created_by_id, …)`: RLS chỉ cho đọc theo chi nhánh, trigger append-only.
- `app.order_active_refunds(order_id)`: tổng hoàn còn hiệu lực (bỏ khoản đã đảo).
- `app.recalc_shift_totals(shift_id)`: dựng lại doanh số ca từ đơn còn hiệu lực trừ phần đang hoàn. `refund_order` và `restore_order` đều gọi hàm này.
- RPC `public.restore_order(p_branch_id, p_order_id, p_reason)`: `assert_role(owner, manager, superadmin)`, `assert_service('pos_fb')`.
- Viết lại `refund_order` và `get_financial_report` để bỏ qua khoản hoàn đã đảo.

### 2.6 `20261207000300_refund_reason_required.sql`

- `refund_order` từ chối lý do rỗng: "Phải nhập lý do hủy / hoàn tiền đơn." (`22023`).

### 2.7 `20261208000100_inventory_fixes.sql`

- Trigger `sales_orders_sync_stock` (after update of `status`) → `app.sync_order_stock_on_status()`:
  hoàn / trừ kho theo mục "Kho khi hủy / khôi phục đơn". Dùng trigger để không phải viết lại
  `refund_order` / `restore_order`. Khóa nguyên liệu theo thứ tự id, giữ nguyên cờ `app.ledger_write` của hàm gọi.
- Trigger `cashbook_attach_open_shift` (before insert): dòng sổ quỹ `reference_type` `import` / `supplier_debt`
  chưa có ca thì gắn ca đang mở. `close_shift` chỉ cộng dòng tiền mặt có `shift_id` của ca.
- Constraint `inventory_adjustments_sign_matches_type`: `(type = 'FOUND') = (quantity_delta > 0)`, `not valid`
  (phiếu cũ giữ nguyên).
- Trigger `inventory_import_items_no_duplicate`: một phiếu nhập không được có 2 dòng cùng nguyên liệu
  (giá vốn bình quân sẽ tính sai).
- Test: `supabase/tests/inventory_fixes_test.sql` (16 test).

> Bản chạy tay trên Supabase SQL Editor nằm ở `supabase/snippets/` (`20261207_deploy_momo_cancel_restore.sql`,
> `20261207_deploy_refund_reason_required.sql`). Snippet **không ghi** vào `schema_migrations`.
> Chạy bằng snippet thì sau đó phải `supabase migration repair --linked --status applied <version>`,
> nếu không lần `db push` sau sẽ chạy lại migration đó.

---

## 3. Frontend (`web/src`)

| File | Nội dung |
|---|---|
| `utils/quantityDiscount.ts` | **Mới**: `hasBulkRule`, `bulkRuleLabel` ("Mua N giảm Xđ"), `quantityDiscounts(lines, productsById)`, cùng công thức với SQL để giỏ hàng hiện đúng số trước khi thanh toán |
| `app/menu/page.tsx` | Nút **"Giảm theo SL"** dưới giá món, mở modal "Mua đủ (phần)" / "Giảm (đ)" / Tắt. Gọi `PATCH /api/v1/pos/products/:id` |
| `app/pos/page.tsx` | Nhãn giảm SL trên thẻ món. Dòng giảm trong giỏ. `autoSaveHeldTables(exceptKey)` gọi khi đổi mục tiêu, khi có mạng lại và khi rời trang. `MomoQrPanel` dùng `withAmount` |
| `components/pos/helpers.ts` | `orderCode(order)`: trả `order_code`, thiếu thì `#id` |
| `components/pos/{OpenOrdersTab,KitchenTab,OrderHistoryTab}.tsx`, `components/ShiftModal.tsx` | Hiện mã đơn thay cho `#id` |
| `components/ReceiptModal.tsx` | "Số HĐ" và tiêu đề trang in dùng `order_code` |
| `utils/api.ts` | Tạo đơn / chốt draft trả thêm `order_code` (`orderCodeOf`) để hóa đơn in ngay có mã |
| `utils/paymentQr.ts` | Đọc mã QR từ ảnh (`jsqr`), kiểm checksum, vẽ lại (`qrcode`). `supportsAmount` và `withAmount(payload, amount, note)`: đổi `01=11` → `12`, thêm `54` = số tiền, `62/08` = nội dung (bỏ dấu, ≤ 25 ký tự), tính lại CRC |
| `app/settings/page.tsx` | Tải ảnh mã QR MoMo lên (PR #7) |
| `app/pos/page.tsx` → `CashTenderModal`, `cashSuggestions` | Popup tiền mặt. Số khách đưa giữ trong `cashGivenRef` đến khi `createOrderMutation` thành công (cả đơn offline). Lỗi thì xóa |
| `components/ReceiptModal.tsx` | `cash_received`, `change_amount` (tùy chọn) → dòng "Tiền khách đưa" / "Tiền thối" dưới Tổng cộng |
| `components/pos/OrderHistoryTab.tsx`, `utils/rpc.ts` | Nút **Khôi phục** cho đơn đã hủy (và đơn bị sửa tay về completed nhưng còn khoản hoàn) → `restore_order` |
| `app/pos/page.tsx` (hủy đơn) | Hộp thoại hủy ghi mã đơn, bắt buộc lý do. Hủy / thanh toán xong thì làm mới số liệu Tổng quan |
| `app/page.tsx` | Tổng quan tải lại khi quay lại cửa sổ |
| `app/inventory/adjustments/page.tsx` | Chọn loại trước, chỉ nhập số lượng, hiện "kho sẽ tăng / giảm X". Trạng thái tiếng Việt. Nút **Từ chối** (`POST /api/v1/adjustments/:id/reject`) |

### Chi tiết tự lưu bàn

- Đọc `melio_pos_drafts_v2`. Với mỗi khóa `table:<id>` có món, POST `/api/v1/pos/orders` dạng
  `{status: "draft", send_to_kitchen: false, table_id, items, customer_id, voucher_code, payments: []}`.
- Lưu xong: bỏ đúng các `lineId` đã gửi, ghi lại nháp, báo tab khác qua `BroadcastChannel`, tải lại đơn, báo "Đã tự lưu Bàn X (n món) — máy khác đã thấy."
- Ref `autoSaving` chặn gửi trùng một bàn. Khi rời trang, lệnh lưu chạy qua `setTimeout` + `mountedRef`, nên React StrictMode (mount → unmount → mount khi dev) không lưu nhầm.

---

## 4. Việc làm tay trên production (06/12/2026)

- Xóa đơn test #64 (35.000đ, MoMo): `delete` đơn, nên `sales_order_items` và `payments` tự xóa theo.
  Sổ quỹ chỉ được ghi thêm, không sửa / xóa (`cashbook_append_only`), nên ghi **bút toán chi bù** 35.000đ
  qua `app.log_cashbook` ("Hủy đơn test #64 … bù lại khoản thu", ca 2). Số dư quay về 5.593.000đ.
  Dòng audit `OrderCompleted` của #64 vẫn còn.
- Cách làm này dùng lại được cho các đơn test khác: xóa đơn, rồi ghi bút toán ngược chiều với dòng sổ quỹ của đơn.
  Không tắt trigger append-only, cũng không dùng `app.purge_org` (chỉ dành cho xóa cả cửa hàng).

---

## 5. Checklist kiểm thử

- [ ] Đặt "Mua 2 giảm 5k" cho một món. Bán 4 phần → giảm 10k. Thêm 1 phần tặng → vẫn 10k
- [ ] Voucher + giảm SL lớn hơn tiền hàng → tổng thanh toán 0đ, không âm
- [ ] Lưu bàn 1 phần, gọi thêm 1 phần rồi thanh toán → có giảm SL
- [ ] Máy A chọn món cho bàn 1 rồi chuyển sang bàn 2 → máy B thấy bàn 1 có đơn nháp, bếp chưa nhận
- [ ] Rút mạng rồi đổi bàn → báo chưa lưu, món còn. Cắm mạng lại → tự lưu
- [ ] Đơn đầu tiên sau 6h sáng là `DDMMYY-001`. Đơn lúc 1h đêm thuộc ngày hôm trước
- [ ] Hai máy thanh toán cùng lúc → hai mã khác nhau
- [ ] Hóa đơn in, tab Đang mở, Bếp, Lịch sử, Đóng ca đều hiện mã mới
- [ ] Tải mã QR MoMo (VietQR) → thanh toán MoMo, quét bằng app ngân hàng / MoMo → đã điền đúng số tiền
- [ ] Mã QR không phải VietQR → hiện mã gốc, kèm dòng "Khách nhập đúng số tiền này khi chuyển"
- [ ] Đơn 135k, tiền mặt, khách đưa 200k → thối 65k. Hóa đơn in "Tiền khách đưa 200.000đ / Tiền thối 65.000đ"
- [ ] Khách đưa 100k cho đơn 135k → báo còn thiếu 35k, không xác nhận được. Để trống → thanh toán vừa đủ
- [ ] Hủy đơn để trống lý do → bị chặn. Hủy xong → doanh số ca và Tổng quan cùng giảm
- [ ] Khôi phục đơn vừa hủy (tài khoản quản lý) → đơn Hoàn tất, sổ quỹ có dòng thu, doanh số ca tăng lại, điểm khách cộng lại
- [ ] Nhân viên thường không thấy / không dùng được nút Khôi phục
- [ ] Món có định lượng: bán → kho giảm. Hủy đơn → kho về như cũ. Khôi phục → kho giảm lại
- [ ] Nhập kho trả tiền mặt 100k → đóng ca không báo thiếu 100k
- [ ] Phiếu "Hư hỏng" 5 → duyệt → kho giảm 5. Từ chối → kho không đổi
