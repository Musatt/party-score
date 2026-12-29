-- ============================================================
--  派對計分系統的資料庫（Supabase 專案 party-score）
-- ============================================================
--  這份檔案就是雲端資料庫的完整設計，已經套用過了。
--  留在這裡是為了讓人看得懂、以後要重建時照著跑。
--
--  安全設計一句話：
--    「大家都看得到分數，只有登記過的主控台改得了分數、看得到題庫答案。」
--
--  沒有帳號登入。主控台第一次打開時設一組「主控台通行碼」，
--  之後每台主控台裝置輸入一次通行碼就被記住（裝置自己產生一把隨機鑰匙，
--  資料庫只存那把鑰匙的雜湊）。每次主控台連資料庫都會在標頭帶上
--  x-host-token，下面的 is_host() 就是在檢查它。
--
--  玩家手機和電視螢幕只能「讀」；玩家作答走 submit_answer()，
--  那個函式自己檢查「現在是不是作答時間」。
--  題目和答案放在 questions，只有主控台讀得到；題目出到螢幕上時，
--  只會把題目和選項複製到 quiz_live，答案等主持人按「公布」才寫進去。
-- ============================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------- 主控台認證 ----------

create table public.host_secret (
  id int primary key default 1 check (id = 1),
  pass_hash text not null,
  updated_at timestamptz not null default now()
);

create table public.host_devices (
  token_hash text primary key,
  label text,
  created_at timestamptz not null default now(),
  last_seen timestamptz not null default now()
);

alter table public.host_secret enable row level security;
alter table public.host_devices enable row level security;
-- 這兩張表刻意不寫任何規則：網頁完全碰不到，只有下面的函式碰得到。

create or replace function public.req_host_token() returns text
language sql stable set search_path = '' as $$
  select coalesce(nullif(current_setting('request.headers', true), '')::json ->> 'x-host-token', '')
$$;

create or replace function public.is_host() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.host_devices
    where token_hash = encode(extensions.digest(public.req_host_token(), 'sha256'), 'hex')
  )
$$;

-- 主控台狀態：有沒有設過通行碼、這台是不是主控台
create or replace function public.host_status() returns json
language sql stable security definer set search_path = '' as $$
  select json_build_object(
    'has_pass', exists (select 1 from public.host_secret),
    'is_host', public.is_host()
  )
$$;

-- 登記這台裝置為主控台。還沒設過通行碼時，這次輸入的就變成通行碼。
create or replace function public.host_login(p_pass text, p_token text, p_label text default null)
returns text language plpgsql security definer set search_path = '' as $$
declare h text;
begin
  if length(coalesce(p_token, '')) < 24 then return 'bad_token'; end if;
  select pass_hash into h from public.host_secret where id = 1;
  if h is null then
    if length(coalesce(p_pass, '')) < 4 then return 'too_short'; end if;
    insert into public.host_secret (id, pass_hash) values (1, extensions.crypt(p_pass, extensions.gen_salt('bf')));
    insert into public.host_devices (token_hash, label)
      values (encode(extensions.digest(p_token, 'sha256'), 'hex'), p_label)
      on conflict (token_hash) do update set last_seen = now();
    return 'created';
  end if;
  if extensions.crypt(coalesce(p_pass, ''), h) <> h then
    perform pg_sleep(0.6);
    return 'wrong';
  end if;
  insert into public.host_devices (token_hash, label)
    values (encode(extensions.digest(p_token, 'sha256'), 'hex'), p_label)
    on conflict (token_hash) do update set last_seen = now();
  return 'ok';
end $$;

-- 改通行碼：其他已登記的主控台全部登出（只留下正在改的這台）
create or replace function public.host_change_pass(p_old text, p_new text)
returns text language plpgsql security definer set search_path = '' as $$
declare h text;
begin
  if not public.is_host() then return 'not_host'; end if;
  if length(coalesce(p_new, '')) < 4 then return 'too_short'; end if;
  select pass_hash into h from public.host_secret where id = 1;
  if extensions.crypt(coalesce(p_old, ''), h) <> h then perform pg_sleep(0.6); return 'wrong'; end if;
  update public.host_secret set pass_hash = extensions.crypt(p_new, extensions.gen_salt('bf')), updated_at = now() where id = 1;
  delete from public.host_devices
    where token_hash <> encode(extensions.digest(public.req_host_token(), 'sha256'), 'hex');
  return 'ok';
