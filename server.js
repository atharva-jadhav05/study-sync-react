require('dotenv').config();
const express = require('express');
const path = require('path');
const cors = require('cors');
const { AccessToken } = require('livekit-server-sdk');
const { nanoid } = require('nanoid');
const { MIB, ROOMS_MAX, TODO_MAX, isObject, isRoomId, readAttachment, readDrawing, createHistory } = require('./room-limits');

const app = express();
const http = require('http').createServer(app);

// --- CONFIGURATION FROM ENVIRONMENT ---
const LIVEKIT_API_KEY = process.env.LIVEKIT_API_KEY;
const LIVEKIT_API_SECRET = process.env.LIVEKIT_API_SECRET;
const PORT = process.env.PORT || 3000;
const NODE_ENV = process.env.NODE_ENV || 'development';
const HOST = process.env.HOST || (NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1');
const LIVEKIT_URL = process.env.LIVEKIT_URL || (NODE_ENV === 'production' ? '' : 'ws://localhost:7880');
const allowedOrigins = [
  ...(process.env.ALLOWED_ORIGINS || 'http://localhost:5173').split(',').map(origin => origin.trim()),
  process.env.RENDER_EXTERNAL_URL,
].filter(Boolean);
const clientDist = path.join(__dirname, 'client', 'dist');
const ROOM_CLEANUP_DELAY = 60_000;

if (!LIVEKIT_API_KEY || !LIVEKIT_API_SECRET) {
  console.error('Set LIVEKIT_API_KEY and LIVEKIT_API_SECRET before starting Study Sync.');
  process.exit(1);
}
const liveKitProtocol = URL.canParse(LIVEKIT_URL) ? new URL(LIVEKIT_URL).protocol : null;
if (liveKitProtocol !== 'wss:' && (NODE_ENV === 'production' || liveKitProtocol !== 'ws:')) {
  console.error('Set LIVEKIT_URL to a valid WebSocket URL. Production requires wss://.');
  process.exit(1);
}

app.disable('x-powered-by');
app.use(cors({ origin: allowedOrigins }));
const io = require('socket.io')(http, {
  cors: { origin: allowedOrigins },
  allowRequest(req, callback) {
    const { origin, host } = req.headers;
    const sameOrigin = origin === 'https://' + host || origin === 'http://' + host;
    callback(null, io.engine.clientsCount < 100 && (!origin || sameOrigin || allowedOrigins.includes(origin)));
  },
  maxHttpBufferSize: 8 * MIB,
});

const activeRooms = new Set();
const roomTimers = Object.create(null);
const roomTimerConfig = Object.create(null);
const roomVideos = Object.create(null);
const roomCleanupTimers = Object.create(null);
const roomTodos = Object.create(null);
const chatHistory = createHistory({ maxEntries: 1000, maxRoomBytes: 8 * MIB, maxTotalBytes: 32 * MIB });
const whiteboardHistory = createHistory({ maxEntries: 10000, maxRoomBytes: MIB, maxTotalBytes: 16 * MIB });
const channel = roomId => 'study:' + roomId;

function timerDuration(value, fallback, maximum) {
  return Number.isFinite(value) ? Math.min(Math.max(Math.round(value), 60), maximum) : fallback;
}

// --- HEALTH CHECK ENDPOINT ---
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    activeRooms: activeRooms.size,
    environment: NODE_ENV,
    version: '1.0.0'
  });
});

// --- CREATE ROOM ENDPOINT ---
app.get('/api/create-room', (req, res) => {
  try {
    const roomId = nanoid(10); // Secure random ID
    console.log('🎉 New room created:', roomId);
    res.set('Cache-Control', 'no-store').json({ roomId });
  } catch (error) {
    console.error('Error creating room:', error);
    res.status(500).json({ error: 'Failed to create room' });
  }
});

app.use(express.static(clientDist));
app.get(['/', '/room/:roomId'], (req, res, next) => {
  res.sendFile(path.join(clientDist, 'index.html'), error => {
    if (error?.code === 'ENOENT') {
      res.status(503).send('Client build missing. Run npm run build or use the Vite development server.');
    } else if (error) {
      next(error);
    }
  });
});

