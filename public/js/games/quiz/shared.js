// ============================================================
//  選擇題問答：主持面板和題庫頁共用的小東西
// ============================================================

import { esc, LETTERS } from '../../ui.js';

/** 選項卡片。只要有一個選項是圖，整排都改成「整格是圖、字母壓左上角」 */
export function optCards(options, stateOf) {
  const imgs = options.some((o) => o.img);
  return options.map((o, i) => {
    const st = stateOf(i);
    if (imgs) {
      return `<div class="qz-opt pic ${st}" data-o="${i}">${o.img ? `<img src="${esc(o.img)}" alt="">` : ''}
        <span class="opt-l opt-${i}">${LETTERS[i]}</span>${o.t ? `<span class="cap ${o.img ? '' : 'mid'}">${esc(o.t)}</span>` : ''}</div>`;
    }
    return `<div class="qz-opt ${st}" data-o="${i}"><span class="opt-l opt-${i}">${LETTERS[i]}</span><span>${esc(o.t || '')}</span></div>`;
  }).join('');
}
