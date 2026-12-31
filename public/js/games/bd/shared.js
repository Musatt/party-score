// ============================================================
//  遊戲外掛：瞎掰字典（電視、主控台、手機共用的小工具）
// ============================================================
//  stageHTML() 畫的是「大螢幕上的那一塊」：電視整頁就是它，
//  主控台的主持畫面也是它（沒有電視時主控台就是大螢幕）。
//  它只用 bd_live 裡公開的資料，所以不可能漏出答案或知情者。
// ============================================================

import { esc, inkOn } from '../../ui.js';
import * as db from '../../db.js';

export const CATS = { patent: '怪專利', invention: '怪發明', fact: '冷知識' };
export const CAT_ORDER = ['patent', 'invention', 'fact'];
export const MIN_SOLO = 4;   // 個人賽至少幾個人
export const MIN_TEAM = 3;   // 隊伍賽每隊至少幾個人
export const letter = (i) => String.fromCharCode(65 + i);

const isTeam = (b) => b.session.mode === 'team';

/** 一個「人」：個人賽是參賽者；隊伍賽是隊員（顏色跟隊伍一樣） */
export function personOf(b, id) {
  if (!id) return null;
  const m = b.members?.find((x) => x.id === id);
  if (m) {
    const t = b.participants.find((p) => p.id === m.participant_id);
    return { id, name: m.name, color: t?.color || '#ccc', team: t || null };
  }
  const p = b.participants.find((x) => x.id === id);
  return p ? { id, name: p.name, color: p.color, team: null } : null;
}

/** 有手機報到的人。隊伍賽：[{ team, people: [...] }]；個人賽：[{ team: null, people }] */
export function roster(b) {
  if (isTeam(b)) {
    return b.participants.map((t) => ({
      team: t,
      people: (b.members || []).filter((m) => m.participant_id === t.id && m.phone_at).map((m) => personOf(b, m.id)),
    }));
  }
  return [{ team: null, people: b.participants.filter((p) => p.phone_at).map((p) => personOf(b, p.id)) }];
}

/** 能不能開始：回傳 { ok, msg } */
export function readiness(b) {
  const r = roster(b);
  if (isTeam(b)) {
    const playing = r.filter((x) => x.people.length);
    if (playing.length < 2) return { ok: false, msg: '至少要兩隊有人報到' };
    const short = playing.filter((x) => x.people.length < MIN_TEAM);
    if (short.length) return { ok: false, msg: `${short.map((x) => x.team.name).join('、')} 還不到 ${MIN_TEAM} 人` };
    return { ok: true, msg: `${playing.length} 隊・${playing.reduce((s, x) => s + x.people.length, 0)} 人` };
  }
  const n = r[0].people.length;
  if (n < MIN_SOLO) return { ok: false, msg: `至少要 ${MIN_SOLO} 個人報到（現在 ${n} 人）` };
  return { ok: true, msg: `${n} 人` };
}

/** 預設題數：個人賽＝報到人數；隊伍賽＝有人的隊伍數 × 3 */
export function defaultRounds(b) {
  const r = roster(b);
  if (isTeam(b)) return Math.max(2, r.filter((x) => x.people.length).length * 3);
  return Math.max(MIN_SOLO, r[0].people.length);
}

const chip = (p, cls = '') => p ? `<span class="bd-pc ${cls}"><span class="dot" style="background:${p.color}"></span>${esc(p.name)}</span>` : '';
const teamTag = (t, extra = '') => t ? `<span class="bd-team" style="background:${t.color};color:${inkOn(t.color)}">${esc(t.name)}${extra}</span>` : '';

