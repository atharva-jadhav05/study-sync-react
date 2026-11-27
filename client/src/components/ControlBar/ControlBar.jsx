import React from 'react';
import { Mic, MicOff, Video, VideoOff, Monitor, MonitorOff, Hand, PhoneOff } from 'lucide-react';
import './ControlBar.css';

// strokeWidth 2 — the popup/toolbar icons elsewhere in the app (YouTube
// header, Whiteboard sidebar) use lucide's default weight, not a heavier
// one. 2.4 read as too bulky once these buttons got smaller/flatter.
const ICON_STROKE = 2;

const ControlBar = ({
    isMicOn,
    isCameraOn,
    isScreenSharing,
    isHandRaised,
    onToggleMic,
    onToggleCamera,
    onToggleScreenShare,
    onToggleHandRaise,
    onLeave
}) => {
    return (
        <div className="controls-bar">
            <button
                className={`control-btn ${!isMicOn ? 'off' : ''}`}
                onClick={onToggleMic}
                title={isMicOn ? 'Mute Microphone' : 'Unmute Microphone'}
            >
                {isMicOn ? <Mic size={20} strokeWidth={ICON_STROKE} /> : <MicOff size={20} strokeWidth={ICON_STROKE} />}
            </button>

            <button
                className={`control-btn ${!isCameraOn ? 'off' : ''}`}
                onClick={onToggleCamera}
                title={isCameraOn ? 'Turn Off Camera' : 'Turn On Camera'}
            >
                {isCameraOn ? <Video size={20} strokeWidth={ICON_STROKE} /> : <VideoOff size={20} strokeWidth={ICON_STROKE} />}
            </button>

            <button
                className={`control-btn ${isScreenSharing ? 'active' : ''}`}
                onClick={onToggleScreenShare}
                title={isScreenSharing ? 'Stop Sharing Screen' : 'Share Screen'}
            >
                {isScreenSharing ? <MonitorOff size={20} strokeWidth={ICON_STROKE} /> : <Monitor size={20} strokeWidth={ICON_STROKE} />}
            </button>

            <button
                className={`control-btn ${isHandRaised ? 'active' : ''}`}
                onClick={onToggleHandRaise}
                title={isHandRaised ? 'Lower Hand' : 'Raise Hand'}
            >
                <Hand size={20} strokeWidth={ICON_STROKE} />
            </button>

            <button
                className="control-btn leave-btn-icon"
                onClick={onLeave}
                title="Leave Room"
            >
                <PhoneOff size={20} strokeWidth={ICON_STROKE} />
            </button>
        </div>
    );
};

export default ControlBar;