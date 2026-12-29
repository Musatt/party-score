-- ============================================================
--  瞎掰字典（2026-12-29 加的，migration: bd_game）
-- ============================================================
--  規則寫在 規劃-瞎掰字典.md。資料庫這邊的重點：
--  * 誰是知情者、官方答案、哪個假答案是誰寫的，全部放在只有主控台讀得到的表；
--    螢幕和手機看的 bd_live 只放「現在能公開的」，公布那一刻才寫進結果。
--  * 主控台雖然讀得到那些表，但畫面上一律不顯示（主持人自己也在玩）。
--  * 玩家手機沒有帳號，靠「手機鑰匙」證明自己是誰：選名字時手機產生一把隨機鑰匙，
--    資料庫只存雜湊（person_keys）。寫答案、投票、看官方答案都要帶這把鑰匙。
--  * 「人」：個人賽＝participants 一列；隊伍賽＝members（隊員）一列，隊伍本身還是 participants。
-- ============================================================

-- ---------- 隊員、手機鑰匙 ----------

alter table public.participants add column if not exists phone_at timestamptz; -- 有手機認領過這個人（個人賽）

create table public.members (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions (id) on delete cascade,
  participant_id uuid not null references public.participants (id) on delete cascade, -- 屬於哪一隊
  name text not null check (length(name) between 1 and 12),
  phone_at timestamptz,
  created_at timestamptz not null default now()
);
create index on public.members (session_id);

create table public.person_keys (
  person_id uuid primary key,
  session_id uuid not null references public.sessions (id) on delete cascade,
  key_hash text not null,
  updated_at timestamptz not null default now()
);

-- ---------- 瞎掰字典的題庫 ----------