/** 大螢幕的內容（電視、主控台的主持畫面共用） */
export function stageHTML(b, sg, lv, { qr = '' } = {}) {
  const team = isTeam(b);
  const setter = team ? b.participants.find((p) => p.id === lv.setter) : null;
  const ph = lv.phase;

  if (ph === 'lobby') {
    const r = roster(b);
    const rd = readiness(b);
    const groups = r.map((g) => `<div class="bd-group">
        ${g.team ? `<div class="bd-gh">${teamTag(g.team)}<span class="num ${g.people.length && g.people.length < MIN_TEAM ? 'short' : ''}">${g.people.length} 人</span></div>` : ''}
        <div class="bd-people">${g.people.map((p) => chip(p, 'in')).join('') || '<span class="bd-none">還沒有人</span>'}</div></div>`).join('');
    return `<div class="bd bd-lobby">
      <div class="bd-title">📖 瞎掰字典・報到</div>
      <div class="bd-lobby-body">
        ${qr ? `<div class="bd-qr">${qr}<div class="num">${esc(b.session.code)}</div></div>` : ''}
        <div class="bd-lobby-main">
          <p class="bd-rule">${team
            ? '每題輪一隊出題：隊裡一個人偷偷知道答案、改寫成自己的話，其他隊員亂掰假答案。其他隊整隊選一個，選中真的 +1，選錯出題隊 +1。'
            : '每題有一個人偷偷知道答案、改寫成自己的話，其他人亂掰假答案。大家投票猜哪個是真的：猜中 +2，你的假答案每騙到一票 +1。'}</p>
          <p class="bd-rule small">${team ? `手機掃 QR → 選隊伍 → 輸入自己的名字。每隊至少 ${MIN_TEAM} 人。` : `手機掃 QR → 選自己的名字。至少 ${MIN_SOLO} 人。`}</p>
          ${groups}
          <div class="bd-ready ${rd.ok ? 'ok' : ''}">${rd.ok ? '✔ ' : ''}${esc(rd.msg)}</div>
        </div>
      </div></div>`;
  }

  if (ph === 'finished') return '<div class="bd"><div class="bd-title">📖 瞎掰字典結束 🎉</div></div>';

  const head = `<div class="bd-bar"><span class="num">第 ${lv.idx + 1} / ${lv.total} 題</span>
      ${lv.category ? `<span class="tag">${CATS[lv.category] || ''}</span>` : ''}
      ${setter ? teamTag(setter, ' 出題') : ''}
      <span class="bd-timer num" data-bdt ${['write', 'vote'].includes(ph) && lv.deadline ? '' : 'hidden'}></span></div>
    <div class="bd-prompt ${ph === 'write' ? 'big' : ''}">${esc(lv.prompt || '')}</div>`;

  if (ph === 'write') {
    const done = new Set(lv.submitted || []);
    const writers = (lv.writers || []).map((id) => personOf(b, id)).filter(Boolean);
    return `<div class="bd bd-write">${head}
      <div class="bd-msg">${team ? `${esc(setter?.name || '')}在手機上寫答案（知情者寫真的，其他人亂掰）・其他隊等一下` : '大家在手機上寫答案：知情者把真答案改寫成自己的話，其他人亂掰一個'}</div>
      <div class="bd-foot"><span class="lbl num">寫好 ${done.size}/${writers.length}</span>${writers.map((p) => chip(p, done.has(p.id) ? 'in' : '')).join('')}</div></div>`;
  }

  const opts = lv.options || [];
  const res = lv.results || {};
  const byOpt = new Map((res.opts || []).map((o) => [o.i, o]));
  const tc = res.team_choice || {};
  const teamsOn = (i) => Object.entries(tc).filter(([, c]) => c === i).map(([tid]) => b.participants.find((p) => p.id === tid)).filter(Boolean);
  const truth = res.stage === 2 ? res.truth : null;

  const optHTML = opts.map((t, i) => {
    const o = byOpt.get(i);
    let cls = '';
    let info = '';
    if (o && o.by != null) {
      // 假答案：誰寫的（相同的答案會合併成一個選項，可能有好幾個作者）、騙到誰
      const authors = (o.bys?.length ? o.bys : [o.by]).map((id) => personOf(b, id));
      const fooled = (o.votes || []).map((id) => personOf(b, id)).filter(Boolean);
      cls = 'fake';
      info = `<span class="bd-who">✍ ${authors.map((a) => (a ? esc(a.name) : '?')).join('、')}${!team && fooled.length ? `・騙到 ${fooled.length} 票` : ''}</span>
        ${fooled.length ? `<span class="bd-votes">${fooled.map((p) => chip(p)).join('')}</span>` : ''}`;
    } else if (truth === i) {
      const guessed = (o?.votes || []).map((id) => personOf(b, id)).filter(Boolean);
      const dups = (o?.dups || []).map((id) => personOf(b, id)).filter(Boolean);
      cls = 'truth';
      info = `<span class="bd-who">✔ 真答案${dups.length ? `・${dups.map((p) => esc(p.name)).join('、')} 剛好也寫了這個` : ''}</span>${guessed.length ? `<span class="bd-votes">${guessed.map((p) => chip(p)).join('')}</span>` : ''}`;
    }
    const teams = team ? teamsOn(i) : [];
    return `<div class="bd-opt ${cls}"><span class="bd-l">${letter(i)}</span><div class="bd-ot"><div class="bd-txt">${esc(t)}</div>${info}
      ${teams.length ? `<div class="bd-votes">${teams.map((x) => teamTag(x, ' 選這個')).join('')}</div>` : ''}</div></div>`;
  }).join('');

  let foot = '';
  if (ph === 'vote' || ph === 'voted') {
    const voted = new Set(lv.voted || []);
    const voters = (lv.voters || []).map((id) => personOf(b, id)).filter(Boolean);
    foot = `<div class="bd-foot"><span class="lbl num">${ph === 'voted' ? '投票結束' : '投票中'} ${voted.size}/${voters.length}</span>${voters.map((p) => chip(p, voted.has(p.id) ? 'in' : '')).join('')}</div>`;
  } else if (ph === 'reveal1') {
    const none = team ? Object.entries(tc).filter(([, c]) => c == null).map(([tid]) => b.participants.find((p) => p.id === tid)).filter(Boolean) : [];
    foot = `<div class="bd-foot"><span class="lbl">假答案都在這裡了 😏</span>${none.map((x) => teamTag(x, ' 沒投（算猜錯）')).join('')}</div>`;
  } else if (ph === 'reveal2') {
    const kn = personOf(b, res.knower);
    foot = `<div class="bd-official">
        ${res.voided ? '<div class="bd-void">⚠ 知情者寫錯了，這題不算分</div>' : ''}
        <div class="bd-kn">知情者：${kn ? chip(kn, 'in') : '?'}${res.used_backup ? '<span class="bd-note">（沒交，用了備用答案）</span>' : ''}</div>
        <div class="bd-off"><b>官方答案</b>${esc(res.official || '')}</div></div>`;
  }
  return `<div class="bd bd-vote ${opts.length > 6 ? 'many' : ''}">${head}<div class="bd-opts">${optHTML}</div>${foot}</div>`;
}

/** 倒數：每 250ms 更新所有 [data-bdt]。時間到呼叫 onZero；
 *  如果畫面還沒換階段（呼叫失敗、網路慢），每 3 秒再叫一次，不會卡在 0。回傳停止函式 */
export function ticker(lv, onZero) {
  if (!['write', 'vote'].includes(lv.phase) || !lv.deadline) return () => {};
  const end = new Date(lv.deadline).getTime();
  let next = 0;
  let tries = 0; // 最多再叫一分鐘，避免換階段後還一直敲
  const tick = () => {
    const left = Math.max(0, Math.ceil((end - db.serverNow()) / 1000));
    const txt = left >= 60 ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : String(left);
    document.querySelectorAll('[data-bdt]').forEach((x) => { x.textContent = txt; x.classList.toggle('low', left <= 5); });
    if (left <= 0) {
      const now = Date.now();
      if (!next) next = now + 600;
      if (now >= next && tries < 20) {
        next = now + 3000;
        tries += 1;
        try { Promise.resolve(onZero?.()).catch(() => {}); } catch { /* 下次再試 */ }
      }
    }
  };
  tick();
  const t = setInterval(tick, 250);
  return () => clearInterval(t);
}
