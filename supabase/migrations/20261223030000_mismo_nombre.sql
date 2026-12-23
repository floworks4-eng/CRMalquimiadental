-- Dos personas con el mismo primer nombre y distinto apellido no son la misma (un primo llamado igual).
create or replace function public.bot_same_person(p_a text, p_b text) returns boolean
language sql immutable security definer set search_path = ''
as $$
  with n as (select string_to_array(public.bot_norm(p_a), ' ') as a, string_to_array(public.bot_norm(p_b), ' ') as b)
  select (a[1] = b[1] and least(cardinality(a), cardinality(b)) = 1)
      or (select count(*) from (select unnest(a) intersect select unnest(b)) w) >= 2
    from n
$$;
