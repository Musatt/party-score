// ============================================================
//  題目圖片：縮小、上傳到 Supabase Storage、清掉沒用到的
// ============================================================
//  圖片存在 Storage 的 quiz-images 這個桶子（bucket），路徑 q/<隨機名>.jpg。
//  桶子是公開讀（電視、玩家手機要看得到），上傳和刪除只有主控台裝置可以（安全規則擋）。
//
//  上傳前先在瀏覽器裡縮小：長邊最多 1600 像素、轉成 JPEG。
//  手機拍的照片動輒 4～8 MB，縮完通常 200～500 KB，
//  玩家手機載得快，免費方案的 1 GB 空間也夠放幾千張。
//  GIF 不縮（縮了動畫會不見），但要小於 3 MB。
// ============================================================

const BUCKET = 'quiz-images';
const MAX_EDGE = 1600;
const QUALITY = 0.86;
const MAX_GIF = 3 * 1024 * 1024;

/** 把圖檔縮小成 JPEG。回傳 Blob */
async function shrink(file) {
  if (file.type === 'image/gif') {
    if (file.size > MAX_GIF) throw new Error('GIF 太大了（上限 3 MB）');
    return file;
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, bad) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => bad(new Error('讀不了這張圖'));
      i.src = url;
    });
    const k = Math.min(1, MAX_EDGE / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.round(img.naturalWidth * k);
    const h = Math.round(img.naturalHeight * k);
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const g = cv.getContext('2d');
    g.fillStyle = '#ffffff'; // 透明的地方（PNG）變白底，JPEG 不能透明
    g.fillRect(0, 0, w, h);
    g.drawImage(img, 0, 0, w, h);
    const blob = await new Promise((ok) => cv.toBlob(ok, 'image/jpeg', QUALITY));
    if (!blob) throw new Error('轉檔失敗');
    // 原檔本來就很小、又是 JPEG 的話，用原檔
    return file.type === 'image/jpeg' && file.size <= blob.size && k === 1 ? file : blob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function randomName() {
  const b = new Uint8Array(9);
  crypto.getRandomValues(b);
  return Date.now().toString(36) + '-' + Array.from(b, (x) => x.toString(36).padStart(2, '0')).join('').slice(0, 12);
}

/** 上傳一張圖，回傳公開網址 */
export async function uploadImage(sb, file) {
  if (!file || !file.type.startsWith('image/')) throw new Error('這不是圖片檔');
  const blob = await shrink(file);
  const ext = blob.type === 'image/gif' ? 'gif' : 'jpg';
  const path = `q/${randomName()}.${ext}`;
  const { error } = await sb.storage.from(BUCKET).upload(path, blob, { contentType: blob.type, cacheControl: '31536000', upsert: false });
  if (error) throw error;
  return sb.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
}

/** 網址如果是我們桶子裡的圖，回傳它在桶子裡的路徑；外面的網址回傳 null */
export function ownPath(url) {
  const m = /\/storage\/v1\/object\/public\/quiz-images\/(.+)$/.exec(url || '');
  return m ? decodeURIComponent(m[1].split('?')[0]) : null;
}

/** 一題用到的所有圖片網址（題目圖＋選項圖） */
export function imagesOf(q) {
  if (!q) return [];
  return [q.image_url, ...(q.options || []).map((o) => o.img)].filter(Boolean);
}

/** 刪掉桶子裡不再用到的圖。外部網址不碰；刪不掉也不要緊（只是多佔一點空間） */
export async function removeImages(sb, urls) {
  const paths = [...new Set(urls.map(ownPath).filter(Boolean))];
  if (!paths.length) return;
  try { await sb.storage.from(BUCKET).remove(paths); } catch { /* 留著也沒關係 */ }
}

/** 從貼上事件裡拿圖片檔（複製圖片後直接 Ctrl+V） */
export function fileFromPaste(e) {
  for (const it of e.clipboardData?.items || []) {
    if (it.kind === 'file' && it.type.startsWith('image/')) return it.getAsFile();
  }
  return null;
}
