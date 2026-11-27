import { useState, useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { Link2, Check, X } from 'lucide-react';
import './RoomCode.css';

const SEEN_KEY_PREFIX = 'studysync_room_intro_seen_';

const RoomCode = ({ roomId }) => {
  const location = useLocation();
  const seenKey = `${SEEN_KEY_PREFIX}${roomId}`;
  const [visible, setVisible] = useState(() =>
    location.state?.isCreator !== false && !sessionStorage.getItem(seenKey)
  );
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (visible) sessionStorage.setItem(seenKey, '1');
  }, [seenKey, visible]);

  const handleCopy = async () => {
    const link = `${window.location.origin}/room/${roomId}`;
    try {
      await navigator.clipboard.writeText(link);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = link;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      try {
        document.execCommand('copy');
      } catch {
        document.body.removeChild(textarea);
        return;
      }
      document.body.removeChild(textarea);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  if (!visible) return null;

  return (
    <div className="room-intro-overlay" onClick={() => setVisible(false)}>
      <div className="room-intro-modal" onClick={(e) => e.stopPropagation()}>
        <button className="room-intro-close" onClick={() => setVisible(false)} title="Close">
          <X size={16} />
        </button>

        <h3>Your study room is ready</h3>
        <p>Share this link so others can join you.</p>

        <div className="room-intro-link-row">
          <span className="room-intro-link-text">{`${window.location.host}/room/${roomId}`}</span>
          <button
            className={`room-intro-copy-btn ${copied ? 'copied' : ''}`}
            onClick={handleCopy}
          >
            {copied ? <Check size={14} /> : <Link2 size={14} />}
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default RoomCode;
