import { useEffect, useRef, useCallback, useState } from "react";
import { type CountdownStatus } from "./use-countdown";
import { type LocalCue } from "@/lib/local-db";
import { askNotice } from "@/lib/ask";
import { useWakeLock } from "@/hooks/use-wake-lock";

export interface CountdownState {
  formattedTime: string;
  status: CountdownStatus;
  progress: number;
  songTitle?: string;
  artist?: string;
  nextSongTitle?: string;
  remainingSeconds: number;
  isEvent?: boolean;
  xTime?: boolean;
  isMC?: boolean;
  isEncore?: boolean;
  isCountUp?: boolean;
  elapsedSeconds?: number;
  mcTargetSeconds?: number;
  showEventInfo?: boolean;
  eventConcertTitle?: string;
  eventDoorOpen?: string | null;
  eventShowTime?: string | null;
  eventRehearsal?: string | null;
  subTimerSeconds?: number;
  subTimerRemaining?: number;
  subTimerFormatted?: string;
  subTimerActive?: boolean;
  // Concert End Summary (shown on sub-display when the director ends the show)
  showConcertSummary?: boolean;
  summaryTotalMs?: number;
  summaryMcSegments?: number[]; // each MC (MC1, MC2, …) in milliseconds
  summaryEncoreSegments?: number[]; // each ENCORE (EN1, EN2, …) in milliseconds
  summaryStartTime?: string;
  summaryEndTime?: string;
  summaryDate?: string; // e.g. "2026.04.24 (Thu)" — the show's date, printed on the closing card
  summaryConcertTitle?: string; // the setlist's name, e.g. "Starlight Tour 2026 Final"
  // Press-and-hold cue overlay (now driven by the user's custom Cue Library).
  // /manage publishes the id of the currently-pressed cue, /output renders the
  // matching CueOverlay on top of whatever is on the sub-display. null = no
  // cue currently pressed.
  activeCueId?: number | null;
  // v73: 押下中の cue を id だけでなく実体（label/color/blink 等）ごと送る。
  // 受け手(/output)は id 逆引きせずこの実体をそのまま描画できるので、
  // /output 窓側の IndexedDB ロード timing や cue id 不一致に依存しなくなる。
  activeCue?: LocalCue | null;
}

const LS_KEY = "countdown-state";
const LS_PING_KEY = "countdown-ping";
const LS_OUTPUT_ALIVE_KEY = "countdown-output-alive";
const LS_OUTPUT_FS_KEY = "countdown-output-fullscreen";
const BC_CHANNEL_NAME = "songcountdown-sync";
const PM_TYPE = "songcountdown-state";
const PM_PING_TYPE = "songcountdown-ping";

