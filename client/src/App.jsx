import { BrowserRouter, Routes, Route, useParams, useNavigate } from 'react-router-dom';
import { useState, useEffect } from 'react';
import io from 'socket.io-client';
import { Youtube, Pencil } from 'lucide-react';

// Pages & Components
import LandingPage from './pages/LandingPage/LandingPage';
import Whiteboard from './components/WhiteBoard/Whiteboard';
import YouTubePlayer from './components/YouTubePlayer/YouTubePlayer';
import ChatBox from './components/ChatBox/ChatBox';
import Timer from './components/Timer/Timer';
import VideoChat from './components/VideoChat/VideoChat';
import TodoList from "./components/ToDoList/TodoList";
import ControlBar from './components/ControlBar/ControlBar';
import PaginationControl from './components/Paginationcontrol/Paginationcontrol';
import RoomCode from './components/RoomCode/RoomCode';
import './App.css';

// --- THE MAIN ROOM COMPONENT ---
const StudyRoom = () => {
  const { roomId } = useParams();
  const navigate = useNavigate();

  const [socket] = useState(() => io({ autoConnect: false, forceNew: true, auth: { roomId } }));
  const [connection, setConnection] = useState('Connecting to the room…');
  const [roomError, setRoomError] = useState('');
  const [showWhiteboard, setShowWhiteboard] = useState(false);
  const [showYouTube, setShowYouTube] = useState(false); // New state for YouTube popup

  // Control bar states (lifted from VideoChat)
  const [controlHandlers, setControlHandlers] = useState(null);
  const [controlStates, setControlStates] = useState({
    isMicOn: true,
    isCameraOn: true,
    isScreenSharing: false,
    isHandRaised: false
  });

  // Grid pagination state (lifted from VideoGrid via VideoChat) — rendered
  // in the bottom navbar next to ChatBox instead of floating over the grid.
  const [paginationState, setPaginationState] = useState(null);

  useEffect(() => {
    const onJoined = () => {
      setConnection('');
      setRoomError('');
    };
    const onDisconnected = () => setConnection('Reconnecting to the room…');
    const onError = ({ message }) => {
      setConnection('');
      setRoomError(message);
    };
    socket.on('room-joined', onJoined);
    socket.on('room-error', onError);
    socket.on('disconnect', onDisconnected);
    socket.on('connect_error', onDisconnected);
    socket.connect();
    return () => {
      socket.off('room-joined', onJoined);
      socket.off('room-error', onError);
      socket.off('disconnect', onDisconnected);
      socket.off('connect_error', onDisconnected);
      socket.disconnect();
    };
  }, [socket]);

  const handleLeaveRoom = () => {
    navigate('/');
  };

  return (
    <div className="app-container">
      {/* Top Bar */}
      <div className="top-bar">
        <Timer socket={socket} roomId={roomId} />
        <TodoList socket={socket} roomId={roomId} />
      </div>

      {/* One-time "share this room" popup — an overlay, not part of the
          top-bar flex row, so it can never disturb Timer/TodoList layout. */}
      <RoomCode roomId={roomId} />

      {/* Main Video Grid */}
      <div className="main-content">
        {(connection || roomError) && (
          <div className="room-notice" role={roomError ? 'alert' : 'status'}>
            {roomError || connection}
            {roomError && <button type="button" onClick={() => setRoomError('')}>Dismiss</button>}
          </div>
        )}
        <div className="video-grid">
          <VideoChat
            roomId={roomId}
            socket={socket}
            onControlsReady={setControlHandlers}
            onStatesChange={setControlStates}
            onPaginationChange={setPaginationState}
          />
        </div>

        {/* Whiteboard Overlay */}
        <div
          className="whiteboard-overlay"
          style={{ display: showWhiteboard ? 'flex' : 'none' }}
        >
          <Whiteboard
            socket={socket}
            roomId={roomId}
            onClose={() => setShowWhiteboard(false)}
          />
        </div>

        {/* YouTube Popup Overlay - Hidden by default */}
        <div className={`youtube-popup-container ${showYouTube ? 'visible' : 'hidden'}`}>
          <YouTubePlayer
            socket={socket}
            roomId={roomId}
            onClose={() => setShowYouTube(false)}
            onVideoActive={() => setShowYouTube(true)}
          />
        </div>
      </div>

      {/* Bottom Bar */}
      <div className="bottom-bar">
        {/* Left Side: YouTube & Whiteboard Toggles */}
        <div className="bottom-left-buttons">
          <button
            className={`icon-btn ${showYouTube ? 'active' : ''}`}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() => setShowYouTube(!showYouTube)}
            title="Toggle YouTube Player"
          >
            <Youtube size={18} strokeWidth={2} />
          </button>
          <button
            className={`icon-btn ${showWhiteboard ? 'active' : ''}`}
            onClick={() => setShowWhiteboard(!showWhiteboard)}
            title="Toggle Whiteboard"
          >
            <Pencil size={18} strokeWidth={2} />
          </button>
        </div>

        <ControlBar
          isMicOn={controlStates.isMicOn}
          isCameraOn={controlStates.isCameraOn}
          isScreenSharing={controlStates.isScreenSharing}
          isHandRaised={controlStates.isHandRaised}
          onToggleMic={controlHandlers?.toggleMic}
          onToggleCamera={controlHandlers?.toggleCamera}
          onToggleScreenShare={controlHandlers?.toggleScreenShare}
          onToggleHandRaise={controlHandlers?.toggleHandRaise}
          onLeave={handleLeaveRoom}
        />

        {/* Right group: grid pagination sits right beside chat, both
            vertically centered together regardless of either one's height */}
        <div className="bottom-right-group">
          <PaginationControl pagination={paginationState} />
          <ChatBox socket={socket} roomId={roomId} />
        </div>
      </div>
    </div>
  );
};

function RoomRoute() {
  const { roomId } = useParams();
  return <StudyRoom key={roomId} />;
}

// --- THE ROUTER ---
function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/room/:roomId" element={<RoomRoute />} />
      </Routes>
    </BrowserRouter>
  );
}

export default App;
