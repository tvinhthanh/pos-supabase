# 07 — Cập nhật POS 11/2026 & hướng dẫn port sang `pos-supabase-2`

Ghi lại những gì **đã chạy thật** trên nhánh `claude/menu-table-order-flow-c43c85`
(commit `b7dfd8a` → `a4a6317`, migration `20261129000100`–`000400` đã push lên
Supabase production ngày 29/11/2026), và cách đưa sang `c:\source\pos-supabase-2`.

> **Đọc mục 4 trước khi port.** `pos-supabase-2` đã tách xa repo này (đa cửa hàng,
> bán lẻ, cho thuê, website). Một số hàm SQL ở đây được viết lại **toàn bộ thân hàm**.
> Chép nguyên file sang bên kia sẽ **xóa mất các bản vá** mà repo đó đã gắn vào cùng hàm.

---

## 1. Thay đổi nghiệp vụ

| # | Trước | Sau |
|---|---|---|
| 1 | Vào thẳng menu, bàn chọn sau, giao diện bàn khó dùng | Bước 1 chọn **bàn** hoặc **Mang về**. Bước 2 mới vào món. Thanh mục tiêu có nút "Đổi bàn" |
| 2 | Rời màn hình giữa chừng thì mất đơn | Món đang chọn lưu theo **từng bàn / mang về / đơn**, quay lại vẫn còn |
| 3 | Đơn đã hủy vẫn hiện trên bàn (cache cũ) | So chữ ký đơn với danh sách đơn mở, lệch thì tải lại bàn |
| 4 | Không có chỗ xem đơn chưa xong | Tab **"Đang mở"**: đơn chưa thanh toán (cũ nhất trước), trạng thái bếp, tổng chờ thu |
| 5 | 2 máy cùng báo bếp cho 1 bàn trống → 2 đơn nháp → sót món, sót tiền | **Một bàn chỉ một đơn mở** (khóa ở DB, xem 2.1) |
| 6 | Đơn không gắn bàn (vd #14) mở ra không sửa được | Mở được theo id đơn, thêm món và thanh toán bình thường |
| 7 | Khách bắt buộc có SĐT, chỉ tìm theo SĐT | Tìm theo **tên hoặc SĐT, không dấu**. Không thấy thì tạo khách mới, **SĐT không bắt buộc** |
| 8 | Hạng khách chỉ đổi khi bấm "Tính lại hạng" | Hạng **tự cập nhật** theo `total_spent` (Vàng ≥ 5tr, Bạc ≥ 2tr) |
| 9 | Tặng món phải tặng cả dòng | Tặng **một phần số lượng** (tách dòng). Lý do gợi ý "Tri ân khách hạng …" cho Bạc/Vàng |
| 10 | Báo cáo quà tặng chỉ có trị giá bán | Thêm **chi phí quà (giá vốn)**, số đơn, số khách. Nhóm theo món / khách / nhân viên |
| 11 | Tìm món phải gõ đúng dấu | Tìm món **không dấu**, mọi từ khớp theo thứ tự bất kỳ, gồm cả tên tùy chọn món |
| 12 | "Hôm nay" tính theo ca (ca treo nhiều ngày thì số sai) | Tính theo **ngày bán hàng 6h sáng → 6h sáng hôm sau** |
| 13 | Màn đóng ca chỉ có tổng | Đóng ca có danh sách đơn **hoàn thành** hôm nay: giờ, món, hình thức thanh toán, khách, tiền |

### Quy tắc chốt

- **Ngày bán hàng**: `BUSINESS_DAY_START_HOUR = 6`, giờ của máy POS. Bán từ 12h trưa
  đến 2h đêm hôm sau vẫn là **một** ngày. Doanh số theo ca vẫn giữ riêng cho đối soát két.
- **Bàn đã có đơn mở**:
  - Lệnh **Lưu bàn / Báo bếp** (draft) → **gộp** món vào đơn đang mở. Khách và voucher
    của đơn cũ được giữ nếu lệnh mới không gửi.
  - Lệnh **thanh toán thẳng** → **từ chối** (`22023`). Máy đó phải tải lại bàn, vì
    thanh toán phải tính trên toàn bộ đơn của bàn.
- **Báo bếp** chỉ đổi trạng thái các món **mới**. Món đã ra (`served`) không bị kéo
  về `sent_to_kitchen` nữa (lỗi cũ: client update cả đơn).
- **Mang về**: chỉ có nút Thanh toán. Bàn: Lưu bàn / Báo bếp / Thanh toán. Hai nút đầu
  tắt khi không có món mới.

---

## 2. Database — 4 migration

### 2.1 `20261129000100_one_open_order_per_table.sql`

- Partial unique index `sales_orders_one_draft_per_table` trên
  `sales_orders(table_id) where status = 'draft' and table_id is not null`.
  Nếu dữ liệu đang có bàn trùng draft thì **bỏ qua** và `raise notice`. Phải dọn tay
  rồi chạy lại phần tạo index.
- Viết lại **toàn bộ** `public.create_sales_order(bigint, jsonb)`:
  1. `select … from tables where id = table_id for update`: các lệnh cho cùng bàn
     chạy tuần tự.
  2. Có draft trên bàn và lệnh mới là draft → gọi `complete_draft_order` để gộp, trả về
     `merged_into_order`, `kitchen_handled`.
  3. Có draft và lệnh mới là `completed` → `raise … using errcode = '22023'`.
  4. Payload có `send_to_kitchen: true` → dòng mới ghi luôn `status = 'sent_to_kitchen'`
     trong cùng transaction, trả `kitchen_handled: true`.
- Test pgTAP: `supabase/tests/one_open_order_per_table_test.sql` (10 test).

### 2.2 `20261129000200_customer_phone_optional.sql`

- `customers.phone` bỏ `NOT NULL`. SĐT rỗng chuyển thành `NULL`. Thêm check không cho
  chuỗi trắng.
- Unique `(branch_id, phone)` giữ nguyên. Postgres coi các `NULL` là khác nhau nên nhiều
  khách không SĐT vẫn hợp lệ.

### 2.3 `20261129000300_customer_tier_and_gift_cost.sql`

- `app.customer_tier_for(total_spent)` cùng ngưỡng với `recalculate_customer_tiers`.
- Trigger `customers_sync_tier` (before insert / update of `total_spent`) và một lần
  re-tier toàn bộ khách.
- Viết lại `get_sales_breakdown`: thêm `comp_cost`, `comp_orders`, `comp_customers`.
  Mỗi dòng comp có thêm `cost`, `customer_name`, `customer_tier`.

### 2.4 `20261129000400_accent_insensitive_customer_search.sql`

- Extension `unaccent` và `pg_trgm` (schema `extensions`).
- `app.fold_text(text)`: immutable, bỏ dấu, chữ thường, gộp khoảng trắng. Ví dụ
  "Nguyễn Văn Đùi Gà" → `nguyen van dui ga`.
- GIN trigram index `customers_name_fold_trgm`. Bỏ `customers_branch_name_idx`.
- RPC `public.search_customers(p_branch_id, p_query, p_limit default 8)`:
  - Mọi từ phải có trong tên đã bỏ dấu hoặc trong SĐT.
  - SĐT so theo chữ số, nên gõ "0912 345" vẫn khớp.
  - Xếp hạng: SĐT khớp đầu → tên khớp đầu → còn lại, rồi theo `total_spent`.
  - Chỉ cấp cho `authenticated`. Kiểm `app.assert_branch_access`.

---

## 3. Frontend (`web/src`)

| File | Nội dung |
|---|---|
| `app/pos/page.tsx` | Luồng chọn mục tiêu (`OrderTarget = takeaway \| table \| order`), giỏ nháp theo `targetKeyOf`, query `openOrders` riêng (`status=draft&limit=500`, 8s), đồng bộ nhiều tab, gift một phần, tìm món không dấu |
| `components/pos/TablesTab.tsx` | Viết lại thành bộ chọn: nút "Mang về" lớn, bàn theo khu vực, lọc Tất cả / Trống / Có khách, bàn có khách hiện số món + tiền + số phút ngồi, chấm báo món nháp |
| `components/pos/OpenOrdersTab.tsx` | **Mới**: tab "Đang mở" và mục "Đang chọn dở trên máy này" |
| `components/pos/CustomerPicker.tsx` | **Mới**: ô tìm khách (debounce), dropdown, form "Tạo khách mới" (tên bắt buộc, SĐT tùy chọn), `TierBadge` |
| `components/pos/helpers.ts` | `BUSINESS_DAY_START_HOUR`, `businessDayRange`, `isInBusinessDay` |
| `components/ShiftModal.tsx` | Doanh số + số đơn **hôm nay** theo ngày bán hàng, danh sách đơn mở rộng được, dòng ghi chú tổng cả ca để đối soát két |
| `components/SalesBreakdown.tsx` | Tab quà tặng: thẻ tổng (số phần, trị giá, chi phí, đơn/khách), nhóm theo món / khách / nhân viên |
| `utils/text.ts` | `foldText()`, `matchesSearch(query, ...fields)` |
| `utils/api.ts` | Lọc đơn `status`, `shift_id`, `from`, `to`. Endpoint `/api/v1/pos/customers/find` → `search_customers`. Insert khách cắt khoảng trắng tên, SĐT rỗng thành `null`. Gửi `send_to_kitchen`, chỉ tự update bếp khi `!kitchen_handled` |

### Đồng bộ nhiều tab / nhiều máy

| Khóa | Nơi lưu | Vai trò |
|---|---|---|
| `melio_pos_drafts_v2` | localStorage | Món nháp chưa lưu, theo từng mục tiêu. Ghi kiểu đọc-sửa-ghi, bỏ qua nếu không đổi |
| `melio_pos_tab_v1` | sessionStorage | Mục tiêu đang mở của **tab này** (mỗi tab một bàn khác được) |
| `melio_pos_orders` | BroadcastChannel | Báo các tab khác tải lại đơn sau khi lưu / thanh toán |

Giữa các **máy** khác nhau thì dựa vào DB (khóa bàn + unique index) và polling 8s.
Sự kiện `storage` so `oldValue`/`newValue` để chỉ cập nhật đúng khóa bị đổi.

---

## 4. Port sang `pos-supabase-2` — chỗ dễ vỡ

Đã đối chiếu với `pos-supabase-2` (HEAD `0cd0b77`):

- Bên đó chỉ thiếu 4 migration `20261129*` (và `keepalive_ping`). Các migration chung
  trước đó **giống hệt byte**.
- Bên đó **chưa có** `unaccent`, `pg_trgm`, `search_customers`, trigger hạng hay
  `foldText` (POS còn dùng `toLowerCase().includes`).

### 4.1 `create_sales_order` — KHÔNG chép nguyên hàm

`20261123000200_retail_advanced_rpc.sql` vá `create_sales_order` bằng
`pg_get_functiondef` + `replace` (giảm giá tay theo dòng / theo đơn cho bán lẻ). Bản
viết lại ở 2.1 dựa trên thân hàm **trước** bản vá đó, nên chép sang sẽ **mất giảm giá tay**.

Làm theo kiểu của repo đó: migration mới đọc `pg_get_functiondef`, chèn khối "khóa bàn
+ gộp / từ chối" ngay sau đoạn khóa ca, `raise exception` nếu không tìm thấy chỗ vá.

Khi gộp, gọi **`add_items_to_order(branch, order, items, send_to_kitchen)`**
(`20261122100100`) **thay cho** `complete_draft_order`. RPC đó đã khóa đơn rồi ca đúng
thứ tự, xử lý comp và báo bếp cho phần thêm. POS bên đó cũng đã dùng nó
(`add_items_order_id` trong `app/(admin)/pos/page.tsx`).

Thứ tự khóa phải giữ: **bàn → đơn nháp → ca**. `online_orders_rpc` khóa
`online_requests → ca`. Không có vòng khóa.

Đơn online (`20261119000300`, `20261124000200`) **không gắn `table_id`**, nên không đụng khóa bàn. Nếu sau này cho khách đặt tại bàn qua QR thì phải đi qua cùng khóa bàn.

Partial unique index vẫn port nguyên được. Chạy câu kiểm trùng trước:

```sql
select table_id, count(*) from sales_orders
where status = 'draft' and table_id is not null
group by 1 having count(*) > 1;
```

### 4.2 `complete_draft_order` — không đụng

Repo này không sửa hàm. `pos-supabase-2` đã vá nó 2 lần (`20261119000300` giữ khách,
`20261125000100` giữ giảm giá bằng điểm). Giữ nguyên.

### 4.3 `get_sales_breakdown` — viết lại trên bản hiện tại

Bản mới nhất bên kia vẫn là `20261111000500` (giống repo này), nên **chép được**. Nhưng
phải chạy lại `pg_get_functiondef` trên DB đích để chắc không có bản vá nào khác. Nếu có
cửa hàng bán lẻ / cho thuê thì `comp_cost` dùng `cost_snapshot`, đúng cho cả hai loại.

### 4.4 SĐT không bắt buộc — kiểm luồng online

`app.online_customer_id` (`20261119000300`) dùng
`on conflict (branch_id, phone) do update`. Khi `p_acc.phone` là `NULL` thì conflict
không xảy ra và **mỗi lần đặt tạo một khách mới**. Hàm này đã tìm theo `auth_user_id`
trước nên ổn với khách có tài khoản. Vẫn nên thêm test cho trường hợp tài khoản không SĐT.

Màn hình nào hiển thị `customer.phone` mà không kiểm `null` thì phải sửa. `RetailCheckout.tsx` không dùng SĐT. Còn phải soát trang thuê và trang khách.

### 4.5 Hạng tự động & tìm khách — port nguyên

`20261129000300` (phần tier) và `20261129000400` chép nguyên được. `app.assert_branch_access`
bên kia được định nghĩa lại trong `20261116000100_multi_shop_foundation.sql` nhưng
**giữ tên và chữ ký**, nên vẫn chạy. Kiểm lại sau khi push:

```sql
select app.fold_text('Nguyễn Văn Đùi Gà');           -- nguyen van dui ga
select public.search_customers(<branch>, 'dui ga');  -- ra khách trên
```

### 4.6 Frontend — port tay, không chép file

- POS bên đó ở `web/src/app/(admin)/pos/page.tsx` (1.309 dòng), đã có `add_items_to_order`,
  đa cửa hàng (`ShopSwitcher`), xuất Excel, dự báo doanh thu.
  - Chép được nguyên: `OpenOrdersTab.tsx`, `CustomerPicker.tsx`, `utils/text.ts`,
    hàm ngày bán hàng trong `helpers.ts`.
  - `TablesTab.tsx`: so props trước khi thay.
  - `page.tsx`: port **logic** (OrderTarget, giỏ theo mục tiêu, query đơn mở riêng,
    resync theo chữ ký, đồng bộ tab), không ghi đè file.
- Khóa localStorage nên **đổi tiền tố theo cửa hàng**, ví dụ `melio_pos_drafts_v2:<branch_id>`.
  Nhân viên đổi cửa hàng bằng `ShopSwitcher` không được thấy món nháp của cửa hàng khác.
- Ngày bán hàng 6h hợp với F&B. Cửa hàng **bán lẻ / cho thuê** nên dùng 0h. Đưa
  `BUSINESS_DAY_START_HOUR` thành cấu hình theo loại cửa hàng (hoặc theo `branches`).
- `ShiftModal.tsx` bên kia đã có trả hàng trừ doanh số ca (`20261126000200`). Ghép phần
  "hôm nay", đừng thay file.
- Luồng "chọn bàn trước" chỉ áp cho cửa hàng **F&B**. Bán lẻ giữ `RetailCheckout`.

### 4.7 Không port

- Việc xóa dữ liệu test ngày 29/11 (đơn #2–#13, món "test") chỉ cho production của repo
  này.
- `.temp` của Supabase CLI: `pos-supabase-2` dùng project riêng (`pos-rental-supabase`).

---

## 5. Checklist sau khi port

- [ ] `supabase db push`, rồi `supabase migration list` khớp local / remote
- [ ] `supabase test db`, gồm bản port của `one_open_order_per_table_test.sql`
- [ ] 2 tab cùng Báo bếp cho 1 bàn trống → 1 đơn, đủ món
- [ ] Tab A mở bàn 1, tab B mở bàn 2, thêm món ở cả hai, F5 → không lẫn
- [ ] Thanh toán thẳng khi bàn đã có đơn mở → báo lỗi, tải lại bàn
- [ ] Báo bếp thêm món → món đã ra vẫn là "đã ra"
- [ ] Bán lẻ có giảm giá tay vẫn đúng tiền (chống mất bản vá ở 4.1)
- [ ] Tìm "dui ga", "0912 345" ra khách. Tạo khách không SĐT
- [ ] Khách vượt 2tr → hạng Bạc ngay sau thanh toán
- [ ] Tặng 1/3 phần → tách dòng. Báo cáo quà có chi phí giá vốn
- [ ] Đơn 1h sáng tính vào "hôm nay" của ngày hôm trước
