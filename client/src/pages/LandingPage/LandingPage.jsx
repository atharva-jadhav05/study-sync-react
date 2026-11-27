import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, Loader2, Mic, MicOff, Plus, Sparkles, Video, VideoOff } from 'lucide-react';
import './LandingPage.css';

const LandingPage = () => {
  const navigate = useNavigate();
  const videoRef = useRef(null);
  const media = useRef({});
  const lifetime = useRef(null);
  const [userName, setUserName] = useState('');
  const [joinId, setJoinId] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [camera, setCamera] = useState(null);
  const [mic, setMic] = useState(null);
  const [pendingDevice, setPendingDevice] = useState(null);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [mediaError, setMediaError] = useState('');
  const [roomError, setRoomError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const streams = media.current;
    lifetime.current = controller;
    return () => {
      controller.abort();
      for (const stream of Object.values(streams)) {
        stream.getTracks().forEach(track => track.stop());
      }
    };
  }, []);

  useEffect(() => {
    videoRef.current.srcObject = camera;
  }, [camera]);

  useEffect(() => {
    if (!mic || !window.AudioContext) return;

    const context = new AudioContext();
    const source = context.createMediaStreamSource(mic);
    const analyser = context.createAnalyser();
    analyser.fftSize = 256;
    source.connect(analyser);
    const samples = new Uint8Array(analyser.frequencyBinCount);
    const interval = setInterval(() => {
      analyser.getByteFrequencyData(samples);
      setIsSpeaking(samples.reduce((sum, sample) => sum + sample, 0) / samples.length > 30);
    }, 100);

    return () => {
      clearInterval(interval);
      source.disconnect();
      void context.close();
    };
  }, [mic]);

  const toggleDevice = async (device) => {
    const updateStream = device === 'video' ? setCamera : setMic;
    setMediaError('');

    if (media.current[device]) {
      media.current[device].getTracks().forEach(track => track.stop());
      delete media.current[device];
      updateStream(null);
      if (device === 'audio') setIsSpeaking(false);
      return;
    }

    const { signal } = lifetime.current;
    setPendingDevice(device);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ [device]: true });
      if (signal.aborted) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      media.current[device] = stream;
      updateStream(stream);
    } catch {
      if (!signal.aborted) {
        const label = device === 'video' ? 'camera' : 'microphone';
        setMediaError(`Couldn’t start your ${label}. You can still enter a room.`);
      }
    } finally {
      if (!signal.aborted) setPendingDevice(null);
    }
  };

  const enterRoom = (roomId, isCreator) => {
    const userLabel = userName.trim() || `Guest_${Math.floor(Math.random() * 1000)}`;
    const hasLiveTrack = (device) =>
      media.current[device]?.getTracks().some(track => track.readyState === 'live') ?? false;
    const state = {
      initialMic: hasLiveTrack('audio'),
      initialCam: hasLiveTrack('video'),
      userName: userLabel,
      isCreator,
    };
    for (const stream of Object.values(media.current)) {
      stream.getTracks().forEach(track => track.stop());
    }
    navigate(`/room/${encodeURIComponent(roomId)}`, { state });
  };

  const handleCreate = async () => {
    const { signal } = lifetime.current;
    setRoomError('');
    setIsCreating(true);
    try {
      const response = await fetch('/api/create-room', { signal });
      if (!response.ok) throw new Error('Room creation failed');
      const { roomId } = await response.json();
      if (typeof roomId !== 'string' || !roomId.trim()) throw new Error('Missing room ID');
      enterRoom(roomId, true);
    } catch {
      if (!signal.aborted) setRoomError('Couldn’t create a room. Try again.');
    } finally {
      if (!signal.aborted) setIsCreating(false);
    }
  };

  const handleJoin = (event) => {
    event.preventDefault();
    const roomId = joinId.trim();
    if (isCreating || !roomId) return;
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(roomId)) {
      setRoomError('Use a room code with letters, numbers, hyphens or underscores.');
      return;
    }
    enterRoom(roomId, false);
  };

  const previewName = userName.trim() || 'You';
  const initials = Array.from(previewName)[0].toUpperCase();

  return (
    <div className="landing-page">
      <header className="top-bar landing-header">
        <div className="landing-brand">
          <Sparkles size={18} aria-hidden="true" />
          <span>Study<span>Sync</span></span>
        </div>
      </header>

      <main className="landing-main">
        <div className="landing-layout">
          <section className="landing-preview" aria-label="Camera preview">
            <div className={`vg-tile landing-tile ${mic && isSpeaking ? 'is-speaking' : ''}`}>
              <video
                ref={videoRef}
                className={`vg-video vg-video--mirror ${camera ? '' : 'vg-video--hidden'}`}
                autoPlay
                muted
                playsInline
                aria-hidden="true"
              />
              {!camera && (
                <div className="vg-placeholder landing-placeholder">
                  <div className="vg-avatar landing-avatar" aria-hidden="true">{initials}</div>
                  <span>Camera is off</span>
                </div>
              )}
              <div className="vg-nametag vg-nametag--you">
                <span className="vg-you-badge" aria-hidden="true">YOU</span>
                <span>{previewName}</span>
              </div>
              <div className="controls-bar landing-preview-controls">
                <button
                  type="button"
                  className={`control-btn ${mic ? '' : 'off'}`}
                  aria-label="Microphone"
                  aria-pressed={Boolean(mic)}
                  title={mic ? 'Mute microphone' : 'Turn on microphone'}
                  disabled={pendingDevice !== null}
                  onClick={() => toggleDevice('audio')}
                >
                  {mic ? <Mic /> : <MicOff />}
                </button>
                <button
                  type="button"
                  className={`control-btn ${camera ? '' : 'off'}`}
                  aria-label="Camera"
                  aria-pressed={Boolean(camera)}
                  title={camera ? 'Turn off camera' : 'Turn on camera'}
                  disabled={pendingDevice !== null}
                  onClick={() => toggleDevice('video')}
                >
                  {camera ? <Video /> : <VideoOff />}
                </button>
              </div>
            </div>
            {pendingDevice && <p className="landing-device-message" role="status">Waiting for device permission…</p>}
            {mediaError && <p className="landing-device-message" role="alert">{mediaError}</p>}
          </section>

          <section className="landing-entry" aria-labelledby="entry-title">
            <h1 id="entry-title">Study room</h1>

            <div className="landing-field">
              <label htmlFor="username">Display name <span>Optional</span></label>
              <input
                id="username"
                autoComplete="nickname"
                placeholder="Enter your name"
                value={userName}
                onChange={(event) => setUserName(event.target.value)}
                maxLength={20}
              />
            </div>

            <button
              type="button"
              onClick={handleCreate}
              disabled={isCreating}
              className="landing-action landing-action-primary"
            >
              {isCreating ? <Loader2 className="landing-spinner" size={17} /> : <Plus size={17} />}
              {isCreating ? 'Creating room…' : 'Create new room'}
            </button>
            <form className="landing-join landing-field" onSubmit={handleJoin}>
              <label htmlFor="roomid">Room code</label>
              <div className="landing-join-row">
                <input
                  id="roomid"
                  placeholder="Enter room code"
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  value={joinId}
                  onChange={(event) => {
                    setJoinId(event.target.value);
                    setRoomError('');
                  }}
                />
                <button
                  type="submit"
                  className="landing-action"
                  disabled={!joinId.trim() || isCreating}
                >
                  Join <ArrowRight size={15} />
                </button>
              </div>
            </form>
            {roomError && <p className="landing-room-error" role="alert">{roomError}</p>}
          </section>
        </div>
      </main>
    </div>
  );
};

export default LandingPage;
