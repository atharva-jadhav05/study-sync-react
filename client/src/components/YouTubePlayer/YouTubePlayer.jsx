import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { Maximize2, X, Play, Pause } from 'lucide-react';
import './YouTubePlayer.css';

// --- STABILITY CONFIGURATION ---
const FULLSCREEN_DEBOUNCE_MS = 250;
const SYNC_LATENCY_SEC = 0.5;       // Even more conservative
const DRIFT_THRESHOLD = 2.0;
const REMOTE_LOCK_MS = 2000;        // Increased from 1500

// The compact width used whenever no video is loaded. Dragging the resize
// handle still updates `size.width` (same as it always has for height), but
// that custom width should only ever apply while a video is actually
// showing — otherwise a size picked for watching a video sticks around
// forever, including across Clear, and the empty popup ends up stretched
// out. Mirrors how `size.height` already only applies when isVideoLoaded.
const DEFAULT_WIDTH = 380;
let iframeApi;

function loadIframeApi() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  iframeApi ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    window.onYouTubeIframeAPIReady = () => resolve(window.YT);
    script.onerror = () => {
      script.remove();
      iframeApi = undefined;
      reject(new Error('Could not load the YouTube player.'));
    };
    document.head.appendChild(script);
  });
  return iframeApi;
}

