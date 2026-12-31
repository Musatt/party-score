-- ============================================================
--  2026-12-31 測試後的修正（migration: fixes_2026_12_31）
-- ============================================================
--  對應「修改決定-2026-12-31.md」：
--   #3  相同答案合併成一個選項（假答案和真答案一樣→算真答案；兩個假答案一樣→合併，作者各自得分）
--   #4  同名不再直接變成別人：player_join / member_join 遇到同名先問；別支手機在用的名字要確認才能搶
--   #6  同一場名字不能重複（participants 唯一索引）
--   #7  已結束的場不能改分數、加人、改名、刪人（要先「繼續這一場」）
--   #10 主控台登出時刪掉資料庫的裝置紀錄（host_logout）
--   #12 問答作答要帶手機鑰匙（submit_answer 驗證是不是本人）
--  還原用的舊版本在 supabase/rollback-2026-12-31.sql
-- ============================================================

-- ---------- #6 同一場名字不能重複 ----------
create unique index if not exists participants_session_name_key on public.participants (session_id, name);
create unique index if not exists members_team_name_key on public.members (participant_id, name);

-- ---------- #7 已結束的場不能改 ----------
create or replace function public.guard_ended_session() returns trigger
language plpgsql security definer set search_path = '' as $$
declare sid uuid; st text;
begin
  sid := case when tg_op = 'DELETE' then old.session_id else new.session_id end;
  select status into st from public.sessions where id = sid;
  -- 整場被刪掉時（連帶刪除）找不到場，放行
  if st is null or st <> 'ended' then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  -- 參賽者：只擋新增、刪除、改名字和顏色（手機認領會更新 phone_at，不擋）
  -- 分兩層判斷：score_events 沒有 name 欄位，寫在同一個條件裡會出錯
  if tg_table_name = 'participants' and tg_op = 'UPDATE' then
    if new.name is not distinct from old.name and new.color is not distinct from old.color then
      return new;
    end if;
  end if;
  raise exception 'ended';
end $$;
revoke execute on function public.guard_ended_session() from public, anon, authenticated;

drop trigger if exists guard_ended on public.score_events;
create trigger guard_ended before insert or update or delete on public.score_events
  for each row execute function public.guard_ended_session();
drop trigger if exists guard_ended on public.participants;
create trigger guard_ended before insert or update or delete on public.participants
  for each row execute function public.guard_ended_session();

-- ---------- #10 主控台登出 ----------
create or replace function public.host_logout() returns text
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.host_devices
    where token_hash = encode(extensions.digest(public.req_host_token(), 'sha256'), 'hex');
  return 'ok';
end $$;
revoke all on function public.host_logout() from public;
grant execute on function public.host_logout() to anon, authenticated;

-- ---------- #4 認領：別支手機在用的人，要帶 p_force 才能搶 ----------
drop function if exists public.claim_person(uuid, uuid, text);
create or replace function public.claim_person(p_session uuid, p_person uuid, p_key text, p_force boolean default false) returns text
language plpgsql security definer set search_path = '' as $$
declare s public.sessions; h text; old uuid[]; cur text;
begin
  if length(coalesce(p_key, '')) < 24 then return 'bad_key'; end if;
  select * into s from public.sessions where id = p_session;
  if s.id is null then return 'no_session'; end if;
  if s.mode = 'team' then
    if not exists (select 1 from public.members where id = p_person and session_id = p_session) then return 'who'; end if;
  else
    if not exists (select 1 from public.participants where id = p_person and session_id = p_session) then return 'who'; end if;
  end if;
  h := encode(extensions.digest(p_key, 'sha256'), 'hex');
  select key_hash into cur from public.person_keys where person_id = p_person;
  if cur is not null and cur <> h and not p_force then return 'taken'; end if;
  select coalesce(array_agg(person_id), '{}') into old
    from public.person_keys where session_id = p_session and key_hash = h and person_id <> p_person;
  delete from public.person_keys where person_id = any(old);
  update public.participants set phone_at = null where id = any(old);
  update public.members set phone_at = null where id = any(old);
  insert into public.person_keys (person_id, session_id, key_hash) values (p_person, p_session, h)
    on conflict (person_id) do update set key_hash = excluded.key_hash, updated_at = now();
  update public.participants set phone_at = now() where id = p_person;
  update public.members set phone_at = now() where id = p_person;
  return 'ok';
end $$;
grant execute on function public.claim_person(uuid, uuid, text, boolean) to anon, authenticated;

