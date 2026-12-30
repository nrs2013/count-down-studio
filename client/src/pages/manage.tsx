import { useState, useCallback, useRef, useEffect } from "react";
import { useLocation } from "wouter";
import { useIsMobile, useDeviceType } from "@/hooks/use-mobile";
import { useMidi } from "@/hooks/use-midi";
import { useCountdown } from "@/hooks/use-countdown";
import { askConfirm } from "@/lib/ask";
import { readShowResume, saveShowResume, clearShowResume, markShowLeft, type ShowResume } from "@/lib/show-resume";
import { useAppMode } from "@/hooks/use-app-mode";
import { type LocalSong as Song, localDB } from "@/lib/local-db";
import { serializeSongForExport, normalizeSongForImport } from "@/lib/song-serialize";
import { undoManager } from "@/lib/undo-manager";
import { useFirebaseNow } from "@/hooks/use-firebase-now";
import {
  useSetlists,
  useSongs,
  useCreateSetlist,
  useDeleteSetlist,
  useCreateSong,
  useDeleteSong,
  useUpdateSong,
  useUpdateSetlist,
  useReorderSongs,
  useActivateSetlist,
  useCues,
} from "@/hooks/use-local-data";
import { queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import {
  Plus,
  Trash2,
  Music,
  Download,
  Upload,
  ChevronLeft,
  ChevronRight,
  GripVertical,
} from "lucide-react";
import {
  DndContext,
  closestCenter,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  UI_FONT,
  MONO_FONT,
  MIDI_NOTES_BY_NAME,
  filterTimeInput,
  parseDuration,
  formatDuration,
  parseStartEndFromRange,
  INPUT_STYLES,
  ACCENT_COLORS,
  HEADER_FONT,
} from "@/lib/time-utils";
import { StyledInput, TimeInput, StyledSelect, useIMEGuard } from "@/components/styled-input";
import { MidiNoteIndicator } from "@/components/midi-note-indicator";
import { PerformanceEditor } from "@/components/performance-editor";
import { SongRow, SongTableHeader, AddSongButton, AddSpecialButton, AddMCButton, AddEncoreButton, InsertionRow } from "@/components/song-row";
import { CueManagerModal } from "@/components/cue-manager-modal";
import { ExcelImportModal, type ImportRow } from "@/components/excel-import-modal";

function MobileSongCard({
  song,
  index,
  songNumber,
  setlistId,
  isLast,
  onNextTitleCommit,
}: {
  song: Song;
  index: number;
  songNumber?: number;
  setlistId: number;
  isLast: boolean;
  onNextTitleCommit?: (songIndex: number, nextTitleValue: string | null) => void;
}) {
  const { toast } = useToast();
  const updateSong = useUpdateSong();
  const deleteSong = useDeleteSong();

  const [title, setTitle] = useState(song.title);
  const [nextTitle, setNextTitle] = useState(song.nextTitle || "");
  const [duration, setDuration] = useState(formatDuration(song.durationSeconds));

  const initRange = parseStartEndFromRange(song.timeRange);
  const [startTime, setStartTime] = useState(initRange.start);
  const [endTime, setEndTime] = useState(initRange.end);

  const focusedFieldRef = useRef<string | null>(null);

  useEffect(() => {
    if (focusedFieldRef.current !== "title") setTitle(song.title);
    if (focusedFieldRef.current !== "nextTitle") setNextTitle(song.nextTitle || "");
    if (focusedFieldRef.current !== "duration") setDuration(formatDuration(song.durationSeconds));
    if (focusedFieldRef.current !== "startTime" && focusedFieldRef.current !== "endTime") {
      const r = parseStartEndFromRange(song.timeRange);
      setStartTime(r.start);
      setEndTime(r.end);
    }
  }, [song.title, song.nextTitle, song.durationSeconds, song.timeRange]);

  const resetStartEnd = () => {
    const r = parseStartEndFromRange(song.timeRange);
    setStartTime(r.start);
    setEndTime(r.end);
  };

  const commitTitle = () => {
    focusedFieldRef.current = null;
    const trimmed = title.trim();
    if (trimmed !== song.title) {
      updateSong.mutate({ id: song.id, data: { title: trimmed }, setlistId });
    } else {
      setTitle(song.title);
    }
  };

  const commitNextTitle = () => {
    focusedFieldRef.current = null;
    const trimmed = nextTitle.trim();
    const newVal = trimmed || null;
    if (newVal !== (song.nextTitle || null)) {
      updateSong.mutate({ id: song.id, data: { nextTitle: newVal }, setlistId });
      onNextTitleCommit?.(index, newVal);
    }
  };

  const commitStartEnd = () => {
    focusedFieldRef.current = null;
    const s = startTime.trim();
    const e = endTime.trim();
    if (!s && !e) {
      if (song.timeRange) {
        updateSong.mutate({ id: song.id, data: { timeRange: null }, setlistId });
      }
      return;
    }
    if (s && !e) return;
    if (!s && e) return;
    const sParsed = parseDuration(s);
    const eParsed = parseDuration(e);
    if (sParsed === null) { toast({ title: "START: M:SS", description: "e.g. 1:30" }); resetStartEnd(); return; }
    if (eParsed === null) { toast({ title: "END: M:SS", description: "e.g. 4:00" }); resetStartEnd(); return; }
    if (eParsed < sParsed) { toast({ title: "END < START", description: "END must be after START" }); resetStartEnd(); return; }
    const sFormatted = formatDuration(sParsed);
    const eFormatted = formatDuration(eParsed);
    setStartTime(sFormatted);
    setEndTime(eFormatted);
    const combined = `${sFormatted}~${eFormatted}`;
    if (combined !== (song.timeRange || "")) {
      const diff = eParsed - sParsed;
      updateSong.mutate({ id: song.id, data: { timeRange: combined, durationSeconds: diff }, setlistId });
      setDuration(formatDuration(diff));
    }
  };

  const commitDuration = () => {
    focusedFieldRef.current = null;
    const trimmed = duration.trim();
    if (!trimmed) { setDuration(formatDuration(song.durationSeconds)); return; }
    const parsed = parseDuration(trimmed);
    if (parsed === null) { toast({ title: "Time: M:SS", description: "e.g. 3:30" }); setDuration(formatDuration(song.durationSeconds)); return; }
    setDuration(formatDuration(parsed));
    if (parsed !== song.durationSeconds) {
      updateSong.mutate({ id: song.id, data: { durationSeconds: parsed }, setlistId });
    }
  };

  const handleMidiChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const val = e.target.value;
    const newVal = val === "" ? null : parseInt(val, 10);
    if (newVal !== (song.midiNote ?? null)) {
      updateSong.mutate({ id: song.id, data: { midiNote: newVal }, setlistId });
    }
  };

  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: song.id });

  const sortableStyle = {
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isDragging ? 50 : undefined,
    opacity: isDragging ? 0.5 : undefined,
  };

  const labelStyle: React.CSSProperties = { fontFamily: UI_FONT, fontSize: "10px", letterSpacing: "0.1em" };
  const LABEL_W = "w-10";

  const isEvent = song.isEvent === true;

  return (
    <div
      ref={setNodeRef}
      className="px-3 py-3 transition-all duration-200"
      style={{
        ...sortableStyle,
        borderBottom: isLast ? "none" : "1px solid rgba(255,255,255,0.06)",
        ...(isEvent ? {
          background: "rgba(234,179,8,0.04)",
          borderLeft: "3px solid rgba(250,204,21,0.5)",
        } : {}),
      }}
      data-testid={`row-song-${song.id}`}
    >
      {/* Row 1: Drag handle + Number + NOW Title + Delete */}
      <div className="flex items-center gap-1.5 mb-2">
        <div
          className="shrink-0 cursor-grab active:cursor-grabbing flex items-center justify-center w-5"
          style={{ color: "rgba(255,255,255,0.2)", touchAction: "none" }}
          {...attributes}
          {...listeners}
          tabIndex={-1}
          data-testid={`drag-handle-${song.id}`}
        >
          <GripVertical className="w-3.5 h-3.5" />
        </div>
        <span
          className="w-6 text-center text-xs font-bold shrink-0"
          style={{ fontFamily: MONO_FONT, color: isEvent ? "rgba(250,204,21,0.7)" : "rgba(193,134,200,0.5)" }}
        >
          {isEvent ? "S" : (songNumber ?? index + 1)}
        </span>
        <div className="flex-1 min-w-0">
          <StyledInput
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={commitTitle}
            onFocusField={() => { focusedFieldRef.current = "title"; }}
            className="w-full"
            placeholder="Song title"
            testId={`input-song-title-${song.id}`}
            accent="fuchsia"
          />
        </div>
        <button
          tabIndex={-1}
          className="shrink-0 w-7 h-7 rounded-full flex items-center justify-center text-white/30 active:text-red-400 transition-all duration-200"
          onClick={async () => {
            const titleLabel = song.title || "(無題)";
            const confirmed = await askConfirm(`「${titleLabel}」を削除しますか？`);
            if (!confirmed) return;
            deleteSong.mutate({ id: song.id, setlistId }, {
              onSuccess: () => toast({ title: "Deleted" }),
            });
          }}
          data-testid={`button-delete-song-${song.id}`}
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Indented fields area - consistent left alignment */}
      <div className="flex flex-col gap-1.5" style={{ paddingLeft: "calc(0.375rem + 1.375rem + 1.5rem)" }}>
        {/* NEXT Title */}
        <div className="flex items-center gap-1.5">
          <span className={`${LABEL_W} shrink-0 text-cyan-400/50 uppercase`} style={labelStyle}>Next</span>
          <StyledInput
            value={nextTitle}
            onChange={(e) => setNextTitle(e.target.value)}
            onBlur={commitNextTitle}
            onFocusField={() => { focusedFieldRef.current = "nextTitle"; }}
            className="flex-1 text-cyan-400"
            placeholder="NEXT title"
            testId={`input-song-next-${song.id}`}
            accent="cyan"
          />
        </div>

        {/* Time fields - equal 3-column grid */}
        <div className="flex items-center gap-1.5">
          <div className="grid grid-cols-3 gap-1.5 flex-1">
            <div className="flex items-center gap-1">
              <span className="shrink-0 text-white/30 uppercase" style={labelStyle}>S</span>
              <TimeInput
                value={startTime}
                onChange={setStartTime}
                onBlur={commitStartEnd}
                onFocusField={() => { focusedFieldRef.current = "startTime"; }}
                className="w-full"
                testId={`input-song-start-${song.id}`}
              />
            </div>
            <div className="flex items-center gap-1">
              <span className="shrink-0 text-white/30 uppercase" style={labelStyle}>E</span>
              <TimeInput
                value={endTime}
                onChange={setEndTime}
                onBlur={commitStartEnd}
                onFocusField={() => { focusedFieldRef.current = "endTime"; }}
                className="w-full"
                testId={`input-song-end-${song.id}`}
              />
            </div>
            <div className="flex items-center gap-1">
              <span className="shrink-0 text-white/30 uppercase" style={labelStyle}>T</span>
              <TimeInput
                value={duration}
                onChange={setDuration}
                onBlur={commitDuration}
                onFocusField={() => { focusedFieldRef.current = "duration"; }}
                className="w-full"
                placeholder="M:SS"
                testId={`input-song-duration-${song.id}`}
              />
            </div>
          </div>
        </div>

        {/* MIDI select */}
        <div className="flex items-center gap-1.5">
          <span className={`${LABEL_W} shrink-0 text-white/30 uppercase`} style={labelStyle}>MIDI</span>
          <StyledSelect
            value={song.midiNote !== null && song.midiNote !== undefined ? String(song.midiNote) : ""}
            onChange={handleMidiChange}
            className="flex-1"
            hasValue={song.midiNote !== null && song.midiNote !== undefined}
            testId={`select-midi-${song.id}`}
          >
            <option value="" style={{ background: "#1a1a2e" }}>No MIDI</option>
            {MIDI_NOTES_BY_NAME.map((group) => (
              <optgroup key={group.noteName} label={`── ${group.noteName} ──`} style={{ background: "#1a1a2e", color: "rgba(255,255,255,0.5)", fontWeight: 700 }}>
                {group.notes.map((n) => (
                  <option key={n.value} value={String(n.value)} style={{ background: "#1a1a2e", color: "rgba(255,255,255,0.9)", fontWeight: 400 }}>
                    {n.label}
                  </option>
                ))}
              </optgroup>
            ))}
          </StyledSelect>
        </div>
      </div>
    </div>
  );
}