export function useCountdownBroadcaster() {
  const [outputOpen, setOutputOpen] = useState(false);
  const [outputFullscreen, setOutputFullscreen] = useState(false);
  // 本番の途中で、OFF を押していないのに出力窓が消えた状態。
  // この間も MIDI は受け続ける（manage.tsx）。
  const [outputLost, setOutputLost] = useState(false);
  const deliberateCloseRef = useRef(false);
  const outputWindowRef = useRef<Window | null>(null);
  useWakeLock(outputOpen || outputLost);

  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (outputOpen) {
      wasOpenRef.current = true;
      deliberateCloseRef.current = false;
      setOutputLost(false);
    } else if (wasOpenRef.current) {
      wasOpenRef.current = false;
      if (!deliberateCloseRef.current && (window as any).__cdsActive) setOutputLost(true);
    }
  }, [outputOpen]);
  const bcRef = useRef<BroadcastChannel | null>(null);
  // このタブが最後に送った時刻。0 = まだ一度も送っていない。
  const lastSentTsRef = useRef(0);
  // 出力窓の「今の中身をください」に答えてよいのは、最後に送ったタブだけ。
  // 一覧の画面や、使わなくなった古いタブまで答えると、舞台袖が「--- 00:00」や
  // 前の曲に化け、一時停止中はそのまま戻らなかった。
  const isLatestSender = () => {
    if (!lastSentTsRef.current) return false;
    try {
      const raw = localStorage.getItem(LS_KEY);
      return !raw || (JSON.parse(raw)._ts ?? 0) <= lastSentTsRef.current;
    } catch (_) {
      return true;
    }
  };
  const lastStateRef = useRef<CountdownState>({
    formattedTime: "--:--",
    status: "idle",
    progress: 0,
    remainingSeconds: 0,
  });

  useEffect(() => {
    try {
      bcRef.current = new BroadcastChannel(BC_CHANNEL_NAME);
    } catch (_) {}
    return () => {
      try { bcRef.current?.close(); } catch (_) {}
    };
  }, []);

  const isOutputWindowAlive = useCallback((): boolean => {
    if (outputWindowRef.current) {
      try {
        if (!outputWindowRef.current.closed) {
          return true;
        }
      } catch (_) {}
      outputWindowRef.current = null;
    }
    const alive = localStorage.getItem(LS_OUTPUT_ALIVE_KEY);
    if (alive) {
      try {
        const ts = parseInt(alive, 10);
        if (Date.now() - ts < 5000) {
          return true;
        }
      } catch (_) {}
    }
    return false;
  }, []);

  // Re-adopt an already-open /output after /manage reloads (SW auto-reload,
  // hand reload, crash recovery). /output heartbeats LS_OUTPUT_ALIVE_KEY
  // every 2s; a fresh marker at mount means the projector window survived
  // the reload — without this, outputOpen stays false and every broadcast
  // is silently gated, leaving the projector frozen on its last frame.
  useEffect(() => {
    if (isOutputWindowAlive()) setOutputOpen(true);
  }, [isOutputWindowAlive]);

  useEffect(() => {
    const handleStorage = (e: StorageEvent) => {
      if (e.key === LS_PING_KEY && e.newValue) {
        try {
          const msg = JSON.parse(e.newValue);
          if (msg.type === "output-alive") {
            setOutputOpen(true);
          }
          if (msg.type === "output-closed") {
            setOutputOpen(false);
            setOutputFullscreen(false);
          }
          if (msg.type === "output-fullscreen") {
            setOutputFullscreen(!!msg.fullscreen);
          }
          if (msg.type === "request-state") {
            // Replay the most recent meaningful state. The condition has to cover:
            //   - an active countdown (songTitle / non-idle status)
            //   - the End-of-Show summary overlay (showConcertSummary)
            //   - the screensaver event-info overlay (showEventInfo)
            // Without these last two, /output reloading mid-show would lose the
            // summary or info screen and revert to a blank countdown view.
            const last = lastStateRef.current;
            if (!isLatestSender()) return;
            if (
              last.songTitle ||
              last.status !== "idle" ||
              last.showConcertSummary ||
              last.showEventInfo
            ) {
              sendToOutput(last);
            }
          }
        } catch (_) {}
      }
    };
    window.addEventListener("storage", handleStorage);

    const handleMessage = (e: MessageEvent) => {
      if (e.data?.type === PM_PING_TYPE) {
        if (e.data.action === "output-alive") {
          setOutputOpen(true);
        }
        if (e.data.action === "output-closed") {
          setOutputOpen(false);
          setOutputFullscreen(false);
        }
        if (e.data.action === "output-fullscreen") {
          setOutputFullscreen(!!e.data.fullscreen);
        }
        if (e.data.action === "request-state") {
          if (isLatestSender()) sendToOutput(lastStateRef.current);
        }
      }
    };
    window.addEventListener("message", handleMessage);

    const handleBc = (e: MessageEvent) => {
      if (e.data?.type === "output-alive") {
        setOutputOpen(true);
      }
      if (e.data?.type === "output-closed") {
        setOutputOpen(false);
        setOutputFullscreen(false);
      }
      if (e.data?.type === "output-fullscreen") {
        setOutputFullscreen(!!e.data.fullscreen);
      }
      if (e.data?.type === "request-state") {
        if (isLatestSender()) sendToOutput(lastStateRef.current);
      }
    };
    try { bcRef.current?.addEventListener("message", handleBc); } catch (_) {}

    return () => {
      window.removeEventListener("storage", handleStorage);
      window.removeEventListener("message", handleMessage);
      try { bcRef.current?.removeEventListener("message", handleBc); } catch (_) {}
    };
  }, []);

  const sendToOutput = useCallback((state: CountdownState) => {
    // 番号は必ず前より大きくする。同じ 1/1000 秒に 2 つ送ると、出力窓が 2 つ目を
    // 「もう見た」と捨てる。END の行で終演サマリーが出ない事があったのはこれ。
    // PC の時計が大きく戻った時（5 秒以上）は、受け手と同じ決まりで数え直す。
    const now = Date.now();
    const last = lastSentTsRef.current;
    const data = { ...state, _ts: last - now >= 5000 ? now : Math.max(now, last + 1) };
    lastSentTsRef.current = data._ts;
    try {
      if (outputWindowRef.current && !outputWindowRef.current.closed) {
        outputWindowRef.current.postMessage({ type: PM_TYPE, state: data }, "*");
      }
    } catch (_) {}
    try {
      bcRef.current?.postMessage({ type: "state", state: data });
    } catch (_) {}
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(data));
    } catch (_) {}
  }, []);

  const broadcast = useCallback((state: CountdownState) => {
    lastStateRef.current = state;
    sendToOutput(state);
  }, [sendToOutput]);

  const openingRef = useRef(false);
  const secondaryScreenCache = useRef<{ left: number; top: number; width: number; height: number } | null>(null);

  const fetchAndCacheSecondary = async (): Promise<{ left: number; top: number; width: number; height: number } | null> => {
    try {
      if (!("getScreenDetails" in window)) return null;
      const sd = await (window as any).getScreenDetails();
      if (!sd?.screens || sd.screens.length < 2) return null;
      const sec = sd.screens.find((s: any) => !s.isPrimary);
      if (!sec) return null;
      const result = {
        left: sec.left ?? 0,
        top: sec.top ?? 0,
        width: sec.availWidth ?? sec.width ?? 960,
        height: sec.availHeight ?? sec.height ?? 540,
      };
      secondaryScreenCache.current = result;
      return result;
    } catch (_) {
      return secondaryScreenCache.current;
    }
  };

  useEffect(() => {
    fetchAndCacheSecondary();
  }, []);

  const openOutputWindow = useCallback(() => {
    if (openingRef.current) return;
    openingRef.current = true;

    try { localStorage.removeItem(LS_OUTPUT_ALIVE_KEY); } catch (_) {}
    try {
      if (outputWindowRef.current && !outputWindowRef.current.closed) {
        try { outputWindowRef.current.close(); } catch (_) {}
      }
    } catch (_) {}
    outputWindowRef.current = null;

    const cached = secondaryScreenCache.current;

    const features = cached
      ? `left=${cached.left},top=${cached.top},width=${cached.width},height=${cached.height},menubar=no,toolbar=no,location=no,status=no,scrollbars=no`
      : "width=960,height=540,menubar=no,toolbar=no,location=no,status=no,scrollbars=no";

    // Base URL respects Vite's base config (e.g. "/count-down-studio/" on GitHub Pages)
    const BASE_URL = import.meta.env.BASE_URL || "/";
    const w = window.open(`${BASE_URL}output?secondary=1`, "songcountdown_output", features);

    // v73: window.open がポップアップブロックで null を返すと、従来は何のエラーも
    // 出さず静かに終了していた（＝「SHOW ON 押しても何も起きない」の正体）。
    // ブロックされた場合は明示的に知らせ、解除手順を案内する。
    if (!w) {
      openingRef.current = false;
      setOutputOpen(false);
      try {
        askNotice(
          "出力ウィンドウを開けませんでした。\n\n" +
          "ブラウザがポップアップをブロックしています。\n" +
          "アドレスバー右端の「ポップアップとリダイレクト」アイコンをクリックし、\n" +
          "「このサイトでは常に許可」を選んでから、もう一度 SHOW ON を押してください。"
        );
      } catch (_) {}
      return;
    }

    if (w) {
      outputWindowRef.current = w;
      setOutputOpen(true);

      const moveToSecondary = async () => {
        const screen = await fetchAndCacheSecondary();
        if (!screen) return;
        const doMove = () => {
          try {
            if (!w || w.closed) return;
            w.moveTo(screen.left, screen.top);
            w.resizeTo(screen.width, screen.height);
          } catch (_) {}
        };
        doMove();
        setTimeout(doMove, 100);
        setTimeout(doMove, 400);
        setTimeout(doMove, 1000);
      };

      moveToSecondary();

      try {
        w.addEventListener("load", () => {
          moveToSecondary();
          try {
            if (!w.closed && w.document?.documentElement?.requestFullscreen) {
              w.document.documentElement.requestFullscreen().catch(() => {});
            }
          } catch (_) {}
        });
      } catch (_) {}

      try {
        if (w.document?.documentElement?.requestFullscreen) {
          w.document.documentElement.requestFullscreen().catch(() => {});
        }
      } catch (_) {}

      const sendInitial = () => {
        sendToOutput(lastStateRef.current);
      };
      setTimeout(sendInitial, 300);
      setTimeout(sendInitial, 1000);
      setTimeout(sendInitial, 2500);
    }

    setTimeout(() => { openingRef.current = false; }, 2500);
  }, [sendToOutput]);

  const closeOutputWindow = useCallback(() => {
    deliberateCloseRef.current = true;
    setOutputLost(false);
    try { localStorage.removeItem(LS_OUTPUT_ALIVE_KEY); } catch (_) {}

    const sendCloseSignals = () => {
      try {
        localStorage.setItem(LS_PING_KEY, JSON.stringify({ type: "request-close", _ts: Date.now() }));
      } catch (_) {}
      try {
        bcRef.current?.postMessage({ type: "request-close" });
      } catch (_) {}
      try {
        if (outputWindowRef.current && !outputWindowRef.current.closed) {
          outputWindowRef.current.postMessage({ type: PM_PING_TYPE, action: "request-close" }, "*");
        }
      } catch (_) {}
    };

    sendCloseSignals();

    const tryCloseWindow = () => {
      try {
        if (outputWindowRef.current && !outputWindowRef.current.closed) {
          outputWindowRef.current.close();
        }
      } catch (_) {}
    };

    tryCloseWindow();
    setTimeout(() => { sendCloseSignals(); tryCloseWindow(); }, 200);
    setTimeout(() => { sendCloseSignals(); tryCloseWindow(); }, 500);
    setTimeout(() => { sendCloseSignals(); tryCloseWindow(); }, 1000);
    setTimeout(() => { sendCloseSignals(); tryCloseWindow(); }, 2000);

    setTimeout(() => {
      try { localStorage.removeItem(LS_OUTPUT_ALIVE_KEY); } catch (_) {}
      outputWindowRef.current = null;
    }, 2500);

    setOutputOpen(false);
    setOutputFullscreen(false);
  }, []);

  useEffect(() => {
    const handleBeforeUnload = () => {
      // Mid-show, beforeunload means a RELOAD (SW auto-update, accidental
      // Cmd+R), not the director packing up. Closing the projector window
      // here would black out the LED in front of the audience — leave it
      // alive; the reloaded /manage re-adopts it via the alive heartbeat.
      // 【致命バグ対策】このタブが出力窓を開いたのでなければ、閉じる権利はない。
      // request-close は localStorage / BroadcastChannel の全体ブロードキャストなので、
      // 出力窓と無関係なタブ（ホーム画面・重複警告で弾かれたタブ）を閉じただけで
      // 本番中の LED が落ちていた。ハンドルを持っているタブだけが後始末をする。
      if (!outputWindowRef.current) return;
      // __cdsOverlayActive: END SHOW サマリー / EVENT INFO 表示中（idle でも客に見えている）。
      if ((window as any).__cdsActive || (window as any).__cdsOverlayActive) return;
      try { localStorage.removeItem(LS_OUTPUT_ALIVE_KEY); } catch (_) {}
      try {
        localStorage.setItem(LS_PING_KEY, JSON.stringify({ type: "request-close", _ts: Date.now() }));
      } catch (_) {}
      try {
        bcRef.current?.postMessage({ type: "request-close" });
      } catch (_) {}
      try {
        if (outputWindowRef.current && !outputWindowRef.current.closed) {
          outputWindowRef.current.postMessage({ type: PM_PING_TYPE, action: "request-close" }, "*");
          outputWindowRef.current.close();
        }
      } catch (_) {}
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, []);

  useEffect(() => {
    const checkClosed = setInterval(() => {
      if (outputOpen && !isOutputWindowAlive()) {
        setOutputOpen(false);
        setOutputFullscreen(false);
        outputWindowRef.current = null;
      }
    }, 2000);
    return () => clearInterval(checkClosed);
  }, [outputOpen, isOutputWindowAlive]);

  useEffect(() => {
    const checkFs = setInterval(() => {
      if (!outputOpen) {
        if (outputFullscreen) setOutputFullscreen(false);
        return;
      }
      try {
        const raw = localStorage.getItem(LS_OUTPUT_FS_KEY);
        if (raw) {
          const data = JSON.parse(raw);
          setOutputFullscreen(!!data.fullscreen);
        }
      } catch (_) {}
    }, 1000);
    return () => clearInterval(checkFs);
  }, [outputOpen, outputFullscreen]);

  const requestOutputFullscreen = useCallback(() => {
    // Bring the sub window to the front first so the user can see / click it.
    try { outputWindowRef.current?.focus(); } catch (_) {}
    // ウィンドウ管理の許可があれば、全画面を試す前に窓をセカンダリへ運ぶ。
    // 全画面が Chrome に止められても、窓がセカンダリいっぱいに広がっていれば
    // あとはダブルクリック 1 回で済む。
    try {
      const w = outputWindowRef.current;
      const sec = secondaryScreenCache.current;
      if (w && !w.closed && sec) {
        w.moveTo(sec.left, sec.top);
        w.resizeTo(sec.width, sec.height);
      }
    } catch (_) {}
    // Try direct (same-origin): requestFullscreen on the sub document. Chrome may still
    // block if the sub document never had its own user activation.
    try {
      const w = outputWindowRef.current;
      if (w && !w.closed) {
        const doc = w.document;
        if (doc?.documentElement?.requestFullscreen) {
          doc.documentElement.requestFullscreen().catch(() => {});
        }
      }
    } catch (_) {}
    // Also send a message, so the sub window can try on its own side (useful if it has
    // "window-management" permission granted).
    try {
      outputWindowRef.current?.postMessage({ type: "songcountdown-request-fullscreen" }, "*");
    } catch (_) {}
    try {
      bcRef.current?.postMessage({ type: "songcountdown-request-fullscreen" });
    } catch (_) {}
  }, []);

  // DISPLAY ボタン: 出力をセカンダリで全画面にする。結果を返し、画面側が案内を出す。
  //   "opened"      … 出力窓が無かったので開いた（開く時に全画面も試している）
  //   "fullscreen"  … 全画面になった
  //   "blocked"     … 窓は前に出したが、全画面は Chrome に止められた
  //   "no-secondary"… 2 枚目の画面が見つからない（許可なし / 画面が 1 枚 / ミラー）
  const showOutputOnDisplay = useCallback(async (opts?: { skipPermissionCheck?: boolean }): Promise<"opened" | "fullscreen" | "blocked" | "no-secondary" | "needs-permission"> => {
    // ウィンドウ管理の許可が無いと、どう頑張ってもセカンダリへ運べない。
    // その時は CDS の画面に許可の案内を出す（App.tsx の SecondaryPermissionPanel）。
    if (!opts?.skipPermissionCheck && "getScreenDetails" in window) {
      try {
        const st = (await navigator.permissions.query({ name: "window-management" as PermissionName })).state;
        if (st !== "granted") {
          window.dispatchEvent(new CustomEvent("cds-need-secondary-permission"));
          return "needs-permission";
        }
      } catch (_) {}
    }
    if (isOutputWindowAlive() && (!outputWindowRef.current || outputWindowRef.current.closed)) {
      // /manage をリロードすると、窓は生きていても「つかみ」が消える。
      // URL 空で同じ名前を開くと、既存の窓を読み込み直さずに拾い直せる（LED が瞬かない）。
      try {
        const w = window.open("", "songcountdown_output");
        if (w) {
          let adopted = false;
          try { adopted = w.location.pathname.includes("output"); } catch (_) {}
          if (adopted) {
            outputWindowRef.current = w;
          } else {
            // 拾えずに空の窓が開いた場合は閉じる（元の出力窓には触らない）
            try { w.close(); } catch (_) {}
          }
        }
      } catch (_) {}
    }
    if (!outputWindowRef.current || outputWindowRef.current.closed) {
      if (isOutputWindowAlive()) {
        // 窓は生きているが拾い直せなかった。開き直すと LED が一瞬消えるのでやめる。
        try { bcRef.current?.postMessage({ type: "songcountdown-request-fullscreen" }); } catch (_) {}
        return "blocked";
      }
      openOutputWindow();
      return "opened";
    }
    try { if (outputWindowRef.current.document?.fullscreenElement) { outputWindowRef.current.focus(); return "fullscreen"; } } catch (_) {}
    try { localStorage.removeItem(LS_OUTPUT_FS_KEY); } catch (_) {}
    // ここまでは同期で走るのでクリックの直後扱い（Chrome が全画面を許す可能性が一番高い）
    requestOutputFullscreen();
    // クリック中に画面情報を取り直す。ウィンドウ管理が未回答ならここで許可を尋ねる。
    const sec = await fetchAndCacheSecondary();
    if (sec) {
      try {
        const w = outputWindowRef.current;
        if (w && !w.closed) {
          w.moveTo(sec.left, sec.top);
          w.resizeTo(sec.width, sec.height);
        }
      } catch (_) {}
    }
    await new Promise((r) => setTimeout(r, 900));
    try {
      if (outputWindowRef.current?.document?.fullscreenElement) return "fullscreen";
      const raw = localStorage.getItem(LS_OUTPUT_FS_KEY);
      if (raw && JSON.parse(raw).fullscreen) return "fullscreen";
    } catch (_) {}
    return sec ? "blocked" : "no-secondary";
  }, [isOutputWindowAlive, openOutputWindow, requestOutputFullscreen]);

  return { broadcast, showOutputOnDisplay, openOutputWindow, closeOutputWindow, outputOpen, outputLost, outputFullscreen, requestOutputFullscreen };
}

export function useCountdownReceiver() {
  const [state, setState] = useState<CountdownState>({
    formattedTime: "--:--",
    status: "idle",
    progress: 0,
    remainingSeconds: 0,
  });
  const lastTsRef = useRef(0);

  const applyState = useCallback((data: Record<string, unknown>) => {
    const ts = (data._ts as number) || 0;
    // Reject only NEAR-past timestamps (out-of-order delivery across the
    // 4 channels). A jump further back than 5s means the sender's clock
    // was stepped (NTP correction) — accept it and re-anchor, otherwise
    // the receiver would ignore every broadcast until the clock catches up.
    if (ts <= lastTsRef.current && lastTsRef.current - ts < 5000) return;
    lastTsRef.current = ts;
    const { _ts, ...rest } = data;
    setState(rest as unknown as CountdownState);
  }, []);

  useEffect(() => {
    let bcChannel: BroadcastChannel | null = null;
    let aliveInterval: ReturnType<typeof setInterval>;
    let pollInterval: ReturnType<typeof setInterval>;

    const updateAlive = () => {
      try {
        localStorage.setItem(LS_OUTPUT_ALIVE_KEY, Date.now().toString());
      } catch (_) {}
    };

    const readFromStorage = () => {
      try {
        const raw = localStorage.getItem(LS_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        applyState(parsed);
      } catch (_) {}
    };

    const doClose = async () => {
      try { localStorage.removeItem(LS_OUTPUT_ALIVE_KEY); } catch (_) {}
      clearInterval(aliveInterval);
      clearInterval(pollInterval);
      notifyParentClosed();

      try {
        if (document.fullscreenElement) {
          await document.exitFullscreen();
        }
      } catch (_) {}

      try { window.close(); } catch (_) {}

      setTimeout(() => {
        if (!window.closed) {
          try { window.close(); } catch (_) {}
        }
      }, 300);

      setTimeout(() => {
        if (!window.closed) {
          // Don't paint a giant warning over the sub-display — if it's
          // mirrored to a LED rig or projector the audience will see it.
          // Stay black, and let the director close the tab manually.
          document.title = "CLOSED";
          try { document.body.style.background = "#000"; } catch (_) {}
        }
      }, 600);
    };

    const handleStorage = (e: StorageEvent) => {
      if (e.key === LS_KEY && e.newValue) {
        try {
          applyState(JSON.parse(e.newValue));
        } catch (_) {}
      }
      if (e.key === LS_PING_KEY && e.newValue) {
        try {
          const msg = JSON.parse(e.newValue);
          if (msg.type === "request-close") {
            doClose();
          }
        } catch (_) {}
      }
    };

    const handleMessage = (e: MessageEvent) => {
      if (e.data?.type === PM_TYPE && e.data.state) {
        applyState(e.data.state);
      }
      if (e.data?.type === PM_PING_TYPE && e.data.action === "request-close") {
        doClose();
      }
    };

    const notifyParentClosed = () => {
      try {
        localStorage.removeItem(LS_OUTPUT_ALIVE_KEY);
        localStorage.setItem(LS_PING_KEY, JSON.stringify({ type: "output-closed", _ts: Date.now() }));
      } catch (_) {}
      try {
        if (window.opener) {
          window.opener.postMessage({ type: PM_PING_TYPE, action: "output-closed" }, "*");
        }
      } catch (_) {}
      try {
        bcChannel?.postMessage({ type: "output-closed" });
      } catch (_) {}
    };

    window.addEventListener("storage", handleStorage);
    window.addEventListener("message", handleMessage);

    try {
      bcChannel = new BroadcastChannel(BC_CHANNEL_NAME);
      bcChannel.addEventListener("message", (e: MessageEvent) => {
        if (e.data?.type === "state" && e.data.state) {
          applyState(e.data.state);
        }
        if (e.data?.type === "request-close") {
          doClose();
        }
      });
    } catch (_) {}

    updateAlive();

    try {
      localStorage.setItem(LS_PING_KEY, JSON.stringify({ type: "output-alive", _ts: Date.now() }));
    } catch (_) {}
    setTimeout(() => {
      try {
        localStorage.setItem(LS_PING_KEY, JSON.stringify({ type: "request-state", _ts: Date.now() }));
      } catch (_) {}
    }, 0);

    try {
      if (window.opener) {
        window.opener.postMessage({ type: PM_PING_TYPE, action: "output-alive" }, "*");
        window.opener.postMessage({ type: PM_PING_TYPE, action: "request-state" }, "*");
      }
    } catch (_) {}
    try {
      bcChannel?.postMessage({ type: "output-alive" });
      bcChannel?.postMessage({ type: "request-state" });
    } catch (_) {}

    aliveInterval = setInterval(updateAlive, 2000);

    readFromStorage();

    // 2s polling as a safety net for storage / bcChannel coalescing.
    // The fast path is the storage event + bcChannel message; this only
    // exists to catch updates the browser drops (rare). 200ms was
    // measurably warming up the CPU on sub-display machines.
    pollInterval = setInterval(readFromStorage, 2000);

    const handleUnload = () => {
      notifyParentClosed();
    };
    window.addEventListener("beforeunload", handleUnload);

    return () => {
      window.removeEventListener("storage", handleStorage);
      window.removeEventListener("message", handleMessage);
      window.removeEventListener("beforeunload", handleUnload);
      clearInterval(aliveInterval);
      clearInterval(pollInterval);
      try { bcChannel?.close(); } catch (_) {}
      notifyParentClosed();
    };
  }, [applyState]);

  return state;
}
