import { useState, useCallback, useRef, useEffect } from "react";
import { useLocation } from "wouter";
import { type LocalSong as Song, type LocalSetlist as Setlist, localDB } from "@/lib/local-db";
import { serializeSongForExport, normalizeSongForImport } from "@/lib/song-serialize";
import { undoManager } from "@/lib/undo-manager";
import {
  useCreateSong,
  useUpdateSong,
  useReorderSongs,
  useUpdateSetlist,
} from "@/hooks/use-local-data";
import { Play, Pause, Square, SkipForward, Download, Upload, Info, Flag, RotateCcw } from "lucide-react";
import { MidiNoteIndicator } from "@/components/midi-note-indicator";
import { type MidiMessage } from "@/hooks/use-midi";
import { MidiLogMonitor } from "./midi-log-monitor";
import {
  DndContext,
  closestCenter,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CountdownDisplay } from "./countdown-display";
import { EventInfoDisplay } from "./event-info-display";
import { CueOverlay, displayKey } from "@/pages/output";
import { type LocalCue } from "@/lib/local-db";
import { type CountdownStatus } from "@/hooks/use-countdown";
import {
  UI_FONT,
  MONO_FONT,
  HEADER_FONT,
  formatDuration,
  filterTimeInput,
} from "@/lib/time-utils";
import { useAppMode } from "@/hooks/use-app-mode";
import { SongRow, SongTableHeader, AddSongButton, AddSpecialButton, AddMCButton, AddEncoreButton, InsertionRow } from "@/components/song-row";
import { queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { setSteadyInterval, clearSteadyInterval } from "@/lib/steady-timer";
import { askConfirm } from "@/lib/ask";

// ==================================================================
// TotalTimeAndClockDisplay:
//   Left half  = TOTAL TIME elapsed since first song started (with RESET)
//   Right half = current wall clock time
// ==================================================================
// 時計は manage.tsx の concertStartAt（＝終演サマリーと同じ基点）を使う。
// 旧実装は自前の startedAt を持ち、1曲目 auto-reset や集計リセットを知らず
// サマリーの TOTAL と必ずズレていた。RESET は集計リセット（onReset）に直結。
function TotalTimeAndClockDisplay({ concertStartAt, onReset }: { concertStartAt?: number | null; onReset?: () => void }) {
  const startedAt = concertStartAt ?? null;
  const [now, setNow] = useState(Date.now());

  // Always tick every second for the wall clock; the total timer reuses `now`
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const elapsed = startedAt ? Math.floor((now - startedAt) / 1000) : 0;
  const hh = Math.floor(elapsed / 3600);
  const mm = Math.floor((elapsed % 3600) / 60);
  const ss = elapsed % 60;
  const totalFormatted = hh > 0
    ? `${hh}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`
    : `${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;

  const isRunning = startedAt !== null;

  const d = new Date(now);
  const clockFormatted = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;

  const panelStyle: React.CSSProperties = {
    flex: 1,
    minHeight: 80,
    padding: "14px 20px",
    borderRadius: 3,
    border: "1px solid #2c2a27",
    background: "#141312",
    display: "flex",
    alignItems: "center",
    gap: 14,
  };

  const labelStyle: React.CSSProperties = {
    fontFamily: "'Bebas Neue', Impact, 'Arial Narrow', sans-serif",
    fontSize: 18,
    fontWeight: 700,
    letterSpacing: "0.18em",
  };

  const valueStyle: React.CSSProperties = {
    fontFamily: "'JetBrains Mono', 'Menlo', monospace",
    fontSize: 40,
    fontWeight: 900,
    letterSpacing: "0.02em",
    lineHeight: 1,
    flex: 1,
    textAlign: "center",
  };

  return (
    <div
      className="flex w-full gap-2"
      style={{ marginTop: 8 }}
      data-testid="total-time-and-clock-display"
    >
      {/* LEFT: TOTAL TIME */}
      <div style={panelStyle} data-testid="total-time-display">
        <span style={{ ...labelStyle, color: isRunning ? "#a8a8a0" : "#5a5a54" }}>TOTAL TIME</span>
        <span style={{ ...valueStyle, color: isRunning ? "#e8b04a" : "#5a5a54" }}>{totalFormatted}</span>
        <button
          onClick={async () => {
            if (!onReset) return;
            // パトロール#5 S7: 本番中の誤タップで集計が飛ばないよう確認を挟む
            if (!(await askConfirm("TOTAL タイムをリセットしますか？\n（公演の開始時刻・MC/アンコール集計もリセットされます）"))) return;
            onReset();
          }}
          disabled={!isRunning}
          style={{
            fontFamily: "'Bebas Neue', Impact, 'Arial Narrow', sans-serif",
            fontSize: 10,
            fontWeight: 700,
            letterSpacing: "0.15em",
            color: isRunning ? "#a8a8a0" : "#3a3a35",
            background: isRunning ? "#222220" : "transparent",
            border: isRunning ? "1px solid #2c2a27" : "1px solid transparent",
            padding: "3px 8px",
            borderRadius: 2,
            cursor: isRunning ? "pointer" : "not-allowed",
          }}
          title="Reset total timer"
          data-testid="button-reset-total"
        >
          RESET
        </button>
      </div>
      {/* RIGHT: current wall clock */}
      <div style={panelStyle} data-testid="wall-clock-display">
        <span style={{ ...labelStyle, color: "#a8a8a0" }}>NOW</span>
        <span style={{ ...valueStyle, color: "#e8e8e2" }}>{clockFormatted}</span>
      </div>
    </div>
  );
}

// ==================================================================
// LiveMidiBigDisplay: left half = MIDI ON/OFF toggle,
// right half = incoming MIDI signal (large readout when ON).
// ==================================================================
function LiveMidiBigDisplay({
  lastMessage,
  enabled,
  onToggle,
  outputFullscreen,
  onDisplayClick,
}: {
  lastMessage: MidiMessage | null;
  enabled: boolean;
  onToggle: () => void;
  outputFullscreen?: boolean;
  onDisplayClick?: () => void;
}) {
  // DISPLAY: 押すと出力窓を前に出し、セカンダリへ運んで全画面を試す。
  // Chrome は別窓からの全画面をよく止めるので、止められた時は親が案内を出す。
  // 表示（ON/OFF）は従来どおり「サブが実際に全画面か」をそのまま映す。
  const fsActive = !!outputFullscreen;
  const fsStyle = fsActive
    ? {
        border: "1px solid rgba(232,176,74,0.6)",
        background: "rgba(232,176,74,0.15)",
        color: "#f0c77a",
      }
    : {
        border: "1px solid #2c2a27",
        background: "#141312",
        color: "#5a5a54",
      };
  return (
    <div
      className="flex items-stretch w-full gap-2"
      style={{ minHeight: 84 }}
      data-testid="live-midi-big-display"
    >
      {/* LEFT-LEFT: DISPLAY — amber when the sub-display is actually fullscreen.
          Click = bring the output window to the secondary screen + try fullscreen. */}
      <button
        type="button"
        onClick={onDisplayClick}
        className="flex flex-col items-center justify-center select-none transition-colors duration-150"
        style={{
          cursor: "pointer",
          flex: "1 1 0",
          minWidth: 0,
          borderRadius: 3,
          fontFamily: "'Bebas Neue', Impact, 'Arial Narrow', sans-serif",
          letterSpacing: "0.2em",
          ...fsStyle,
        }}
        data-testid="status-display-fullscreen"
        title={fsActive ? "サブディスプレイはフルスクリーン中（クリックで出力窓を前に出す）" : "クリックで出力をセカンダリに全画面表示"}
      >
        <span style={{ fontSize: 13, fontWeight: 700, opacity: 0.7, marginBottom: 4 }}>DISPLAY</span>
        <span style={{ fontSize: 32, fontWeight: 900, lineHeight: 1 }}>
          {fsActive ? "ON" : "OFF"}
        </span>
      </button>

      {/* LEFT: MIDI ON/OFF toggle */}
      <button
        onClick={onToggle}
        className="flex flex-col items-center justify-center transition-colors duration-150"
        style={{
          flex: "1 1 0",
          minWidth: 0,
          borderRadius: 3,
          border: enabled ? "1px solid rgba(193,134,200,0.55)" : "1px solid #2c2a27",
          background: enabled ? "rgba(193,134,200,0.14)" : "#141312",
          color: enabled ? "#d8b8de" : "#5a5a54",
          fontFamily: "'Bebas Neue', Impact, 'Arial Narrow', sans-serif",
          letterSpacing: "0.2em",
          cursor: "pointer",
        }}
        data-testid="button-midi-toggle"
        title={enabled ? "クリックでMIDI受信をオフ" : "クリックでMIDI受信をオン"}
      >
        <span style={{ fontSize: 14, fontWeight: 700, opacity: 0.7, marginBottom: 4 }}>MIDI</span>
        <span style={{ fontSize: 32, fontWeight: 900, lineHeight: 1 }}>
          {enabled ? "ON" : "OFF"}
        </span>
      </button>

      {/* RIGHT: Live signal display */}
      <div
        className="flex items-center justify-center"
        style={{
          flex: "1 1 0",
          minWidth: 0,
          borderRadius: 3,
          border: "1px solid #141312",
          background: "#201e1c",
          padding: "12px 16px",
          opacity: enabled ? 1 : 0.4,
        }}
      >
        {enabled && lastMessage ? (
          <div style={{ transform: "scale(2.4)", transformOrigin: "center" }}>
            <MidiNoteIndicator lastMessage={lastMessage} />
          </div>
        ) : (
          <div
            style={{
              fontFamily: "'JetBrains Mono', 'Menlo', monospace",
              fontSize: 12,
              fontWeight: 700,
              letterSpacing: "0.2em",
              color: "#5a5a54",
              textTransform: "uppercase",
            }}
          >
            {enabled ? "waiting for signal" : "midi disabled"}
          </div>
        )}
      </div>
    </div>
  );
}

interface PerformanceEditorProps {
  songs: Song[];
  setlist: Setlist | null;
  currentSongIndex: number;
  formattedTime: string;
  status: CountdownStatus | "preview";
  progress: number;
  songTitle?: string;
  nextSongTitle?: string;
  remainingSeconds: number;
  countdownStatus: CountdownStatus;
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
  onNext: () => void;
  onStartSong: (index: number) => void;
  isMC?: boolean;
  isEncore?: boolean;
  isCountUp?: boolean;
  elapsedSeconds?: number;
  mcTargetSeconds?: number;
  onLiveTitleChange?: (songId: number, title: string, nextTitle: string) => void;
  onLiveDurationChange?: (songId: number, durationSeconds: number | null) => void;
  hasNextSong: boolean;
  isIdle: boolean;
  isEvent?: boolean;
  xTime?: boolean;
  lastMidiMessage?: MidiMessage | null;
  midiEnabled?: boolean;
  onToggleMidi?: () => void;
  onShowEventInfoChange?: (showing: boolean) => void;
  stopEventInfoRef?: React.MutableRefObject<(() => void) | null>;
  subTimerFormatted?: string;
  subTimerRemaining?: number;
  subTimerSeconds?: number;
  subTimerActive?: boolean;
  onEndConcert?: () => void;
  onResetConcertTracking?: () => void;
  concertStartAt?: number | null;
  // When true, the concert-end summary is showing on the sub-display. We use this to
  // suppress the screensaver (event-info overlay) so it doesn't overwrite the summary.
  summaryActive?: boolean;
  // Press-and-hold cue overlay state from the director's keyboard. Drives the
  // CueOverlay card that appears inside the sub-display preview rectangle.
  // Driven by the customisable Cue Library (cues prop).
  activeCueId?: number | null;
  cues?: LocalCue[];
  onOpenCueManager?: () => void;
  onCueButtonDown?: (cueId: number) => void;
  onCueButtonUp?: () => void;
}

export function PerformanceEditor({
  songs,
  setlist,
  currentSongIndex,
  formattedTime,
  status,
  progress,
  songTitle,
  nextSongTitle,
  remainingSeconds,
  countdownStatus,
  onPause,
  onResume,
  onStop,
  onNext,
  onStartSong,
  isMC,
  isEncore,
  isCountUp,
  elapsedSeconds,
  mcTargetSeconds,
  onLiveTitleChange,
  onLiveDurationChange,
  hasNextSong,
  isIdle,
  isEvent,
  xTime,
  lastMidiMessage,
  midiEnabled = true,
  onToggleMidi,
  onShowEventInfoChange,
  stopEventInfoRef,
  subTimerFormatted,
  subTimerRemaining,
  subTimerSeconds: subTimerSecondsProp,
  subTimerActive,
  onEndConcert,
  onResetConcertTracking,
  concertStartAt,
  summaryActive,
  activeCueId,
  cues = [],
  onOpenCueManager,
  onCueButtonDown,
  onCueButtonUp,
}: PerformanceEditorProps) {
  const addSong = useCreateSong();
  const reorderSongs = useReorderSongs();
  const updateSetlist = useUpdateSetlist();
  const updateSong = useUpdateSong();
  const { toast } = useToast();
  const { broadcast, outputOpen, outputFullscreen, showOutputOnDisplay } = useAppMode();
  const handleDisplayClick = useCallback(async () => {
    const result = await showOutputOnDisplay();
    if (result === "blocked") {
      toast({
        title: "出力の窓をダブルクリックで全画面に",
        description: "Chrome が自動の全画面を止めました。出力の窓をセカンダリへ移して、ダブルクリック（または F キー）で全画面になります。",
      });
    } else if (result === "no-secondary") {
      toast({
        title: "2 枚目の画面が見つかりません",
        description: "出力の窓は前に出しました。システム設定 → ディスプレイで「拡張」になっているか、Chrome のサイトの設定で「ウィンドウ管理」が許可されているか確認してください。窓をセカンダリへドラッグしてダブルクリックでも全画面にできます。",
      });
    }
  }, [showOutputOnDisplay, toast]);
  const [, navigate] = useLocation();
  const [showingEventInfo, setShowingEventInfo] = useState(false);
  const eventInfoIntervalRef = useRef<number>();
  const showingEventInfoRef = useRef(false);
  const screensaverTimerRef = useRef<ReturnType<typeof setTimeout>>();
  const screensaverActiveRef = useRef(false);
  const SCREENSAVER_TIMEOUT = 10 * 60 * 1000;
  // Mirror summaryActive into a ref so the timer callback always sees the latest value.
  const summaryActiveRef = useRef(false);
  summaryActiveRef.current = !!summaryActive;

  // Cue button press-and-hold: the button's own onMouseUp misses releases
  // that happen off the button (finger drifts 1px past the edge before
  // letting go) — that left GO! stuck on the LED. This window-level
  // listener is the real cleanup; the ref makes sure a mouse release
  // never cancels a cue held via its keyboard shortcut.
  const cuePointerHeldRef = useRef(false);
  useEffect(() => {
    const release = () => {
      if (!cuePointerHeldRef.current) return;
      cuePointerHeldRef.current = false;
      onCueButtonUp?.();
    };
    window.addEventListener("mouseup", release);
    window.addEventListener("touchend", release);
    window.addEventListener("touchcancel", release);
    return () => {
      window.removeEventListener("mouseup", release);
      window.removeEventListener("touchend", release);
      window.removeEventListener("touchcancel", release);
    };
  }, [onCueButtonUp]);

  const stopEventInfoBroadcast = useCallback(() => {
    // INFO を出していない時は何も送らない。曲を始めるたびに呼ばれるので、以前は
    // 毎回、曲の前に空の画面「--- 00:00」を一度送っていた。
    if (!showingEventInfoRef.current) return;
    showingEventInfoRef.current = false;
    setShowingEventInfo(false);
    onShowEventInfoChange?.(false);
    clearSteadyInterval(eventInfoIntervalRef.current);
    // CRITICAL: if the End-of-Show summary is on screen, do NOT broadcast a
    // fresh state from here. The receiver replaces state wholesale on each
    // broadcast, and a state without `showConcertSummary` would wipe the
    // summary overlay off the sub-display in the middle of the show.
    // (Repro: director leaves the app idle long enough for the screensaver
    // event-info overlay to kick in, then hits END SHOW. setSummaryActive(true)
    // triggers a useEffect that calls this function to clear the screensaver,
    // and without this guard the summary disappears 1 frame later.)
    if (summaryActiveRef.current) return;
    broadcast({
      formattedTime: "--:--",
      status: "idle",
      progress: 0,
      remainingSeconds: 0,
      showEventInfo: false,
    });
  }, [broadcast, onShowEventInfoChange]);

  // EVENT INFO 表示中も cue（HOLD!/GO!）を LED に重ねる。interval の closure が
  // 古い props を掴まないよう ref 経由で毎回読む。
  const activeCueIdRef = useRef<number | null>(activeCueId ?? null);
  activeCueIdRef.current = activeCueId ?? null;
  const cuesRef = useRef(cues);
  cuesRef.current = cues;
  const eventInfoSendRef = useRef<(() => void) | null>(null);

  const startEventInfoBroadcast = useCallback(() => {
    showingEventInfoRef.current = true;
    setShowingEventInfo(true);
    onShowEventInfoChange?.(true);
    const sendInfo = () => {
      const cueId = activeCueIdRef.current;
      broadcast({
        formattedTime: "--:--",
        status: "idle",
        progress: 0,
        remainingSeconds: 0,
        showEventInfo: true,
        eventConcertTitle: setlistNameValueRef.current || "",
        eventDoorOpen: doorOpenValueRef.current || null,
        eventShowTime: showTimeValueRef.current || null,
        eventRehearsal: rehearsalValueRef.current || null,
        activeCueId: cueId,
        activeCue: cueId != null ? (cuesRef.current.find((c) => c.id === cueId) ?? null) : null,
      });
    };
    eventInfoSendRef.current = sendInfo;
    sendInfo();
    clearSteadyInterval(eventInfoIntervalRef.current);
    eventInfoIntervalRef.current = setSteadyInterval(sendInfo, 1000);
  }, [broadcast]);

  // cue 押下/解除を 1 秒 interval を待たずに即時反映（EVENT INFO 表示中のみ）
  useEffect(() => {
    if (showingEventInfoRef.current) eventInfoSendRef.current?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCueId]);

  const toggleEventInfo = useCallback(() => {
    screensaverActiveRef.current = false;
    if (showingEventInfo) {
      stopEventInfoBroadcast();
    } else {
      startEventInfoBroadcast();
    }
  }, [showingEventInfo, stopEventInfoBroadcast, startEventInfoBroadcast]);

  const startEventInfoBroadcastRef = useRef(startEventInfoBroadcast);
  const stopEventInfoBroadcastRef = useRef(stopEventInfoBroadcast);
  useEffect(() => { startEventInfoBroadcastRef.current = startEventInfoBroadcast; }, [startEventInfoBroadcast]);
  useEffect(() => { stopEventInfoBroadcastRef.current = stopEventInfoBroadcast; }, [stopEventInfoBroadcast]);

  const resetScreensaverTimer = useCallback(() => {
    clearTimeout(screensaverTimerRef.current);
    if (!outputOpen) return;
    // Don't schedule a screensaver while the concert-end summary is showing — it would
    // overwrite the director's closing screen with the DOOR OPEN / SHOW START overlay.
    if (summaryActiveRef.current) return;
    screensaverTimerRef.current = setTimeout(() => {
      if (summaryActiveRef.current) return;
      // Never take over the LED while a show is in progress (running /
      // paused / between songs). A long MC or encore wait can easily pass
      // 10 minutes hands-off — the audience must not see DOOR OPEN then.
      if ((window as any).__cdsActive) return;
      if (!showingEventInfoRef.current) {
        screensaverActiveRef.current = true;
        startEventInfoBroadcastRef.current();
      }
    }, SCREENSAVER_TIMEOUT);
  }, [outputOpen]);

  // When the summary turns on, immediately kill any pending screensaver timer AND
  // dismiss the event-info overlay if it happens to be active. When it turns off,
  // re-arm the screensaver like normal.
  useEffect(() => {
    if (summaryActive) {
      clearTimeout(screensaverTimerRef.current);
      if (screensaverActiveRef.current) {
        screensaverActiveRef.current = false;
        stopEventInfoBroadcastRef.current();
      }
    } else {
      resetScreensaverTimer();
    }
  }, [summaryActive, resetScreensaverTimer]);

  useEffect(() => {
    if (!outputOpen) {
      clearTimeout(screensaverTimerRef.current);
      screensaverActiveRef.current = false;
      return;
    }
    // mousemove fires constantly while director is editing; throttle activity
    // detection to once per second so we're not spamming clearTimeout/setTimeout.
    let lastActivity = 0;
    const ACTIVITY_THROTTLE_MS = 1000;
    const handler = () => {
      const now = Date.now();
      // Always wake from screensaver immediately; throttle only the timer reset.
      if (screensaverActiveRef.current) {
        screensaverActiveRef.current = false;
        stopEventInfoBroadcastRef.current();
        lastActivity = now;
        resetScreensaverTimer();
        return;
      }
      if (now - lastActivity < ACTIVITY_THROTTLE_MS) return;
      lastActivity = now;
      resetScreensaverTimer();
    };
    window.addEventListener("mousemove", handler);
    window.addEventListener("mousedown", handler);
    window.addEventListener("keydown", handler);
    window.addEventListener("touchstart", handler);
    resetScreensaverTimer();
    return () => {
      window.removeEventListener("mousemove", handler);
      window.removeEventListener("mousedown", handler);
      window.removeEventListener("keydown", handler);
      window.removeEventListener("touchstart", handler);
      clearTimeout(screensaverTimerRef.current);
    };
  }, [outputOpen, resetScreensaverTimer]);

  useEffect(() => {
    if (lastMidiMessage && outputOpen) {
      if (screensaverActiveRef.current) {
        screensaverActiveRef.current = false;
        stopEventInfoBroadcastRef.current();
      }
      resetScreensaverTimer();
    }
  }, [lastMidiMessage, outputOpen, resetScreensaverTimer]);

  useEffect(() => {
    if (!outputOpen && showingEventInfoRef.current) {
      clearSteadyInterval(eventInfoIntervalRef.current);
      showingEventInfoRef.current = false;
      setShowingEventInfo(false);
      onShowEventInfoChange?.(false);
    }
  }, [outputOpen, onShowEventInfoChange]);

  useEffect(() => {
    if (stopEventInfoRef) stopEventInfoRef.current = stopEventInfoBroadcast;
  }, [stopEventInfoRef, stopEventInfoBroadcast]);

  useEffect(() => {
    return () => { clearSteadyInterval(eventInfoIntervalRef.current); };
  }, []);

  const handleNextTitleCommit = useCallback((_songIndex: number, _nextTitleValue: string | null) => {
  }, []);

  const handleExport = useCallback(async () => {
    if (!setlist) return;
    const data = {
      name: setlist.name,
      description: setlist.description,
      doorOpen: setlist.doorOpen ?? null,
      showTime: setlist.showTime ?? null,
      rehearsal: setlist.rehearsal ?? null,
      songs: songs.map(serializeSongForExport),
    };
    const safeName = setlist.name.replace(/[^a-zA-Z0-9\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF _-]/g, "") || "setlist";
    const jsonStr = JSON.stringify(data, null, 2);

    if ("showSaveFilePicker" in window) {
      try {
        const handle = await (window as any).showSaveFilePicker({
          suggestedName: `${safeName}.scd`,
          types: [
            { description: "Song Countdown File", accept: { "application/json": [".scd", ".json"] } },
          ],
        });
        const writable = await handle.createWritable();
        await writable.write(jsonStr);
        await writable.close();
        toast({ title: "Saved", description: handle.name });
        return;
      } catch (e: any) {
        if (e?.name === "AbortError") return;
      }
    }

    const blob = new Blob([jsonStr], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${safeName}.scd`;
    a.click();
    // Defer revocation until after the browser has actually started the download.
    // Revoking immediately after click() can race the download in some browsers
    // (notably older Safari) and produce a 0-byte file.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast({ title: "Saved" });
  }, [setlist, songs, toast]);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const processImportFile = useCallback(async (file: File) => {
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      if (!data.songs || !Array.isArray(data.songs)) {
        toast({ title: "Invalid file", variant: "destructive" });
        return;
      }
      if (!setlist) return;
      const importName = data.name || file.name.replace(/\.(scd|json)$/i, "");
      const confirmed = await askConfirm(
        `「${importName}」をインポートしますか？\n現在のセットリストのデータは上書きされます。`
      );
      if (!confirmed) return;
      // Snapshot BEFORE the destructive replace so Cmd+Z can bring the
      // whole setlist back — manage.tsx's .scd import does the same.
      await undoManager.pushSnapshot(setlist.id, "Import .scd");
      const songsData = data.songs.map((s: any) => ({
        ...normalizeSongForImport(s),
        orderIndex: 0,
      }));
      await localDB.replaceSetlistSongs(setlist.id, importName, songsData, {
        doorOpen: typeof data.doorOpen === "string" ? data.doorOpen : null,
        showTime: typeof data.showTime === "string" ? data.showTime : null,
        rehearsal: typeof data.rehearsal === "string" ? data.rehearsal : null,
        description: typeof data.description === "string" ? data.description : null,
      });
      queryClient.invalidateQueries({ queryKey: ["setlists"] });
      queryClient.invalidateQueries({ queryKey: ["songs", setlist.id] });
      toast({ title: "Imported", description: `${importName} (${data.songs.length} songs)` });
    } catch {
      toast({ title: "Import failed", variant: "destructive" });
    }
  }, [setlist, toast]);

  const handleImportInput = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) processImportFile(file);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }, [processImportFile]);

  const handleEditorDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const file = e.dataTransfer.files[0];
    if (file && (file.name.endsWith(".json") || file.name.endsWith(".scd"))) {
      processImportFile(file);
    } else if (file) {
      toast({ title: "Invalid file", description: ".json or .scd only", variant: "destructive" });
    }
  }, [processImportFile, toast]);

  const handleEditorDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
  }, []);

  const [setlistNameValue, setSetlistNameValue] = useState(setlist?.name || "");
  const [doorOpenValue, setDoorOpenValue] = useState(setlist?.doorOpen || "");
  const [showTimeValue, setShowTimeValue] = useState(setlist?.showTime || "");
  const [rehearsalValue, setRehearsalValue] = useState(setlist?.rehearsal || "");
  const setlistNameValueRef = useRef(setlistNameValue);
  const doorOpenValueRef = useRef(doorOpenValue);
  const showTimeValueRef = useRef(showTimeValue);
  const rehearsalValueRef = useRef(rehearsalValue);
  useEffect(() => { setlistNameValueRef.current = setlistNameValue; }, [setlistNameValue]);
  useEffect(() => { doorOpenValueRef.current = doorOpenValue; }, [doorOpenValue]);
  useEffect(() => { showTimeValueRef.current = showTimeValue; }, [showTimeValue]);
  useEffect(() => { rehearsalValueRef.current = rehearsalValue; }, [rehearsalValue]);
  const imeSetlistRef = useRef(false);
  const imeSetlistTimerRef = useRef<ReturnType<typeof setTimeout>>();
  const setlistNameFocusedRef = useRef(false);
  const doorOpenFocusedRef = useRef(false);
  const showTimeFocusedRef = useRef(false);
  const rehearsalFocusedRef = useRef(false);
  const imeDoorRef = useRef(false);
  const imeDoorTimerRef = useRef<ReturnType<typeof setTimeout>>();
  const imeShowRef = useRef(false);
  const imeShowTimerRef = useRef<ReturnType<typeof setTimeout>>();
  const imeRehearsalRef = useRef(false);
  const imeRehearsalTimerRef = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => {
    if (setlist && !setlistNameFocusedRef.current) setSetlistNameValue(setlist.name);
    if (setlist && !doorOpenFocusedRef.current) setDoorOpenValue(setlist.doorOpen || "");
    if (setlist && !showTimeFocusedRef.current) setShowTimeValue(setlist.showTime || "");
    if (setlist && !rehearsalFocusedRef.current) setRehearsalValue(setlist.rehearsal || "");
  }, [setlist?.id, setlist?.name, setlist?.doorOpen, setlist?.showTime, setlist?.rehearsal]);

  // 公演情報を編集したら EVENT INFO を即時再送。
  // 以前はここで interval を張り替えつつ cue を含まない独自の sendInfo を
  // 使っていたため、開場中に1文字でも編集すると以後 HOLD!/GO! が1秒で
  // 消える状態になっていた。送信は cue 同梱版（eventInfoSendRef）に一本化する。
  useEffect(() => {
    if (showingEventInfoRef.current) eventInfoSendRef.current?.();
  }, [setlistNameValue, doorOpenValue, showTimeValue, rehearsalValue]);

  const commitSetlistName = () => {
    setlistNameFocusedRef.current = false;
    if (!setlist) return;
    const trimmed = setlistNameValue.trim();
    if (trimmed && trimmed !== setlist.name) {
      updateSetlist.mutate({ id: setlist.id, data: { name: trimmed } });
    } else {
      setSetlistNameValue(setlist.name);
    }
  };

  const commitDoorOpen = () => {
    doorOpenFocusedRef.current = false;
    if (!setlist) return;
    const val = filterTimeInput(doorOpenValue).trim();
    setDoorOpenValue(val);
    if (val !== (setlist.doorOpen || "")) {
      updateSetlist.mutate({ id: setlist.id, data: { doorOpen: val || null } });
    }
  };

  const commitShowTime = () => {
    showTimeFocusedRef.current = false;
    if (!setlist) return;
    const val = filterTimeInput(showTimeValue).trim();
    setShowTimeValue(val);
    if (val !== (setlist.showTime || "")) {
      updateSetlist.mutate({ id: setlist.id, data: { showTime: val || null } });
    }
  };

  const commitRehearsal = () => {
    rehearsalFocusedRef.current = false;
    if (!setlist) return;
    const val = filterTimeInput(rehearsalValue).trim();
    setRehearsalValue(val);
    if (val !== (setlist.rehearsal || "")) {
      updateSetlist.mutate({ id: setlist.id, data: { rehearsal: val || null } });
    }
  };

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } })
  );

  const handleDragEnd = useCallback((event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id || !setlist) return;
    const oldIndex = songs.findIndex((s) => s.id === active.id);
    const newIndex = songs.findIndex((s) => s.id === over.id);
    if (oldIndex === -1 || newIndex === -1) return;
    const newOrder = arrayMove(songs, oldIndex, newIndex);
    // Just reorder. We used to also auto-overwrite each song's `title` with the
    // previous song's `nextTitle` on success here, but that destroyed real song
    // titles every time the director rearranged the show. Removed per Director
    // request — drag-and-drop now affects only the order, never the titles.
    reorderSongs.mutate({
      setlistId: setlist.id,
      songIds: newOrder.map((s) => s.id),
    });
  }, [setlist, songs, reorderSongs]);

  const editorScrollRef = useRef<HTMLDivElement>(null);
  const pendingScrollIndexRef = useRef<number | null>(null);

  useEffect(() => {
    if (pendingScrollIndexRef.current !== null && songs.length > 0) {
      const targetIndex = pendingScrollIndexRef.current;
      pendingScrollIndexRef.current = null;
      requestAnimationFrame(() => {
        const container = editorScrollRef.current;
        if (!container) return;
        const rows = container.querySelectorAll("[data-song-row]");
        const targetRow = rows[targetIndex] as HTMLElement | undefined;
        if (targetRow) {
          targetRow.scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
      });
    }
  }, [songs]);

  const handleAddSongAt = useCallback((afterIndex: number) => {
    if (!setlist) return;
    const orderIndex = afterIndex + 1;
    pendingScrollIndexRef.current = orderIndex;
    addSong.mutate({
      setlistId: setlist.id,
      title: "",
      nextTitle: null,
      artist: null,
      durationSeconds: 0,
      orderIndex,
      midiNote: null,
      midiChannel: null,
      timeRange: null,
      isEvent: false,
      xTime: false,
      isMC: false,
      isEncore: false,
      isEnd: false,
      subTimerSeconds: 0,
      subTimerTimeRange: null,
    });
  }, [setlist, addSong]);

  const handleAddEventAt = useCallback((afterIndex: number) => {
    if (!setlist) return;
    const orderIndex = afterIndex + 1;
    pendingScrollIndexRef.current = orderIndex;
    addSong.mutate({
      setlistId: setlist.id,
      title: "",
      nextTitle: null,
      artist: null,
      durationSeconds: 0,
      orderIndex,
      midiNote: null,
      midiChannel: null,
      timeRange: null,
      isEvent: true,
      xTime: false,
      isMC: false,
      isEncore: false,
      isEnd: false,
      subTimerSeconds: 0,
      subTimerTimeRange: null,
    });
  }, [setlist, addSong]);

  const handleAddMCAt = useCallback((afterIndex: number) => {
    if (!setlist) return;
    const orderIndex = afterIndex + 1;
    pendingScrollIndexRef.current = orderIndex;
    addSong.mutate({
      setlistId: setlist.id,
      title: "MC",
      nextTitle: null,
      artist: null,
      durationSeconds: 0,
      orderIndex,
      midiNote: null,
      midiChannel: null,
      timeRange: null,
      isEvent: false,
      xTime: false,
      isMC: true,
      isEncore: false,
      isEnd: false,
      subTimerSeconds: 0,
      subTimerTimeRange: null,
    });
  }, [setlist, addSong]);

  const handleAddEncoreAt = useCallback((afterIndex: number) => {
    if (!setlist) return;
    const orderIndex = afterIndex + 1;
    pendingScrollIndexRef.current = orderIndex;
    addSong.mutate({
      setlistId: setlist.id,
      title: "ENCORE",
      nextTitle: null,
      artist: null,
      durationSeconds: 0,
      orderIndex,
      midiNote: null,
      midiChannel: null,
      timeRange: null,
      isEvent: false,
      xTime: false,
      isMC: false,
      isEncore: true,
      isEnd: false,
      subTimerSeconds: 0,
      subTimerTimeRange: null,
    });
  }, [setlist, addSong]);

  const handleAddEndAt = useCallback((afterIndex: number) => {
    if (!setlist) return;
    const orderIndex = afterIndex + 1;
    pendingScrollIndexRef.current = orderIndex;
    addSong.mutate({
      setlistId: setlist.id,
      title: "END",
      nextTitle: null,
      artist: null,
      durationSeconds: 0,
      orderIndex,
      midiNote: null,
      midiChannel: null,
      timeRange: null,
      isEvent: false,
      xTime: false,
      isMC: false,
      isEncore: false,
      isEnd: true,
      subTimerSeconds: 0,
      subTimerTimeRange: null,
    } as any);
  }, [setlist, addSong]);

  const ctrlBtnClass = "flex items-center gap-1.5 px-4 py-1.5 rounded-full text-[11px] font-bold tracking-wider uppercase transition-all duration-200";

  return (
    <div className="flex flex-col h-full w-full" style={{
      background: "#0a0a0a",
      backgroundImage:
        "radial-gradient(ellipse 70% 50% at 50% 0%, rgba(193,134,200,0.08), transparent 60%), radial-gradient(ellipse 80% 60% at 50% 100%, rgba(60,40,70,0.1), transparent 60%)",
    }} data-testid="performance-editor">
      {/* ===== HEADER: Concert Title + schedule + SAVE/IMPORT (one row) =====
          Reserve right padding for ModeTabBar (fixed topbar on the right in App.tsx). */}
      <div
        className="shrink-0 w-full px-5 py-4"
        style={{
          background: "#0a0a0a",
          // Reserve enough room for the fixed ModeTabBar on the right (SET LIST / SHOW toggle).
          // Previously 260; bumped after SAVE / IMPORT were removed so SHOW START no longer
          // collided with the ModeTabBar.
          paddingRight: 320,
        }}
      >
        <div className="flex items-end gap-3">
          <button
            type="button"
            onClick={toggleEventInfo}
            disabled={!outputOpen}
            className="h-11 w-11 shrink-0 rounded-sm flex items-center justify-center transition-colors duration-150"
            style={{
              background: showingEventInfo ? "#c186c8" : "#141312",
              border: showingEventInfo ? "1px solid #c186c8" : "1px solid #2c2a27",
              opacity: outputOpen ? 1 : 0.35,
              cursor: outputOpen ? "pointer" : "not-allowed",
            }}
            title={outputOpen ? (showingEventInfo ? "Hide event info on output" : "Show event info on output") : "Open output window first"}
            data-testid="button-toggle-event-info-top"
          >
            <Info className="w-4 h-4" style={{ color: showingEventInfo ? "#0a0a08" : "#a8a8a0" }} />
          </button>
          <input
            type="text"
            className="flex-1 min-w-0 h-11 text-base rounded-sm px-3 font-semibold placeholder:text-[#76766f] focus:outline-none focus:ring-1 focus:ring-fuchsia-500/50 transition-all duration-150"
            style={{ background: "#141312", border: "1px solid #2c2a27", color: "#e8e8e2", fontFamily: UI_FONT }}
            value={setlistNameValue}
            onChange={(e) => { if (setlist) setSetlistNameValue(e.target.value); }}
            onFocus={() => { setlistNameFocusedRef.current = true; }}
            onCompositionStart={() => { imeSetlistRef.current = true; clearTimeout(imeSetlistTimerRef.current); }}
            onCompositionEnd={() => { clearTimeout(imeSetlistTimerRef.current); imeSetlistTimerRef.current = setTimeout(() => { imeSetlistRef.current = false; }, 300); }}
            onBlur={commitSetlistName}
            onKeyDown={(e) => { if (e.nativeEvent.isComposing || e.keyCode === 229 || imeSetlistRef.current) return; if (e.key === "Enter") { e.preventDefault(); commitSetlistName(); } }}
            placeholder="Concert Title"
            data-testid="editor-input-setlist-name"
          />
          {/* REHEARSAL */}
          <div className="flex flex-col items-center shrink-0" style={{ width: "88px" }}>
            <span className="text-[11px] uppercase font-bold leading-none mb-1.5" style={{ fontFamily: UI_FONT, letterSpacing: "0.12em", color: "#a8a8a0" }}>REHEARSAL</span>
            <input
              type="text"
              inputMode="numeric"
              className="w-full h-10 text-base rounded-sm px-2 text-center font-semibold placeholder:text-[#76766f] focus:outline-none focus:ring-1 focus:ring-[#2c2a27] transition-all duration-150"
              style={{ background: "#141312", border: "1px solid #2c2a27", color: "#e8e8e2", fontFamily: MONO_FONT }}
              value={rehearsalValue}
              onChange={(e) => { setRehearsalValue(imeRehearsalRef.current ? e.target.value : filterTimeInput(e.target.value)); }}
              onCompositionStart={() => { imeRehearsalRef.current = true; clearTimeout(imeRehearsalTimerRef.current); }}
              onCompositionEnd={(e) => { clearTimeout(imeRehearsalTimerRef.current); imeRehearsalTimerRef.current = setTimeout(() => { imeRehearsalRef.current = false; }, 300); setRehearsalValue(filterTimeInput((e.target as HTMLInputElement).value)); }}
              onFocus={() => { rehearsalFocusedRef.current = true; }}
              onBlur={commitRehearsal}
              onKeyDown={(e) => { if (e.nativeEvent.isComposing || e.keyCode === 229 || imeRehearsalRef.current) return; if (e.key === "Enter") { e.preventDefault(); commitRehearsal(); } }}
              placeholder="00:00"
              data-testid="editor-input-rehearsal"
            />
          </div>
          {/* DOOR OPEN */}
          <div className="flex flex-col items-center shrink-0" style={{ width: "88px" }}>
            <span className="text-[11px] uppercase font-bold leading-none mb-1.5" style={{ fontFamily: UI_FONT, letterSpacing: "0.12em", color: "#a8a8a0" }}>DOOR OPEN</span>
            <input
              type="text"
              inputMode="numeric"
              className="w-full h-10 text-base rounded-sm px-2 text-center font-semibold placeholder:text-[#76766f] focus:outline-none focus:ring-1 focus:ring-[#2c2a27] transition-all duration-150"
              style={{ background: "#141312", border: "1px solid #2c2a27", color: "#e8e8e2", fontFamily: MONO_FONT }}
              value={doorOpenValue}
              onChange={(e) => { setDoorOpenValue(imeDoorRef.current ? e.target.value : filterTimeInput(e.target.value)); }}
              onCompositionStart={() => { imeDoorRef.current = true; clearTimeout(imeDoorTimerRef.current); }}
              onCompositionEnd={(e) => { clearTimeout(imeDoorTimerRef.current); imeDoorTimerRef.current = setTimeout(() => { imeDoorRef.current = false; }, 300); setDoorOpenValue(filterTimeInput((e.target as HTMLInputElement).value)); }}
              onFocus={() => { doorOpenFocusedRef.current = true; }}
              onBlur={commitDoorOpen}
              onKeyDown={(e) => { if (e.nativeEvent.isComposing || e.keyCode === 229 || imeDoorRef.current) return; if (e.key === "Enter") { e.preventDefault(); commitDoorOpen(); } }}
              placeholder="00:00"
              data-testid="editor-input-door-open"
            />
          </div>
          {/* SHOW START (renamed from SHOW TIME) */}
          <div className="flex flex-col items-center shrink-0" style={{ width: "88px" }}>
            <span className="text-[11px] uppercase font-bold leading-none mb-1.5" style={{ fontFamily: UI_FONT, letterSpacing: "0.12em", color: "#a8a8a0" }}>SHOW START</span>
            <input
              type="text"
              inputMode="numeric"
              className="w-full h-10 text-base rounded-sm px-2 text-center font-semibold placeholder:text-[#76766f] focus:outline-none focus:ring-1 focus:ring-[#2c2a27] transition-all duration-150"
              style={{ background: "#141312", border: "1px solid #2c2a27", color: "#e8e8e2", fontFamily: MONO_FONT }}
              value={showTimeValue}
              onChange={(e) => { setShowTimeValue(imeShowRef.current ? e.target.value : filterTimeInput(e.target.value)); }}
              onCompositionStart={() => { imeShowRef.current = true; clearTimeout(imeShowTimerRef.current); }}
              onCompositionEnd={(e) => { clearTimeout(imeShowTimerRef.current); imeShowTimerRef.current = setTimeout(() => { imeShowRef.current = false; }, 300); setShowTimeValue(filterTimeInput((e.target as HTMLInputElement).value)); }}
              onFocus={() => { showTimeFocusedRef.current = true; }}
              onBlur={commitShowTime}
              onKeyDown={(e) => { if (e.nativeEvent.isComposing || e.keyCode === 229 || imeShowRef.current) return; if (e.key === "Enter") { e.preventDefault(); commitShowTime(); } }}
              placeholder="00:00"
              data-testid="editor-input-show-time"
            />
          </div>
          {/* SAVE / IMPORT lives in SET LIST mode only — removed from SHOW mode header. */}
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.scd"
            className="hidden"
            onChange={handleImportInput}
            data-testid="editor-file-input"
          />
        </div>
      </div>

      {/* ===== MAIN CONTENT: LEFT preview + RIGHT editor (flex row) =====
          pt-2 keeps header compact so song list gets more vertical space. */}
      <div className="flex flex-1 min-h-0 w-full pt-2 pr-6">

      {/* LEFT: External display preview area.
          Outer container is WARM GRAY (#0a0a0a). ONLY the 16:9 preview rectangle is pure BLACK.
          Explicit flex spacers center the preview; spacers + control bar inherit warm gray. */}
      <div
        className="flex flex-col shrink-0 w-1/2 h-full"
        style={{ background: "#0a0a0a" }}
      >
        {/* Top spacer — matches the height of the SongTableHeader so the preview aligns with row 1 */}
        <div className="shrink-0" style={{ height: 40, background: "#0a0a0a" }} />

        {/* 16:9 preview rectangle — ONLY this is pure black, capped so it never overflows */}
        <div className="px-6 w-full shrink-0" style={{ background: "#0a0a0a" }}>
          <div
            className="relative mx-auto"
            style={{
              aspectRatio: "16 / 9",
              background: "#000",
              width: "100%",
              maxHeight: "calc(100vh - 220px)",
              overflow: "hidden",
              borderRadius: "2px",
              boxShadow: "0 8px 32px rgba(0,0,0,0.6), 0 0 0 1px #2c2a27",
            }}
          >
            {showingEventInfo ? (
              <EventInfoDisplay
                concertTitle={setlistNameValue || ""}
                doorOpen={doorOpenValue || null}
                showTime={showTimeValue || null}
                rehearsal={rehearsalValue || null}
                inline
              />
            ) : (
              <CountdownDisplay
                formattedTime={formattedTime}
                status={status}
                progress={progress}
                songTitle={songTitle}
                nextSongTitle={nextSongTitle}
                remainingSeconds={remainingSeconds}
                fillWidth
                isEvent={isEvent}
                xTime={xTime}
                isMC={isMC}
                isEncore={isEncore}
                isCountUp={isCountUp}
                elapsedSeconds={elapsedSeconds}
                mcTargetSeconds={mcTargetSeconds}
                subTimerFormatted={subTimerFormatted}
                subTimerRemaining={subTimerRemaining}
                subTimerSeconds={subTimerSecondsProp}
                subTimerActive={subTimerActive}
              />
            )}
            {/* Stage cue overlay — scoped to the 16:9 sub-display preview ONLY.
                Mirrors what's on the real sub-display without covering the
                rest of the /manage editor UI. Driven by the user's Cue
                Library (Cue Manager Modal). */}
            {(() => {
              if (activeCueId == null) return null;
              const cue = cues.find((c) => c.id === activeCueId);
              return cue ? <CueOverlay cue={cue} /> : null;
            })()}
          </div>

          {/* Cue Bar — horizontal strip of clickable buttons right below the
              preview rectangle. Each button mirrors a registered cue and
              fires it on mousedown/mouseup (matching the press-and-hold
              keyboard semantics). The cog at the right opens the Cue
              Manager Modal for editing/adding/deleting cues. */}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, justifyContent: "center", alignItems: "center", marginTop: 10 }}>
            {cues.map((cue) => {
              const active = activeCueId === cue.id;
              const fg = cue.textColor || (() => {
                const hex = (cue.color || "#f5c518").replace("#", "");
                const full = hex.length === 3 ? hex.split("").map((c) => c + c).join("") : hex.padEnd(6, "0").slice(0, 6);
                const r = parseInt(full.slice(0, 2), 16);
                const g = parseInt(full.slice(2, 4), 16);
                const b = parseInt(full.slice(4, 6), 16);
                if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return "#1a1410";
                const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
                return lum > 0.55 ? "#1a1410" : "#f5f1e0";
              })();
              return (
                <button
                  key={cue.id}
                  onMouseDown={() => { cuePointerHeldRef.current = true; onCueButtonDown && onCueButtonDown(cue.id); }}
                  onMouseUp={() => onCueButtonUp && onCueButtonUp()}
                  // DO NOT release on mouseleave — that was firing every time the
                  // director's hand drifted 1px past the button edge during a
                  // press-and-hold, which made the cue overlay flicker off on
                  // the LED mid-show. The window-level mouseup/touchend listener
                  // (cuePointerHeldRef above) covers releases off the button.
                  onTouchStart={(e) => { e.preventDefault(); cuePointerHeldRef.current = true; onCueButtonDown && onCueButtonDown(cue.id); }}
                  onTouchEnd={() => onCueButtonUp && onCueButtonUp()}
                  title={`${cue.label} (key: ${cue.shortcutKey || "—"}) — press and hold`}
                  data-testid={`cuebar-button-${cue.id}`}
                  style={{
                    background: cue.color,
                    color: fg,
                    border: active ? "1.5px solid #ffffff" : "0.5px solid rgba(0,0,0,0.2)",
                    borderRadius: 4,
                    padding: "5px 12px",
                    fontFamily: "'Bebas Neue', 'Noto Sans JP', Impact, sans-serif",
                    fontWeight: 900,
                    fontSize: 14,
                    letterSpacing: "0.03em",
                    cursor: "pointer",
                    userSelect: "none",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    transform: active ? "scale(0.97)" : "scale(1)",
                    transition: "transform 60ms",
                  } as React.CSSProperties}
                >
                  <span>{cue.label}</span>
                  {cue.shortcutKey && (
                    <span style={{ fontSize: 10, opacity: 0.7, fontFamily: "JetBrains Mono, monospace", letterSpacing: 0, padding: "1px 4px", border: `0.5px solid ${fg}33`, borderRadius: 2 }}>
                      {displayKey(cue.shortcutKey)}
                    </span>
                  )}
                </button>
              );
            })}
            <button
              onClick={() => onOpenCueManager && onOpenCueManager()}
              title="Manage cues"
              data-testid="cuebar-open-manager"
              style={{
                background: "#0a0a0a",
                color: "#a8a8a0",
                border: "0.5px solid #2c2a27",
                borderRadius: 4,
                padding: "5px 10px",
                fontSize: 13,
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
              }}
            >
              <span style={{ fontSize: 14 }}>⚙</span>
            </button>
          </div>
        </div>

        {/* Control bar — warm gray with subtle top border.
            Fixed minHeight so preview above doesn't jump when Pause/Stop buttons toggle in. */}
        <div
          className="flex flex-wrap items-center justify-center gap-2 py-3 px-4 w-full shrink-0"
          style={{
            background: "#0a0a0a",
            marginTop: "14px",
          }}
          data-testid="editor-control-bar"
        >
          {/* Control pills — always visible. Greyed out when idle/finished. */}
          {countdownStatus === "paused" ? (
            <button onClick={onResume} className={ctrlBtnClass}
              style={{ color: "#e8e8e2", background: "#141312", border: "1px solid #2c2a27" }}
              data-testid="editor-button-resume"
            >
              <Play className="w-3.5 h-3.5" /> Resume
            </button>
          ) : (
            <button
              onClick={onPause}
              disabled={countdownStatus !== "running"}
              className={ctrlBtnClass}
              style={{
                color: "#e8e8e2",
                background: "#141312",
                border: "1px solid #2c2a27",
                opacity: countdownStatus === "running" ? 1 : 0.4,
                cursor: countdownStatus === "running" ? "pointer" : "not-allowed",
              }}
              data-testid="editor-button-pause"
            >
              <Pause className="w-3.5 h-3.5" /> Pause
            </button>
          )}
          {(
            <button
              onClick={onStop}
              disabled={countdownStatus !== "running" && countdownStatus !== "paused"}
              className={ctrlBtnClass}
              style={{
                color: "#a8a8a0",
                background: "#141312",
                border: "1px solid #2c2a27",
                opacity: (countdownStatus === "running" || countdownStatus === "paused") ? 1 : 0.4,
                cursor: (countdownStatus === "running" || countdownStatus === "paused") ? "pointer" : "not-allowed",
              }}
              data-testid="editor-button-stop"
            >
              <Square className="w-3.5 h-3.5" /> Stop
            </button>
          )}
          {/* END SHOW — finalizes the concert & broadcasts the summary screen to the sub-display. */}
          {onEndConcert && (
            <button
              onClick={async () => {
                if (await askConfirm("コンサートを終了しますか？\nサブディスプレイにサマリーを表示します。")) {
                  onEndConcert();
                }
              }}
              className={ctrlBtnClass}
              style={{
                color: "#e8b04a",
                background: "#141312",
                border: "1px solid rgba(232,176,74,0.35)",
              }}
              title="コンサート終了 → サマリーをサブディスプレイに表示"
              data-testid="editor-button-end-show"
            >
              <Flag className="w-3.5 h-3.5" /> End Show
            </button>
          )}
          {/* RESET — clears the saved TOTAL/MC/ENCORE tracking for a new concert. */}
          {onResetConcertTracking && (
            <button
              onClick={async () => {
                if (await askConfirm("サマリーを閉じて集計をリセットしますか？")) {
                  onResetConcertTracking();
                }
              }}
              className={ctrlBtnClass}
              style={{
                color: "#76766f",
                background: "#141312",
                border: "1px solid #2c2a27",
              }}
              title="サマリー非表示 & 集計リセット"
              data-testid="editor-button-reset-summary"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Reset
            </button>
          )}
          {/* Live MIDI signal display with ON/OFF toggle + DISPLAY status indicator */}
          <LiveMidiBigDisplay
            lastMessage={lastMidiMessage ?? null}
            enabled={midiEnabled}
            onToggle={() => onToggleMidi?.()}
            outputFullscreen={outputFullscreen}
            onDisplayClick={handleDisplayClick}
          />
          {/* Total time elapsed + current wall clock */}
          <TotalTimeAndClockDisplay concertStartAt={concertStartAt} onReset={onResetConcertTracking} />
        </div>

        {/* Bottom spacer — warm gray (mirrors top spacer, centers the preview+controls) */}
        <div className="flex-1 min-h-[16px]" style={{ background: "#0a0a0a" }} />
      </div>

      {/* RIGHT: setlist editor (no center divider — the full-width strips bridge the two sides) */}
      <div
        className="flex-1 flex flex-col min-w-0"
        style={{
          background: "#0a0a0a",
        }}
        onDrop={handleEditorDrop}
        onDragOver={handleEditorDragOver}
      >

        <div ref={editorScrollRef} className="flex-1 overflow-y-scroll min-h-0">
          <div className="sticky top-0 z-20" style={{ background: "#0a0a0a" }}>
            {/* Concert Title + schedule times have been moved to the FULL-WIDTH top strip. */}
            <SongTableHeader showPlayButton showMidiColumn hideSubStartEnd />
          </div>
          {songs.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 gap-3">
              <span className="text-white/20 text-sm" style={{ fontFamily: UI_FONT }}>
                No songs yet
              </span>
            </div>
          ) : (
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={handleDragEnd}
            >
              <SortableContext
                items={songs.map((s) => s.id)}
                strategy={verticalListSortingStrategy}
              >
                {(() => {
                  let songNum = 0;
                  return songs.map((song, index) => {
                    if (!song.isEvent && !song.isMC && !song.isEncore && !song.isEnd) songNum++; // D1: END 行は曲番号を消費しない
                    return (
                      <SongRow
                        key={song.id}
                        song={song}
                        index={index}
                        songNumber={songNum}
                        setlistId={setlist!.id}
                        isLast={index === songs.length - 1}
                        isCurrent={index === currentSongIndex}
                        onStartSong={onStartSong}
                        onLiveTitleChange={onLiveTitleChange}
                        onLiveDurationChange={onLiveDurationChange}
                        onNextTitleCommit={handleNextTitleCommit}
                        showPlayButton
                        showMidiColumn
                        hideSubStartEnd
                        testIdPrefix="editor"
                      />
                    );
                  });
                })()}
              </SortableContext>
            </DndContext>
          )}
          <InsertionRow
            onAddSong={() => handleAddSongAt(songs.length)}
            onAddSpecial={() => handleAddEventAt(songs.length)}
            onAddMC={() => handleAddMCAt(songs.length)}
            onAddEncore={() => handleAddEncoreAt(songs.length)}
            onAddEnd={() => handleAddEndAt(songs.length)}
            disabled={!setlist}
            testIdPrefix="editor-bottom"
          />
          <div style={{ minHeight: "50vh" }} />
        </div>
      </div>

      {/* end of main-content flex row */}
      </div>

      {/* ===== FULL-WIDTH BOTTOM STRIP: MIDI log (spans entire width) ===== */}
      <div
        className="shrink-0 w-full"
        style={{
          borderTop: "1px solid #201e1c",
          background: "#0a0a0a",
          height: 32,
          overflow: "hidden",
        }}
      >
        <MidiLogMonitor lastMessage={lastMidiMessage ?? null} />
      </div>
    </div>
  );
}
