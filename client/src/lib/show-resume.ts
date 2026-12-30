// 本番中に編集画面が読み込み直された時、続きから数え直すための控え。
//
// このタブの中だけ（sessionStorage）に置く。別のタブや翌日の起動で、
// 終わった公演が勝手に走り出さないようにするため。

import type { CountdownSnapshot } from "@/hooks/use-countdown";

const KEY = "cds-show-resume";
const LEFT_KEY = "cds-show-left";
const MAX_AGE_MS = 10 * 60 * 1000;

export interface ShowResume extends CountdownSnapshot {
  setlistId: number;
  songId: number;
  at: number; // 控えを書いた時刻
}

export function saveShowResume(r: ShowResume) {
  try { sessionStorage.setItem(KEY, JSON.stringify(r)); } catch {}
}

export function clearShowResume() {
  try {
    sessionStorage.removeItem(KEY);
    sessionStorage.removeItem(LEFT_KEY);
  } catch {}
}

// この画面を離れた印。タブを「複製」すると控えも写るが、印は付かないので、
// 複製した側では再開しない。
export function markShowLeft() {
  try { sessionStorage.setItem(LEFT_KEY, String(Date.now())); } catch {}
}

export function readShowResume(): ShowResume | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const left = Number(sessionStorage.getItem(LEFT_KEY)) || 0;
    sessionStorage.removeItem(LEFT_KEY);
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    const r = JSON.parse(raw) as ShowResume;
    // 一時停止のまま長く置いた後でも戻せるよう、離れた時刻が分かればそこから測る
    const age = Date.now() - (left || r.at);
    const valid =
      (left > 0 || nav?.type === "reload") &&
      age >= 0 && age < MAX_AGE_MS &&
      typeof r.setlistId === "number" && typeof r.songId === "number" &&
      typeof r.remaining === "number" && typeof r.elapsed === "number" && typeof r.total === "number" &&
      (r.status === "running" || r.status === "paused" || r.status === "finished");
    if (!valid) { clearShowResume(); return null; }
    return r;
  } catch {
    return null;
  }
}
