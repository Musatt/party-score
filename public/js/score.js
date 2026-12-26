// ============================================================
//  分數怎麼算
// ============================================================
//  資料庫裡沒有「總分」這個數字，只有一筆一筆的加減分紀錄。
//  這支檔案負責把紀錄加起來：
//
//    段落原始分 = 這個段落裡某人所有紀錄的加總
//    段落得分   = 「直接加」的段落 → 就是原始分
//                 「依名次換算」的段落 → 段落結束後，依段落名次查表
//                                       （例如 5·3·1：第一名 5 分…）
//                                       還沒結束前先不算進總分
//    總分       = 各段落得分加總
//
//  同分的名次用「並列」：兩人並列第一，下一個人是第三名。
// ============================================================

/** 依 key 由大到小排，算出並列名次（1, 1, 3…）。會直接寫 rank 進每一列 */
export function rankBy(rows, key) {
  const sorted = [...rows].sort((a, b) => b[key] - a[key]);
  let lastVal = null;
  let lastRank = 0;
  sorted.forEach((r, i) => {
    if (r[key] !== lastVal) { lastRank = i + 1; lastVal = r[key]; }
    r.rank = lastRank;
  });
  return sorted;
}

/**
 * 回傳：
 *   rows   總排行（已排好），每列 { p, total, rank }
 *   segs   每個段落 { seg, rows（已排好）, by: Map(pid → { raw, award, rank, rounds }) , pending }
 *   by     Map(pid → 總排行那一列)
 */
export function standings(bundle) {
  const { participants = [], segments = [], events = [] } = bundle || {};
  const raw = new Map(); // segId → Map(pid → { sum, rounds: Map(round → sum) })
  const loose = new Map(); // 沒有段落的紀錄（理論上不會有，保險）

  for (const e of events) {
    if (!e.segment_id) { loose.set(e.participant_id, (loose.get(e.participant_id) || 0) + e.points); continue; }
    let m = raw.get(e.segment_id);
    if (!m) raw.set(e.segment_id, (m = new Map()));
    let r = m.get(e.participant_id);
    if (!r) m.set(e.participant_id, (r = { sum: 0, rounds: new Map() }));
    r.sum += e.points;
    const k = e.round_no ?? 0;
    r.rounds.set(k, (r.rounds.get(k) || 0) + e.points);
  }

  const totals = new Map(participants.map((p) => [p.id, loose.get(p.id) || 0]));

  const segs = segments.map((seg) => {
    const m = raw.get(seg.id) || new Map();
    const rows = participants.map((p) => {
      const r = m.get(p.id);
      return { p, raw: r?.sum || 0, rounds: r?.rounds || new Map(), award: 0, rank: 0 };
    });
    const sorted = rankBy(rows, 'raw');
    const pending = seg.scoring === 'rank' && seg.status !== 'done';
    for (const r of rows) {
      if (seg.scoring === 'direct') r.award = r.raw;
      else if (!pending) r.award = seg.rank_points?.[r.rank - 1] ?? 0;
      totals.set(r.p.id, (totals.get(r.p.id) || 0) + r.award);
    }
    // 這個段落有幾局（表格有幾欄）：以段落設定的局數為準，萬一有紀錄超出就跟著多開
    let maxRound = seg.rounds || seg.current_round || 1;
    for (const r of rows) for (const k of r.rounds.keys()) if (k > maxRound) maxRound = k;
    return { seg, rows: sorted, by: new Map(rows.map((r) => [r.p.id, r])), pending, maxRound };
  });

  const rows = rankBy(participants.map((p) => ({ p, total: totals.get(p.id) || 0 })), 'total');
  // 同分時照加入順序排，畫面才不會亂跳
  rows.sort((a, b) => b.total - a.total || a.p.sort - b.p.sort);
  return { rows, segs, by: new Map(rows.map((r) => [r.p.id, r])) };
}

/** 一場的文字結果（複製去群組用） */
export function resultText(bundle) {
  const st = standings(bundle);
  const s = bundle.session;
  const medal = ['🥇', '🥈', '🥉'];
  const lines = [`【${s.name}】${s.play_date.replaceAll('-', '/')}`];
  for (const r of st.rows) lines.push(`${medal[r.rank - 1] || r.rank + '.'} ${r.p.name}　${r.total} 分`);
  for (const sg of st.segs) {
    const w = sg.rows.filter((r) => r.rank === 1 && (r.raw !== 0 || sg.rows.length === 1)).map((r) => r.p.name);
    if (w.length) lines.push(`・${sg.seg.name} 冠軍：${w.join('、')}`);
  }
  return lines.join('\n');
}
