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
