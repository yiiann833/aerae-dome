// ==================== src/toast.js：全站共用短訊，同一時間只顯示一則，位於上方面板正下方 ====================
const MIN_SHOW_MS = 1500;
let el = null;
let queue = [];
let hideTimer = null;
let shownAt = 0;

function showNext() {
  clearTimeout(hideTimer);
  hideTimer = null;
  const next = queue.shift();
  if (!next) {
    el.classList.remove('visible');
    return;
  }
  el.textContent = next.text;
  el.classList.add('visible');
  shownAt = performance.now();
  hideTimer = setTimeout(showNext, queue.length > 0 ? MIN_SHOW_MS : next.durationMs);
}

export function showToast(text, durationMs = 3400) {
  if (!text) return;
  if (!el) {
    el = document.createElement('div');
    el.id = 'aerae-toast';
    el.setAttribute('role', 'status');
    document.body.appendChild(el);
  }
  if (queue.some((q) => q.text === text)) return;
  queue.push({ text, durationMs });
  if (hideTimer === null) {
    showNext();
    return;
  }
  // 已有短訊時，讓它至少顯示 1.5 秒再換下一則
  clearTimeout(hideTimer);
  hideTimer = setTimeout(showNext, Math.max(0, MIN_SHOW_MS - (performance.now() - shownAt)));
}
