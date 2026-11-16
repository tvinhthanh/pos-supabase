-- =============================================================================
-- Keep-alive: giữ project Supabase gói Free không bị tạm dừng.
--
-- Gói Free tự pause project sau 7 ngày không có hoạt động. Frontend gọi
-- public.keepalive_ping() mỗi 24 giờ (web/src/hooks/useKeepAlive.ts) để ghi
-- một dữ liệu thật vào DB.
--
-- Chỉ có MỘT dòng (id = 1) nên bảng không phình. Server tự giới hạn: cách lần ghi
-- trước dưới 23 giờ thì không ghi lại — anon gọi dồn dập cũng chỉ là một lần đọc.
-- Bảng nằm trong schema app (không expose qua PostgREST); chỉ đi qua RPC.
-- =============================================================================
set client_encoding = 'UTF8';

create table if not exists app.keepalive (
  id           smallint primary key default 1 check (id = 1),
  last_ping_at timestamptz not null default now(),
  ping_count   bigint not null default 0
);

revoke all on table app.keepalive from public, anon, authenticated;

-- -infinity: lần gọi đầu tiên ghi ngay, không bị giới hạn 23 giờ chặn
insert into app.keepalive (id, last_ping_at) values (1, '-infinity') on conflict (id) do nothing;

create or replace function public.keepalive_ping() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_row app.keepalive%rowtype;
begin
  update app.keepalive
     set last_ping_at = now(),
         ping_count   = ping_count + 1
   where id = 1
     and last_ping_at < now() - interval '23 hours'
  returning * into v_row;

  if found then
    return jsonb_build_object('written', true, 'last_ping_at', v_row.last_ping_at, 'ping_count', v_row.ping_count);
  end if;

  select * into v_row from app.keepalive where id = 1;
  return jsonb_build_object('written', false, 'last_ping_at', v_row.last_ping_at, 'ping_count', v_row.ping_count);
end;
$$;

revoke all on function public.keepalive_ping() from public;
grant execute on function public.keepalive_ping() to anon, authenticated;

comment on function public.keepalive_ping() is
  'Ghi nhịp keep-alive (tối đa 1 lần / 23 giờ) để project Supabase gói Free không bị pause.';
