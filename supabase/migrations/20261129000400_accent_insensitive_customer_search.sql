-- Tìm khách tại POS không cần gõ dấu: "nguyen van a" khớp "Nguyễn Văn A",
-- "dung" khớp "Dũng"/"Dung", mọi từ đều phải có (không cần đúng thứ tự),
-- SĐT so theo chữ số (gõ "0912 345" vẫn khớp "0912345678").

create extension if not exists unaccent with schema extensions;
create extension if not exists pg_trgm with schema extensions;

-- unaccent() không IMMUTABLE nên không index được trực tiếp; bọc lại với từ điển cố định.
create or replace function app.fold_text(p text)
returns text
language sql immutable parallel safe
set search_path = ''
as $$
  select regexp_replace(
           lower(extensions.unaccent('extensions.unaccent'::regdictionary, coalesce(p, ''))),
           '\s+', ' ', 'g')
$$;

create index if not exists customers_name_fold_trgm
  on public.customers using gin (app.fold_text(name) extensions.gin_trgm_ops);

drop index if exists public.customers_branch_name_idx;

create or replace function public.search_customers(
  p_branch_id bigint,
  p_query     text,
  p_limit     integer default 8
) returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_q      text := btrim(app.fold_text(p_query));
  v_digits text := regexp_replace(coalesce(p_query, ''), '\D', '', 'g');
  v_tokens text[];
begin
  perform app.assert_branch_access(p_branch_id);

  if v_q = '' then
    return '[]'::jsonb;
  end if;
  v_tokens := regexp_split_to_array(v_q, ' ');

  return coalesce((
    select jsonb_agg(to_jsonb(t) - 'rank' order by t.rank, t.total_spent desc, t.name)
    from (
      select c.id, c.name, c.phone, c.points, c.tier, c.total_spent,
             case
               when v_digits <> '' and length(v_digits) >= 3
                    and regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') like v_digits || '%' then 0
               when app.fold_text(c.name) like v_q || '%' then 1
               else 2
             end as rank
      from public.customers c
      where c.branch_id = p_branch_id
        and (
          -- Mọi từ có trong tên (không dấu) hoặc SĐT
          not exists (
            select 1 from unnest(v_tokens) tok
            where position(tok in app.fold_text(c.name) || ' ' || coalesce(c.phone, '')) = 0
          )
          -- Hoặc gõ SĐT có khoảng trắng / dấu chấm
          or (length(v_digits) >= 3
              and regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') like '%' || v_digits || '%')
        )
      order by rank, c.total_spent desc, c.name
      limit greatest(1, least(coalesce(p_limit, 8), 50))
    ) t
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.search_customers(bigint, text, integer) from public, anon;
grant execute on function public.search_customers(bigint, text, integer) to authenticated;
comment on function public.search_customers(bigint, text, integer) is
  'Tìm khách theo tên (không phân biệt dấu, từng từ) hoặc SĐT (theo chữ số) trong chi nhánh.';