end $$;

create or replace function public.server_now() returns timestamptz
language sql stable set search_path = '' as $$ select now() $$;

-- ---------- 局、參賽者、段落、加減分紀錄 ----------

create table public.sessions (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  play_date date not null default ((now() at time zone 'Asia/Taipei')::date),
  mode text not null default 'individual' check (mode in ('individual', 'team')),
  status text not null default 'live' check (status in ('live', 'ended')),
  is_test boolean not null default false,
  current_segment_id uuid,
  screen_view text not null default 'auto',
  created_at timestamptz not null default now(),
  ended_at timestamptz
);

create table public.participants (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions (id) on delete cascade,
  name text not null check (length(name) between 1 and 20),
  color text not null,
  sort int not null default 0,
  created_at timestamptz not null default now()
);
create index on public.participants (session_id);

create table public.segments (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions (id) on delete cascade,
  -- manual = 主持人自己打分；其他 = 遊戲外掛的代號（quiz…）。不寫死，加新遊戲不用改資料庫
  kind text not null default 'manual' constraint segments_kind_check check (kind ~ '^[a-z][a-z0-9_-]{0,30}$'),
  name text not null,
  scoring text not null default 'direct' check (scoring in ('direct', 'rank')),
  rank_points int[] not null default '{5,3,1}',
  sort int not null default 0,
  status text not null default 'active' check (status in ('active', 'done')),
  current_round int not null default 1,   -- 目前在打的局（表格亮起來的那一欄）
  rounds int not null default 1 check (rounds between 1 and 200),  -- 這段有幾局（表格有幾欄）
  created_at timestamptz not null default now(),
  ended_at timestamptz
);
create index on public.segments (session_id);

alter table public.sessions
  add constraint sessions_current_segment_fk
  foreign key (current_segment_id) references public.segments (id) on delete set null;

create table public.score_events (
  id bigint generated always as identity primary key,
  session_id uuid not null references public.sessions (id) on delete cascade,
  segment_id uuid references public.segments (id) on delete cascade,
  participant_id uuid not null references public.participants (id) on delete cascade,
  points int not null,
  round_no int,
  reason text,
  source text not null default 'manual',
  created_at timestamptz not null default now()
);
create index on public.score_events (session_id);

-- ---------- 題庫 ----------

create table public.question_types (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  sort int not null default 0,
  created_at timestamptz not null default now()
);

create table public.questions (
  id uuid primary key default gen_random_uuid(),
  type_id uuid not null references public.question_types (id) on delete restrict,
  prompt text not null,
  image_url text,
  options jsonb not null,              -- [{"t":"文字","img":"圖片網址"}]，2～4 個
  answer int not null,                 -- 正確選項的位置，0 = A
  points int not null default 1,
  status text not null default 'active' check (status in ('active', 'archived')),
  is_test boolean not null default false,
  note text,
  created_at timestamptz not null default now(),
  check (jsonb_array_length(options) between 2 and 4),
  check (answer >= 0 and answer < jsonb_array_length(options))
);

-- 出題紀錄：正式局出過哪題。局被刪掉也留著（session_name 存一份名字）
create table public.question_uses (
  id bigint generated always as identity primary key,
  question_id uuid not null references public.questions (id) on delete cascade,
  session_id uuid references public.sessions (id) on delete set null,
  session_name text,
  used_at timestamptz not null default now()
);
create index on public.question_uses (question_id);

-- ---------- 選擇題問答 ----------