// --- SOCKET.IO CONNECTION ---
io.on('connection', (socket) => {
  console.log('👤 Client connected:', socket.id);

  let roomErrorAt = 0;
  const reject = (message) => {
    const now = Date.now();
    if (now - roomErrorAt < 1500) return;
    roomErrorAt = now;
    socket.emit('room-error', { message });
  };
  const rateLimits = Object.create(null);
  const allow = (key, max, windowMs = 1000) => {
    const now = Date.now();
    const budget = rateLimits[key];
    if (!budget || now >= budget.until) {
      rateLimits[key] = { until: now + windowMs, count: 1 };
      return true;
    }
    return ++budget.count <= max;
  };

  const onRoomEvent = (event, handler, { scalar = false, limit = 30 } = {}) => {
    socket.on(event, (payload) => {
      const roomId = scalar ? payload : isObject(payload) ? payload.roomId : undefined;
      if (!isRoomId(roomId) || socket.data.roomId !== roomId || !socket.rooms.has(channel(roomId))) {
        return reject('Join the room before using its shared tools.');
      }
      if (!allow(event, limit)) {
        if (event !== 'draw-line') reject('Too many requests. Try again in a moment.');
        return;
      }
      handler(payload);
    });
  };

  const joinRoom = (roomId) => {
    try {
      if (!isRoomId(roomId)) return reject('Use a room code with letters, numbers, hyphens or underscores.');
      if (socket.data.roomId) {
        if (socket.data.roomId !== roomId) reject('Leave your current room first.');
        return;
      }
      if (!activeRooms.has(roomId) && activeRooms.size >= ROOMS_MAX) {
        return reject('Study Sync is at room capacity. Try again shortly.');
      }
      clearTimeout(roomCleanupTimers[roomId]);
      delete roomCleanupTimers[roomId];
      activeRooms.add(roomId);
      socket.join(channel(roomId));
      socket.data.roomId = roomId;
      socket.emit('chat-history', chatHistory.get(roomId));

      // Send timer state
      const timerState = roomTimers[roomId];
      if (timerState) {
        const elapsed = timerState.paused ? 0 : Math.floor((Date.now() - timerState.startTime) / 1000);
        const remaining = Math.max(timerState.remaining - elapsed, 0);

        socket.emit('timer-state', {
          mode: timerState.mode,
          time: remaining,
          isRunning: !!timerState.intervalId,
          paused: !!timerState.paused,
          loop: !!timerState.loop,
          studyDuration: timerState.studyDuration,
          breakDuration: timerState.breakDuration,
          sessionsCompleted: timerState.sessionsCompleted || 0
        });
      } else {
        // No active countdown — still send whatever study/break durations
        // were last configured for this room (defaults if never set) so a
        // late joiner's pre-start screen matches everyone else's instead
        // of silently resetting to 25/5.
        const config = roomTimerConfig[roomId] || { studyDuration: 1500, breakDuration: 300 };
        socket.emit('timer-state', {
          mode: 'study',
          time: config.studyDuration,
          isRunning: false,
          paused: false,
          loop: false,
          studyDuration: config.studyDuration,
          breakDuration: config.breakDuration,
          sessionsCompleted: 0
        });
      }

      sendVideoState(roomId, true);
      socket.emit('load-history', whiteboardHistory.get(roomId));
      socket.emit('todos-updated', { todos: roomTodos[roomId] || [] });
      socket.emit('room-joined');
    } catch (error) {
      console.error('Error in join-room:', error);
      reject('Failed to join the room.');
    }
  };
  socket.on('join-room', roomId => { if (allow('join-room', 4)) joinRoom(roomId); });

  onRoomEvent('get-livekit-token', async ({ roomId, userName }) => {
    try {
      const name = typeof userName === 'string' ? userName.trim().slice(0, 50) : '';
      if (!name) return reject('A display name is required for the call.');
      const token = new AccessToken(LIVEKIT_API_KEY, LIVEKIT_API_SECRET, {
        identity: socket.id,
        name,
        ttl: '10m',
      });
      token.addGrant({ roomJoin: true, room: roomId });
      socket.emit('livekit-token', { token: await token.toJwt(), url: LIVEKIT_URL });
    } catch (error) {
      console.error('Token generation failed:', error);
      reject('Failed to join the call.');
    }
  }, { limit: 2 });

  function sendVideoState(roomId, clearIfEmpty = false) {
    const state = roomVideos[roomId];
    if (!state) {
      if (clearIfEmpty) socket.emit('video-clear');
      return;
    }
    const elapsed = state.isPlaying ? (Date.now() - state.lastUpdated) / 1000 : 0;
    socket.emit('video-sync-join', {
      videoId: state.videoId,
      isPlaying: state.isPlaying,
      seekTime: Math.max(0, state.timestamp + elapsed),
    });
  }
  onRoomEvent('request-video-state', sendVideoState, { scalar: true, limit: 4 });

  onRoomEvent('chat-message', ({ roomId, message, sender, attachment }) => {
    if (typeof sender !== 'string' || !sender.trim() || typeof message !== 'string') return;
    if (attachment != null && !allow('attachments', 3, 30_000)) {
      return reject('Attachment limit reached. Try again in a moment.');
    }
    const file = attachment == null ? null : readAttachment(attachment);
    if (attachment != null && !file) return reject('The attachment could not be sent.');
    const msg = {
      id: nanoid(), sender: sender.trim().slice(0, 20), message: message.trim().slice(0, 500),
      attachment: file, timestamp: Date.now(),
    };
    if (!msg.message && !msg.attachment) return;
    const first = chatHistory.append(roomId, msg, Buffer.byteLength(JSON.stringify(msg)));
    if (!first) return reject('Chat storage is full. Try again shortly.');
    io.to(channel(roomId)).emit('chat-message', msg, first.id);
  }, { limit: 8 });

  // 5. VIDEO LOAD
  onRoomEvent('video-load', ({ roomId, videoId }) => {
    try {
      if (typeof videoId !== 'string') return;

      // Validate YouTube video ID format (11 characters, alphanumeric + _ -)
      if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
        reject('Invalid YouTube video ID.');
        return;
      }

      roomVideos[roomId] = {
        videoId,
        isPlaying: true,
        timestamp: 0,
        lastUpdated: Date.now()
      };

      io.to(channel(roomId)).emit('video-load', videoId);
      console.log(`📺 Video loaded in room ${roomId}: ${videoId}`);
    } catch (error) {
      console.error('Error in video-load:', error);
    }
  });

  // 6. VIDEO CLEAR
  onRoomEvent('video-clear', (roomId) => {
    try {
      if (!roomId) return;

      if (roomVideos[roomId]) {
        delete roomVideos[roomId];
      }

      io.to(channel(roomId)).emit('video-clear');
      console.log(`🗑️ Video cleared in room ${roomId}`);
    } catch (error) {
      console.error('Error in video-clear:', error);
    }
  }, { scalar: true });

  // 7. VIDEO ACTION
  onRoomEvent('video-action', ({ roomId, action, time }) => {
    try {
      if (!roomVideos[roomId] || !['play', 'pause'].includes(action) || !Number.isFinite(time)) return;
      time = Math.min(Math.max(time, 0), 7 * 24 * 60 * 60);
      roomVideos[roomId].isPlaying = action === 'play';
      roomVideos[roomId].timestamp = time;
      roomVideos[roomId].lastUpdated = Date.now();

      socket.to(channel(roomId)).emit('video-action', { action, time });
    } catch (error) {
      console.error('Error in video-action:', error);
    }
  });

  // 7b. UPDATE TIMER CONFIG (edit study/break duration before starting)
  onRoomEvent('update-timer-config', ({ roomId, studyDuration, breakDuration }) => {
    try {
      if (!roomId) return;

      // Only while nothing is actively counting down for this room — an
      // edit landing mid-session would silently rewrite someone else's
      // in-progress countdown, which is never what's intended here.
      if (roomTimers[roomId]) return;

      // Clamp to sane bounds: 1 min–4 hrs for study, 1 min–1 hr for break.
      const sanitizedStudy = timerDuration(studyDuration, 1500, 14400);
      const sanitizedBreak = timerDuration(breakDuration, 300, 3600);

      roomTimerConfig[roomId] = { studyDuration: sanitizedStudy, breakDuration: sanitizedBreak };
      io.to(channel(roomId)).emit('timer-config-updated', roomTimerConfig[roomId]);
    } catch (error) {
      console.error('Error in update-timer-config:', error);
    }
  });

  // 8. START TIMER
  onRoomEvent('start-timer', ({ roomId, studyDuration, breakDuration, loop }) => {
    try {
      if (!roomId) return;

      // Clear existing timer
      if (roomTimers[roomId]?.intervalId) {
        clearInterval(roomTimers[roomId].intervalId);
      }

      const sanitizedStudy = timerDuration(studyDuration, 1500, 14400);
      const sanitizedBreak = timerDuration(breakDuration, 300, 3600);

      // Keep the persistent config in sync too, so it's still correct if
      // the timer later stops naturally and falls back to "not running".
      roomTimerConfig[roomId] = { studyDuration: sanitizedStudy, breakDuration: sanitizedBreak };

      const startTime = Date.now();
      roomTimers[roomId] = {
        mode: 'study',
        remaining: sanitizedStudy,
        studyDuration: sanitizedStudy,
        breakDuration: sanitizedBreak,
        loop: loop === true,
        startTime,
        intervalId: null,
        paused: false,
        sessionsCompleted: 0
      };

      const tick = () => {
        if (!roomTimers[roomId] || roomTimers[roomId].paused) return;

        const elapsed = Math.floor((Date.now() - roomTimers[roomId].startTime) / 1000);
        const timeLeft = Math.max(roomTimers[roomId].remaining - elapsed, 0);

        io.to(channel(roomId)).emit('timer-update', {
          mode: roomTimers[roomId].mode,
          time: timeLeft,
          sessionsCompleted: roomTimers[roomId].sessionsCompleted
        });

        if (timeLeft <= 0) {
          const currentMode = roomTimers[roomId].mode;

          // A "session" is one completed focus/study block — matches the
          // classic Pomodoro convention of counting finished work
          // intervals, not breaks.
          if (currentMode === 'study') {
            roomTimers[roomId].sessionsCompleted = (roomTimers[roomId].sessionsCompleted || 0) + 1;
          }

          io.to(channel(roomId)).emit('timer-phase-complete', {
            mode: currentMode,
            sessionsCompleted: roomTimers[roomId].sessionsCompleted
          });

          const isStudy = currentMode === 'study';

          // Stop if break ended and no loop
          if (!isStudy && !roomTimers[roomId].loop) {
            const finishedStudyDuration = roomTimers[roomId].studyDuration;
            const finishedBreakDuration = roomTimers[roomId].breakDuration;
            clearInterval(roomTimers[roomId].intervalId);
            delete roomTimers[roomId];
            io.to(channel(roomId)).emit('timer-reset');
            io.to(channel(roomId)).emit('timer-state', {
              mode: 'study',
              // Fall back to the durations that were actually used for
              // this session rather than a hardcoded 25:00, so the
              // pre-start screen still reflects what the room configured.
              time: finishedStudyDuration,
              isRunning: false,
              paused: false,
              loop: false,
              studyDuration: finishedStudyDuration,
              breakDuration: finishedBreakDuration,
              sessionsCompleted: 0
            });
            return;
          }

          // Switch mode
          roomTimers[roomId].mode = isStudy ? 'break' : 'study';
          roomTimers[roomId].remaining = isStudy
            ? roomTimers[roomId].breakDuration
            : roomTimers[roomId].studyDuration;
          roomTimers[roomId].startTime = Date.now();

          io.to(channel(roomId)).emit('timer-state', {
            mode: roomTimers[roomId].mode,
            time: roomTimers[roomId].remaining,
            isRunning: true,
            paused: false,
            loop: roomTimers[roomId].loop,
            sessionsCompleted: roomTimers[roomId].sessionsCompleted
          });
        }
      };

      roomTimers[roomId].intervalId = setInterval(tick, 1000);
      tick();

      io.to(channel(roomId)).emit('timer-started');
      io.to(channel(roomId)).emit('timer-state', {
        mode: roomTimers[roomId].mode,
        time: roomTimers[roomId].remaining,
        isRunning: true,
        paused: false,
        loop: roomTimers[roomId].loop,
        sessionsCompleted: roomTimers[roomId].sessionsCompleted
      });

      console.log(`⏱️ Timer started in room ${roomId} (${studyDuration}s study, ${breakDuration}s break)`);
    } catch (error) {
      console.error('Error in start-timer:', error);
    }
  });

  // 9. PAUSE TIMER
  onRoomEvent('pause-timer', ({ roomId }) => {
    try {
      if (!roomId || !roomTimers[roomId]) return;

      if (!roomTimers[roomId].paused) {
        const elapsed = Math.floor((Date.now() - roomTimers[roomId].startTime) / 1000);
        roomTimers[roomId].remaining = Math.max(roomTimers[roomId].remaining - elapsed, 0);
        roomTimers[roomId].paused = true;

        io.to(channel(roomId)).emit('timer-paused');
        io.to(channel(roomId)).emit('timer-state', {
          mode: roomTimers[roomId].mode,
          time: roomTimers[roomId].remaining,
          isRunning: !!roomTimers[roomId].intervalId,
          paused: true,
          loop: roomTimers[roomId].loop,
          sessionsCompleted: roomTimers[roomId].sessionsCompleted || 0
        });

        console.log(`⏸️ Timer paused in room ${roomId}`);
      }
    } catch (error) {
      console.error('Error in pause-timer:', error);
    }
  });

  // 10. RESUME TIMER
  onRoomEvent('resume-timer', ({ roomId }) => {
    try {
      if (!roomId || !roomTimers[roomId]) return;

      if (roomTimers[roomId].paused) {
        roomTimers[roomId].startTime = Date.now();
        roomTimers[roomId].paused = false;

        io.to(channel(roomId)).emit('timer-resumed');
        io.to(channel(roomId)).emit('timer-state', {
          mode: roomTimers[roomId].mode,
          time: roomTimers[roomId].remaining,
          isRunning: true,
          paused: false,
          loop: roomTimers[roomId].loop,
          sessionsCompleted: roomTimers[roomId].sessionsCompleted || 0
        });

        console.log(`▶️ Timer resumed in room ${roomId}`);
      }
    } catch (error) {
      console.error('Error in resume-timer:', error);
    }
  });

  // 11. RESET TIMER
  onRoomEvent('reset-timer', ({ roomId }) => {
    try {
      if (!roomId) return;

      if (roomTimers[roomId]) {
        clearInterval(roomTimers[roomId].intervalId);
        delete roomTimers[roomId];
      }

      const config = roomTimerConfig[roomId] || { studyDuration: 1500, breakDuration: 300 };

      io.to(channel(roomId)).emit('timer-reset');
      io.to(channel(roomId)).emit('timer-state', {
        mode: 'study',
        time: config.studyDuration,
        isRunning: false,
        paused: false,
        loop: false,
        studyDuration: config.studyDuration,
        breakDuration: config.breakDuration,
        sessionsCompleted: 0
      });

      console.log(`🔄 Timer reset in room ${roomId}`);
    } catch (error) {
      console.error('Error in reset-timer:', error);
    }
  });

  onRoomEvent('draw-line', (data) => {
    const drawing = readDrawing(data);
    if (!drawing) return;
    const { roomId } = drawing;
    if (!whiteboardHistory.append(roomId, drawing, Buffer.byteLength(JSON.stringify(drawing)))) {
      return reject('Whiteboard storage is full. Try again shortly.');
    }
    socket.to(channel(roomId)).emit('draw-line', drawing);
  }, { limit: 240 });
  onRoomEvent('clear-board', ({ roomId }) => {
    whiteboardHistory.clear(roomId);
    socket.to(channel(roomId)).emit('clear-board');
  });

  // 14. TODO - GET
  onRoomEvent('get-todos', ({ roomId }) => {
    try {
      if (!roomId) return;

      if (!roomTodos[roomId]) {
        roomTodos[roomId] = [];
      }

      socket.emit('todos-updated', { todos: roomTodos[roomId] });
    } catch (error) {
      console.error('Error in get-todos:', error);
    }
  });

  // 15. TODO - ADD
  onRoomEvent('add-todo', ({ roomId, todo }) => {
    try {
      if (!isObject(todo) || typeof todo.text !== 'string') return;

      const sanitizedText = todo.text.trim().substring(0, 100);
      if (!sanitizedText) return;

      const ALLOWED_PRIORITIES = ['low', 'medium', 'high'];
      const sanitizedPriority = ALLOWED_PRIORITIES.includes(todo.priority) ? todo.priority : 'medium';

      if (!roomTodos[roomId]) {
        roomTodos[roomId] = [];
      }

      const newTodo = {
        id: Date.now() + Math.random(),
        text: sanitizedText,
        completed: false,
        priority: sanitizedPriority,
        createdBy: socket.id,
        createdAt: Date.now()
      };

      if (roomTodos[roomId].length >= TODO_MAX) return reject('This list is full. Delete a task before adding more.');
      roomTodos[roomId].push(newTodo);
      io.to(channel(roomId)).emit('todos-updated', { todos: roomTodos[roomId] });
      console.log(`✅ Todo added in room ${roomId}: "${sanitizedText}"`);
    } catch (error) {
      console.error('Error in add-todo:', error);
    }
  });

  // 16. TODO - TOGGLE
  onRoomEvent('toggle-todo', ({ roomId, todoId }) => {
    try {
      if (!Number.isFinite(todoId)) return;
      if (!roomTodos[roomId]) return;

      const todo = roomTodos[roomId].find(t => t.id === todoId);
      if (todo) {
        todo.completed = !todo.completed;
        io.to(channel(roomId)).emit('todos-updated', { todos: roomTodos[roomId] });
        console.log(`✅ Todo toggled in room ${roomId}`);
      }
    } catch (error) {
      console.error('Error in toggle-todo:', error);
    }
  });

  // 17. TODO - DELETE
  onRoomEvent('delete-todo', ({ roomId, todoId }) => {
    try {
      if (!Number.isFinite(todoId)) return;
      if (!roomTodos[roomId]) return;

      roomTodos[roomId] = roomTodos[roomId].filter(t => t.id !== todoId);
      io.to(channel(roomId)).emit('todos-updated', { todos: roomTodos[roomId] });
      console.log(`🗑️ Todo deleted from room ${roomId}`);
    } catch (error) {
      console.error('Error in delete-todo:', error);
    }
  });

  if (socket.handshake.auth.roomId !== undefined) joinRoom(socket.handshake.auth.roomId);

  socket.on('disconnect', () => {
    const roomId = socket.data.roomId;
    if (!roomId || io.sockets.adapter.rooms.has(channel(roomId))) return;
    roomCleanupTimers[roomId] = setTimeout(() => {
      clearInterval(roomTimers[roomId]?.intervalId);
      delete roomTimers[roomId];
      delete roomTimerConfig[roomId];
      delete roomVideos[roomId];
      delete roomTodos[roomId];
      delete roomCleanupTimers[roomId];
      chatHistory.clear(roomId);
      whiteboardHistory.clear(roomId);
      activeRooms.delete(roomId);
    }, ROOM_CLEANUP_DELAY);
    roomCleanupTimers[roomId].unref();
  });
});

