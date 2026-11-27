import { useState, useEffect, useRef } from 'react';
import { Play, Pause, RotateCcw, ChevronDown, ChevronUp, Repeat } from 'lucide-react';
import './Timer.css';

const TOAST_DURATION = 8000; // ms
const DEFAULT_STUDY_MIN = 25;
const DEFAULT_BREAK_MIN = 5;
const MAX_STUDY_MIN = 240;
const MAX_BREAK_MIN = 60;

const Timer = ({ socket, roomId }) => {
  const [time, setTime] = useState(DEFAULT_STUDY_MIN * 60); // authoritative seconds while running
  const [mode, setMode] = useState('study'); // the server's ACTIVE mode once running
  const [showPopup, setShowPopup] = useState(false);
  // Computed from the widget's actual on-screen position each time the
  // panel opens (and kept in sync on resize/scroll). Needed because the
  // widget now sits in normal flex flow rather than a fixed viewport
  // corner, so a hardcoded CSS offset can't reliably point at it anymore.
  const [popupPos, setPopupPos] = useState({ top: 0, left: 0 });
  const [isRunning, setIsRunning] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [loop, setLoop] = useState(false);

  // toast: null | { mode: 'study' | 'break', id: number }
  const [phaseToast, setPhaseToast] = useState(null);

  // Pre-start configured durations (minutes). Synced to the room via
  // 'update-timer-config' so everyone's not-yet-started screen matches.
  const [studyTime, setStudyTime] = useState(DEFAULT_STUDY_MIN);
  const [breakTime, setBreakTime] = useState(DEFAULT_BREAK_MIN);

  // Which duration the panel is currently showing/editing pre-start.
  // Auto-follows the live `mode` once a timer is running.
  const [selectedTab, setSelectedTab] = useState('study');

  const [isEditingTime, setIsEditingTime] = useState(false);
  const [editValue, setEditValue] = useState('');

  const modalRef = useRef(null);
  const timerButtonRef = useRef(null);
  const editInputRef = useRef(null);

  const toastIdRef = useRef(0);
  const toastTimeoutRef = useRef(null);
  const audioCtxRef = useRef(null);

  /* =========================
     AUDIO (phase-complete chime)
     Created/resumed lazily on a real user gesture (opening the panel or
     hitting Start) so the browser's autoplay policy doesn't block it —
     once unlocked, the context stays usable for later automatic chimes.
  ========================== */
  const ensureAudioContext = () => {
    try {
      if (!audioCtxRef.current) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        audioCtxRef.current = new AC();
      }
      if (audioCtxRef.current.state === 'suspended') {
        audioCtxRef.current.resume();
      }
      return audioCtxRef.current;
    } catch {
      return null;
    }
  };

  // Relying only on Timer-specific clicks (opening the panel, hitting
  // Start) to unlock audio misses a real case: if someone else in the
  // room already started the timer, this client's audio never gets
  // unlocked unless *they personally* click on the Timer widget first —
  // so the chime silently no-ops for them even though the timer is
  // genuinely running. Unlocking on the very first interaction with the
  // page at all (click or keypress, anywhere) covers that case too.
  useEffect(() => {
    const unlock = () => ensureAudioContext();
    document.addEventListener('pointerdown', unlock, { once: true });
    document.addEventListener('keydown', unlock, { once: true });
    return () => {
      document.removeEventListener('pointerdown', unlock);
      document.removeEventListener('keydown', unlock);
    };
  }, []);

  const playChime = (endedMode) => {
    const ctx = audioCtxRef.current;
    if (!ctx) return;
    const now = ctx.currentTime;

    if (endedMode === 'study') {
      // Focus session done → break time: bright 4-note rising arpeggio.
      const notes = [523.25, 659.25, 783.99, 1046.5]; // C5 E5 G5 C6
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        const start = now + i * 0.16;
        gain.gain.setValueAtTime(0, start);
        gain.gain.linearRampToValueAtTime(0.24, start + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.55);
        osc.connect(gain).connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.6);
      });
    } else {
      // Break's over → back to focus: firmer alternating two-note pattern
      // on a different timbre (triangle, not sine) so it's unmistakably a
      // different cue even heard with your eyes closed, not just a
      // different pitch.
      const notes = [493.88, 392.0, 493.88, 392.0]; // B4 G4 B4 G4
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.value = freq;
        const start = now + i * 0.22;
        gain.gain.setValueAtTime(0, start);
        gain.gain.linearRampToValueAtTime(0.22, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.42);
        osc.connect(gain).connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.46);
      });
    }
  };

  /* =========================
     SOCKET EVENTS
  ========================== */
  useEffect(() => {
    const onTimerUpdate = ({ mode: m, time: t }) => {
      setTime(t);
      setMode(m);
      setSelectedTab(m);
    };

    const onPhaseComplete = ({ mode: endedMode }) => {
      if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);

      toastIdRef.current += 1;
      setPhaseToast({ mode: endedMode, id: toastIdRef.current });
      playChime(endedMode);

      toastTimeoutRef.current = setTimeout(() => {
        setPhaseToast(null);
        toastTimeoutRef.current = null;
      }, TOAST_DURATION);
    };

    const onTimerStarted = () => {
      setIsRunning(true);
      setIsPaused(false);
    };

    const onTimerPaused = () => setIsPaused(true);
    const onTimerResumed = () => setIsPaused(false);

    const onTimerReset = () => {
      setIsRunning(false);
      setIsPaused(false);

      if (toastTimeoutRef.current) {
        clearTimeout(toastTimeoutRef.current);
        toastTimeoutRef.current = null;
      }
      setPhaseToast(null);
      // The authoritative time/durations arrive right after this via
      // 'timer-state' — no need to guess values here.
    };

    const onTimerState = ({ mode: m, time: t, isRunning: running, paused, loop: l, studyDuration, breakDuration }) => {
      if (typeof t === 'number') setTime(t);
      if (m) {
        setMode(m);
        if (running) setSelectedTab(m);
      }
      setIsRunning(Boolean(running));
      setIsPaused(Boolean(paused));
      setLoop(Boolean(l));
      if (typeof studyDuration === 'number') setStudyTime(Math.max(1, Math.round(studyDuration / 60)));
      if (typeof breakDuration === 'number') setBreakTime(Math.max(1, Math.round(breakDuration / 60)));
    };

    const onTimerConfigUpdated = ({ studyDuration, breakDuration }) => {
      if (typeof studyDuration === 'number') setStudyTime(Math.max(1, Math.round(studyDuration / 60)));
      if (typeof breakDuration === 'number') setBreakTime(Math.max(1, Math.round(breakDuration / 60)));
    };

    socket.on('timer-update', onTimerUpdate);
    socket.on('timer-phase-complete', onPhaseComplete);
    socket.on('timer-started', onTimerStarted);
    socket.on('timer-paused', onTimerPaused);
    socket.on('timer-resumed', onTimerResumed);
    socket.on('timer-reset', onTimerReset);
    socket.on('timer-state', onTimerState);
    socket.on('timer-config-updated', onTimerConfigUpdated);

    return () => {
      socket.off('timer-update', onTimerUpdate);
      socket.off('timer-phase-complete', onPhaseComplete);
      socket.off('timer-started', onTimerStarted);
      socket.off('timer-paused', onTimerPaused);
      socket.off('timer-resumed', onTimerResumed);
      socket.off('timer-reset', onTimerReset);
      socket.off('timer-state', onTimerState);
      socket.off('timer-config-updated', onTimerConfigUpdated);

      if (toastTimeoutRef.current) {
        clearTimeout(toastTimeoutRef.current);
        toastTimeoutRef.current = null;
      }
    };
  }, [socket]);

  // Autofocus + select the inline edit input when it appears.
  useEffect(() => {
    if (isEditingTime && editInputRef.current) {
      editInputRef.current.focus();
      editInputRef.current.select();
    }
  }, [isEditingTime]);

  /* =========================
     OUTSIDE CLICK
  ========================== */
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (
        showPopup &&
        modalRef.current &&
        !modalRef.current.contains(e.target) &&
        timerButtonRef.current &&
        !timerButtonRef.current.contains(e.target)
      ) {
        setShowPopup(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showPopup]);

  /* =========================
     POPUP POSITIONING
     The widget now lives in normal flex flow (see Timer.css notes), so
     the dropdown panel's screen position is computed from the widget's
     actual bounding box rather than assumed via a fixed CSS offset.
  ========================== */
  const computePopupPosition = () => {
    if (!timerButtonRef.current) return;
    const rect = timerButtonRef.current.getBoundingClientRect();
    const PANEL_WIDTH = 264;
    setPopupPos({
      top: rect.bottom + 8,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - PANEL_WIDTH - 8))
    });
  };

  useEffect(() => {
    if (!showPopup) return;
    computePopupPosition();
    const handleReposition = () => computePopupPosition();
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);
    return () => {
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
    };
  }, [showPopup]);

  /* =========================
     ACTIONS
  ========================== */
  const startSequence = () => {
    ensureAudioContext();
    socket.emit('start-timer', {
      roomId,
      studyDuration: studyTime * 60,
      breakDuration: breakTime * 60,
      loop
    });
  };

  const togglePopup = () => {
    ensureAudioContext();
    if (!showPopup) computePopupPosition(); // avoid a flash at the old position
    setShowPopup(v => !v);
  };

  const selectTab = (tab) => {
    if (isRunning) return;
    setIsEditingTime(false);
    setSelectedTab(tab);
  };

  const adjustDuration = (delta) => {
    if (isRunning) return;
    const isStudy = selectedTab === 'study';
    const max = isStudy ? MAX_STUDY_MIN : MAX_BREAK_MIN;
    const current = isStudy ? studyTime : breakTime;
    const next = Math.min(Math.max(current + delta, 1), max);
    if (next === current) return;

    const newStudy = isStudy ? next : studyTime;
    const newBreak = isStudy ? breakTime : next;
    setStudyTime(newStudy);
    setBreakTime(newBreak);
    socket.emit('update-timer-config', { roomId, studyDuration: newStudy * 60, breakDuration: newBreak * 60 });
  };

  const beginEdit = () => {
    if (isRunning) return;
    setEditValue(String(selectedTab === 'study' ? studyTime : breakTime));
    setIsEditingTime(true);
  };

  const commitEdit = () => {
    const isStudy = selectedTab === 'study';
    const max = isStudy ? MAX_STUDY_MIN : MAX_BREAK_MIN;
    const parsed = parseInt(editValue, 10);
    const safeMinutes = Number.isFinite(parsed)
      ? Math.min(Math.max(parsed, 1), max)
      : (isStudy ? studyTime : breakTime);

    const newStudy = isStudy ? safeMinutes : studyTime;
    const newBreak = isStudy ? breakTime : safeMinutes;
    setStudyTime(newStudy);
    setBreakTime(newBreak);
    setIsEditingTime(false);

    socket.emit('update-timer-config', { roomId, studyDuration: newStudy * 60, breakDuration: newBreak * 60 });
  };

  const cancelEdit = () => setIsEditingTime(false);

  const handleResetClick = () => {
    if (isRunning || isPaused) {
      // Abort the live countdown.
      socket.emit('reset-timer', { roomId });
    } else {
      // Nothing running — just restore the classic defaults, synced to
      // the room like any other pre-start edit.
      setStudyTime(DEFAULT_STUDY_MIN);
      setBreakTime(DEFAULT_BREAK_MIN);
      setSelectedTab('study');
      socket.emit('update-timer-config', {
        roomId,
        studyDuration: DEFAULT_STUDY_MIN * 60,
        breakDuration: DEFAULT_BREAK_MIN * 60
      });
    }
  };

  const formatTime = (s) =>
    `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

  // What the big digits (and the collapsed pill) should show: the live
  // synced countdown while running, otherwise whichever tab is selected.
  const displaySeconds = isRunning ? time : (selectedTab === 'study' ? studyTime * 60 : breakTime * 60);

  /* =========================
     PROGRESS RING (compact — replaces the old static dot)
     Small enough (18px) to sit inline in the pill without widening it.
     Fraction of the current phase remaining, mapped to stroke-dashoffset;
     a full ring is shown when idle since nothing has depleted yet.
  ========================== */
  const RING_SIZE = 18;
  const RING_STROKE = 2.5;
  const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
  const RING_CIRC = 2 * Math.PI * RING_RADIUS;
  const totalForMode = Math.max((mode === 'study' ? studyTime : breakTime) * 60, 1);
  const ringProgress = isRunning ? Math.min(1, Math.max(0, time / totalForMode)) : 1;
  const ringOffset = RING_CIRC * (1 - ringProgress);

  /* =========================
     RENDER
  ========================== */
  return (
    <>
      <div
        id="timer-widget"
        className={`timer-widget ${mode === 'break' ? 'break-mode' : ''} ${mode === 'study' && isRunning ? 'focus-mode' : ''} ${isRunning && !isPaused ? 'is-running' : ''}`}
        ref={timerButtonRef}
        onClick={togglePopup}
      >
        <span className="timer-time">{formatTime(displaySeconds)}</span>
        <svg className="timer-ring" width={RING_SIZE} height={RING_SIZE} viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}>
          <circle
            className="timer-ring-track"
            cx={RING_SIZE / 2}
            cy={RING_SIZE / 2}
            r={RING_RADIUS}
            strokeWidth={RING_STROKE}
            fill="none"
          />
          <circle
            className="timer-ring-progress"
            cx={RING_SIZE / 2}
            cy={RING_SIZE / 2}
            r={RING_RADIUS}
            strokeWidth={RING_STROKE}
            fill="none"
            strokeLinecap="round"
            strokeDasharray={RING_CIRC}
            strokeDashoffset={ringOffset}
            transform={`rotate(-90 ${RING_SIZE / 2} ${RING_SIZE / 2})`}
          />
        </svg>

        {phaseToast && (
          <div key={phaseToast.id} className={`phase-toast ${phaseToast.mode}`}>
            {phaseToast.mode === 'study' ? 'Focus session complete — take a break!' : 'Break\u2019s over — back to focus!'}
          </div>
        )}
      </div>

      {showPopup && (
        <div className="modal-overlay" onClick={() => setShowPopup(false)}>
          <div
            className="modal-content"
            ref={modalRef}
            style={{ top: popupPos.top, left: popupPos.left }}
            onClick={(e) => e.stopPropagation()}
          >

            {/* Focus / Break tabs */}
            <div className="timer-tabs">
              <button
                className={`timer-tab ${selectedTab === 'study' ? 'active' : ''}`}
                onClick={() => selectTab('study')}
                disabled={isRunning}
              >
                Focus
              </button>
              <button
                className={`timer-tab ${selectedTab === 'break' ? 'active' : ''}`}
                onClick={() => selectTab('break')}
                disabled={isRunning}
              >
                Break
              </button>
            </div>

            {/* Big digital display / inline editor */}
            <div className="timer-display-row">
              {isEditingTime ? (
                <input
                  ref={editInputRef}
                  type="number"
                  className="timer-edit-input"
                  value={editValue}
                  min={1}
                  max={selectedTab === 'study' ? MAX_STUDY_MIN : MAX_BREAK_MIN}
                  onChange={(e) => setEditValue(e.target.value)}
                  onBlur={commitEdit}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commitEdit();
                    if (e.key === 'Escape') cancelEdit();
                  }}
                />
              ) : (
                <span
                  className={`timer-display ${!isRunning ? 'editable' : ''}`}
                  onClick={beginEdit}
                  title={!isRunning ? 'Click to edit minutes' : ''}
                >
                  {formatTime(displaySeconds)}
                </span>
              )}

              {!isRunning && !isEditingTime && (
                <div className="timer-steppers">
                  <button className="timer-stepper-btn" onClick={() => adjustDuration(1)} title="+1 min">
                    <ChevronUp size={13} />
                  </button>
                  <button className="timer-stepper-btn" onClick={() => adjustDuration(-1)} title="-1 min">
                    <ChevronDown size={13} />
                  </button>
                </div>
              )}
            </div>

            <div className="timer-divider" />

            {/* Loop toggle */}
            <button
              className={`timer-loop-toggle ${loop ? 'active' : ''}`}
              onClick={() => {
                if (isRunning) return;
                setLoop(v => !v);
              }}
              disabled={isRunning}
              title="Automatically repeat focus/break cycles"
            >
              <Repeat size={12} />
              Loop {loop ? 'On' : 'Off'}
            </button>

            {/* Actions */}
            <div className="timer-actions">
              {isRunning ? (
                isPaused ? (
                  <button className="btn-resume" onClick={() => socket.emit('resume-timer', { roomId })}>
                    <Play size={13} /> Resume
                  </button>
                ) : (
                  <button className="btn-pause" onClick={() => socket.emit('pause-timer', { roomId })}>
                    <Pause size={13} /> Pause
                  </button>
                )
              ) : (
                <button className="btn-start" onClick={startSequence}>
                  <Play size={13} /> Start
                </button>
              )}
              <button className="btn-reset" onClick={handleResetClick}>
                <RotateCcw size={13} /> Reset
              </button>
            </div>

          </div>
        </div>
      )}
    </>
  );
};

export default Timer;
