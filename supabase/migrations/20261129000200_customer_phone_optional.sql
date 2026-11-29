-- Khách hàng tạo nhanh tại quầy chỉ cần tên; SĐT không bắt buộc.
-- Unique (branch_id, phone) vẫn giữ: NULL không đụng nhau, SĐT trống được đổi thành NULL
-- để nhiều khách không có SĐT vẫn tạo được.

alter table public.customers alter column phone drop not null;

update public.customers set phone = null where btrim(phone) = '';

alter table public.customers
  add constraint customers_phone_not_blank check (phone is null or btrim(phone) <> '');

-- Tìm khách theo tên / SĐT tại POS
create index if not exists customers_branch_name_idx on public.customers (branch_id, lower(name));
