import { useState, useCallback, useRef, useEffect } from "react";
import { setSteadyInterval, clearSteadyInterval } from "@/lib/steady-timer";

export type CountdownStatus = "idle" | "running" | "paused" | "finished";

// ある瞬間のカウントの中身（秒）。読み込み直しの後に続きから戻すのに使う。
export interface CountdownSnapshot {
  status: CountdownStatus;
  isCountUp: boolean;
  total: number;
  remaining: number;
  elapsed: number;
}

// 経過は「PC の時計」でなく、止まらず進むだけの時計で測る。会場でネットに
// つながった瞬間に PC の時計が合わせ直されると、残り時間も一緒に飛んでいた。
const nowMs = () => performance.now();

interface UseCountdownReturn {
  remainingSeconds: number;
  elapsedSeconds: number;
  totalSeconds: number;
  status: CountdownStatus;
  progress: number;
  isCountUp: boolean;
  start: (durationSeconds: number) => void;
  startCountUp: () => void;
  pause: () => void;
  resume: () => void;
  stop: () => void;
  restore: (snap: CountdownSnapshot, passedSeconds: number) => void;
  formattedTime: string;
}

export function useCountdown(): UseCountdownReturn {
  const [remainingSeconds, setRemainingSeconds] = useState(0);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [totalSeconds, setTotalSeconds] = useState(0);
  const [status, setStatus] = useState<CountdownStatus>("idle");
  const [isCountUp, setIsCountUp] = useState(false);
  const intervalRef = useRef<number | null>(null);
  const startTimeRef = useRef<number>(0);
  const remainingAtPauseRef = useRef<number>(0);
  const elapsedAtPauseRef = useRef<number>(0);
  const isCountUpRef = useRef(false);
  // Mirror status into a ref so pause/resume see the latest value even if the
  // callback hasn't re-created yet (fast foot-pedal taps in production).
  const statusRef = useRef<CountdownStatus>("idle");
  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  // Expose "is a show in progress" as a window flag + event. Consumers:
  //   - main.tsx defers the SW auto-reload while the flag is set
  //   - App.tsx's duplicate guard refuses to replace a live show screen
  //   - performance-editor's screensaver stays away mid-show
  // "In progress" = anything but idle: paused and finished (between songs)
  // are still mid-show — a reload there loses the in-memory concert
  // tracking (start time / MC history), so only true idle is safe.
  useEffect(() => {
    (window as any).__cdsActive = status !== "idle";
    if (status === "idle") {
      window.dispatchEvent(new Event("cds-countdown-idle"));
    }
  }, [status]);

  const clearTimer = useCallback(() => {
    if (intervalRef.current) {
      clearSteadyInterval(intervalRef.current);
      intervalRef.current = null;
    }
  }, []);

  const start = useCallback((durationSeconds: number) => {
    clearTimer();
    setTotalSeconds(durationSeconds);
    setRemainingSeconds(durationSeconds);
    setElapsedSeconds(0);
    statusRef.current = "running";
    setStatus("running");
    setIsCountUp(false);
    isCountUpRef.current = false;
    startTimeRef.current = nowMs();
    remainingAtPauseRef.current = durationSeconds;
    elapsedAtPauseRef.current = 0;

    intervalRef.current = setSteadyInterval(() => {
      const elapsed = (nowMs() - startTimeRef.current) / 1000;
      const remaining = Math.max(0, remainingAtPauseRef.current - elapsed);
      setRemainingSeconds(remaining);
      setElapsedSeconds(elapsedAtPauseRef.current + elapsed);

      if (remaining <= 0) {
        clearTimer();
        statusRef.current = "finished";
        setStatus("finished");
      }
    }, 200);
  }, [clearTimer]);

  const startCountUp = useCallback(() => {
    clearTimer();
    setTotalSeconds(0);
    setRemainingSeconds(0);
    setElapsedSeconds(0);
    statusRef.current = "running";
    setStatus("running");
    setIsCountUp(true);
    isCountUpRef.current = true;
    startTimeRef.current = nowMs();
    remainingAtPauseRef.current = 0;
    elapsedAtPauseRef.current = 0;

    intervalRef.current = setSteadyInterval(() => {
      const elapsed = (nowMs() - startTimeRef.current) / 1000;
      const total = elapsedAtPauseRef.current + elapsed;
      setElapsedSeconds(total);
      setRemainingSeconds(total);
    }, 200);
  }, [clearTimer]);

  const pause = useCallback(() => {
    if (statusRef.current !== "running") return;
    clearTimer();
    const elapsed = (nowMs() - startTimeRef.current) / 1000;
    if (isCountUpRef.current) {
      elapsedAtPauseRef.current = elapsedAtPauseRef.current + elapsed;
      setElapsedSeconds(elapsedAtPauseRef.current);
      setRemainingSeconds(elapsedAtPauseRef.current);
    } else {
      remainingAtPauseRef.current = Math.max(0, remainingAtPauseRef.current - elapsed);
      setRemainingSeconds(remainingAtPauseRef.current);
      elapsedAtPauseRef.current = elapsedAtPauseRef.current + elapsed;
      setElapsedSeconds(elapsedAtPauseRef.current);
      // 中7: 0跨ぎの瞬間に PAUSE されたら「一時停止」ではなく「終了」として
      // 確定させる。旧実装は残り0秒のまま paused になり、MC 自動開始などの
      // finished 起点処理が RESUME まで止まっていた。
      if (remainingAtPauseRef.current <= 0) {
        statusRef.current = "finished";
        setStatus("finished");
        return;
      }
    }
    statusRef.current = "paused";
    setStatus("paused");
  }, [clearTimer]);

  const resume = useCallback(() => {
    if (statusRef.current !== "paused") return;
    statusRef.current = "running";
    setStatus("running");
    startTimeRef.current = nowMs();

    intervalRef.current = setSteadyInterval(() => {
      const elapsed = (nowMs() - startTimeRef.current) / 1000;
      if (isCountUpRef.current) {
        const total = elapsedAtPauseRef.current + elapsed;
        setElapsedSeconds(total);
        setRemainingSeconds(total);
      } else {
        const remaining = Math.max(0, remainingAtPauseRef.current - elapsed);
        setRemainingSeconds(remaining);
        setElapsedSeconds(elapsedAtPauseRef.current + elapsed);
        if (remaining <= 0) {
          clearTimer();
          statusRef.current = "finished";
          setStatus("finished");
        }
      }
    }, 200);
  }, [clearTimer]);

  // 読み込み直しの後、離れていた秒数ぶん進めて続きから数える。
  const restore = useCallback((snap: CountdownSnapshot, passedSeconds: number) => {
    clearTimer();
    const passed = snap.status === "running" ? Math.max(0, passedSeconds) : 0;
    const elapsed = snap.elapsed + passed;
    const remaining = snap.isCountUp ? elapsed : Math.max(0, snap.remaining - passed);
    isCountUpRef.current = snap.isCountUp;
    setIsCountUp(snap.isCountUp);
    setTotalSeconds(snap.total);
    elapsedAtPauseRef.current = elapsed;
    remainingAtPauseRef.current = snap.isCountUp ? 0 : remaining;
    setElapsedSeconds(elapsed);
    setRemainingSeconds(remaining);
    if (snap.status === "running") {
      statusRef.current = "paused";
      resume();
    } else {
      statusRef.current = snap.status;
      setStatus(snap.status);
    }
  }, [clearTimer, resume]);

  const stop = useCallback(() => {
    clearTimer();
    setRemainingSeconds(0);
    setElapsedSeconds(0);
    setTotalSeconds(0);
    statusRef.current = "idle";
    setStatus("idle");
    setIsCountUp(false);
    isCountUpRef.current = false;
  }, [clearTimer]);

  useEffect(() => {
    return clearTimer;
  }, [clearTimer]);

  const progress = totalSeconds > 0 ? ((totalSeconds - remainingSeconds) / totalSeconds) * 100 : 0;

  const displaySeconds = isCountUp ? Math.floor(elapsedSeconds) : Math.ceil(remainingSeconds);
  const minutes = Math.floor(displaySeconds / 60);
  const seconds = displaySeconds % 60;
  const formattedTime = `${minutes.toString().padStart(2, "0")}:${seconds.toString().padStart(2, "0")}`;

  return {
    remainingSeconds,
    elapsedSeconds,
    totalSeconds,
    status,
    progress,
    isCountUp,
    start,
    startCountUp,
    pause,
    resume,
    stop,
    restore,
    formattedTime,
  };
}