create table public.quizzes (
  segment_id uuid primary key references public.segments (id) on delete cascade,
  session_id uuid not null references public.sessions (id) on delete cascade,
  slots jsonb not null,                -- [{"type_id":"...或 null","double":true}]
  seconds int not null default 20,
  blind boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.quiz_items (
  segment_id uuid not null references public.segments (id) on delete cascade,
  idx int not null,
  question_id uuid references public.questions (id) on delete set null,
  is_double boolean not null default false,
  primary key (segment_id, idx)
);

-- 螢幕和手機看的「現在這一題」。answer 在公布前一律是空的。
create table public.quiz_live (
  segment_id uuid primary key references public.segments (id) on delete cascade,
  session_id uuid not null references public.sessions (id) on delete cascade,
  idx int not null default -1,
  total int not null,
  phase text not null default 'ready' check (phase in ('ready', 'question', 'locked', 'revealed', 'finished')),
  type_name text,
  prompt text,
  image_url text,
  options jsonb,
  points int,
  is_double boolean,
  seconds int,
  started_at timestamptz,
  deadline timestamptz,
  answered jsonb not null default '[]',
  answer int,
  results jsonb,
  updated_at timestamptz not null default now()
);

create table public.answers (
  segment_id uuid not null references public.segments (id) on delete cascade,
  idx int not null,
  participant_id uuid not null references public.participants (id) on delete cascade,
  choice int not null,
  answered_at timestamptz not null default now(),
  primary key (segment_id, idx, participant_id)
);

-- ---------- 安全規則 ----------

alter table public.sessions       enable row level security;
alter table public.participants   enable row level security;
alter table public.segments       enable row level security;
alter table public.score_events   enable row level security;
alter table public.question_types enable row level security;
alter table public.questions      enable row level security;
alter table public.question_uses  enable row level security;
alter table public.quizzes        enable row level security;
alter table public.quiz_items     enable row level security;
alter table public.quiz_live      enable row level security;
alter table public.answers        enable row level security;

-- 大家都能看：局、參賽者、段落、分數紀錄、題型名稱、問答設定、現在這一題
do $$
declare t text;
begin
  foreach t in array array['sessions','participants','segments','score_events','question_types','quizzes','quiz_live'] loop
    execute format('create policy "大家都能看" on public.%I for select to anon, authenticated using (true)', t);
    execute format('create policy "主控台能新增" on public.%I for insert to anon, authenticated with check ((select public.is_host()))', t);
    execute format('create policy "主控台能修改" on public.%I for update to anon, authenticated using ((select public.is_host())) with check ((select public.is_host()))', t);
    execute format('create policy "主控台能刪除" on public.%I for delete to anon, authenticated using ((select public.is_host()))', t);
  end loop;
  -- 只有主控台看得到：題目（含答案）、出題紀錄、抽到哪些題、作答明細
  foreach t in array array['questions','question_uses','quiz_items','answers'] loop
    execute format('create policy "只有主控台" on public.%I for all to anon, authenticated using ((select public.is_host())) with check ((select public.is_host()))', t);
  end loop;
end $$;

-- ---------- 問答流程的函式 ----------

-- 出第 p_idx 題：把題目和選項（不含答案）複製到 quiz_live
create or replace function public.quiz_show(p_segment uuid, p_idx int)
returns text language plpgsql security definer set search_path = '' as $$
declare it record; q record; s record; qz record; tn text;
begin
  if not public.is_host() then raise exception 'not host'; end if;
  select * into it from public.quiz_items where segment_id = p_segment and idx = p_idx;
  if not found then return 'no_item'; end if;
  select * into q from public.questions where id = it.question_id;
  if not found then return 'no_question'; end if;
  select name into tn from public.question_types where id = q.type_id;
  select * into qz from public.quizzes where segment_id = p_segment;
  select * into s from public.sessions where id = qz.session_id;
  update public.quiz_live set
    idx = p_idx, phase = 'question', type_name = tn, prompt = q.prompt, image_url = q.image_url,
    options = q.options, points = q.points * (case when it.is_double then 2 else 1 end),
    is_double = it.is_double, seconds = qz.seconds, started_at = now(),
    deadline = case when qz.seconds > 0 then now() + make_interval(secs => qz.seconds) else null end,
    answered = '[]', answer = null, results = null, updated_at = now()
  where segment_id = p_segment;
  delete from public.answers where segment_id = p_segment and idx = p_idx;
  if not s.is_test and not exists (select 1 from public.question_uses where question_id = q.id and session_id = s.id) then
    insert into public.question_uses (question_id, session_id, session_name) values (q.id, s.id, s.name);
  end if;
  return 'ok';
end $$;

-- 公布答案：寫入答案、整理誰選了什麼、答對的人加分
create or replace function public.quiz_reveal(p_segment uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare lv record; it record; q record; res jsonb;
begin
  if not public.is_host() then raise exception 'not host'; end if;
  select * into lv from public.quiz_live where segment_id = p_segment for update;
  if lv.phase not in ('question', 'locked') then return 'skip'; end if;
  select * into it from public.quiz_items where segment_id = p_segment and idx = lv.idx;
  select * into q from public.questions where id = it.question_id;
  select coalesce(jsonb_object_agg(participant_id::text, choice), '{}') into res
    from public.answers where segment_id = p_segment and idx = lv.idx;
  insert into public.score_events (session_id, segment_id, participant_id, points, round_no, reason, source)
    select lv.session_id, p_segment, a.participant_id, lv.points, lv.idx + 1, '第 ' || (lv.idx + 1) || ' 題答對', 'quiz'
    from public.answers a where a.segment_id = p_segment and a.idx = lv.idx and a.choice = q.answer;
  update public.quiz_live set phase = 'revealed', answer = q.answer, results = res, updated_at = now()
    where segment_id = p_segment;
  return 'ok';
end $$;

-- 玩家作答。每人（每隊）每題只算第一次按的
create or replace function public.submit_answer(p_segment uuid, p_idx int, p_participant uuid, p_choice int)
returns text language plpgsql security definer set search_path = '' as $$
declare lv record; n_total int; n_answered int;
begin
  select * into lv from public.quiz_live where segment_id = p_segment;
  if not found or lv.phase <> 'question' or lv.idx <> p_idx then return 'closed'; end if;
  if lv.deadline is not null and now() > lv.deadline + interval '1.5 seconds' then return 'late'; end if;
  if not exists (select 1 from public.participants where id = p_participant and session_id = lv.session_id) then
    return 'who';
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

-- 玩家手機自己加入（只有個人賽、這一局還在進行時）
create or replace function public.player_join(p_session uuid, p_name text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare s record; n int; new_id uuid; palette text[] := array['#ff4d4d','#3d8bff','#ffd23f','#2ed47a','#b06cff','#ff9f1c','#ff6fb5','#22d3ee','#c3e84a','#ff7a59','#7c8cff','#f5f5f5'];
begin
  p_name := btrim(coalesce(p_name, ''));
  if length(p_name) < 1 or length(p_name) > 12 then raise exception 'bad name'; end if;
  select * into s from public.sessions where id = p_session;
  if not found or s.status <> 'live' or s.mode <> 'individual' then raise exception 'closed'; end if;
  select id into new_id from public.participants where session_id = p_session and name = p_name;
  if found then return new_id; end if;
  select count(*) into n from public.participants where session_id = p_session;
  if n >= 30 then raise exception 'full'; end if;
  insert into public.participants (session_id, name, color, sort)
    values (p_session, p_name, palette[(n % array_length(palette, 1)) + 1], n)
    returning id into new_id;
  return new_id;
end $$;

-- 函式的執行權限：認證和作答給所有人；出題、公布只有主控台（函式自己也會檢查）
revoke all on function public.host_login(text, text, text) from public;
revoke all on function public.host_change_pass(text, text) from public;
revoke all on function public.quiz_show(uuid, int) from public;
revoke all on function public.quiz_reveal(uuid) from public;
revoke all on function public.submit_answer(uuid, int, uuid, int) from public;
revoke all on function public.player_join(uuid, text) from public;
grant execute on function public.host_login(text, text, text) to anon, authenticated;
grant execute on function public.host_change_pass(text, text) to anon, authenticated;
grant execute on function public.quiz_show(uuid, int) to anon, authenticated;
grant execute on function public.quiz_reveal(uuid) to anon, authenticated;
grant execute on function public.submit_answer(uuid, int, uuid, int) to anon, authenticated;
grant execute on function public.player_join(uuid, text) to anon, authenticated;

-- ---------- 即時同步 ----------
alter publication supabase_realtime add table
  public.sessions, public.participants, public.segments, public.score_events, public.quiz_live;

-- ---------- 第一批題型（正式題庫的題目先留空） ----------
insert into public.question_types (name, sort) values
  ('猜冠軍', 1), ('猜動漫角色', 2), ('猜真假', 3), ('猜比較', 4), ('猜年代', 5), ('放大局部', 6);

-- ---------- 局的增減（2026-12-26 加的，migration: segment_rounds） ----------
-- 刪掉手動段落的某一局：那一局的分數刪掉，後面的局往前遞補。回傳被刪的分數（給「復原」用）
create or replace function public.segment_delete_round(p_segment uuid, p_round int)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare g public.segments; v jsonb;
begin
  if not public.is_host() then raise exception 'not host'; end if;
  select * into g from public.segments where id = p_segment for update;
  if g.id is null then raise exception 'no segment'; end if;
  if g.kind <> 'manual' then raise exception 'not manual'; end if;
  if g.rounds <= 1 then raise exception 'last round'; end if;
  if p_round < 1 or p_round > g.rounds then raise exception 'bad round'; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'participant_id', participant_id, 'points', points, 'reason', reason, 'source', source, 'created_at', created_at
    ) order by id), '[]'::jsonb)
    into v from public.score_events where segment_id = p_segment and round_no = p_round;
  delete from public.score_events where segment_id = p_segment and round_no = p_round;
  update public.score_events set round_no = round_no - 1 where segment_id = p_segment and round_no > p_round;
  update public.segments set
    rounds = g.rounds - 1,
    current_round = case when g.current_round > p_round then g.current_round - 1
                         else least(g.current_round, g.rounds - 1) end
    where id = p_segment;
  return v;