// --- GRACEFUL SHUTDOWN ---
process.on('SIGTERM', () => {
  console.log('👋 SIGTERM signal received, shutting down gracefully...');

  // Clear all timer intervals
  Object.values(roomTimers).forEach(timer => {
    if (timer.intervalId) {
      clearInterval(timer.intervalId);
    }
  });

  // Clear all cleanup timers
  Object.values(roomCleanupTimers).forEach(timer => {
    clearTimeout(timer);
  });

  // Close server
  io.close(() => {
    console.log('✅ Server closed gracefully');
    process.exit(0);
  });

  // Force close after 10 seconds
  setTimeout(() => {
    console.error('❌ Forced shutdown after timeout');
    process.exit(1);
  }, 10000);
});

process.on('SIGINT', () => {
  console.log('👋 SIGINT signal received, shutting down gracefully...');
  process.emit('SIGTERM');
});

// --- START SERVER ---
http.listen(PORT, HOST, () => {
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('  🎓 Study Sync Server');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log(`  🚀 Server:  http://localhost:${http.address().port}`);
  console.log(`  💚 Health:  http://localhost:${http.address().port}/health`);
  console.log(`  🔑 LiveKit: ${LIVEKIT_API_KEY ? '✓ Configured' : '✗ Missing'}`);
  console.log(`  🌍 Mode:    ${NODE_ENV}`);
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
});