-- 個人賽自己打名字加入：同名時回 'exists'（手機問「是你嗎？」），確定是本人才帶 p_existing = true 拿回那個人
drop function if exists public.player_join(uuid, text);
create or replace function public.player_join(p_session uuid, p_name text, p_existing boolean default false)
returns uuid language plpgsql security definer set search_path = '' as $$
declare s record; n int; new_id uuid; palette text[] := array['#ff4d4d','#3d8bff','#ffd23f','#2ed47a','#b06cff','#ff9f1c','#ff6fb5','#22d3ee','#c3e84a','#ff7a59','#7c8cff','#f5f5f5'];
begin
  p_name := btrim(coalesce(p_name, ''));
  if length(p_name) < 1 or length(p_name) > 12 then raise exception 'bad name'; end if;
  select * into s from public.sessions where id = p_session;
  if not found or s.status <> 'live' or s.mode <> 'individual' then raise exception 'closed'; end if;
  select id into new_id from public.participants where session_id = p_session and name = p_name;
  if found then
    if p_existing then return new_id; end if;
    raise exception 'exists';
  end if;
  select count(*) into n from public.participants where session_id = p_session;
  if n >= 30 then raise exception 'full'; end if;
  insert into public.participants (session_id, name, color, sort)
    values (p_session, p_name, palette[(n % array_length(palette, 1)) + 1], n)
    returning id into new_id;
  return new_id;
end $$;
revoke all on function public.player_join(uuid, text, boolean) from public;
grant execute on function public.player_join(uuid, text, boolean) to anon, authenticated;

-- 隊伍賽報名字：同隊同名且別支手機在用時回 'taken'，確定是本人才帶 p_force
drop function if exists public.member_join(uuid, uuid, text, text);
create or replace function public.member_join(p_session uuid, p_team uuid, p_name text, p_key text, p_force boolean default false) returns uuid
language plpgsql security definer set search_path = '' as $$
declare s public.sessions; mid uuid; n int; r text;
begin
  p_name := btrim(coalesce(p_name, ''));
  if length(p_name) < 1 or length(p_name) > 12 then raise exception 'bad name'; end if;
  select * into s from public.sessions where id = p_session;
  if s.id is null or s.status <> 'live' or s.mode <> 'team' then raise exception 'closed'; end if;
  if not exists (select 1 from public.participants where id = p_team and session_id = p_session) then raise exception 'who'; end if;
  select id into mid from public.members where session_id = p_session and participant_id = p_team and name = p_name;
  if mid is null then
    select count(*) into n from public.members where session_id = p_session;
    if n >= 80 then raise exception 'full'; end if;
    insert into public.members (session_id, participant_id, name) values (p_session, p_team, p_name) returning id into mid;
  end if;
  r := public.claim_person(p_session, mid, p_key, p_force);
  if r <> 'ok' then raise exception '%', r; end if;
  return mid;
end $$;
grant execute on function public.member_join(uuid, uuid, text, text, boolean) to anon, authenticated;

-- ---------- #12 問答作答要證明是本人 ----------
-- 個人賽：p_person ＝ 參賽者本人；隊伍賽：p_person ＝ 隊員，且要屬於 p_participant 這一隊
drop function if exists public.submit_answer(uuid, int, uuid, int);
create or replace function public.submit_answer(p_segment uuid, p_idx int, p_participant uuid, p_choice int, p_person uuid, p_key text)
returns text language plpgsql security definer set search_path = '' as $$
declare lv record; n_total int; n_answered int; s public.sessions;
begin
  select * into lv from public.quiz_live where segment_id = p_segment;
  if not found or lv.phase <> 'question' or lv.idx <> p_idx then return 'closed'; end if;
  if lv.deadline is not null and now() > lv.deadline + interval '1.5 seconds' then return 'late'; end if;
  if not exists (select 1 from public.participants where id = p_participant and session_id = lv.session_id) then
    return 'who';
  end if;
  select * into s from public.sessions where id = lv.session_id;
  if not public.person_ok(lv.session_id, p_person, p_key) then return 'who'; end if;
  if s.mode = 'team' then
    if not exists (select 1 from public.members where id = p_person and participant_id = p_participant) then return 'who'; end if;
  elsif p_person <> p_participant then return 'who';
  end if;
  if p_choice < 0 or p_choice >= jsonb_array_length(lv.options) then return 'bad'; end if;
  insert into public.answers (segment_id, idx, participant_id, choice)
    values (p_segment, p_idx, p_participant, p_choice)
    on conflict do nothing;
  if not found then return 'already'; end if;
  update public.quiz_live
    set answered = answered || to_jsonb(p_participant::text), updated_at = now()
    where segment_id = p_segment and not (answered ? p_participant::text);
  -- 全部的人都答了就自動停止作答
  select count(*) into n_total from public.participants where session_id = lv.session_id;
  select count(*) into n_answered from public.answers where segment_id = p_segment and idx = p_idx;
  if n_answered >= n_total then
    update public.quiz_live set phase = 'locked', updated_at = now()
      where segment_id = p_segment and phase = 'question';
  end if;
  return 'ok';
