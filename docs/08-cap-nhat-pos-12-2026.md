# 08 — Cập nhật POS 12/2026

Tiếp theo [07](07-cap-nhat-pos-11-2026.md). Các thay đổi trên nhánh
`claude/custom-quantity-discount-b17405` (PR #6, #8 và PR sửa lỗi CI sau đó) và phần MoMo QR
của PR #7. Tất cả migration dưới đây **đã chạy trên Supabase production** ngày 06/12/2026.

---

## 1. Thay đổi nghiệp vụ

| # | Trước | Sau |
|---|---|---|
| 1 | Không có khuyến mãi theo số lượng | **Giảm theo SL từng món**: "Mua N giảm Xđ", tính theo bội số (mua 4 phô mai que, quy tắc mua 2 giảm 5k → giảm 10k) |
| 2 | Món chọn cho bàn chỉ nằm trên máy đó đến khi bấm Lưu bàn → máy khác không thấy đơn | **Tự lưu bàn khi rời**: đổi sang bàn khác, rời màn POS hoặc có mạng lại thì món của bàn tự lưu thành đơn nháp |
| 3 | Đơn hiển thị bằng id (`#64`): không biết của ngày nào, khó đối chiếu | **Mã đơn theo ngày** `DDMMYY-STT`, ví dụ `061226-001` |
| 4 | Thanh toán MoMo dùng ảnh QR cố định | Chủ quán **tải ảnh mã QR MoMo** ở Thông tin quán. Mã VietQR thì **điền sẵn số tiền + mã đơn** khi thanh toán |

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
