// ============================================================
//  資料層：連 Supabase、讀一整場、即時同步
// ============================================================
//  三個畫面（主控台、螢幕、手機）都用這一份。
//
//  同步的做法刻意做得很笨但很穩：
//  資料庫只要有任何跟這一局有關的變動，就把整局重新讀一次（一局的資料很小）。
//  這樣不會有「某台裝置漏掉一筆、分數對不起來」的問題。
//  另外每 20 秒、以及手機從背景切回來時，也會再讀一次，當作保險。
// ============================================================

import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

const LS_TOKEN = 'ps.hostToken';

/** 這台裝置的主控台鑰匙。第一次用時隨機產生，存在瀏覽器裡 */
export function hostToken() {
  let t = localStorage.getItem(LS_TOKEN);
  if (!t || t.length < 32) {
    const b = new Uint8Array(24);
    crypto.getRandomValues(b);
    t = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(LS_TOKEN, t);
  }
  return t;
}

export let sb = null;

/** asHost = true 時，每次請求都會帶上主控台鑰匙 */
export function init(asHost = false) {
  if (!window.supabase) throw new Error('Supabase 程式庫沒有載入（js/vendor/supabase.js）');
  const opts = {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    realtime: { params: { eventsPerSecond: 20 } },
  };
  if (asHost) opts.global = { headers: { 'x-host-token': hostToken() } };
  sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, opts);
  return sb;
}

/** 把 Supabase 回傳的 { data, error } 拆開，有錯就丟出來 */
export function must(res) {
  if (res.error) throw res.error;
  return res.data;
}

// ---------- 伺服器時間（倒數計時要大家一致） ----------

let clockOffset = 0;
export async function syncClock() {
  try {
    const t0 = Date.now();
    const { data } = await sb.rpc('server_now');
    const t1 = Date.now();
    if (data) clockOffset = new Date(data).getTime() - (t0 + t1) / 2;
  } catch { /* 對不到就用本機時間 */ }
}
export const serverNow = () => Date.now() + clockOffset;

// ---------- 手機鑰匙（玩家證明「我就是這個人」用，瞎掰字典要） ----------

const LS_PKEY = 'ps.pkey';
export function phoneKey() {
  let t = localStorage.getItem(LS_PKEY);
  if (!t || t.length < 32) {
    const b = new Uint8Array(24);
    crypto.getRandomValues(b);
    t = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(LS_PKEY, t);
  }
  return t;
}

// ---------- 讀一場 ----------

export async function findSessionByCode(code) {
  const c = String(code || '').trim().toUpperCase();
  if (!c) return null;
  return must(await sb.from('sessions').select('*').eq('code', c).maybeSingle());
}

export async function loadBundle(sessionId) {
  const [s, p, g, e, l, m, d] = await Promise.all([
    sb.from('sessions').select('*').eq('id', sessionId).maybeSingle(),
    sb.from('participants').select('*').eq('session_id', sessionId).order('sort').order('created_at'),
    sb.from('segments').select('*').eq('session_id', sessionId).order('sort').order('created_at'),
    sb.from('score_events').select('*').eq('session_id', sessionId).order('id'),
    sb.from('quiz_live').select('*').eq('session_id', sessionId),
    sb.from('members').select('*').eq('session_id', sessionId).order('created_at'),
    sb.from('bd_live').select('*').eq('session_id', sessionId),
  ]);
  for (const r of [s, p, g, e, l, m, d]) if (r.error) throw r.error;
  return {
    session: s.data,
    participants: p.data,
    segments: g.data,
    events: e.data,
    live: Object.fromEntries(l.data.map((x) => [x.segment_id, x])),
    members: m.data,                                              // 隊伍賽的隊員（一支手機一個人）
    bd: Object.fromEntries(d.data.map((x) => [x.segment_id, x])), // 瞎掰字典的「現在」
  };
}

/**
 * 盯著一場。有變動就重讀，讀到新資料呼叫 onBundle(bundle)。
 * onStatus('ok' | 'bad') 用來亮連線燈。
 */
export function watchSession(sessionId, onBundle, onStatus = () => {}) {
  let alive = true;
  let timer = null;
  let running = false;
  let again = false;

  const run = async () => {
    if (running) { again = true; return; }
    running = true;
    try {
      const b = await loadBundle(sessionId);
      if (alive) { onBundle(b); onStatus('ok'); }
    } catch (err) {
      console.warn(err);
      if (alive) onStatus('bad');
    }
    running = false;
    if (again && alive) { again = false; run(); }
  };
  const refetch = (delay = 80) => {
    clearTimeout(timer);
    timer = setTimeout(run, delay);
  };

  const ch = sb.channel('sess-' + sessionId + '-' + Math.random().toString(36).slice(2, 8));
  const tables = ['sessions', 'participants', 'segments', 'score_events', 'quiz_live', 'members', 'bd_live'];
  for (const t of tables) {
    const filter = t === 'sessions' ? `id=eq.${sessionId}` : `session_id=eq.${sessionId}`;
    ch.on('postgres_changes', { event: 'INSERT', schema: 'public', table: t, filter }, () => refetch());
    ch.on('postgres_changes', { event: 'UPDATE', schema: 'public', table: t, filter }, () => refetch());
    // 刪除事件沒辦法照場過濾，收到就重讀（例如「復原」就是刪掉一筆紀錄）
    // 一次刪很多筆（例如重算分數）會連續收到很多個，300ms 內合併成一次重讀
    ch.on('postgres_changes', { event: 'DELETE', schema: 'public', table: t }, () => refetch(300));
  }
  ch.subscribe((st) => {
    if (st === 'SUBSCRIBED') refetch(0);
    else if (st === 'CHANNEL_ERROR' || st === 'TIMED_OUT') onStatus('bad');
  });

  const poll = setInterval(() => refetch(0), 20000);
  const vis = () => { if (!document.hidden) refetch(0); };
  document.addEventListener('visibilitychange', vis);
  window.addEventListener('online', vis);
  refetch(0);

  return {
    refetch,
    stop() {
      alive = false;
      clearInterval(poll);
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', vis);
      window.removeEventListener('online', vis);
      sb.removeChannel(ch);
    },
  };
}