end $$;
revoke all on function public.submit_answer(uuid, int, uuid, int, uuid, text) from public;
grant execute on function public.submit_answer(uuid, int, uuid, int, uuid, text) to anon, authenticated;

-- ---------- #3 相同答案合併 ----------
-- 比對用的寫法：全形半形統一、拿掉所有空白和句尾標點、英文不分大小寫
create or replace function public.bd__norm(p text) returns text
language sql immutable set search_path = '' as $$
  select lower(regexp_replace(regexp_replace(normalize(coalesce(p, ''), NFKC), '\s+', '', 'g'),
    '[。．.,，、!！?？~～…]+$', ''))
$$;
revoke execute on function public.bd__norm(text) from public, anon, authenticated;

-- 選項格式：{"t":文字, "by":第一個作者或 null(真答案), "bys":[所有作者], "dups":[寫得跟真答案一樣的人]}
create or replace function public.bd__to_vote(p_segment uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare lv public.bd_live; it public.bd_items; g public.bd_games; q public.bd_questions;
  v_truth text; v_backup boolean; v_opts jsonb; v_tk text;
begin
  select * into lv from public.bd_live where segment_id = p_segment for update;
  if lv.phase is distinct from 'write' then return; end if;
  select * into it from public.bd_items where segment_id = p_segment and idx = lv.idx;
  select * into g from public.bd_games where segment_id = p_segment;
  select * into q from public.bd_questions where id = it.question_id;
  select w.text into v_truth from public.bd_writes w where w.segment_id = p_segment and w.idx = lv.idx and w.person_id = it.knower;
  v_backup := v_truth is null;
  if v_backup then v_truth := coalesce(q.short_answer, '（沒有答案）'); end if;
  v_tk := public.bd__norm(v_truth);
  with w as (
    select w.person_id, w.text, w.updated_at, public.bd__norm(w.text) as k
    from public.bd_writes w
    where w.segment_id = p_segment and w.idx = lv.idx
      and w.person_id is distinct from it.knower and lv.writers ? w.person_id::text
  )
  select jsonb_agg(z.o order by random()) into v_opts from (
    select jsonb_build_object('t', v_truth, 'by', null, 'bys', '[]'::jsonb,
      'dups', coalesce((select jsonb_agg(w.person_id order by w.updated_at) from w where w.k = v_tk), '[]'::jsonb)) as o
    union all
    select jsonb_build_object(
      't', (array_agg(w.text order by w.updated_at))[1],
      'by', (array_agg(w.person_id order by w.updated_at))[1],
      'bys', jsonb_agg(w.person_id order by w.updated_at),
      'dups', '[]'::jsonb)
    from w where w.k <> v_tk
    group by w.k
  ) z;
  update public.bd_items set options = v_opts, truth_text = v_truth, used_backup = v_backup
    where segment_id = p_segment and idx = lv.idx;
  update public.bd_live set phase = 'vote', voted = '[]',
    options = (select jsonb_agg(e.v -> 't' order by e.i) from jsonb_array_elements(v_opts) with ordinality as e(v, i)),
    deadline = now() + make_interval(secs => g.vote_secs), updated_at = now()
    where segment_id = p_segment;
end $$;

-- 這個選項是不是 p_person 寫的（合併的選項，每個作者都算）
create or replace function public.bd__is_own(p_opt jsonb, p_person uuid, p_knower uuid) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(p_opt -> 'bys', '[]'::jsonb) ? p_person::text
      or (p_opt ->> 'by') = p_person::text
      or (p_person = p_knower and (p_opt ->> 'by') is null)
$$;
revoke execute on function public.bd__is_own(jsonb, uuid, uuid) from public, anon, authenticated;

create or replace function public.bd__results(p_segment uuid, p_stage int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare lv public.bd_live; it public.bd_items; q public.bd_questions; v_truth int; v_opts jsonb; v_tc jsonb;
begin
  select * into lv from public.bd_live where segment_id = p_segment;
  select * into it from public.bd_items where segment_id = p_segment and idx = lv.idx;
  select * into q from public.bd_questions where id = it.question_id;
  select (o.i - 1)::int into v_truth from jsonb_array_elements(it.options) with ordinality as o(v, i)
    where (o.v ->> 'by') is null limit 1;
  select jsonb_agg(jsonb_build_object(
      'i', o.i - 1, 'by', o.v -> 'by', 'bys', coalesce(o.v -> 'bys', '[]'::jsonb),
      'dups', case when p_stage = 2 then coalesce(o.v -> 'dups', '[]'::jsonb) else '[]'::jsonb end,
      'votes', coalesce((select jsonb_agg(x.person_id order by x.updated_at) from public.bd_votes x
                 where x.segment_id = p_segment and x.idx = lv.idx and x.choice = o.i - 1
                   and x.person_id is distinct from it.knower and it.voters ? x.person_id::text), '[]'::jsonb))
    order by o.i) into v_opts
    from jsonb_array_elements(it.options) with ordinality as o(v, i)
    where p_stage = 2 or (o.v ->> 'by') is not null;
  if p_stage = 2 then v_tc := coalesce(it.team_choice, '{}');
  else
    select coalesce(jsonb_object_agg(e.k, e.val), '{}') into v_tc
      from jsonb_each(coalesce(it.team_choice, '{}')) as e(k, val)
      where e.val = 'null'::jsonb or (e.val #>> '{}')::int is distinct from v_truth;
  end if;
  return jsonb_build_object('stage', p_stage, 'opts', coalesce(v_opts, '[]'), 'team_choice', v_tc, 'setter', it.setter)
    || case when p_stage = 2 then jsonb_build_object(
         'truth', v_truth, 'knower', it.knower, 'official', q.answer,
         'used_backup', it.used_backup, 'voided', it.voided) else '{}'::jsonb end;
end $$;

create or replace function public.bd__score(p_segment uuid, p_stage int) returns void
language plpgsql security definer set search_path = '' as $$
declare lv public.bd_live; it public.bd_items; s public.sessions; v_truth int; n int; rn int;
begin
  select * into lv from public.bd_live where segment_id = p_segment;
  select * into it from public.bd_items where segment_id = p_segment and idx = lv.idx;
  select * into s from public.sessions where id = lv.session_id;
  rn := lv.idx + 1;
  delete from public.score_events where segment_id = p_segment and round_no = rn and source = 'bd';
  select (o.i - 1)::int into v_truth from jsonb_array_elements(it.options) with ordinality as o(v, i)
    where (o.v ->> 'by') is null limit 1;

  if s.mode = 'team' then
    if it.voided and p_stage = 2 then
      if exists (select 1 from public.participants where id = it.setter) then
        insert into public.score_events (session_id, segment_id, participant_id, points, round_no, reason, source)
          values (s.id, p_segment, it.setter, -1, rn, '知情者寫錯', 'bd');
      end if;
      return;
    end if;
    select count(*) into n from jsonb_each(coalesce(it.team_choice, '{}')) as e(k, val)
      where e.val = 'null'::jsonb or (e.val #>> '{}')::int is distinct from v_truth;
    if n > 0 and exists (select 1 from public.participants where id = it.setter) then
      insert into public.score_events (session_id, segment_id, participant_id, points, round_no, reason, source)
        values (s.id, p_segment, it.setter, n, rn, '猜題隊猜錯 ' || n || ' 隊', 'bd');
    end if;
    if p_stage = 2 then
      insert into public.score_events (session_id, segment_id, participant_id, points, round_no, reason, source)
        select s.id, p_segment, e.k::uuid, 1, rn, '猜中真答案', 'bd'
        from jsonb_each(coalesce(it.team_choice, '{}')) as e(k, val)
        where e.val <> 'null'::jsonb and (e.val #>> '{}')::int = v_truth
          and exists (select 1 from public.participants p where p.id = e.k::uuid);
    end if;
    return;
  end if;

  -- 個人賽
  if it.voided and p_stage = 2 then
    if exists (select 1 from public.participants where id = it.knower) then
      insert into public.score_events (session_id, segment_id, participant_id, points, round_no, reason, source)
        values (s.id, p_segment, it.knower, -2, rn, '知情者寫錯', 'bd');
    end if;
    return;
  end if;
  -- 假答案每騙到一票 +1（合併的假答案，每個作者都算）
  insert into public.score_events (session_id, segment_id, participant_id, points, round_no, reason, source)
    select s.id, p_segment, a.author::uuid, count(*)::int, rn, '騙到 ' || count(*) || ' 票', 'bd'
    from jsonb_array_elements(it.options) with ordinality as o(v, i)
    cross join lateral jsonb_array_elements_text(
      case when jsonb_array_length(coalesce(o.v -> 'bys', '[]'::jsonb)) > 0 then o.v -> 'bys' else jsonb_build_array(o.v -> 'by') end
    ) as a(author)
    join public.bd_votes x on x.segment_id = p_segment and x.idx = lv.idx and x.choice = o.i - 1
    where (o.v ->> 'by') is not null
      and x.person_id is distinct from it.knower
      and x.person_id::text <> a.author
      and it.voters ? x.person_id::text
      and exists (select 1 from public.participants p where p.id = a.author::uuid)
    group by a.author;
  if p_stage = 2 then
    insert into public.score_events (session_id, segment_id, participant_id, points, round_no, reason, source)
      select s.id, p_segment, x.person_id, 2, rn, '猜中真答案', 'bd'
      from public.bd_votes x
      where x.segment_id = p_segment and x.idx = lv.idx and x.choice = v_truth
        and x.person_id is distinct from it.knower and it.voters ? x.person_id::text
        and exists (select 1 from public.participants p where p.id = x.person_id);
  end if;
end $$;

create or replace function public.bd_vote(p_segment uuid, p_idx int, p_person uuid, p_key text, p_choice int) returns text
language plpgsql security definer set search_path = '' as $$
declare lv public.bd_live; it public.bd_items;
begin
  select * into lv from public.bd_live where segment_id = p_segment for update;
  if lv.segment_id is null or lv.phase <> 'vote' or lv.idx <> p_idx then return 'closed'; end if;
  if lv.deadline is not null and now() > lv.deadline + interval '2 seconds' then return 'late'; end if;
  if not public.person_ok(lv.session_id, p_person, p_key) then return 'who'; end if;
  if not (lv.voters ? p_person::text) then return 'not_voter'; end if;
  select * into it from public.bd_items where segment_id = p_segment and idx = p_idx;
  if p_choice is null then
    delete from public.bd_votes where segment_id = p_segment and idx = p_idx and person_id = p_person;
  else
    if p_choice < 0 or p_choice >= jsonb_array_length(it.options) then return 'bad'; end if;
    if public.bd__is_own(it.options -> p_choice, p_person, it.knower) then return 'own'; end if;
    insert into public.bd_votes (segment_id, idx, person_id, choice) values (p_segment, p_idx, p_person, p_choice)
      on conflict (segment_id, idx, person_id) do update set choice = excluded.choice, updated_at = now();
  end if;
  update public.bd_live set
    voted = (select coalesce(jsonb_agg(v.person_id), '[]') from public.bd_votes v where v.segment_id = p_segment and v.idx = p_idx),
    updated_at = now()
    where segment_id = p_segment;
  return 'ok';
end $$;

create or replace function public.bd_me(p_segment uuid, p_person uuid, p_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare lv public.bd_live; it public.bd_items; v_own int; v_team uuid; v_tv jsonb;
begin
  select * into lv from public.bd_live where segment_id = p_segment;
  if lv.segment_id is null or not public.person_ok(lv.session_id, p_person, p_key) then
    return jsonb_build_object('ok', false);
  end if;
  select * into it from public.bd_items where segment_id = p_segment and idx = lv.idx;
  if it.options is not null then
    select (o.i - 1)::int into v_own from jsonb_array_elements(it.options) with ordinality as o(v, i)
      where public.bd__is_own(o.v, p_person, it.knower) limit 1;
  end if;
  select participant_id into v_team from public.members where id = p_person;
  if v_team is not null and lv.voters ? p_person::text then
    select coalesce(jsonb_agg(jsonb_build_object('p', v.person_id, 'c', v.choice)), '[]') into v_tv
      from public.bd_votes v join public.members m on m.id = v.person_id
      where v.segment_id = p_segment and v.idx = lv.idx and m.participant_id = v_team;
  end if;
  return jsonb_build_object('ok', true, 'idx', lv.idx,
    'text', (select text from public.bd_writes where segment_id = p_segment and idx = lv.idx and person_id = p_person),
    'vote', (select choice from public.bd_votes where segment_id = p_segment and idx = lv.idx and person_id = p_person),
    'own', v_own, 'team_votes', coalesce(v_tv, '[]'));
end $$;
