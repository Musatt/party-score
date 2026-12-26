-- ============================================================
--  測試題庫：6 種題型 × 4 題 = 24 題假題（已經寫進資料庫了）
-- ============================================================
--  題目文字直接寫「答案是 X」，內容跟任何真的題目無關，
--  只拿來測介面和流程。is_test = true，所以：
--    ・只有「測試局」會抽到它們，正式局永遠抽不到
--    ・題庫頁要開「測試模式」才看得到
--  猜冠軍、猜動漫角色、放大局部用圖片選項（public/img/test/），
--  放大局部另外有題目圖片。
--
--  如果哪天被刪光了，在 Supabase 的 SQL Editor 貼這段重跑就會回來。
-- ============================================================

with t as (select id, name, sort from public.question_types),
n as (select generate_series(1,4) as k)
insert into public.questions (type_id, prompt, image_url, options, answer, points, is_test)
select t.id,
  '【測試】' || t.name || ' 第 ' || n.k || ' 題：答案是 ' ||
    substr('ABCD', ((n.k + t.sort) % (case when t.name in ('猜真假','猜比較') then 2 else 4 end)) + 1, 1),
  case when t.name = '放大局部' then 'img/test/question.svg' else null end,
  case
    when t.name in ('猜冠軍','猜動漫角色','放大局部') then
      '[{"t":"測試圖 A","img":"img/test/a.svg"},{"t":"測試圖 B","img":"img/test/b.svg"},{"t":"測試圖 C","img":"img/test/c.svg"},{"t":"測試圖 D","img":"img/test/d.svg"}]'::jsonb
    when t.name = '猜真假' then '[{"t":"真（A）"},{"t":"假（B）"}]'::jsonb
    when t.name = '猜比較' then '[{"t":"左邊比較多（A）"},{"t":"右邊比較多（B）"}]'::jsonb
    else '[{"t":"選項 A"},{"t":"選項 B"},{"t":"選項 C"},{"t":"選項 D"}]'::jsonb
  end,
  (n.k + t.sort) % (case when t.name in ('猜真假','猜比較') then 2 else 4 end),
  1, true
from t cross join n;