create table public.bd_questions (
  id uuid primary key default gen_random_uuid(),
  category text not null check (category in ('patent', 'invention', 'fact')),
  prompt text not null check (length(prompt) between 1 and 200),
  answer text not null check (length(answer) between 1 and 600),       -- 官方答案（公布時秀出來）
  short_answer text not null check (length(short_answer) between 1 and 30), -- 簡短版真答案：知情者沒交時頂上（原則 15 字內）
  note text,
  status text not null default 'active' check (status in ('active', 'archived')),
  is_test boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.bd_question_uses (
  id bigint generated always as identity primary key,
  question_id uuid not null references public.bd_questions (id) on delete cascade,
  session_id uuid references public.sessions (id) on delete set null,
  session_name text,
  used_at timestamptz not null default now()
);
create index on public.bd_question_uses (question_id);

-- ---------- 一個瞎掰字典段落 ----------

create table public.bd_games (
  segment_id uuid primary key references public.segments (id) on delete cascade,
  session_id uuid not null references public.sessions (id) on delete cascade,
  write_secs int not null default 180 check (write_secs between 30 and 900),
  vote_secs int not null default 30 check (vote_secs between 10 and 300),
  categories text[] not null default '{patent,invention,fact}',
  created_at timestamptz not null default now()
);

-- 每一題的秘密（只有主控台讀得到，畫面不顯示）
create table public.bd_items (
  segment_id uuid not null references public.segments (id) on delete cascade,
  idx int not null,
  question_id uuid references public.bd_questions (id) on delete set null,
  setter uuid,                       -- 出題隊（隊伍賽）
  knower uuid,                       -- 知情者
  writers jsonb not null default '[]',
  voters jsonb not null default '[]',
  truth_text text,
  used_backup boolean not null default false,
  options jsonb,                     -- 打亂後的選項 [{"t":"文字","by":"誰寫的，null＝真答案"}]
  team_choice jsonb,                 -- 隊伍賽：{"隊伍 id": 選項位置 或 null（沒投）}
  voided boolean not null default false, -- 知情者寫錯，這題不算
  primary key (segment_id, idx)
);

create table public.bd_writes (
  segment_id uuid not null references public.segments (id) on delete cascade,
  idx int not null,
  person_id uuid not null,
  text text not null check (length(text) between 1 and 30),
  updated_at timestamptz not null default now(),
  primary key (segment_id, idx, person_id)
);

create table public.bd_votes (
  segment_id uuid not null references public.segments (id) on delete cascade,
  idx int not null,
  person_id uuid not null,
  choice int not null,
  updated_at timestamptz not null default now(),
  primary key (segment_id, idx, person_id)
);

-- 螢幕和手機看的「現在」。只放可以公開的東西
create table public.bd_live (
  segment_id uuid primary key references public.segments (id) on delete cascade,
  session_id uuid not null references public.sessions (id) on delete cascade,
  idx int not null default -1,
  total int not null default 0,
  phase text not null default 'lobby' check (phase in ('lobby', 'write', 'vote', 'voted', 'reveal1', 'reveal2', 'finished')),
  category text,
  prompt text,
  setter uuid,
  writers jsonb not null default '[]',
  submitted jsonb not null default '[]',
  voters jsonb not null default '[]',
  voted jsonb not null default '[]',
  options jsonb,                     -- 投票時：["文字", ...]，不含作者
  results jsonb,                     -- 公布後才寫
  deadline timestamptz,
  updated_at timestamptz not null default now()
);

-- ---------- 安全規則 ----------

alter table public.members          enable row level security;
alter table public.person_keys      enable row level security; -- 不寫規則：網頁完全碰不到
alter table public.bd_questions     enable row level security;
alter table public.bd_question_uses enable row level security;
alter table public.bd_games         enable row level security;
alter table public.bd_items         enable row level security;
alter table public.bd_writes        enable row level security;
alter table public.bd_votes         enable row level security;
alter table public.bd_live          enable row level security;

do $$
declare t text;
begin
  foreach t in array array['members','bd_games','bd_live'] loop
    execute format('create policy "大家都能看" on public.%I for select to anon, authenticated using (true)', t);
    execute format('create policy "主控台能新增" on public.%I for insert to anon, authenticated with check ((select public.is_host()))', t);
    execute format('create policy "主控台能修改" on public.%I for update to anon, authenticated using ((select public.is_host())) with check ((select public.is_host()))', t);
    execute format('create policy "主控台能刪除" on public.%I for delete to anon, authenticated using ((select public.is_host()))', t);
  end loop;
  foreach t in array array['bd_questions','bd_question_uses','bd_items','bd_writes','bd_votes'] loop
    execute format('create policy "只有主控台" on public.%I for all to anon, authenticated using ((select public.is_host())) with check ((select public.is_host()))', t);
  end loop;
end $$;

-- ---------- 手機認領身分 ----------

create or replace function public.person_ok(p_session uuid, p_person uuid, p_key text) returns boolean
language sql stable security definer set search_path = '' as $$
  select length(coalesce(p_key, '')) >= 24 and exists (
    select 1 from public.person_keys k
    where k.person_id = p_person and k.session_id = p_session
      and k.key_hash = encode(extensions.digest(p_key, 'sha256'), 'hex'))
$$;

-- 這支手機就是這個人（個人賽＝參賽者；隊伍賽＝隊員）。同一支手機換人時，原本的人就沒有手機了
create or replace function public.claim_person(p_session uuid, p_person uuid, p_key text) returns text
language plpgsql security definer set search_path = '' as $$
declare s public.sessions; h text; old uuid[];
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

-- 隊伍賽：手機選了隊伍再報自己的名字，變成那一隊的隊員
create or replace function public.member_join(p_session uuid, p_team uuid, p_name text, p_key text) returns uuid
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
  r := public.claim_person(p_session, mid, p_key);
  if r <> 'ok' then raise exception '%', r; end if;
  return mid;
end $$;

-- ---------- 瞎掰字典：內部用（網頁不能直接呼叫） ----------

-- 寫答案時間結束 → 定出真答案、把真假答案打亂，開始投票
create or replace function public.bd__to_vote(p_segment uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare lv public.bd_live; it public.bd_items; g public.bd_games; q public.bd_questions;
  v_truth text; v_backup boolean; v_opts jsonb;
begin
  select * into lv from public.bd_live where segment_id = p_segment for update;
  if lv.phase is distinct from 'write' then return; end if;
  select * into it from public.bd_items where segment_id = p_segment and idx = lv.idx;
  select * into g from public.bd_games where segment_id = p_segment;
  select * into q from public.bd_questions where id = it.question_id;
  select w.text into v_truth from public.bd_writes w where w.segment_id = p_segment and w.idx = lv.idx and w.person_id = it.knower;
  v_backup := v_truth is null;
  if v_backup then v_truth := coalesce(q.short_answer, '（沒有答案）'); end if;
  select jsonb_agg(z.o order by random()) into v_opts from (
    select jsonb_build_object('t', v_truth, 'by', null) as o
    union all
    select jsonb_build_object('t', w.text, 'by', w.person_id)
      from public.bd_writes w
      where w.segment_id = p_segment and w.idx = lv.idx and w.person_id is distinct from it.knower and lv.writers ? w.person_id::text
  ) z;
  update public.bd_items set options = v_opts, truth_text = v_truth, used_backup = v_backup
    where segment_id = p_segment and idx = lv.idx;
  update public.bd_live set phase = 'vote', voted = '[]',
    options = (select jsonb_agg(e.v -> 't' order by e.i) from jsonb_array_elements(v_opts) with ordinality as e(v, i)),
    deadline = now() + make_interval(secs => g.vote_secs), updated_at = now()
    where segment_id = p_segment;
end $$;

-- 投票時間結束 → 隊伍賽算出每隊的答案（多數決，平手隨機，沒投＝null）
create or replace function public.bd__close_vote(p_segment uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare lv public.bd_live; s public.sessions; v_tc jsonb;
begin
  select * into lv from public.bd_live where segment_id = p_segment for update;
  if lv.phase is distinct from 'vote' then return; end if;
  select * into s from public.sessions where id = lv.session_id;
  if s.mode = 'team' then
    select coalesce(jsonb_object_agg(t.team::text, t.choice), '{}') into v_tc from (
      select tm.team, (
        select v.choice from public.bd_votes v join public.members m on m.id = v.person_id
        where v.segment_id = p_segment and v.idx = lv.idx and m.participant_id = tm.team and lv.voters ? v.person_id::text
        group by v.choice order by count(*) desc, random() limit 1) as choice
      from (select distinct m.participant_id as team from public.members m
            where m.session_id = lv.session_id and lv.voters ? m.id::text) tm
    ) t;
    update public.bd_items set team_choice = v_tc where segment_id = p_segment and idx = lv.idx;
  end if;
  update public.bd_live set phase = 'voted', deadline = null, updated_at = now() where segment_id = p_segment;
end $$;

-- 公布的內容。stage 1＝假答案（誰寫的、騙到誰）；stage 2＝再加上真答案、知情者、官方原文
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
      'i', o.i - 1, 'by', o.v -> 'by',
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

-- 這一題的分數（重算：先刪掉這題遊戲給的分，再照規則加回去；主持人手動改的分不動）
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
  insert into public.score_events (session_id, segment_id, participant_id, points, round_no, reason, source)
    select s.id, p_segment, (o.v ->> 'by')::uuid, count(*)::int, rn, '騙到 ' || count(*) || ' 票', 'bd'
    from jsonb_array_elements(it.options) with ordinality as o(v, i)
    join public.bd_votes x on x.segment_id = p_segment and x.idx = lv.idx and x.choice = o.i - 1
    where (o.v ->> 'by') is not null
      and x.person_id is distinct from it.knower
      and x.person_id::text <> (o.v ->> 'by')
      and it.voters ? x.person_id::text
      and exists (select 1 from public.participants p where p.id = (o.v ->> 'by')::uuid)
    group by (o.v ->> 'by');
  if p_stage = 2 then
    insert into public.score_events (session_id, segment_id, participant_id, points, round_no, reason, source)
      select s.id, p_segment, x.person_id, 2, rn, '猜中真答案', 'bd'
      from public.bd_votes x
      where x.segment_id = p_segment and x.idx = lv.idx and x.choice = v_truth
        and x.person_id is distinct from it.knower and it.voters ? x.person_id::text
        and exists (select 1 from public.participants p where p.id = x.person_id);
  end if;
end $$;

-- ---------- 瞎掰字典：主控台用 ----------

-- 出第 p_idx 題：決定出題隊、抽知情者、開始寫答案
create or replace function public.bd_start(p_segment uuid, p_idx int, p_keep_knower boolean default false) returns text
language plpgsql security definer set search_path = '' as $$
declare lv public.bd_live; g public.bd_games; s public.sessions; it public.bd_items; q public.bd_questions;
  v_teams uuid[]; v_setter uuid; v_cands uuid[]; v_writers uuid[]; v_voters uuid[]; v_kn uuid;
begin
  if not public.is_host() then raise exception 'not host'; end if;
  select * into lv from public.bd_live where segment_id = p_segment for update;
  if lv.segment_id is null then return 'no_game'; end if;
  select * into g from public.bd_games where segment_id = p_segment;
  select * into s from public.sessions where id = lv.session_id;
  select * into it from public.bd_items where segment_id = p_segment and idx = p_idx;
  if it.segment_id is null then return 'no_item'; end if;
  select * into q from public.bd_questions where id = it.question_id;
  if q.id is null then return 'no_question'; end if;

  if s.mode = 'team' then
    select coalesce(array_agg(p.id order by p.sort, p.created_at), '{}') into v_teams
      from public.participants p
      where p.session_id = s.id and exists (select 1 from public.members m where m.participant_id = p.id and m.phone_at is not null);
    if cardinality(v_teams) < 2 then return 'need_teams'; end if;
    v_setter := v_teams[(p_idx % cardinality(v_teams)) + 1];
    select coalesce(array_agg(m.id), '{}') into v_cands from public.members m
      where m.participant_id = v_setter and m.phone_at is not null;
    v_writers := v_cands;
    select coalesce(array_agg(m.id), '{}') into v_voters from public.members m
      where m.session_id = s.id and m.phone_at is not null and m.participant_id <> v_setter and m.participant_id = any(v_teams);
  else
    select coalesce(array_agg(p.id), '{}') into v_cands from public.participants p
      where p.session_id = s.id and p.phone_at is not null;
    if cardinality(v_cands) < 2 then return 'need_players'; end if;
    v_writers := v_cands;
    v_voters := v_cands;
  end if;
  if cardinality(v_cands) < 1 then return 'need_players'; end if;

  -- 知情者：先抽這段還沒當過、或當過最少次的人
  if p_keep_knower and it.knower = any(v_cands) then v_kn := it.knower;
  else
    select u.c into v_kn from unnest(v_cands) as u(c)
      order by (select count(*) from public.bd_items x where x.segment_id = p_segment and x.idx <> p_idx and x.knower = u.c), random()
      limit 1;
  end if;

  update public.bd_items set setter = v_setter, knower = v_kn, writers = to_jsonb(v_writers), voters = to_jsonb(v_voters),
    truth_text = null, used_backup = false, options = null, team_choice = null, voided = false
    where segment_id = p_segment and idx = p_idx;
  delete from public.bd_writes where segment_id = p_segment and idx = p_idx;
  delete from public.bd_votes where segment_id = p_segment and idx = p_idx;
  delete from public.score_events where segment_id = p_segment and round_no = p_idx + 1 and source = 'bd';
  update public.bd_live set idx = p_idx, phase = 'write', category = q.category, prompt = q.prompt, setter = v_setter,
    writers = to_jsonb(v_writers), submitted = '[]', voters = to_jsonb(v_voters), voted = '[]',
    options = null, results = null, deadline = now() + make_interval(secs => g.write_secs), updated_at = now()
    where segment_id = p_segment;
  update public.segments set current_round = p_idx + 1 where id = p_segment;
  if not s.is_test and not exists (select 1 from public.bd_question_uses where question_id = q.id and session_id = s.id) then
    insert into public.bd_question_uses (question_id, session_id, session_name) values (q.id, s.id, s.name);
  end if;
  return 'ok';
end $$;

-- 下一步：寫答案 → 投票 → 投票結束 → 公布假答案 → 公布真答案
create or replace function public.bd_advance(p_segment uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare ph text;
begin
  if not public.is_host() then raise exception 'not host'; end if;
  select phase into ph from public.bd_live where segment_id = p_segment;
  if ph = 'write' then perform public.bd__to_vote(p_segment);
  elsif ph = 'vote' then perform public.bd__close_vote(p_segment);
  elsif ph = 'voted' then
    perform public.bd__score(p_segment, 1);
    update public.bd_live set phase = 'reveal1', results = public.bd__results(p_segment, 1), updated_at = now() where segment_id = p_segment;
  elsif ph = 'reveal1' then
    perform public.bd__score(p_segment, 2);
    update public.bd_live set phase = 'reveal2', results = public.bd__results(p_segment, 2), updated_at = now() where segment_id = p_segment;
  end if;
  return (select phase from public.bd_live where segment_id = p_segment);
end $$;

-- 知情者寫錯（公布真答案之後才能按；再按一次取消）
create or replace function public.bd_void(p_segment uuid, p_on boolean) returns text
language plpgsql security definer set search_path = '' as $$
declare lv public.bd_live;
begin
  if not public.is_host() then raise exception 'not host'; end if;
  select * into lv from public.bd_live where segment_id = p_segment for update;
  if lv.phase is distinct from 'reveal2' then return 'not_now'; end if;
  update public.bd_items set voided = p_on where segment_id = p_segment and idx = lv.idx;
  perform public.bd__score(p_segment, 2);
  update public.bd_live set results = public.bd__results(p_segment, 2), updated_at = now() where segment_id = p_segment;
  return 'ok';
end $$;

-- ---------- 瞎掰字典：誰都能呼叫（自己會檢查） ----------

-- 時間到了就往下走（電視、手機、主控台的倒數到 0 都會敲一下）
create or replace function public.bd_tick(p_segment uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare lv public.bd_live;
begin
  select * into lv from public.bd_live where segment_id = p_segment;
  if lv.segment_id is null then return null; end if;
  if lv.deadline is null or now() < lv.deadline then return lv.phase; end if;
  if lv.phase = 'write' then perform public.bd__to_vote(p_segment);
  elsif lv.phase = 'vote' then perform public.bd__close_vote(p_segment);
  end if;
  return (select phase from public.bd_live where segment_id = p_segment);
end $$;

-- 寫答案（知情者寫的就是真答案）。還有人沒交之前都可以改；全部的人都交了就直接開始投票
create or replace function public.bd_write(p_segment uuid, p_idx int, p_person uuid, p_key text, p_text text) returns text
language plpgsql security definer set search_path = '' as $$
declare lv public.bd_live; n int;
begin
  select * into lv from public.bd_live where segment_id = p_segment for update;
  if lv.segment_id is null or lv.phase <> 'write' or lv.idx <> p_idx then return 'closed'; end if;
  if lv.deadline is not null and now() > lv.deadline + interval '2 seconds' then return 'late'; end if;
  if not public.person_ok(lv.session_id, p_person, p_key) then return 'who'; end if;
  if not (lv.writers ? p_person::text) then return 'not_writer'; end if;
  p_text := btrim(regexp_replace(coalesce(p_text, ''), '\s+', ' ', 'g'));
  if length(p_text) < 1 then return 'empty'; end if;
  if length(p_text) > 30 then return 'long'; end if;
  insert into public.bd_writes (segment_id, idx, person_id, text) values (p_segment, p_idx, p_person, p_text)
    on conflict (segment_id, idx, person_id) do update set text = excluded.text, updated_at = now();
  update public.bd_live set
    submitted = (select coalesce(jsonb_agg(w.person_id), '[]') from public.bd_writes w where w.segment_id = p_segment and w.idx = p_idx),
    updated_at = now()
    where segment_id = p_segment;
  select count(*) into n from public.bd_writes w where w.segment_id = p_segment and w.idx = p_idx and lv.writers ? w.person_id::text;
  if n >= jsonb_array_length(lv.writers) then perform public.bd__to_vote(p_segment); end if;
  return 'ok';
end $$;

-- 投票（隨時可以改；p_choice 傳 null＝取消）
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
    if (it.options -> p_choice ->> 'by') = p_person::text
       or (p_person = it.knower and (it.options -> p_choice ->> 'by') is null) then return 'own'; end if;
    insert into public.bd_votes (segment_id, idx, person_id, choice) values (p_segment, p_idx, p_person, p_choice)
      on conflict (segment_id, idx, person_id) do update set choice = excluded.choice, updated_at = now();
  end if;
  update public.bd_live set
    voted = (select coalesce(jsonb_agg(v.person_id), '[]') from public.bd_votes v where v.segment_id = p_segment and v.idx = p_idx),
    updated_at = now()
    where segment_id = p_segment;
  return 'ok';
end $$;

-- 手機看自己的狀態：我寫了什麼、投了哪個、哪個選項是我寫的、隊友投了什麼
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
      where (o.v ->> 'by') = p_person::text or (p_person = it.knower and (o.v ->> 'by') is null) limit 1;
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

-- 「看官方答案」：每個人都能按，只有知情者看得到答案
create or replace function public.bd_peek(p_segment uuid, p_person uuid, p_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare lv public.bd_live; it public.bd_items; q public.bd_questions;
begin
  select * into lv from public.bd_live where segment_id = p_segment;
  if lv.segment_id is null or not public.person_ok(lv.session_id, p_person, p_key) then
    return jsonb_build_object('ok', false);
  end if;
  select * into it from public.bd_items where segment_id = p_segment and idx = lv.idx;
  if it.knower = p_person and lv.phase in ('write', 'vote', 'voted', 'reveal1') then
    select * into q from public.bd_questions where id = it.question_id;
    return jsonb_build_object('ok', true, 'idx', lv.idx, 'knower', true, 'answer', q.answer);
  end if;
  return jsonb_build_object('ok', true, 'idx', lv.idx, 'knower', false);
end $$;

-- ---------- 執行權限 ----------
-- Supabase 預設會讓 anon 執行 public 裡所有新函式，所以內部用的要明確收回

revoke execute on function public.person_ok(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.bd__to_vote(uuid) from public, anon, authenticated;
revoke execute on function public.bd__close_vote(uuid) from public, anon, authenticated;
revoke execute on function public.bd__results(uuid, int) from public, anon, authenticated;
revoke execute on function public.bd__score(uuid, int) from public, anon, authenticated;

grant execute on function public.claim_person(uuid, uuid, text) to anon, authenticated;
grant execute on function public.member_join(uuid, uuid, text, text) to anon, authenticated;
grant execute on function public.bd_start(uuid, int, boolean) to anon, authenticated;
grant execute on function public.bd_advance(uuid) to anon, authenticated;
grant execute on function public.bd_void(uuid, boolean) to anon, authenticated;
grant execute on function public.bd_tick(uuid) to anon, authenticated;
grant execute on function public.bd_write(uuid, int, uuid, text, text) to anon, authenticated;
grant execute on function public.bd_vote(uuid, int, uuid, text, int) to anon, authenticated;
grant execute on function public.bd_me(uuid, uuid, text) to anon, authenticated;
grant execute on function public.bd_peek(uuid, uuid, text) to anon, authenticated;

alter publication supabase_realtime add table public.members, public.bd_live;