// この読み込みの中で、編集画面を一度でも出したか。
let manageShownBefore = false;

export default function Manage() {
  const [, navigate] = useLocation();
  const isMobile = useIsMobile();
  const deviceType = useDeviceType();
  const useCardLayout = deviceType === "mobile";
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const concertIME = useIMEGuard();
  const countdown = useCountdown();
  const { broadcast, outputOpen, outputLost, outputFullscreen, requestOutputFullscreen } = useAppMode();
  const midiNoteOnRef = useRef<((note: number, velocity: number, channel: number) => void) | null>(null);
  const midi = useMidi({ onNoteOn: (note, vel, ch) => midiNoteOnRef.current?.(note, vel, ch) });

  const [currentSongId, setCurrentSongId] = useState<number | null>(null);

  // 本番中に読み込み直された時の「続きから」。戻し終わるまで null にならない。
  const [resume, setResume] = useState<ShowResume | null>(readShowResume);
  const resumeFromReloadRef = useRef(!manageShownBefore);
  const resumedSongRef = useRef<{ songId: number; startedAt: number } | null>(null);
  useEffect(() => {
    manageShownBefore = true;
    window.addEventListener("pagehide", markShowLeft);
    return () => {
      window.removeEventListener("pagehide", markShowLeft);
      markShowLeft();
    };
  }, []);
  // Press-and-hold cue overlay drawn on the sub-display. Now driven by the
  // user's customisable Cue Library — pressing any cue's shortcut key sets
  // activeCueId to that cue's id, releasing clears it. Skipped while focus
  // is in an input/textarea/contenteditable so typing into a field never
  // fires a cue.
  const [activeCueId, setActiveCueId] = useState<number | null>(null);
  const [cueManagerOpen, setCueManagerOpen] = useState(false);
  const [excelImportSheets, setExcelImportSheets] = useState<{ name: string; rows: any[][] }[] | null>(null);
  const [liveTitleOverrides, setLiveTitleOverrides] = useState<{ songId: number; title: string; nextTitle: string } | null>(null);
  const [liveDurationOverride, setLiveDurationOverride] = useState<{ songId: number; durationSeconds: number } | null>(null);
  const [showEventInfoOnPrimary, setShowEventInfoOnPrimary] = useState(false);
  const stopEventInfoRef = useRef<(() => void) | null>(null);

  // Concert summary tracking: records when the concert began and collects each MC/ENCORE
  // segment individually (MC1, MC2, …) so the summary screen can break them out.
  const concertStartAtRef = useRef<number | null>(null);
  // TOTAL TIME 表示とサマリーの時計を1本化するための state ミラー。
  // 旧実装は TotalTimeAndClockDisplay が自前の startedAt を持っていて、
  // 1曲目再生の auto-reset や RESET を互いに知らず、終演サマリーの
  // TOTAL と表示が必ずズレる構造だった。
  const [concertStartAt, setConcertStartAt] = useState<number | null>(null);
  const stampConcertStart = useCallback((v: number | null) => {
    concertStartAtRef.current = v;
    setConcertStartAt(v);
  }, []);
  const segmentStartAtRef = useRef<number | null>(null);
  const segmentTypeRef = useRef<"song" | "mc" | "encore" | null>(null);
  const [mcSegments, setMcSegments] = useState<number[]>([]);
  const [encoreSegments, setEncoreSegments] = useState<number[]>([]);
  // When true, suppress the recurring countdown broadcast so the summary screen on the
  // sub-display isn't overwritten by stale idle state.
  const [summaryActive, setSummaryActive] = useState(false);
  // サマリー表示中に cue を重ねて再送するための「最後に送ったサマリー state」
  const lastSummaryPayloadRef = useRef<Parameters<typeof broadcast>[0] | null>(null);

  // 公演集計（開始時刻・MC・アンコール）はメモリ上の state だけだったため、
  // 本番中に /manage を誤って閉じる / リロードすると復元不能に消えていた。
  // 起動時に 6 時間以内の記録なら拾い直す（翌日の残骸は拾わない）。
  const CONCERT_TRACK_KEY = "cds-concert-tracking";
  const CONCERT_TRACK_MAX_AGE_MS = 6 * 60 * 60 * 1000;
  const trackingRestoredRef = useRef(false);
  useEffect(() => {
    if (trackingRestoredRef.current) return;
    trackingRestoredRef.current = true;
    try {
      const raw = localStorage.getItem(CONCERT_TRACK_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (typeof saved?.concertStartAt !== "number") return;
      if (Date.now() - saved.concertStartAt > CONCERT_TRACK_MAX_AGE_MS) {
        localStorage.removeItem(CONCERT_TRACK_KEY);
        return;
      }
      stampConcertStart(saved.concertStartAt);
      if (Array.isArray(saved.mcSegments)) setMcSegments(saved.mcSegments);
      if (Array.isArray(saved.encoreSegments)) setEncoreSegments(saved.encoreSegments);
    } catch (_) {}
  }, [stampConcertStart]);
  useEffect(() => {
    try {
      if (concertStartAt === null) {
        localStorage.removeItem(CONCERT_TRACK_KEY);
        return;
      }
      localStorage.setItem(
        CONCERT_TRACK_KEY,
        JSON.stringify({ concertStartAt, mcSegments, encoreSegments }),
      );
    } catch (_) {}
  }, [concertStartAt, mcSegments, encoreSegments]);

  useEffect(() => {
    if (!outputOpen) return;
    // Skip while focus is in any input — otherwise the director typing
    // a literal "F" in a song title fires fullscreen and the cue
    // manager / Excel modal lose focus mid-edit.
    const isInputFocused = () => {
      const el = document.activeElement as HTMLElement | null;
      if (!el) return false;
      if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
      if (el.isContentEditable) return true;
      return false;
    };
    const handler = (e: KeyboardEvent) => {
      if (isInputFocused()) return;
      if ((e.metaKey || e.ctrlKey) && (e.key === "f" || e.key === "F")) {
        e.preventDefault();
        requestOutputFullscreen();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [outputOpen, requestOutputFullscreen]);

  const { data: cues = [] } = useCues();

  // Dynamic cue keyboard handler — listens for every registered cue's
  // shortcutKey instead of the old hard-coded ',' / '.' / 'm'. Pressing
  // a key whose normalised value matches a cue's shortcutKey sets that
  // cue as the active one; releasing the key (or losing window focus)
  // clears it. Skipped while focus is in any input/textarea so typing
  // never fires a cue. cues changes invalidate the listener so the user
  // sees their edits take effect immediately.
  useEffect(() => {
    // SHOW OFF（セトリ編集モード）では cue キーを拾わない。編集中のキー入力が
    // スタッフ / アーティストのスマホに誤った HOLD! / GO! を飛ばしていた。
    // MIDI 側（handleMidiNoteOn）と同じ基準に揃える。
    if (!outputOpen) return;
    const isInputFocused = () => {
      const el = document.activeElement as HTMLElement | null;
      if (!el) return false;
      const tag = el.tagName.toLowerCase();
      return tag === "input" || tag === "textarea" || tag === "select" || el.isContentEditable;
    };
    const norm = (k: string) => (k || "").toLowerCase();
    const matchCue = (k: string) => cues.find((c) => norm(c.shortcutKey) === norm(k));
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isInputFocused()) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const cue = matchCue(e.key);
      if (cue) {
        e.preventDefault();
        setActiveCueId(cue.id);
      }
    };
    const handleKeyUp = (e: KeyboardEvent) => {
      const cue = matchCue(e.key);
      if (cue) {
        setActiveCueId((cur) => (cur === cue.id ? null : cur));
      }
    };
    // Releasing focus / switching apps mid-press should clear the overlay too,
    // otherwise the keyup never fires and the cue gets stuck on the screen.
    const clearOnBlur = () => setActiveCueId(null);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", clearOnBlur);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", clearOnBlur);
    };
  }, [cues, outputOpen]);

  const { data: setlists = [], isLoading: loadingSetlists } = useSetlists();
  const [selectedSetlistId, setSelectedSetlistId] = useState<number | null>(null);

  // Initial setlist resolution priority:
  //   1. user-selected (selectedSetlistId)
  //   2. the one Director marked active (isActive)
  //   3. fall back to the first one
  // Never trust setlists[0] silently — if Director activated a different
  // setlist on the home page and then opens /manage directly (PWA / bookmark),
  // we MUST still show that one or the wrong show plays on stage.
  const activeSetlist = selectedSetlistId
    ? setlists.find((s) => s.id === selectedSetlistId)
    : setlists.find((s) => s.isActive) ?? setlists[0];

  const { data: songsData } = useSongs(activeSetlist?.id);
  const songs = songsData ?? [];
  const sortedSongs = [...songs].sort((a, b) => a.orderIndex - b.orderIndex);

  const currentSongIndex = currentSongId !== null ? sortedSongs.findIndex((s) => s.id === currentSongId) : -1;

  const prevSetlistIdRef = useRef(activeSetlist?.id);
  useEffect(() => {
    if (prevSetlistIdRef.current !== activeSetlist?.id) {
      prevSetlistIdRef.current = activeSetlist?.id;
      // Cmd+Z の控えは「そのセトリの中身」なので、別のセトリに切り替えたら捨てる。
      // 残しておくと、今見ていないセトリを画面が無反応のまま黙って巻き戻す。
      undoManager.clear();
      if (currentSongId !== null) {
        countdown.stop();
        setCurrentSongId(null);
        setLiveTitleOverrides(null);
        setLiveDurationOverride(null);
      }
    }
  }, [activeSetlist?.id, currentSongId, countdown]);

  useEffect(() => {
    if (currentSongId !== null && sortedSongs.length > 0 && !sortedSongs.some((s) => s.id === currentSongId)) {
      setCurrentSongId(null);
      countdown.stop();
    }
  }, [sortedSongs, currentSongId, countdown]);

  // 続きから戻す。セトリと曲が読めてから 1 回だけ。
  useEffect(() => {
    if (!resume || loadingSetlists) return;
    const giveUp = () => { clearShowResume(); setResume(null); };
    if (!setlists.some((s) => s.id === resume.setlistId)) { giveUp(); return; }
    if (activeSetlist?.id !== resume.setlistId) {
      // 一覧から別の公演を選び直して来た時は、前の公演を持ち込まない
      if (!resumeFromReloadRef.current) { giveUp(); return; }
      setSelectedSetlistId(resume.setlistId);
      return;
    }
    if (!songsData) return;
    if (!songsData.some((s) => s.id === resume.songId)) { giveUp(); return; }
    const passed = (Date.now() - resume.at) / 1000;
    const elapsed = resume.elapsed + (resume.status === "running" ? passed : 0);
    resumedSongRef.current = { songId: resume.songId, startedAt: Date.now() - elapsed * 1000 };
    countdown.restore(resume, passed);
    setCurrentSongId(resume.songId);
    setResume(null);
    toast({ title: "続きから戻しました", description: "画面が読み込み直されたので、途中だった曲の残り時間を引き継ぎました。" });
  }, [resume, loadingSetlists, setlists, activeSetlist?.id, songsData, countdown, toast]);

  // 続きから戻すための控えを 1 秒ごとに書く
  const wholeSecond = Math.floor(countdown.elapsedSeconds);
  useEffect(() => {
    if (resume) return;
    if (countdown.status === "idle" || currentSongId === null || !activeSetlist) {
      clearShowResume();
      return;
    }
    saveShowResume({
      setlistId: activeSetlist.id,
      songId: currentSongId,
      at: Date.now(),
      status: countdown.status,
      isCountUp: countdown.isCountUp,
      total: countdown.totalSeconds,
      remaining: countdown.remainingSeconds,
      elapsed: countdown.elapsedSeconds,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resume, countdown.status, countdown.isCountUp, countdown.totalSeconds, wholeSecond, currentSongId, activeSetlist?.id]);

  // 本番中にうっかりタブを閉じる・読み込み直すのを、一度止めて聞く
  useEffect(() => {
    if (!outputOpen || countdown.status === "idle") return;
    const ask = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [outputOpen, countdown.status]);

  // 本番の途中で出力窓が消えたら知らせる（出力窓の読み込み直しは数えない）
  useEffect(() => {
    if (!outputLost) return;
    const t = setTimeout(() => {
      toast({
        title: "出力の窓が閉じています",
        description: "残り時間と MIDI は動き続けています。SHOW の ON を押すと、途中から舞台袖に戻ります。",
        variant: "destructive",
      });
    }, 3000);
    return () => clearTimeout(t);
  }, [outputLost, toast]);

  const prevStatusRef = useRef(countdown.status);
  useEffect(() => {
    const prev = prevStatusRef.current;
    prevStatusRef.current = countdown.status;
    if (prev === "running" && countdown.status === "finished" && currentSongId !== null) {
      const idx = sortedSongs.findIndex((s) => s.id === currentSongId);
      const nextIdx = idx + 1;
      const nextSong = sortedSongs[nextIdx];
      // 尺が 0:00 のままの曲は「終わった」のではなく「尺が入っていない」。
      // 始めた瞬間に次の MC へ飛んでしまうので、自動で進めない。
      if (countdown.totalSeconds > 0 && nextIdx < sortedSongs.length && nextSong.isMC) {
        // This path bypasses startSong(), so dismiss the event-info
        // screensaver here too — otherwise its broadcast suppression
        // would keep the MC timer off the LED entirely.
        if (stopEventInfoRef.current) stopEventInfoRef.current();
        setCurrentSongId(nextSong.id);
        countdown.startCountUp();
      }
    }
  }, [countdown.status, currentSongId, sortedSongs, countdown]);

  // Concert summary tracking — finalize previous segment whenever currentSongId changes,
  // then start a fresh segment for the new song. Concert start time recorded on first song.
  // Each MC / ENCORE segment is pushed individually so we can display MC1, MC2, … separately.
  //
  // IMPORTANT: we depend ONLY on currentSongId, not sortedSongs. If we included sortedSongs
  // in the deps, every render that produced a new array reference would re-run this effect
  // and synthesize a tiny phantom MC segment each time — producing "MC 3194, MC 3195, …"
  // on the summary screen. We read sortedSongs via a ref instead.
  const sortedSongsRef = useRef(sortedSongs);
  sortedSongsRef.current = sortedSongs;
  useEffect(() => {
    const now = Date.now();

    // 読み込み直しで続きから戻した時は「曲を始めた」ではない。1曲目でも集計を
    // 消さず、曲（MC）が始まった元の時刻から数え続ける。
    const resumed = resumedSongRef.current;
    resumedSongRef.current = null;
    if (resumed && resumed.songId === currentSongId) {
      const song = sortedSongsRef.current.find((s) => s.id === currentSongId);
      segmentStartAtRef.current = resumed.startedAt;
      segmentTypeRef.current = song?.isMC ? "mc" : song?.isEncore ? "encore" : "song";
      if (concertStartAtRef.current === null) stampConcertStart(resumed.startedAt);
      return;
    }

    // === AUTO-RESET: playing the topmost song in the setlist starts a fresh concert ===
    // Per Director request (2026-05-06): rehearsing song 1 many times before the
    // real show used to inflate the END SHOW summary's total time, because
    // concertStartAtRef was fixed at the very first play and never updated.
    // Treat "playing the song at orderIndex 0" as the implicit Reset trigger:
    // drop any in-flight segment, clear MC/ENCORE history, dismiss the previous
    // summary, and stamp `now` as the new concert start. The manual Reset button
    // still works for cases where Director wants to clear without starting a song.
    const isFirstSongTrigger =
      currentSongId !== null &&
      sortedSongsRef.current[0]?.id === currentSongId;

    if (isFirstSongTrigger) {
      const song = sortedSongsRef.current.find((s) => s.id === currentSongId);
      stampConcertStart(now);
      setMcSegments([]);
      setEncoreSegments([]);
      setSummaryActive(false);
      if (song) {
        segmentStartAtRef.current = now;
        segmentTypeRef.current = song.isMC ? "mc" : song.isEncore ? "encore" : "song";
      } else {
        segmentStartAtRef.current = null;
        segmentTypeRef.current = null;
      }
      return;
    }

    // === NORMAL PATH (unchanged) ===
    if (segmentStartAtRef.current !== null && segmentTypeRef.current !== null) {
      const duration = now - segmentStartAtRef.current;
      if (segmentTypeRef.current === "mc") setMcSegments((arr) => [...arr, duration]);
      else if (segmentTypeRef.current === "encore") setEncoreSegments((arr) => [...arr, duration]);
    }
    if (currentSongId !== null) {
      const song = sortedSongsRef.current.find((s) => s.id === currentSongId);
      if (song) {
        segmentStartAtRef.current = now;
        segmentTypeRef.current = song.isMC ? "mc" : song.isEncore ? "encore" : "song";
        if (concertStartAtRef.current === null) {
          stampConcertStart(now);
        }
      }
    } else {
      segmentStartAtRef.current = null;
      segmentTypeRef.current = null;
    }
  }, [currentSongId]);

  // End-concert handler: finalize current segment, then broadcast the summary to the sub-display.
  const endConcert = useCallback(() => {
    const now = Date.now();
    let finalMcSegments = [...mcSegments];
    let finalEncoreSegments = [...encoreSegments];
    if (segmentStartAtRef.current !== null && segmentTypeRef.current !== null) {
      const duration = now - segmentStartAtRef.current;
      if (segmentTypeRef.current === "mc") finalMcSegments.push(duration);
      else if (segmentTypeRef.current === "encore") finalEncoreSegments.push(duration);
      setMcSegments(finalMcSegments);
      setEncoreSegments(finalEncoreSegments);
      segmentStartAtRef.current = null;
      segmentTypeRef.current = null;
    }
    const startAt = concertStartAtRef.current;
    if (!startAt) {
      toast({ title: "コンサートがまだ始まってないよ" });
      return;
    }
    // countdown.stop() は status を idle にし、その場で "cds-countdown-idle" を
    // 撃つ。__cdsOverlayActive を state 経由の effect に任せると、その1フレームの
    // 隙に保留していた SW 自動リロードが刺さり、出したばかりのサマリーが客の前で
    // 消える。stop() より前に命令的に立てておく（effect は後から同じ値を書く）。
    (window as any).__cdsOverlayActive = true;
    countdown.stop();
    setCurrentSongId(null);
    const totalMs = now - startAt;
    const fmt = (ms: number) => {
      const d = new Date(ms);
      return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
    };
    // Show date stamp — dated by the concert START (matters for shows that roll past midnight).
    const dateFmt = (ms: number) => {
      const d = new Date(ms);
      const y = d.getFullYear();
      const mo = String(d.getMonth() + 1).padStart(2, "0");
      const da = String(d.getDate()).padStart(2, "0");
      const dows = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
      return `${y}.${mo}.${da} (${dows[d.getDay()]})`;
    };
    setSummaryActive(true);
    const summaryPayload = {
      formattedTime: "--:--",
      status: "idle" as const,
      progress: 0,
      remainingSeconds: 0,
      showConcertSummary: true,
      summaryTotalMs: totalMs,
      summaryMcSegments: finalMcSegments,
      summaryEncoreSegments: finalEncoreSegments,
      summaryStartTime: fmt(startAt),
      summaryEndTime: fmt(now),
      summaryDate: dateFmt(startAt),
      summaryConcertTitle: activeSetlist?.name || "",
    };
    lastSummaryPayloadRef.current = summaryPayload;
    broadcast(summaryPayload);
    toast({ title: "End of Show", description: "サマリーをサブディスプレイに表示中" });
  }, [mcSegments, encoreSegments, broadcast, countdown, toast, activeSetlist?.name]);

  const resetConcertTracking = useCallback(() => {
    // 演奏中（走行・一時停止・曲間）にリセットされたら、集計の基点は「今」に
    // 打ち直す。null にすると TOTAL TIME が 00:00 のまま死に、RESET ボタンも
    // disabled になって次の曲まで復帰しない。
    const live = countdown.status !== "idle";
    stampConcertStart(live ? Date.now() : null);
    segmentStartAtRef.current = live ? Date.now() : null;
    segmentTypeRef.current = live ? segmentTypeRef.current : null;
    setMcSegments([]);
    setEncoreSegments([]);
    setSummaryActive(false);
    // サマリーを消す broadcast は「サマリーが出ている時」だけ。無条件に送ると
    // 曲の再生中/一時停止中に押した瞬間、LED が曲名なしの「--:--」待機画面に
    // 落ちる（一時停止・曲間は次の操作まで戻らない）。
    if (summaryActive) {
      broadcast({
        formattedTime: "--:--",
        status: "idle",
        progress: 0,
        remainingSeconds: 0,
        showConcertSummary: false,
        summaryTotalMs: 0,
        summaryMcSegments: [],
        summaryEncoreSegments: [],
        summaryStartTime: "",
        summaryEndTime: "",
        summaryDate: "",
        summaryConcertTitle: "",
      });
    }
  }, [broadcast, summaryActive, countdown.status, stampConcertStart]);

  const startSong = useCallback(
    (index: number) => {
      if (index < 0 || index >= sortedSongs.length) return;
      if (stopEventInfoRef.current) {
        stopEventInfoRef.current();
      }
      const song = sortedSongs[index];
      // END row → trigger the concert-end summary instead of starting a countdown.
      if ((song as any).isEnd) {
        endConcert();
        return;
      }

      // === AUTO-RESET on top-of-setlist song (unconditional) ===
      // Per Director request: ANY play of the topmost row in the setlist is the
      // start of a fresh concert — whether triggered by a click, a MIDI note-on,
      // first-time-from-null, transition-from-another-song, or re-click of the
      // same song already current. Drop everything and stamp now as the new
      // start time. The previous version only fired in the 'same song re-click'
      // branch and relied on the segment-tracking useEffect to handle the
      // transition case, which left a window for the reset to be skipped if
      // the useEffect didn't fire as expected (e.g. PWA running stale code).
      // This unconditional path is the simplest possible rule: 'first song
      // played → reset, full stop'.
      const isFirstSong = sortedSongs[0]?.id === song.id;
      if (isFirstSong) {
        const now = Date.now();
        stampConcertStart(now);
        segmentStartAtRef.current = now;
        segmentTypeRef.current = song.isMC ? "mc" : song.isEncore ? "encore" : "song";
        setMcSegments([]);
        setEncoreSegments([]);
        setSummaryActive(false);
      }

      // If the director starts a song after an End-of-Show summary, clear it so the
      // countdown display takes over again.
      if (summaryActive) setSummaryActive(false);
      // 戻し終わる前に次の曲の合図が来たら、そちらを優先する
      setResume(null);
      setCurrentSongId(song.id);
      setLiveTitleOverrides(null);
      setLiveDurationOverride(null);
      if (song.isMC || song.isEncore || song.xTime) {
        countdown.startCountUp();
      } else {
        const dur = (liveDurationOverride?.songId === song.id && liveDurationOverride.durationSeconds > 0)
          ? liveDurationOverride.durationSeconds
          : song.durationSeconds;
        countdown.start(dur);
      }
    },
    [sortedSongs, countdown, liveDurationOverride, summaryActive, endConcert, currentSongId],
  );

  const nextSong = useCallback(() => {
    const next = currentSongIndex + 1;
    if (next < sortedSongs.length) {
      startSong(next);
    }
  }, [currentSongIndex, sortedSongs.length, startSong]);

  const stopSong = useCallback(() => {
    countdown.stop();
    setCurrentSongId(null);
    setLiveTitleOverrides(null);
    setLiveDurationOverride(null);
  }, [countdown]);

  const handleMidiNoteOn = useCallback(
    (note: number, _velocity: number, channel: number) => {
      // C1: 編集モード（SET LIST）やモーダル表示中は MIDI で曲を始動しない。
      // リハ中にセトリ編集していて卓から信号が来ると裏でショーが進行し、
      // 公演集計（開始時刻・MC履歴）が黙って消される事故があった。
      // ただし本番の途中で出力窓だけが消えた時は、続きの曲を取りこぼさない。
      if (!outputOpen && !(outputLost && countdown.status !== "idle")) return;
      if (excelImportSheets) return;
      const matchedIndex = sortedSongs.findIndex(
        (song) =>
          song.midiNote === note &&
          (song.midiChannel === null || song.midiChannel === undefined || song.midiChannel === channel),
      );
      if (matchedIndex >= 0) {
        startSong(matchedIndex);
      }
    },
    [sortedSongs, startSong, outputOpen, outputLost, countdown.status, excelImportSheets],
  );

  useEffect(() => {
    midiNoteOnRef.current = handleMidiNoteOn;
  }, [handleMidiNoteOn]);

  // C2: 同じ MIDI ノート（同チャンネル扱い）が複数曲に割り当てられたら警告。
  // 先にある曲が常に勝つため、終盤でそのノートを叩くと前の曲へ巻き戻る事故になる。
  const lastMidiDupWarnRef = useRef("");
  useEffect(() => {
    const seen: Song[] = [];
    const dups: string[] = [];
    for (const s of sortedSongs) {
      if (s.midiNote == null) continue;
      // チャンネル指定なしの曲は、どのチャンネルの曲ともぶつかる
      const prev = seen.find((p) => p.midiNote === s.midiNote &&
        (p.midiChannel == null || s.midiChannel == null || p.midiChannel === s.midiChannel));
      if (prev) dups.push(`Note ${s.midiNote}: 「${prev.title}」と「${s.title}」`);
      else seen.push(s);
    }
    const sig = dups.join("|");
    if (sig && sig !== lastMidiDupWarnRef.current) {
      toast({
        title: "MIDI ノートが重複しています",
        description: `${dups[0]}${dups.length > 1 ? ` 他${dups.length - 1}件` : ""} — 先にある曲が優先されます`,
        variant: "destructive",
      });
    }
    lastMidiDupWarnRef.current = sig;
  }, [sortedSongs, toast]);

  // D12: 押しっぱなし中に cue が削除された場合など、存在しない cue id を
  // 掴んだままにしない（Firebase / broadcast に死んだ id が残り続けるのを防ぐ）。
  useEffect(() => {
    if (activeCueId != null && !cues.some((c) => c.id === activeCueId)) {
      setActiveCueId(null);
    }
  }, [cues, activeCueId]);

  const currentSong = currentSongIndex >= 0 ? sortedSongs[currentSongIndex] : null;
  const prevSong = currentSongIndex > 0 ? sortedSongs[currentSongIndex - 1] : null;
  const hasNextSong = currentSongIndex >= 0 && currentSongIndex < sortedSongs.length - 1;
  const nextSongData = hasNextSong ? sortedSongs[currentSongIndex + 1] : null;
  const nextDisplayTitle = (currentSong?.isMC || currentSong?.isEncore ? null : currentSong?.nextTitle) || nextSongData?.title;

  const isIdle = countdown.status === "idle" || countdown.status === "finished";

  const activeSong = currentSong;
  const activeIndex = currentSongIndex;
  const nextSongOfActive = activeIndex >= 0 && activeIndex < sortedSongs.length - 1
    ? sortedSongs[activeIndex + 1] : null;

  const liveTitle = (activeSong && liveTitleOverrides?.songId === activeSong.id) ? liveTitleOverrides.title : null;
  const liveNextTitle = (activeSong && liveTitleOverrides?.songId === activeSong.id) ? liveTitleOverrides.nextTitle : null;

  const activeSongIsMC = currentSong?.isMC === true;
  const activeSongIsEncore = currentSong?.isEncore === true;
  const displaySongTitle = (() => {
    if (activeSongIsMC || activeSongIsEncore) return "";
    if (liveTitle !== null && liveTitle !== undefined) return liveTitle;
    return currentSong?.title || "";
  })();
  // D8: artist は /output が描画しないため broadcast から除去（死にコード整理）

  const rawNextTitle = nextDisplayTitle;
  const displayNextTitle = (() => {
    if (liveNextTitle !== null && liveNextTitle !== undefined) {
      return liveNextTitle || nextSongOfActive?.title;
    }
    if (nextSongOfActive && liveTitleOverrides?.songId === nextSongOfActive.id) {
      return liveTitleOverrides.title;
    }
    return rawNextTitle;
  })();

  const displayTime = countdown.formattedTime;
  const displayStatus = countdown.status;
  const displayIsEvent = activeSong?.isEvent ?? false;
  const displayXTime = activeSong?.xTime ?? false;
  const displayIsMC = activeSong?.isMC ?? false;
  const displayIsEncore = activeSong?.isEncore ?? false;
  const displayMcTarget = (displayIsMC || displayIsEncore) && activeSong ? activeSong.durationSeconds : 0;

  // Push the live show state to Firebase /cds/now so SCHEDULE STUDIO's
  // phone-staff / phone-artist NOW tab can mirror the countdown without
  // holding a copy of CDS. Only writes on transitions (start / pause /
  // resume / song change / category change / cue press) — the consumer
  // reconstructs the live remaining from updatedAt.
  //
  // Phase 1: /output 表示の主要情報をすべて転送:
  //   - 現在曲 / 次曲
  //   - カテゴリ flag (MC / SE / ENCORE / X-TIME)
  //   - 押下中の cue (HOLD! / GO! 等) の label + color
  const currentSongForBroadcast = currentSongIndex >= 0 ? sortedSongs[currentSongIndex] : null;
  const activeCueForBroadcast = activeCueId != null ? cues.find((c) => c.id === activeCueId) ?? null : null;
  useFirebaseNow({
    status: countdown.status,
    remainingSeconds: countdown.remainingSeconds,
    totalSeconds: countdown.totalSeconds,
    isCountUp: countdown.isCountUp,
    elapsedSeconds: countdown.elapsedSeconds,
    mcTargetSeconds: displayMcTarget,
    activeSongId: currentSongId,
    songTitle: currentSongForBroadcast?.title ?? null,
    nextSongTitle: displayNextTitle ?? null,
    isMC: !!displayIsMC,
    isEvent: !!displayIsEvent,
    isEncore: !!displayIsEncore,
    xTime: !!displayXTime,
    activeCueId: activeCueId,
    activeCue: activeCueForBroadcast ? {
      label: activeCueForBroadcast.label,
      color: activeCueForBroadcast.color,
      textColor: activeCueForBroadcast.textColor ?? null,
      blink: activeCueForBroadcast.blink,
      blinkSpeed: activeCueForBroadcast.blinkSpeed,
    } : null,
  });

  const subTimerTotal = activeSong?.subTimerSeconds ?? 0;
  const subTimerStartOffset = (() => {
    if (!activeSong?.subTimerTimeRange) return 0;
    const r = parseStartEndFromRange(activeSong.subTimerTimeRange);
    if (!r.start) return 0;
    const subIN = parseDuration(r.start);
    if (subIN === null) return 0;
    const songRange = parseStartEndFromRange(activeSong.timeRange);
    const songStart = songRange.start ? parseDuration(songRange.start) : null;
    if (songStart !== null) {
      return Math.max(0, subIN - songStart);
    }
    return subIN;
  })();
  const subTimerActive = subTimerTotal > 0 && (subTimerStartOffset === 0 || countdown.elapsedSeconds >= subTimerStartOffset);
  const subTimerElapsed = Math.max(0, countdown.elapsedSeconds - subTimerStartOffset);
  const subTimerRemaining = subTimerTotal > 0
    ? Math.max(0, subTimerTotal - subTimerElapsed)
    : 0;
  const subTimerMin = Math.floor(Math.ceil(subTimerRemaining) / 60);
  const subTimerSec = Math.ceil(subTimerRemaining) % 60;
  const subTimerFormatted = subTimerTotal > 0
    ? `${subTimerMin.toString().padStart(2, "0")}:${subTimerSec.toString().padStart(2, "0")}`
    : "";

  // END SHOW サマリー / EVENT INFO は idle でも客に見えている——「ショー進行中」として
  // SW 自動リロード保留(main.tsx)と beforeunload の窓保護(use-countdown-broadcast)に
  // 伝える姉妹フラグ。__cdsActive（カウントダウン status 由来）の意味は変えない。
  useEffect(() => {
    (window as any).__cdsOverlayActive = summaryActive || showEventInfoOnPrimary;
    return () => { (window as any).__cdsOverlayActive = false; };
  }, [summaryActive, showEventInfoOnPrimary]);

  // サマリー表示中の cue（HOLD!/GO!）も LED に届ける。下のメイン broadcast effect は
  // summaryActive 中 early-return するため、サマリー state ごと cue を載せて再送する
  // （受信側は state を丸ごと置換するので cue 単独では送れない）。
  useEffect(() => {
    if (!outputOpen || !summaryActive) return;
    const base = lastSummaryPayloadRef.current;
    if (!base) return;
    broadcast({
      ...base,
      activeCueId,
      activeCue: activeCueId != null ? (cues.find((c) => c.id === activeCueId) ?? null) : null,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCueId]);

  useEffect(() => {
    if (!outputOpen || showEventInfoOnPrimary) return;
    // Don't overwrite the End-of-Show summary that we're intentionally displaying.
    if (summaryActive) return;
    // 続きから戻し終わるまで、空の画面を舞台袖に送らない
    if (resume) return;
    broadcast({
      formattedTime: displayTime,
      status: displayStatus,
      progress: countdown.progress,
      songTitle: displaySongTitle || undefined,
      nextSongTitle: displayNextTitle,
      remainingSeconds: countdown.remainingSeconds,
      isEvent: displayIsEvent,
      xTime: displayXTime,
      isMC: displayIsMC,
      isEncore: displayIsEncore,
      isCountUp: countdown.isCountUp,
      elapsedSeconds: countdown.elapsedSeconds,
      mcTargetSeconds: displayMcTarget,
      subTimerSeconds: subTimerTotal,
      subTimerRemaining,
      subTimerFormatted,
      subTimerActive,
      // Press-and-hold key cues — included in every broadcast so the receiver
      // immediately reflects the latest hold state (true while held, false on release).
      // v73: id だけでなく cue 実体も同梱（受け手が id 逆引きに依存しないように）。
      activeCueId,
      activeCue: activeCueId != null ? (cues.find((c) => c.id === activeCueId) ?? null) : null,
    });
  }, [broadcast, resume, outputOpen, showEventInfoOnPrimary, summaryActive, displayTime, displayStatus, countdown.progress, countdown.remainingSeconds, displaySongTitle, displayNextTitle, displayIsEvent, displayXTime, displayIsMC, displayIsEncore, countdown.isCountUp, countdown.elapsedSeconds, displayMcTarget, subTimerTotal, subTimerRemaining, subTimerFormatted, subTimerActive, activeCueId, cues]);

  const createSetlist = useCreateSetlist();
  const activateSetlist = useActivateSetlist();
  const deleteSetlist = useDeleteSetlist();
  const updateSetlist = useUpdateSetlist();
  const addSong = useCreateSong();
  const updateSongMutation = useUpdateSong();
  const reorderSongs = useReorderSongs();

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 5 } })
  );

  const handleNextTitleCommit = useCallback((_songIndex: number, _nextTitleValue: string | null) => {
  }, []);

  const handleDragEnd = useCallback((event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id || !activeSetlist) return;
    const oldIndex = sortedSongs.findIndex((s) => s.id === active.id);
    const newIndex = sortedSongs.findIndex((s) => s.id === over.id);
    if (oldIndex === -1 || newIndex === -1) return;
    const newOrder = arrayMove(sortedSongs, oldIndex, newIndex);
    reorderSongs.mutate({
      setlistId: activeSetlist.id,
      songIds: newOrder.map((s) => s.id),
    });
  }, [activeSetlist, sortedSongs, reorderSongs, updateSongMutation]);

  const [isDragOver, setIsDragOver] = useState(false);

  const processDroppedFile = useCallback(async (file: File) => {
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      // D5: 名前が無い .scd はファイル名で代用（本番画面側と基準を統一）
      if (!Array.isArray(data.songs)) {
        toast({ title: "Invalid file", variant: "destructive" });
        return;
      }
      if (!activeSetlist) return;
      const importName = data.name || file.name.replace(/\.(scd|json)$/i, "");
      const confirmed = await askConfirm(
        `「${importName}」をインポートしますか？\n現在のセットリストのデータは上書きされます。`
      );
      if (!confirmed) return;
      // Snapshot BEFORE the destructive replace so Cmd+Z can undo a wrong
      // .scd drop. Without this the director loses an entire show in
      // one click with no recovery path.
      await undoManager.pushSnapshot(activeSetlist.id, "Import .scd");
      const songsData = data.songs.map((s: any) => ({
        ...normalizeSongForImport(s),
        orderIndex: 0,
      }));
      await localDB.replaceSetlistSongs(activeSetlist.id, importName, songsData, {
        doorOpen: typeof data.doorOpen === "string" ? data.doorOpen : null,
        showTime: typeof data.showTime === "string" ? data.showTime : null,
        rehearsal: typeof data.rehearsal === "string" ? data.rehearsal : null,
        description: typeof data.description === "string" ? data.description : null,
      });
      queryClient.invalidateQueries({ queryKey: ["setlists"] });
      queryClient.invalidateQueries({ queryKey: ["songs", activeSetlist.id] });
      toast({ title: "Imported", description: `${importName} (${data.songs.length} songs)` });
    } catch {
      toast({ title: "Error", description: "Failed to read file", variant: "destructive" });
    }
  }, [toast, activeSetlist]);

  // SheetJS bundled via dynamic import — Vite splits it into its own
  // chunk so the everyday flow (no Excel drop) doesn't pay the cost.
  // Bundled (vs the old CDN script tag) works offline once the PWA is
  // installed and removes the CDN-trust + integrity-check dance.
  const loadXLSX = useCallback(async () => {
    const mod = await import("xlsx");
    return (mod as any).default ?? mod;
  }, []);

  // Read every sheet of the dropped Excel/CSV and hand them to the
  // ExcelImportModal so the director can pick sheet / column mappings.
  // Auto-detection lives inside the modal; this function only parses.
  const processDroppedExcel = useCallback(async (file: File) => {
    // eslint-disable-next-line no-console
    console.log("[CDS xlsx] processDroppedExcel start, activeSetlist:", activeSetlist?.id ?? "(none)");
    if (!activeSetlist) {
      toast({ title: "セットリストがありません", description: "先にセットリストを作成してください", variant: "destructive" });
      return;
    }
    try {
      // eslint-disable-next-line no-console
      console.log("[CDS xlsx] loading SheetJS from CDN...");
      const XLSX = await loadXLSX();
      // eslint-disable-next-line no-console
      console.log("[CDS xlsx] SheetJS loaded, parsing buffer...");
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(new Uint8Array(buf), { type: "array" });
      // eslint-disable-next-line no-console
      console.log("[CDS xlsx] workbook sheets:", wb.SheetNames);

      // Excel で非表示にしてあるシート（Hidden=1 hidden, 2=very hidden）は
      // director が「進行表として使わない」と意思表示しているので除外する。
      // 1 ページ目に紛れているとそれを既定で読み込んでしまう問題があった。
      // wb.Workbook は xlsx 形式でだけ存在し、CSV や旧 xls では undefined。
      // その場合は sheetMeta が空になり、全シートが visible として扱われる。
      const sheetMeta: any[] = wb.Workbook?.Sheets ?? [];
      const isHidden = (name: string) => {
        const meta = sheetMeta.find((s: any) => s?.name === name);
        return meta?.Hidden === 1 || meta?.Hidden === 2;
      };
      const hiddenNames = wb.SheetNames.filter((n: string) => isHidden(n));
      const visibleSheetNames = wb.SheetNames.filter((n: string) => !isHidden(n));
      if (hiddenNames.length > 0) {
        // eslint-disable-next-line no-console
        console.log("[CDS xlsx] hidden sheets skipped:", hiddenNames);
      }
      if (visibleSheetNames.length === 0) {
        toast({
          title: "シートが全部非表示です",
          description: `${wb.SheetNames.length} シートすべてが Excel で非表示設定になっています`,
          variant: "destructive",
        });
        return;
      }

      const parsed = visibleSheetNames.map((name: string) => {
        const sheet = wb.Sheets[name];
        // raw: false makes SheetJS hand back formatted strings instead of
        // raw values, so an Excel time cell like 0:04:12 arrives as the
        // string "0:04:12" instead of the underlying float 0.00292...
        // The import-modal's time-detection then works on real-world
        // progress-sheet exports without extra casting.
        const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, blankrows: false, defval: null, raw: false }) as any[][];
        return { name, rows };
      }).filter((s: { name: string; rows: any[][] }) => s.rows.length > 0);
      // eslint-disable-next-line no-console
      console.log("[CDS xlsx] parsed sheets:", parsed.map((s: { name: string; rows: any[][] }) => `${s.name}(${s.rows.length})`));
      if (parsed.length === 0) {
        toast({ title: "Empty file", description: "データが入っているシートが見つかりません", variant: "destructive" });
        return;
      }
      // eslint-disable-next-line no-console
      console.log("[CDS xlsx] opening modal");
      setExcelImportSheets(parsed);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error("[CDS xlsx] Excel parse failed:", err);
      toast({ title: "Excel ファイルを読めませんでした", description: String((err as any)?.message || err), variant: "destructive" });
    }
  }, [toast, activeSetlist, loadXLSX]);

  // Bulk-add the rows the director confirmed in the import modal.
  const handleExcelImportConfirm = useCallback(async (importRows: ImportRow[]) => {
    if (!activeSetlist) return;

    // What to pre-fill into the "next" column (the right-side label shown
    // during the show). Use the next row's actual title when it has one;
    // otherwise fall back to the category label so the right column isn't
    // a confusing blank for MC / EVENT / ENCORE / END rows.
    // Director can freely edit afterwards — this is only a first pass.
    const nextLabel = (row: ImportRow | undefined): string | null => {
      if (!row) return null;
      const t = (row.title || "").trim();
      if (t) return t;
      if (row.isMC) return "MC";
      if (row.isEvent) return "EVENT";
      if (row.isEncore) return "ENCORE";
      if (row.isEnd) return "END";
      return null;
    };

    // C3: 取り込み全体を Cmd+Z 1回で戻せるよう、控えは先頭で1枚だけ取り、
    // 行ごとの自動控え（useCreateSong の pushSnapshot）はスキップする。
    await undoManager.pushSnapshot(activeSetlist.id, "Excel 取り込み");
    const baseOrder = sortedSongs.length;
    for (let i = 0; i < importRows.length; i++) {
      const r = importRows[i];
      undoManager.skipNextSnapshot();
      await addSong.mutateAsync({
        setlistId: activeSetlist.id,
        title: r.title,
        nextTitle: nextLabel(importRows[i + 1]),
        artist: null,
        durationSeconds: r.durationSeconds || 0,
        orderIndex: baseOrder + i,
        midiNote: null,
        midiChannel: null,
        timeRange: null,
        isEvent: r.isEvent,
        isMC: r.isMC,
        xTime: false,
        isEncore: r.isEncore,
        isEnd: r.isEnd,
        subTimerSeconds: 0,
        subTimerTimeRange: null,
      });
    }
    queryClient.invalidateQueries({ queryKey: ["songs", activeSetlist.id] });
    toast({ title: "Imported", description: `${importRows.length} 曲を追加しました` });
    setExcelImportSheets(null);
  }, [activeSetlist, sortedSongs.length, addSong, toast]);

  const handleFileDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    // Diagnostic logging — keep until the import flow is confirmed reliable
    // across the director's various 進行表 layouts. Strips out once we've
    // verified live drops actually reach this handler.
    // eslint-disable-next-line no-console
    console.log("[CDS drop] event fired, files:", e.dataTransfer?.files?.length ?? 0);
    const file = e.dataTransfer.files[0];
    if (!file) {
      // eslint-disable-next-line no-console
      console.warn("[CDS drop] no file in dataTransfer");
      toast({ title: "ファイルが認識できません", description: "もう一度ドロップしてみてください", variant: "destructive" });
      return;
    }
    const name = file.name.toLowerCase();
    // eslint-disable-next-line no-console
    console.log("[CDS drop] file:", file.name, "size:", file.size, "type:", file.type);
    if (name.endsWith(".json") || name.endsWith(".scd")) {
      // eslint-disable-next-line no-console
      console.log("[CDS drop] routing to processDroppedFile (JSON/SCD)");
      processDroppedFile(file);
    } else if (name.endsWith(".xlsx") || name.endsWith(".xls") || name.endsWith(".csv")) {
      // eslint-disable-next-line no-console
      console.log("[CDS drop] routing to processDroppedExcel");
      processDroppedExcel(file);
    } else {
      // eslint-disable-next-line no-console
      console.warn("[CDS drop] unsupported extension:", name);
      toast({ title: "Invalid file", description: ".json / .scd / .xlsx / .csv が対応 (received: " + name + ")", variant: "destructive" });
    }
  }, [processDroppedFile, processDroppedExcel, toast]);

  const handleFileDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(true);
  }, []);

  const handleFileDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
  }, []);

  const [concertName, setConcertName] = useState("");
  const [doorOpenValue, setDoorOpenValue] = useState("");
  const [showTimeValue, setShowTimeValue] = useState("");
  const [rehearsalValue, setRehearsalValue] = useState("");
  const concertNameFocusedRef = useRef(false);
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
    if (activeSetlist && !concertNameFocusedRef.current) {
      setConcertName(activeSetlist.name);
    }
    if (activeSetlist && !doorOpenFocusedRef.current) {
      setDoorOpenValue(activeSetlist.doorOpen || "");
    }
    if (activeSetlist && !showTimeFocusedRef.current) {
      setShowTimeValue(activeSetlist.showTime || "");
    }
    if (activeSetlist && !rehearsalFocusedRef.current) {
      setRehearsalValue(activeSetlist.rehearsal || "");
    }
  }, [activeSetlist?.id, activeSetlist?.name, activeSetlist?.doorOpen, activeSetlist?.showTime, activeSetlist?.rehearsal]);

  const commitConcertName = () => {
    concertNameFocusedRef.current = false;
    if (!activeSetlist) return;
    const trimmed = concertName.trim();
    if (trimmed && trimmed !== activeSetlist.name) {
      updateSetlist.mutate({ id: activeSetlist.id, data: { name: trimmed } });
    } else {
      setConcertName(activeSetlist.name);
    }
  };

  const commitDoorOpen = () => {
    doorOpenFocusedRef.current = false;
    if (!activeSetlist) return;
    const val = filterTimeInput(doorOpenValue).trim();
    setDoorOpenValue(val);
    if (val !== (activeSetlist.doorOpen || "")) {
      updateSetlist.mutate({ id: activeSetlist.id, data: { doorOpen: val || null } });
    }
  };

  const commitShowTime = () => {
    showTimeFocusedRef.current = false;
    if (!activeSetlist) return;
    const val = filterTimeInput(showTimeValue).trim();
    setShowTimeValue(val);
    if (val !== (activeSetlist.showTime || "")) {
      updateSetlist.mutate({ id: activeSetlist.id, data: { showTime: val || null } });
    }
  };

  const commitRehearsal = () => {
    rehearsalFocusedRef.current = false;
    if (!activeSetlist) return;
    const val = filterTimeInput(rehearsalValue).trim();
    setRehearsalValue(val);
    if (val !== (activeSetlist.rehearsal || "")) {
      updateSetlist.mutate({ id: activeSetlist.id, data: { rehearsal: val || null } });
    }
  };

  const manageScrollRef = useRef<HTMLDivElement>(null);
  const pendingScrollIndexRef = useRef<number | null>(null);

  useEffect(() => {
    if (pendingScrollIndexRef.current !== null && sortedSongs.length > 0) {
      const targetIndex = pendingScrollIndexRef.current;
      pendingScrollIndexRef.current = null;
      requestAnimationFrame(() => {
        const container = manageScrollRef.current;
        if (!container) return;
        const rows = container.querySelectorAll("[data-song-row]");
        const targetRow = rows[targetIndex] as HTMLElement | undefined;
        if (targetRow) {
          targetRow.scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
      });
    }
  }, [sortedSongs]);

  const handleAddSongAt = useCallback((afterIndex: number) => {
    if (!activeSetlist) return;
    pendingScrollIndexRef.current = afterIndex + 1;
    addSong.mutate({
      setlistId: activeSetlist.id,
      title: "",
      nextTitle: null,
      artist: null,
      durationSeconds: 0,
      orderIndex: afterIndex + 1,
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
  }, [activeSetlist, addSong]);

  const handleAddEventAt = useCallback((afterIndex: number) => {
    if (!activeSetlist) return;
    pendingScrollIndexRef.current = afterIndex + 1;
    addSong.mutate({
      setlistId: activeSetlist.id,
      title: "",
      nextTitle: null,
      artist: null,
      durationSeconds: 0,
      orderIndex: afterIndex + 1,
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
  }, [activeSetlist, addSong]);

  const handleAddMCAt = useCallback((afterIndex: number) => {
    if (!activeSetlist) return;
    pendingScrollIndexRef.current = afterIndex + 1;
    addSong.mutate({
      setlistId: activeSetlist.id,
      title: "MC",
      nextTitle: null,
      artist: null,
      durationSeconds: 0,
      orderIndex: afterIndex + 1,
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
  }, [activeSetlist, addSong]);

  const handleAddEncoreAt = useCallback((afterIndex: number) => {
    if (!activeSetlist) return;
    pendingScrollIndexRef.current = afterIndex + 1;
    addSong.mutate({
      setlistId: activeSetlist.id,
      title: "ENCORE",
      nextTitle: null,
      artist: null,
      durationSeconds: 0,
      orderIndex: afterIndex + 1,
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
  }, [activeSetlist, addSong]);

  const handleAddEndAt = useCallback((afterIndex: number) => {
    if (!activeSetlist) return;
    pendingScrollIndexRef.current = afterIndex + 1;
    addSong.mutate({
      setlistId: activeSetlist.id,
      title: "END",
      nextTitle: null,
      artist: null,
      durationSeconds: 0,
      orderIndex: afterIndex + 1,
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
  }, [activeSetlist, addSong]);

  // 矢印や New で開いた公演を「今の公演」として覚える。以前は覚えて
  // いなかったので、開き直すと前の公演に戻り、その曲順で MIDI を受けていた。
  const openSetlist = (id: number) => {
    setSelectedSetlistId(id);
    activateSetlist.mutate(id);
  };

  const handleNewConcert = () => {
    createSetlist.mutate({ name: "New Concert", isActive: false }, {
      onSuccess: (newSetlist) => {
        openSetlist(newSetlist.id);
      },
    });
  };

  const handleDeleteConcert = async () => {
    if (!activeSetlist) return;
    const songCount = sortedSongs.length;
    const name = activeSetlist.name || "(無題)";
    const confirmed = await askConfirm(
      `「${name}」を本当に削除しますか？\n\n含まれる ${songCount} 曲もまとめて消えます。この操作は元に戻せません。`
    );
    if (!confirmed) return;
    deleteSetlist.mutate(activeSetlist.id, {
      onSuccess: () => {
        setSelectedSetlistId(null);
        toast({ title: "Deleted" });
      },
    });
  };

  const handleExport = useCallback(async () => {
    if (!activeSetlist) return;
    const data = {
      name: activeSetlist.name,
      description: activeSetlist.description,
      doorOpen: activeSetlist.doorOpen ?? null,
      showTime: activeSetlist.showTime ?? null,
      rehearsal: activeSetlist.rehearsal ?? null,
      songs: sortedSongs.map(serializeSongForExport),
    };
    const safeName = activeSetlist.name.replace(/[^a-zA-Z0-9\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF _-]/g, "") || "setlist";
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

    const blob = new Blob([jsonStr], { type: "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${safeName}.scd`;
    a.click();
    // Defer revocation until after the browser has actually started the download.
    // Revoking immediately after click() can race the download in some browsers
    // (notably older Safari) and produce a 0-byte file.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast({ title: "Saved", description: `${safeName}.scd` });
  }, [activeSetlist, sortedSongs, toast]);

  const handleImport = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    processDroppedFile(file);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }, [processDroppedFile]);

  const currentSetlistIndex = setlists.findIndex((s) => s.id === activeSetlist?.id);

  const goToPrevSetlist = () => {
    if (currentSetlistIndex > 0) {
      openSetlist(setlists[currentSetlistIndex - 1].id);
    }
  };

  const goToNextSetlist = () => {
    if (currentSetlistIndex < setlists.length - 1) {
      openSetlist(setlists[currentSetlistIndex + 1].id);
    }
  };

  if (outputOpen) {
    return (
      <div
        className="relative flex flex-col h-full w-full bg-[#0a0a0a] overflow-hidden"
        data-testid="show-page"
        onDrop={handleFileDrop}
        onDragOver={handleFileDragOver}
        onDragLeave={handleFileDragLeave}
      >
        <div className="flex-1 min-h-0 overflow-hidden w-full">
          <PerformanceEditor
            songs={sortedSongs}
            setlist={activeSetlist || null}
            currentSongIndex={currentSongIndex}
            formattedTime={displayTime}
            status={displayStatus}
            progress={countdown.progress}
            songTitle={displaySongTitle}
            nextSongTitle={displayNextTitle}
            remainingSeconds={countdown.remainingSeconds}
            countdownStatus={countdown.status}
            onPause={countdown.pause}
            onResume={countdown.resume}
            onStop={stopSong}
            onNext={nextSong}
            onStartSong={startSong}
            isMC={displayIsMC}
            isEncore={displayIsEncore}
            isCountUp={countdown.isCountUp}
            elapsedSeconds={countdown.elapsedSeconds}
            onLiveTitleChange={(songId, title, nextTitle) => setLiveTitleOverrides({ songId, title, nextTitle })}
            onLiveDurationChange={(songId, dur) => {
              if (dur !== null && dur > 0) {
                setLiveDurationOverride({ songId, durationSeconds: dur });
              } else {
                setLiveDurationOverride(null);
              }
            }}
            hasNextSong={hasNextSong}
            isIdle={isIdle}
            isEvent={displayIsEvent}
            xTime={displayXTime}
            lastMidiMessage={midi.lastMessage}
            midiEnabled={midi.enabled}
            onToggleMidi={() => midi.setEnabled(!midi.enabled)}
            onShowEventInfoChange={setShowEventInfoOnPrimary}
            stopEventInfoRef={stopEventInfoRef}
            subTimerFormatted={subTimerFormatted}
            subTimerRemaining={subTimerRemaining}
            subTimerSeconds={subTimerTotal}
            subTimerActive={subTimerActive}
            onEndConcert={endConcert}
            onResetConcertTracking={resetConcertTracking}
            concertStartAt={concertStartAt}
            summaryActive={summaryActive}
            activeCueId={activeCueId}
            cues={cues}
            onCueButtonDown={(id) => setActiveCueId(id)}
            onCueButtonUp={() => setActiveCueId(null)}
            onOpenCueManager={() => setCueManagerOpen(true)}
          />
        </div>
        <CueManagerModal open={cueManagerOpen} onClose={() => setCueManagerOpen(false)} />
        <ExcelImportModal
          open={excelImportSheets !== null}
          sheets={excelImportSheets || []}
          onCancel={() => setExcelImportSheets(null)}
          onConfirm={handleExcelImportConfirm}
        />
      </div>
    );
  }

  return (
    <div
      className="h-full flex flex-col relative pt-8"
      style={{
        fontFamily: UI_FONT,
        background: "#0a0a0a", // warm gray canvas; header strip (deep black) creates contrast
      }}
      onDrop={handleFileDrop}
      onDragOver={handleFileDragOver}
      onDragLeave={handleFileDragLeave}
      data-testid="manage-page"
    >
      {isDragOver && (
        <div
          className="absolute inset-0 z-50 flex items-center justify-center pointer-events-none"
          style={{
            background: "rgba(100,100,90,0.06)",
            border: "3px dashed #2c2a27",
            borderRadius: "3px",
          }}
        >
          <div
            className="text-lg font-bold tracking-wider uppercase"
            style={{ color: "#a8a8a0" }}
          >
            Drop to Import
          </div>
        </div>
      )}
      {/* Sticky header zone */}
      <div className="shrink-0">
        {/* Header */}
        <header
          className="px-3 py-2"
          style={{
            borderBottom: "1px solid #2c2a27",
            background: "#0a0a0a",
          }}
        >
          <div className="flex items-center gap-1.5 flex-wrap max-w-7xl mx-auto">
            <input
              ref={fileInputRef}
              type="file"
              accept=".scd,.json,application/json"
              onChange={handleImport}
              className="hidden"
              data-testid="input-import-file"
            />
            <button
              className="flex items-center justify-center gap-1.5 rounded-sm font-semibold uppercase transition-all duration-200"
              style={{
                fontFamily: HEADER_FONT,
                fontSize: "15px",
                letterSpacing: "0.12em",
                background: "rgba(168,168,160,0.06)",
                border: "1px solid #3a3a35",
                color: "#a8a8a0",
                width: "96px",
                height: "32px",
                boxShadow: "none",
              }}
              onClick={() => fileInputRef.current?.click()}
              data-testid="button-import-setlist"
            >
              <Upload className="w-3.5 h-3.5 shrink-0" />
              Import
            </button>
            <button
              className="flex items-center justify-center gap-1.5 rounded-sm font-semibold uppercase transition-all duration-200 disabled:opacity-30"
              style={{
                fontFamily: HEADER_FONT,
                fontSize: "15px",
                letterSpacing: "0.12em",
                background: "rgba(168,168,160,0.06)",
                border: "1px solid #3a3a35",
                color: "#a8a8a0",
                width: "96px",
                height: "32px",
                boxShadow: "none",
              }}
              onClick={handleExport}
              disabled={!activeSetlist || sortedSongs.length === 0}
              data-testid="button-export-setlist"
            >
              <Download className="w-3.5 h-3.5 shrink-0" />
              Export
            </button>
            {setlists.length > 0 && (
              <>
                <button
                  className="flex items-center justify-center gap-1.5 rounded-sm font-semibold uppercase transition-all duration-200"
                  style={{
                    fontFamily: HEADER_FONT,
                    fontSize: "15px",
                    letterSpacing: "0.12em",
                    background: "rgba(193,134,200,0.16)",
                    border: "1px solid #c186c8",
                    color: "#d4a5db",
                    width: "96px",
                    height: "32px",
                    boxShadow: "none",
                  }}
                  onClick={handleNewConcert}
                  data-testid="button-new-concert"
                >
                  <Plus className="w-3.5 h-3.5 shrink-0" />
                  New
                </button>
                <button
                  className="flex items-center justify-center gap-1.5 rounded-sm font-semibold uppercase transition-all duration-200"
                  style={{
                    fontFamily: HEADER_FONT,
                    fontSize: "15px",
                    letterSpacing: "0.12em",
                    background: "rgba(226,75,74,0.12)",
                    border: "1px solid #e24b4a",
                    color: "#f08585",
                    width: "96px",
                    height: "32px",
                    boxShadow: "none",
                  }}
                  onClick={handleDeleteConcert}
                  data-testid="button-delete-concert"
                >
                  <Trash2 className="w-3.5 h-3.5 shrink-0" />
                  Delete
                </button>
              </>
            )}
            <div className="ml-auto">
              <MidiNoteIndicator lastMessage={midi.lastMessage} />
            </div>
          </div>
        </header>

        {!loadingSetlists && setlists.length > 0 && (
          <div className="max-w-7xl mx-auto px-3 pt-4 pb-0">
            {/* Concert navigation */}
            <div className="flex items-center gap-2 mb-1">
              <button
                className="w-8 h-8 rounded-full flex items-center justify-center text-white/30 transition-all duration-200 disabled:opacity-20"
                style={{ background: "#0a0a0a", border: "1px solid #201e1c" }}
                disabled={currentSetlistIndex <= 0}
                onClick={goToPrevSetlist}
                data-testid="button-prev-setlist"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="text-xs text-white/30 tabular-nums" style={{ fontFamily: UI_FONT }}>
                {currentSetlistIndex + 1} / {setlists.length}
              </span>
              <button
                className="w-8 h-8 rounded-full flex items-center justify-center text-white/30 transition-all duration-200 disabled:opacity-20"
                style={{ background: "#0a0a0a", border: "1px solid #201e1c" }}
                disabled={currentSetlistIndex >= setlists.length - 1}
                onClick={goToNextSetlist}
                data-testid="button-next-setlist"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            {/* Inline labels above inputs — compact single-row layout */}
            <div className="flex items-baseline gap-3 mb-1" style={{ paddingRight: 260 }}>
              <span
                className="flex-1 min-w-0 text-[10px] uppercase leading-none font-bold"
                style={{ fontFamily: UI_FONT, letterSpacing: "0.12em", color: "#c186c8" }}
              >
                Concert Title
              </span>
              <span className="text-[10px] uppercase leading-none text-center whitespace-nowrap font-bold" style={{ fontFamily: UI_FONT, letterSpacing: "0.12em", color: "#a8a8a0", width: "90px", minWidth: "90px" }}>REHEARSAL</span>
              <span className="text-[10px] uppercase leading-none text-center whitespace-nowrap font-bold" style={{ fontFamily: UI_FONT, letterSpacing: "0.12em", color: "#a8a8a0", width: "90px", minWidth: "90px" }}>DOOR OPEN</span>
              <span className="text-[10px] uppercase leading-none text-center whitespace-nowrap font-bold" style={{ fontFamily: UI_FONT, letterSpacing: "0.12em", color: "#a8a8a0", width: "90px", minWidth: "90px" }}>SHOW START</span>
            </div>

            {/* Input row - all same height */}
            <div className="flex items-center gap-3 mb-3" style={{ paddingRight: 260 }}>
              <input
                type="text"
                value={concertName}
                onChange={(e) => setConcertName(e.target.value)}
                onBlur={commitConcertName}
                onCompositionStart={concertIME.onCompositionStart}
                onCompositionEnd={concertIME.onCompositionEnd}
                onKeyDown={(e) => { if (concertIME.isIME(e)) return; if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                className="flex-1 min-w-0 h-12 text-lg font-bold px-4 rounded-sm text-white focus:outline-none transition-all duration-200 placeholder:text-white/20"
                style={{
                  fontFamily: UI_FONT,
                  border: INPUT_STYLES.border,
                  background: INPUT_STYLES.background,
                }}
                onFocus={(e) => {
                  concertNameFocusedRef.current = true;
                  e.currentTarget.style.borderColor = ACCENT_COLORS.fuchsia;
                  e.currentTarget.style.boxShadow = INPUT_STYLES.glowFocused(ACCENT_COLORS.fuchsia);
                }}
                onBlurCapture={(e) => {
                  e.currentTarget.style.borderColor = INPUT_STYLES.borderBlur;
                  e.currentTarget.style.boxShadow = "none";
                }}
                placeholder="Concert Title"
                data-testid="input-concert-name"
              />
              <input
                type="text"
                className="h-12 text-sm px-3 rounded-sm text-white text-center focus:outline-none transition-all duration-200 placeholder:text-white/20"
                style={{ fontFamily: UI_FONT, width: "90px", minWidth: "90px", border: INPUT_STYLES.border, background: INPUT_STYLES.background }}
                value={rehearsalValue}
                onChange={(e) => { setRehearsalValue(imeRehearsalRef.current ? e.target.value : filterTimeInput(e.target.value)); }}
                onCompositionStart={() => { imeRehearsalRef.current = true; clearTimeout(imeRehearsalTimerRef.current); }}
                onCompositionEnd={(e) => { clearTimeout(imeRehearsalTimerRef.current); imeRehearsalTimerRef.current = setTimeout(() => { imeRehearsalRef.current = false; }, 300); setRehearsalValue(filterTimeInput((e.target as HTMLInputElement).value)); }}
                onFocus={(e) => { rehearsalFocusedRef.current = true; e.currentTarget.style.borderColor = ACCENT_COLORS.fuchsia; e.currentTarget.style.boxShadow = INPUT_STYLES.glowFocused(ACCENT_COLORS.fuchsia); }}
                onBlur={commitRehearsal}
                onBlurCapture={(e) => { e.currentTarget.style.borderColor = INPUT_STYLES.borderBlur; e.currentTarget.style.boxShadow = "none"; }}
                onKeyDown={(e) => { if (e.nativeEvent.isComposing || e.keyCode === 229 || imeRehearsalRef.current) return; if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                placeholder="00:00"
                inputMode="numeric"
                data-testid="manage-input-rehearsal"
              />
              <input
                type="text"
                className="h-12 text-sm px-3 rounded-sm text-white text-center focus:outline-none transition-all duration-200 placeholder:text-white/20"
                style={{ fontFamily: UI_FONT, width: "90px", minWidth: "90px", border: INPUT_STYLES.border, background: INPUT_STYLES.background }}
                value={doorOpenValue}
                onChange={(e) => { setDoorOpenValue(imeDoorRef.current ? e.target.value : filterTimeInput(e.target.value)); }}
                onCompositionStart={() => { imeDoorRef.current = true; clearTimeout(imeDoorTimerRef.current); }}
                onCompositionEnd={(e) => { clearTimeout(imeDoorTimerRef.current); imeDoorTimerRef.current = setTimeout(() => { imeDoorRef.current = false; }, 300); setDoorOpenValue(filterTimeInput((e.target as HTMLInputElement).value)); }}
                onFocus={(e) => { doorOpenFocusedRef.current = true; e.currentTarget.style.borderColor = ACCENT_COLORS.fuchsia; e.currentTarget.style.boxShadow = INPUT_STYLES.glowFocused(ACCENT_COLORS.fuchsia); }}
                onBlur={commitDoorOpen}
                onBlurCapture={(e) => { e.currentTarget.style.borderColor = INPUT_STYLES.borderBlur; e.currentTarget.style.boxShadow = "none"; }}
                onKeyDown={(e) => { if (e.nativeEvent.isComposing || e.keyCode === 229 || imeDoorRef.current) return; if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                placeholder="00:00"
                inputMode="numeric"
                data-testid="manage-input-door-open"
              />
              <input
                type="text"
                className="h-12 text-sm px-3 rounded-sm text-white text-center focus:outline-none transition-all duration-200 placeholder:text-white/20"
                style={{ fontFamily: UI_FONT, width: "90px", minWidth: "90px", border: INPUT_STYLES.border, background: INPUT_STYLES.background }}
                value={showTimeValue}
                onChange={(e) => { setShowTimeValue(imeShowRef.current ? e.target.value : filterTimeInput(e.target.value)); }}
                onCompositionStart={() => { imeShowRef.current = true; clearTimeout(imeShowTimerRef.current); }}
                onCompositionEnd={(e) => { clearTimeout(imeShowTimerRef.current); imeShowTimerRef.current = setTimeout(() => { imeShowRef.current = false; }, 300); setShowTimeValue(filterTimeInput((e.target as HTMLInputElement).value)); }}
                onFocus={(e) => { showTimeFocusedRef.current = true; e.currentTarget.style.borderColor = ACCENT_COLORS.fuchsia; e.currentTarget.style.boxShadow = INPUT_STYLES.glowFocused(ACCENT_COLORS.fuchsia); }}
                onBlur={commitShowTime}
                onBlurCapture={(e) => { e.currentTarget.style.borderColor = INPUT_STYLES.borderBlur; e.currentTarget.style.boxShadow = "none"; }}
                onKeyDown={(e) => { if (e.nativeEvent.isComposing || e.keyCode === 229 || imeShowRef.current) return; if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                placeholder="00:00"
                inputMode="numeric"
                data-testid="manage-input-show-time"
              />
            </div>

            {!useCardLayout && (
              <SongTableHeader showMidiColumn />
            )}
          </div>
        )}
      </div>

      <div ref={manageScrollRef} className="flex-1 overflow-y-auto min-h-0">
      <div className="max-w-7xl mx-auto px-3 py-4">
        {loadingSetlists ? (
          <div className="text-center text-white/30 py-12" style={{ fontFamily: UI_FONT }}>Loading...</div>
        ) : setlists.length === 0 ? (
          <div className="text-center py-16">
            <div
              className="w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4"
              style={{
                background: "rgba(193,134,200,0.08)",
                border: "1px solid rgba(193,134,200,0.2)",
              }}
            >
              <Music className="w-7 h-7 text-fuchsia-400/50" />
            </div>
            <p className="text-white/30 mb-4" style={{ fontFamily: UI_FONT }}>No concerts yet</p>
            <button
              onClick={handleNewConcert}
              className="flex items-center gap-1.5 mx-auto px-4 py-2 rounded-full text-fuchsia-300 text-sm font-medium tracking-wider uppercase transition-all duration-300"
              style={{
                background: "rgba(193,134,200,0.12)",
                border: "1px solid rgba(193,134,200,0.3)",
                boxShadow: "0 0 15px rgba(193,134,200,0.1)",
              }}
              data-testid="button-new-concert-empty"
            >
              <Plus className="w-4 h-4" />
              New Concert
            </button>
          </div>
        ) : (
          <>

            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={handleDragEnd}
            >
              <SortableContext
                items={sortedSongs.map((s) => s.id)}
                strategy={verticalListSortingStrategy}
              >
                <div
                  className="mb-4"
                  data-testid="song-list"
                  style={{
                    background: "transparent",
                  }}
                >
                  {(() => {
                    let songNum = 0;
                    return sortedSongs.map((song, index) => {
                      if (!song.isEvent && !song.isMC && !song.isEncore && !song.isEnd) songNum++; // D1: END 行は曲番号を消費しない
                      return useCardLayout ? (
                        <MobileSongCard
                          key={song.id}
                          song={song}
                          index={index}
                          songNumber={songNum}
                          setlistId={activeSetlist!.id}
                          isLast={index === sortedSongs.length - 1}
                          onNextTitleCommit={handleNextTitleCommit}
                        />
                      ) : (
                        <SongRow
                          key={song.id}
                          song={song}
                          index={index}
                          songNumber={songNum}
                          setlistId={activeSetlist!.id}
                          isLast={index === sortedSongs.length - 1}
                          onNextTitleCommit={handleNextTitleCommit}
                          showMidiColumn
                          testIdPrefix="row"
                        />
                      );
                    });
                  })()}
                  <InsertionRow
                    onAddSong={() => handleAddSongAt(sortedSongs.length)}
                    onAddSpecial={() => handleAddEventAt(sortedSongs.length)}
                    onAddMC={() => handleAddMCAt(sortedSongs.length)}
                    onAddEncore={() => handleAddEncoreAt(sortedSongs.length)}
                    onAddEnd={() => handleAddEndAt(sortedSongs.length)}
                    disabled={!activeSetlist}
                    testIdPrefix="manage-bottom"
                  />
                  <div style={{ minHeight: "50vh" }} />
                </div>
              </SortableContext>
            </DndContext>

            {/* Summary */}
            <div className="mt-4 text-xs text-white/20 text-right" style={{ fontFamily: UI_FONT }}>
              {sortedSongs.length} songs / {formatDuration(sortedSongs.reduce((a, s) => a + s.durationSeconds, 0))} total
            </div>
          </>
        )}
      </div>
      </div>
      {/* Excel import modal — must live in BOTH the show-page and the edit-mode
          return blocks. Without this, dropping an .xlsx in edit mode parses the
          file successfully but the modal has nowhere to render, so nothing
          visible happens to the director. Discovered 2026-05-17. */}
      <ExcelImportModal
        open={excelImportSheets !== null}
        sheets={excelImportSheets || []}
        onCancel={() => setExcelImportSheets(null)}
        onConfirm={handleExcelImportConfirm}
      />
    </div>
  );
}
