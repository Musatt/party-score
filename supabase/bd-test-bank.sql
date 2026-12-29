-- 瞎掰字典的測試題庫：12 題假題，只給測試場用。題目和答案都寫明是假的，看到也不會雷
insert into public.bd_questions (category, prompt, answer, short_answer, note, is_test)
select (array['patent','invention','fact'])[((n - 1) % 3) + 1],
       '測試題 ' || n || '：「' || (array['會唱歌的雨傘','自動剝香蕉機','貓咪翻譯耳機','不會倒的骨牌','防噴嚏領帶','月亮形狀的枕頭','會走路的書包','保溫拖鞋','自拍湯匙','打瞌睡偵測帽','香味鬧鐘','防偷吃便當盒'])[n] || '」是什麼？',
       '官方答案（測試）：這是測試題 ' || n || ' 的官方原文，真正的題目會寫出處和完整說明。',
       '測試真答案 ' || n,
       '測試用，不是真的',
       true
from generate_series(1, 12) as n;
