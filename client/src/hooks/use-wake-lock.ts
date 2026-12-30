import { useEffect } from "react";

// 画面が自動で消えるのを止める。MIDI だけで進む本番ではキーボードもマウスも
// 触らないので、PC が「使われていない」と見なして画面を消し、舞台袖の画面も
// 一緒に黒くなり得る。対応していないブラウザでは何もしない。
export function useWakeLock(active: boolean) {
  useEffect(() => {
    if (!active || !("wakeLock" in navigator)) return;
    let lock: { release: () => Promise<void>; released: boolean } | null = null;
    let stopped = false;
    let requesting = false;

    const acquire = async () => {
      if (stopped || requesting || document.visibilityState !== "visible") return;
      if (lock && !lock.released) return;
      requesting = true;
      try {
        const got = await (navigator as any).wakeLock.request("screen");
        if (stopped) got.release().catch(() => {});
        else lock = got;
      } catch {
        // 電池が少ない時などは断られる。下の見回りでまた頼む。
      } finally {
        requesting = false;
      }
    };

    acquire();
    // 画面が一度隠れるとブラウザが勝手に解除するので、戻ったら取り直す
    document.addEventListener("visibilitychange", acquire);
    const watch = setInterval(acquire, 30000);
    return () => {
      stopped = true;
      clearInterval(watch);
      document.removeEventListener("visibilitychange", acquire);
      lock?.release().catch(() => {});
    };
  }, [active]);
}