end $$;

-- 復原刪掉的局：把那一局插回原位、分數放回去
create or replace function public.segment_restore_round(p_segment uuid, p_round int, p_events jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare g public.segments;
begin
  if not public.is_host() then raise exception 'not host'; end if;
  select * into g from public.segments where id = p_segment for update;
  if g.id is null then raise exception 'no segment'; end if;
  if p_round < 1 or p_round > g.rounds + 1 then raise exception 'bad round'; end if;
  update public.score_events set round_no = round_no + 1 where segment_id = p_segment and round_no >= p_round;
  insert into public.score_events (session_id, segment_id, participant_id, points, round_no, reason, source, created_at)
    select g.session_id, p_segment, (e->>'participant_id')::uuid, (e->>'points')::int, p_round,
           e->>'reason', coalesce(e->>'source', 'manual'), coalesce((e->>'created_at')::timestamptz, now())
    from jsonb_array_elements(coalesce(p_events, '[]'::jsonb)) e
    where exists (select 1 from public.participants p where p.id = (e->>'participant_id')::uuid and p.session_id = g.session_id);
  update public.segments set rounds = g.rounds + 1, current_round = p_round where id = p_segment;
end $$;

revoke all on function public.segment_delete_round(uuid, int) from public;
revoke all on function public.segment_restore_round(uuid, int, jsonb) from public;
grant execute on function public.segment_delete_round(uuid, int) to anon, authenticated;
grant execute on function public.segment_restore_round(uuid, int, jsonb) to anon, authenticated;

-- ============================================================
--  題目圖片（Storage）：公開讀，只有主控台裝置能上傳、刪除
--  網頁上傳前會先縮到長邊 1600 像素的 JPEG（js/games/quiz/images.js）
-- ============================================================
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('quiz-images', 'quiz-images', true, 3145728, array['image/jpeg','image/png','image/webp','image/gif'])
on conflict (id) do update set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create policy "quiz images: host read" on storage.objects for select to anon, authenticated
  using (bucket_id = 'quiz-images' and public.is_host());
create policy "quiz images: host upload" on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'quiz-images' and public.is_host());
create policy "quiz images: host update" on storage.objects for update to anon, authenticated
  using (bucket_id = 'quiz-images' and public.is_host());
create policy "quiz images: host delete" on storage.objects for delete to anon, authenticated
  using (bucket_id = 'quiz-images' and public.is_host());

-- ============================================================
-- 瞎掰字典：資料表、計分和玩家操作在 supabase/bd-game.sql（已套用，migration 名稱 bd_game）
-- 測試題庫在 supabase/bd-test-bank.sql
-- ============================================================
