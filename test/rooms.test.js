const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { io } = require('../client/node_modules/socket.io-client');
const { MIB, createHistory, readAttachment } = require('../room-limits');

function receive(socket, event) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, onEvent);
      reject(new Error('Timed out waiting for ' + event));
    }, 4000);
    function onEvent(data) {
      clearTimeout(timer);
      resolve(data);
    }
    socket.once(event, onEvent);
  });
}

test('room joins, shared features, and snapshots after a transport reconnect', { timeout: 15000 }, async (t) => {
  const server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: '0',
      HOST: '127.0.0.1',
      NODE_ENV: 'production',
      LIVEKIT_API_KEY: 'test-key',
      LIVEKIT_API_SECRET: 'test-only-secret',
      LIVEKIT_URL: 'wss://example.invalid',
    },
  });
  t.after(() => server.kill());

  const origin = await new Promise((resolve, reject) => {
    let output = '';
    server.once('error', reject);
    server.once('exit', code => reject(new Error('Server exited while starting (' + code + ')')));
    server.stdout.on('data', chunk => {
      output = (output + chunk.toString()).slice(-4096);
      const port = /http:\/\/localhost:(\d+)\/health/.exec(output)?.[1];
      if (port) resolve('http://127.0.0.1:' + port);
    });
  });
  const endpoint = (path) => fetch(origin + path);
  const { roomId } = await (await endpoint('/api/create-room')).json();
  assert.equal((await (await endpoint('/health')).json()).status, 'ok');
  assert.equal((await endpoint('/server.js')).status, 404);
  if (existsSync(path.join(__dirname, '../client/dist/index.html'))) {
    const invite = await endpoint('/room/' + roomId);
    assert.equal(invite.status, 200);
    assert.match(await invite.text(), /<div id="root"/);
  }

  const openSocket = async (id, transport) => {
    const socket = io(origin, {
      autoConnect: false,
      forceNew: true,
      auth: id ? { roomId: id } : {},
      transports: [transport],
      reconnectionDelay: 50,
    });
    t.after(() => socket.disconnect());
    const connected = receive(socket, id ? 'room-joined' : 'connect');
    socket.connect();
    await connected;
    return socket;
  };
  const [first, second, visitor] = await Promise.all([
    openSocket(roomId, 'websocket'),
    openSocket(roomId, 'polling'),
    openSocket(undefined, 'websocket'),
  ]);
  const rejected = receive(visitor, 'room-error');
  visitor.emit('get-todos', { roomId });
  assert.match((await rejected).message, /Join the room/);
  visitor.emit('chat-message', null);

  const exchange = (source, destination, event, payload, response = event) => {
    const result = receive(destination, response);
    source.emit(event, payload);
    return result;
  };
  const chat = await exchange(first, second, 'chat-message', { roomId, sender: 'Sam', message: 'Hello' });
  const todo = await exchange(first, second, 'add-todo', { roomId, todo: { text: 'Review notes' } }, 'todos-updated');
  const stroke = {
    roomId, tool: 'pencil', color: '#000000', size: 5, prevX: 10, prevY: 10, currX: 15, currY: 15,
  };
  assert.deepEqual(await exchange(first, second, 'draw-line', stroke), stroke);
  const videoId = 'M7lc1UVf-VE';
  assert.equal(await exchange(first, second, 'video-load', { roomId, videoId }), videoId);
  await exchange(first, second, 'start-timer', { roomId, studyDuration: 1800, breakDuration: 300 }, 'timer-started');
  const paused = await exchange(first, second, 'pause-timer', { roomId }, 'timer-state');
  assert.equal(paused.paused, true);
  assert.equal(todo.todos[0].text, 'Review notes');

  const tokens = await Promise.all([first, second].map(socket =>
    exchange(socket, socket, 'get-livekit-token', { roomId, userName: 'Sam' }, 'livekit-token')
  ));
  const claims = tokens.map(({ url, token }) => {
    assert.equal(url, 'wss://example.invalid');
    return JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));
  });
  assert.equal(claims[0].name, 'Sam');
  assert.equal(claims[1].name, 'Sam');
  assert.notEqual(claims[0].sub, claims[1].sub);
  assert.equal(claims[0].video.room, roomId);

  const previousId = second.id;
  const snapshots = Promise.all([
    receive(second, 'chat-history'), receive(second, 'todos-updated'),
    receive(second, 'load-history'), receive(second, 'video-sync-join'),
    receive(second, 'timer-state'), receive(second, 'room-joined'),
  ]);
  second.io.engine.close();
  const [history, todos, drawing, video, timer] = await snapshots;
  assert.notEqual(second.id, previousId);
  assert.deepEqual(history, [chat]);
  assert.deepEqual(todos, todo);
  assert.deepEqual(drawing, [stroke]);
  assert.equal(video.videoId, videoId);
  assert.equal(timer.paused, true);
  assert.equal(timer.time, paused.time);
  assert.equal(
    (await exchange(second, first, 'chat-message', { roomId, sender: 'Sam', message: 'Reconnected' })).message,
    'Reconnected'
  );
});

test('history stays within both the per-room and total byte budgets', () => {
  const history = createHistory({ maxEntries: 3, maxRoomBytes: 10, maxTotalBytes: 12 });
  history.append('a', 'first', 5);
  history.append('b', 'second', 5);
  assert.equal(history.append('a', 'third', 6), 'third');
  assert.deepEqual(history.get('a'), ['third']);
  assert.equal(history.append('a', 'overflow', 8), null);
  history.clear('b');
  assert.equal(history.append('a', 'fits', 8), 'fits');
});

test('attachments preserve the 5 MiB limit and use download MIME for active content', () => {
  const file = (bytes) => readAttachment({
    name: 'test.html',
    kind: 'file',
    dataUrl: 'data:text/html;base64,' + Buffer.alloc(bytes).toString('base64'),
  });
  const limit = file(5 * MIB);
  assert.equal(limit.size, 5 * MIB);
  assert.match(limit.dataUrl, /^data:application\/octet-stream;base64,/);
  assert.equal(file(5 * MIB + 1), null);
});