const YouTubePlayer = ({ socket, roomId, onClose, onVideoActive }) => {
  const playerRef = useRef(null);
  const playerHost = useRef(null);
  const [playerError, setPlayerError] = useState(false);
  const [inputUrl, setInputUrl] = useState('');
  const [isPlayingUI, setIsPlayingUI] = useState(false);
  const [isVideoLoaded, setIsVideoLoaded] = useState(false);
  const [isPlayerReady, setIsPlayerReady] = useState(false);

  // --- MASTER STATE ---
  const shouldPlay = useRef(false);
  const isRemote = useRef(false);
  const isBuffering = useRef(false);
  const lastVideoId = useRef(null); // Track current video

  // --- SEEK DETECTION STATE ---
  const lastKnownTime = useRef(0);
  const lastCheckTimestamp = useRef(0);
  const hasStartedPlaying = useRef(false); // true once video has actually started playing (post-load)

  const pauseTimer = useRef(null);
  const boxRef = useRef(null);
  const [size, setSize] = useState({ width: 380, height: 250 });

  const pendingSyncRef = useRef(null);
  const playerTimers = useRef(new Set());
  const schedule = useCallback((callback, delay) => {
    const timers = playerTimers.current;
    const id = setTimeout(() => {
      timers.delete(id);
      callback();
    }, delay);
    timers.add(id);
    return id;
  }, []);

  // 1b. CLICK-OUTSIDE-TO-CLOSE
  // Any mousedown that lands outside the popup closes it — standard popover
  // UX. Clicks inside the popup (title bar, input, buttons, the video
  // iframe itself) are excluded via boxRef.contains(). The video iframe is
  // cross-origin, so clicks on it never actually bubble up to this
  // document-level listener in the first place, which is what we want:
  // interacting with the video shouldn't close the player.
  useEffect(() => {
    if (!onClose) return;

    const handleClickOutside = (e) => {
      if (boxRef.current && !boxRef.current.contains(e.target)) {
        onClose();
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [onClose]);

  // 2. THE STRONG ENFORCER (With Buffering Guard)
  useEffect(() => {
    const enforcer = setInterval(() => {
      if (!playerRef.current || !playerRef.current.getPlayerState) return;
      if (!isVideoLoaded || !isPlayerReady) return;
      if (isRemote.current || isBuffering.current) return;

      const state = playerRef.current.getPlayerState();

      if (shouldPlay.current) {
        if (state !== 1 && state !== 3) {
          console.log('🔧 Enforcer: Playing video');
          playerRef.current.mute();
          playerRef.current.playVideo();
        }
      } else {
        if (state === 1) {
          console.log('🔧 Enforcer: Pausing video');
          playerRef.current.pauseVideo();
        }
      }
    }, 500);

    return () => clearInterval(enforcer);
  }, [isVideoLoaded, isPlayerReady]);

  // 2b. SEEK DETECTOR — catches scrubbing/forwarding/rewinding that state-change
  // alone misses. YouTube doesn't emit a distinct "seek" event, so we detect it
  // by comparing actual playback time to the time we'd expect based on elapsed
  // real time. Any mismatch beyond DRIFT_THRESHOLD is treated as a local seek
  // and broadcast to the room.
  useEffect(() => {
    const seekDetector = setInterval(() => {
      if (!playerRef.current || !playerRef.current.getCurrentTime) return;
      if (!isVideoLoaded || !isPlayerReady) return;

      const now = Date.now();
      let currentTime;
      try {
        currentTime = playerRef.current.getCurrentTime();
      } catch {
        return;
      }
      const elapsed = (now - lastCheckTimestamp.current) / 1000;

      if (!isRemote.current && !isBuffering.current) {
        // Where playback should be if nothing but normal play/pause happened
        const expectedTime = shouldPlay.current
          ? lastKnownTime.current + elapsed
          : lastKnownTime.current;

        const diff = Math.abs(currentTime - expectedTime);

        if (diff > DRIFT_THRESHOLD) {
          console.log('🎯 Local seek detected:', lastKnownTime.current.toFixed(1), '->', currentTime.toFixed(1));
          if (pauseTimer.current) {
            clearTimeout(pauseTimer.current);
            pauseTimer.current = null;
          }
          socket.emit('video-action', {
            roomId,
            action: shouldPlay.current ? 'play' : 'pause',
            time: currentTime
          });
        }
      }

      lastKnownTime.current = currentTime;
      lastCheckTimestamp.current = now;
    }, 500);

    return () => clearInterval(seekDetector);
  }, [isVideoLoaded, isPlayerReady, socket, roomId]);

  // Helper function to safely load video
  const safeLoadVideo = useCallback((videoId, startTime, shouldAutoplay) => {
    if (!playerRef.current) return;

    console.log('🎬 Safe load:', { videoId, startTime, shouldAutoplay });
    lastVideoId.current = videoId;
    const player = playerRef.current;

    // Reset seek-detector baseline so the load itself isn't mistaken for a seek
    lastKnownTime.current = startTime;
    lastCheckTimestamp.current = Date.now();
    hasStartedPlaying.current = false;

    // First, stop any existing video
    try {
      playerRef.current.stopVideo();
    } catch {
      console.log('Stop failed (ok if no video loaded)');
    }

    // Small delay to ensure stop completed
    schedule(() => {
      if (playerRef.current !== player || lastVideoId.current !== videoId) return;
      try {
        if (shouldAutoplay) {
          playerRef.current.loadVideoById({
            videoId: videoId,
            startSeconds: Math.max(0, startTime)
          });
          // Force unmute and play after load
          schedule(() => {
            if (playerRef.current === player && lastVideoId.current === videoId && shouldPlay.current) {
              playerRef.current.unMute();
              playerRef.current.playVideo();
            }
          }, 500);
        } else {
          playerRef.current.cueVideoById({
            videoId: videoId,
            startSeconds: Math.max(0, startTime)
          });
        }
      } catch (e) {
        console.error('Load failed:', e);
      }
    }, 100);
  }, [schedule]);

  const showVideo = useEffectEvent(() => onVideoActive?.());

  // 3. SOCKET LISTENERS
  useEffect(() => {
    socket.on('video-sync-join', ({ videoId, isPlaying, seekTime }) => {
      console.log('📥 Received sync:', { videoId, isPlaying, seekTime });

      if (!playerRef.current || !isPlayerReady) {
        console.warn('⚠️ Player not ready, storing sync data');
        pendingSyncRef.current = { videoId, isPlaying, seekTime };
        return;
      }

      isRemote.current = true;
      setIsVideoLoaded(true);
      showVideo();
      shouldPlay.current = isPlaying;
      setIsPlayingUI(isPlaying);

      // More conservative time adjustment
      let adjustedTime = seekTime;
      if (isPlaying) {
        adjustedTime += SYNC_LATENCY_SEC;
      }
      adjustedTime = Math.max(0, adjustedTime);

      console.log('🎯 Loading video at:', adjustedTime);

      safeLoadVideo(videoId, adjustedTime, isPlaying);

      schedule(() => {
        isRemote.current = false;
        console.log('🔓 Remote lock released');
      }, REMOTE_LOCK_MS);
    });

    socket.on('video-load', (videoId) => {
      console.log('📥 Received video-load:', videoId);

      if (!playerRef.current || !isPlayerReady) {
        pendingSyncRef.current = { videoId, isPlaying: true, seekTime: 0 };
        return;
      }

      isRemote.current = true;
      setIsVideoLoaded(true);
      showVideo();
      shouldPlay.current = true;
      setIsPlayingUI(true);

      safeLoadVideo(videoId, 0, true);

      schedule(() => {
        isRemote.current = false;
        console.log('🔓 Remote lock released');
      }, REMOTE_LOCK_MS);
    });

    socket.on('video-action', ({ action, time }) => {
      console.log('📥 Received action:', action, 'at', time);

      if (!playerRef.current || !isPlayerReady) return;
      if (pauseTimer.current) clearTimeout(pauseTimer.current);

      isRemote.current = true;

      try {
        const current = playerRef.current.getCurrentTime();
        const duration = playerRef.current.getDuration();

        let clampedTime = time;
        if (duration > 0) {
          clampedTime = Math.max(0, Math.min(time, duration - 0.5));
        }

        if (Math.abs(current - clampedTime) > DRIFT_THRESHOLD) {
          console.log('🔄 Seeking from', current, 'to', clampedTime);
          playerRef.current.seekTo(clampedTime, true);
        }

        // Keep the seek-detector baseline in sync with the applied remote action
        lastKnownTime.current = clampedTime;
        lastCheckTimestamp.current = Date.now();

        if (action === 'play') {
          shouldPlay.current = true;
          setIsPlayingUI(true);
          playerRef.current.unMute();
          playerRef.current.playVideo();
        } else {
          shouldPlay.current = false;
          setIsPlayingUI(false);
          playerRef.current.pauseVideo();
        }
      } catch (e) {
        console.error('Action failed:', e);
      }

      schedule(() => {
        isRemote.current = false;
        console.log('🔓 Remote lock released (action)');
      }, 800);
    });

    socket.on('video-clear', () => {
      console.log('📥 Received video-clear');
      setIsVideoLoaded(false);
      setIsPlayingUI(false);
      setInputUrl('');
      shouldPlay.current = false;
      pendingSyncRef.current = null;
      lastVideoId.current = null;
      lastKnownTime.current = 0;
      lastCheckTimestamp.current = Date.now();
      hasStartedPlaying.current = false;
      if (pauseTimer.current) clearTimeout(pauseTimer.current);
      if (playerRef.current && playerRef.current.stopVideo) {
        try {
          playerRef.current.stopVideo();
        } catch {
          console.log('Clear stop failed (ok)');
        }
      }
    });

    return () => {
      socket.off('video-sync-join');
      socket.off('video-load');
      socket.off('video-action');
      socket.off('video-clear');
    };
  }, [socket, isPlayerReady, safeLoadVideo, schedule]);

  // 4. HANDLERS
  const onPlayerReady = useEffectEvent(() => {
    console.log('✅ Player ready');
    setIsPlayerReady(true);

    // Wait a bit before processing pending sync
    schedule(() => {
      if (pendingSyncRef.current) {
        console.log('🔄 Processing pending sync');
        const { videoId, isPlaying, seekTime } = pendingSyncRef.current;

        isRemote.current = true;
        setIsVideoLoaded(true);
        showVideo();
        shouldPlay.current = isPlaying;
        setIsPlayingUI(isPlaying);

        let adjustedTime = seekTime;
        if (isPlaying) {
          adjustedTime += SYNC_LATENCY_SEC;
        }
        adjustedTime = Math.max(0, adjustedTime);

        safeLoadVideo(videoId, adjustedTime, isPlaying);

        pendingSyncRef.current = null;
        schedule(() => { isRemote.current = false; }, REMOTE_LOCK_MS);
      } else {
        // Request state from server
        console.log('📤 Requesting video state');
        socket.emit('request-video-state', roomId);
      }
    }, 500);
  });

  const onPlayerStateChange = useEffectEvent((event) => {
    const stateNames = {
      '-1': 'UNSTARTED',
      '0': 'ENDED',
      '1': 'PLAYING',
      '2': 'PAUSED',
      '3': 'BUFFERING',
      '5': 'CUED'
    };
    console.log('🎬 State change:', stateNames[event.data] || event.data);

    // Handle buffering
    if (event.data === 3) {
      const wasAlreadyBuffering = isBuffering.current;
      isBuffering.current = true;

      // Buffering happens for two very different reasons: (a) the user/us just
      // called playVideo() to resume from the same spot — no real time jump, or
      // (b) the user dragged the scrubber to a new spot — a real time jump.
      // Only (b) should be treated as a seek. We tell them apart by comparing
      // the current time to the last known time; a plain resume won't have moved.
      let currentTimeAtBuffer = null;
      try {
        currentTimeAtBuffer = playerRef.current.getCurrentTime();
      } catch {
        // ignore
      }
      const timeJumped =
        currentTimeAtBuffer !== null &&
        Math.abs(currentTimeAtBuffer - lastKnownTime.current) > DRIFT_THRESHOLD;

      if (
        hasStartedPlaying.current &&
        !wasAlreadyBuffering &&
        !isRemote.current &&
        timeJumped
      ) {
        console.log('⏸️ Buffering with time jump (scrub) — forcing pause');
        if (pauseTimer.current) {
          clearTimeout(pauseTimer.current);
          pauseTimer.current = null;
        }
        shouldPlay.current = false;
        setIsPlayingUI(false);
        try {
          playerRef.current.pauseVideo();
          lastKnownTime.current = currentTimeAtBuffer;
          lastCheckTimestamp.current = Date.now();
          console.log('📤 Emitting pause (from seek) at', currentTimeAtBuffer);
          socket.emit('video-action', { roomId, action: 'pause', time: currentTimeAtBuffer });
        } catch (e) {
          console.error('Seek-pause failed:', e);
        }
      }

      // If stuck buffering for too long, try to recover
      schedule(() => {
        if (isBuffering.current && playerRef.current) {
          console.log('⚠️ Buffering timeout, attempting recovery');
          try {
            if (shouldPlay.current) {
              playerRef.current.playVideo();
            }
          } catch (e) {
            console.error('Recovery failed:', e);
          }
        }
      }, 5000);
      return;
    }

    if (isBuffering.current && event.data !== 3) {
      isBuffering.current = false;
      console.log('✅ Buffering ended');
    }

    if (isRemote.current) {
      console.log('⏭️ Ignoring state change (remote locked)');
      return;
    }

    // Playing
    if (event.data === 1) {
      hasStartedPlaying.current = true;

      if (pauseTimer.current) {
        clearTimeout(pauseTimer.current);
        pauseTimer.current = null;
      }

      if (!shouldPlay.current) {
        shouldPlay.current = true;
        setIsPlayingUI(true);
        const currentTime = playerRef.current.getCurrentTime();
        console.log('📤 Emitting play at', currentTime);
        socket.emit('video-action', { roomId, action: 'play', time: currentTime });
      }
    }

    // Paused
    if (event.data === 2) {
      if (shouldPlay.current) {
        pauseTimer.current = setTimeout(() => {
          shouldPlay.current = false;
          setIsPlayingUI(false);
          const currentTime = playerRef.current.getCurrentTime();
          console.log('📤 Emitting pause at', currentTime);
          socket.emit('video-action', { roomId, action: 'pause', time: currentTime });
        }, FULLSCREEN_DEBOUNCE_MS);
      }
    }

    // Ended
    if (event.data === 0) {
      shouldPlay.current = false;
      setIsPlayingUI(false);
    }
  });

  useEffect(() => {
    const host = playerHost.current;
    const timers = playerTimers.current;
    let disposed = false;
    loadIframeApi().then(YT => {
      if (disposed) return;
      const target = document.createElement('div');
      host.appendChild(target);
      playerRef.current = new YT.Player(target, {
        height: '100%',
        width: '100%',
        playerVars: { autoplay: 0, mute: 1, controls: 1, rel: 0, origin: window.location.origin },
        events: {
          onReady: () => { if (!disposed) onPlayerReady(); },
          onStateChange: (event) => { if (!disposed) onPlayerStateChange(event); },
        },
      });
    }).catch(() => { if (!disposed) setPlayerError(true); });
    return () => {
      disposed = true;
      clearTimeout(pauseTimer.current);
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      playerRef.current?.destroy();
      playerRef.current = null;
      host.replaceChildren();
    };
  }, []);

  // --- CONTROLS ---
  const toggleMasterPlay = () => {
    if (!playerRef.current) return;

    const newStatus = !shouldPlay.current;
    shouldPlay.current = newStatus;
    setIsPlayingUI(newStatus);

    if (pauseTimer.current) clearTimeout(pauseTimer.current);

    const time = playerRef.current.getCurrentTime();
    console.log('📤 Manual toggle:', newStatus ? 'play' : 'pause', 'at', time);

    lastKnownTime.current = time;
    lastCheckTimestamp.current = Date.now();

    if (newStatus) {
      playerRef.current.unMute();
      playerRef.current.playVideo();
      socket.emit('video-action', { roomId, action: 'play', time });
    } else {
      playerRef.current.pauseVideo();
      socket.emit('video-action', { roomId, action: 'pause', time });
    }
  };

  const handleLoadBtn = () => {
    const match = inputUrl.match(/^.*(youtu.be\/|v\/|u\/\w\/|embed\/|watch\?v=|&v=)([^#&?]*).*/);
    const id = (match && match[2].length === 11) ? match[2] : null;
    if (id) {
      console.log('📤 Loading video:', id);
      setIsVideoLoaded(true);
      onVideoActive?.();
      socket.emit('video-load', { roomId, videoId: id });
    } else {
      alert('Invalid YouTube URL');
    }
  };

  const handleClearBtn = () => {
    console.log('📤 Clearing video');
    setIsVideoLoaded(false);
    setIsPlayingUI(false);
    setInputUrl('');
    shouldPlay.current = false;
    pendingSyncRef.current = null;
    lastVideoId.current = null;
    lastKnownTime.current = 0;
    lastCheckTimestamp.current = Date.now();
    hasStartedPlaying.current = false;
    if (pauseTimer.current) clearTimeout(pauseTimer.current);
    if (playerRef.current) {
      try {
        playerRef.current.stopVideo();
      } catch {
        console.log('Clear stop failed (ok)');
      }
    }
    socket.emit('video-clear', roomId);
  };

  const handleMouseDown = (e) => {
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const startW = size.width;
    const startH = size.height;

    const onMouseMove = (ev) => {
      setSize({
        width: Math.max(300, startW + (ev.clientX - startX)), // Drag Right -> Increase Width
        height: Math.max(100, startH + (startY - ev.clientY))  // Drag Up -> Increase Height
      });
    };
    const onMouseUp = () => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
    };
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  };

  return (
    <div className="youtube-box" ref={boxRef} style={{ width: isVideoLoaded ? size.width : DEFAULT_WIDTH, height: isVideoLoaded ? size.height : 'auto' }}>
      <div className="resize-handle" onMouseDown={handleMouseDown}>
        <span className="yt-title">YouTube</span>
        <div className="yt-header-actions">
          <span className="yt-resize-affordance" title="Drag to resize">
            <Maximize2 size={13} />
          </span>
          {onClose && (
            <button
              onClick={(e) => { e.stopPropagation(); onClose(); }}
              className="yt-close-btn"
              title="Close Popup"
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      {playerError && <p role="status">YouTube could not load. Reload the room to try again.</p>}
      <div className="yt-controls">
        <input
          value={inputUrl}
          onChange={(e) => setInputUrl(e.target.value)}
          placeholder="Paste YouTube Link..."
          onKeyPress={(e) => {
            if (e.key === 'Enter' && !isVideoLoaded) {
              handleLoadBtn();
            }
          }}
        />

        {isVideoLoaded ? (
          <>
            <button
              onClick={toggleMasterPlay}
              className={`yt-play-btn ${isPlayingUI ? 'is-playing' : ''}`}
              title={isPlayingUI ? 'Pause' : 'Play'}
            >
              {isPlayingUI ? <Pause size={14} /> : <Play size={14} />}
            </button>
            <button onClick={handleClearBtn} className="yt-clear-btn">Clear</button>
          </>
        ) : (
          <button onClick={handleLoadBtn} className="yt-load-btn">Load</button>
        )}
      </div>

      <div className="player-wrapper" style={{ display: isVideoLoaded ? 'block' : 'none', flexGrow: 1 }}>
        <div id="yt-player-frame" ref={playerHost} />
      </div>
    </div>
  );
};

export default YouTubePlayer;
