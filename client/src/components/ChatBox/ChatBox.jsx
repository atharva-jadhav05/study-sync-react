import { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useLocation } from 'react-router-dom';
import { Paperclip, Send, X, FileText, Download, MessageCircle } from 'lucide-react';
import './ChatBox.css';

// Files are base64-encoded and sent straight through the socket message
// payload — simplest thing that works without a separate upload endpoint.
// Keep this in sync with MAX_ATTACHMENT_BYTES in server.js, and note the
// server's Socket.IO maxHttpBufferSize needs enough headroom above this
// for base64 + JSON overhead (~4/3 the raw file size) or the message gets
// silently dropped by the socket layer before it ever reaches the handler.
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024; // 5MB

// Small fixed palette so each sender gets a stable, distinct avatar color
// (derived from their name) instead of everyone being the same blue.
// Rendered as translucent chips (bg + matching text color) rather than
// solid fills, to match the rest of the app's low-saturation dark theme.
const AVATAR_PALETTE = [
  '#3b82f6', // blue (accent)
  '#a855f7', // purple
  '#22c55e', // green
  '#eab308', // gold
  '#ec4899', // rose
  '#06b6d4', // teal
];

function colorForName(name) {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = name.charCodeAt(i) + ((hash << 5) - hash);
  return AVATAR_PALETTE[Math.abs(hash) % AVATAR_PALETTE.length];
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTime(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

const ChatBox = ({ socket, roomId }) => {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [isOpen, setIsOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);

  // Attachment picked but not yet sent — shown as a small preview chip
  // above the input so the user can back out before it goes out.
  const [pendingAttachment, setPendingAttachment] = useState(null); // { name, size, mimeType, dataUrl, kind }
  const [isAttaching, setIsAttaching] = useState(false);

  // Full-screen preview when an image bubble is clicked.
  const [lightboxSrc, setLightboxSrc] = useState(null);

  // Refs for "Click Outside" logic
  const chatWindowRef = useRef(null);
  const toggleBtnRef = useRef(null);
  const fileInputRef = useRef(null);

  // Ref to track state inside event listeners
  const isOpenRef = useRef(false);
  const chatEndRef = useRef(null);
  const lastMessageId = useRef(null);

  const location = useLocation();
  const userName = location.state?.userName || 'Guest';

  // 1. Socket Listener
  useEffect(() => {
    const onHistory = (history) => {
      const last = history.findIndex(msg => msg.id === lastMessageId.current);
      const missed = history.length - last - 1;
      lastMessageId.current = history.at(-1)?.id ?? null;
      setMessages(history);
      if (!isOpenRef.current && missed) setUnreadCount(prev => prev + missed);
    };
    const onMessage = (msg, firstId) => {
      lastMessageId.current = msg.id;
      setMessages((prev) => {
        if (firstId === msg.id) return [msg];
        const firstIndex = prev.findIndex(message => message.id === firstId);
        return [...prev.slice(Math.max(0, firstIndex)), msg];
      });

      // Increment badge only if chat is CLOSED
      if (!isOpenRef.current) {
        setUnreadCount(prev => prev + 1);
      }
    };
    socket.on('chat-history', onHistory);
    socket.on('chat-message', onMessage);
    return () => {
      socket.off('chat-history', onHistory);
      socket.off('chat-message', onMessage);
    };
  }, [socket]);

  // 2. Auto-scroll
  useEffect(() => {
    if (isOpen) {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, isOpen]);

  // 3. Click Outside to Close
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (
        isOpen &&
        chatWindowRef.current &&
        !chatWindowRef.current.contains(event.target) && // Clicked outside window
        toggleBtnRef.current &&
        !toggleBtnRef.current.contains(event.target)     // Clicked outside toggle button
      ) {
        setIsOpen(false);
        isOpenRef.current = false;
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [isOpen]);

  // 4. Escape closes the image lightbox
  useEffect(() => {
    if (!lightboxSrc) return;
    const handleEscape = (e) => e.key === 'Escape' && setLightboxSrc(null);
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [lightboxSrc]);

  const sendMessage = () => {
    // Guard against sending mid-FileReader-read: if a file was just picked
    // and hasn't finished being read into pendingAttachment yet, sending
    // now would go out as text-only and silently drop the attachment the
    // user thinks they attached. The Send button is disabled for the same
    // reason, but Enter-to-send bypasses that, so re-check here too.
    if (isAttaching) return;
    if (!input.trim() && !pendingAttachment) return;

    socket.emit('chat-message', {
      roomId,
      message: input,
      sender: userName,
      timestamp: Date.now(),
      attachment: pendingAttachment
        ? {
            name: pendingAttachment.name,
            size: pendingAttachment.size,
            mimeType: pendingAttachment.mimeType,
            dataUrl: pendingAttachment.dataUrl,
            kind: pendingAttachment.kind,
          }
        : null,
    });

    setInput('');
    setPendingAttachment(null);
  };

  const toggleChat = () => {
    setIsOpen(prev => {
      const newState = !prev;
      isOpenRef.current = newState;
      if (newState) setUnreadCount(0);
      return newState;
    });
  };

  const handleAttachClick = () => fileInputRef.current?.click();

  const handleFileSelected = (e) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow re-selecting the same file later
    if (!file) return;

    if (file.size > MAX_ATTACHMENT_BYTES) {
      alert(`"${file.name}" is too large to send (max ${formatBytes(MAX_ATTACHMENT_BYTES)}).`);
      return;
    }

    setIsAttaching(true);
    const reader = new FileReader();
    reader.onload = () => {
      setPendingAttachment({
        name: file.name,
        size: file.size,
        mimeType: file.type,
        dataUrl: reader.result,
        kind: file.type.startsWith('image/') ? 'image' : 'file',
      });
      setIsAttaching(false);
    };
    reader.onerror = () => {
      alert('Could not read that file — please try again.');
      setIsAttaching(false);
    };
    reader.readAsDataURL(file);
  };

  const removePendingAttachment = () => setPendingAttachment(null);

  // Group consecutive messages from the same sender so we're not repeating
  // an avatar + name on every single line.
  const isGroupStart = (i) => i === 0 || messages[i - 1].sender !== messages[i].sender;

  return (
    <div className="chat-widget">

      {/* THE CHAT WINDOW */}
      <div
        className={`chat-window ${isOpen ? 'open' : ''}`}
        ref={chatWindowRef}
      >
        <div className="chat-header">
          <span className="chat-header-title">Room Chat</span>
          <button onClick={() => setIsOpen(false)} className="close-mini-btn" title="Close">
            <X size={14} />
          </button>
        </div>

        <div className="chat-messages">
          {messages.length === 0 && (
            <div className="chat-empty-state">No messages yet — say hi 👋</div>
          )}

          {messages.map((m, i) => {
            const own = m.sender === userName;
            const showMeta = isGroupStart(i);
            const avColor = colorForName(m.sender);
            return (
              <div key={m.id} className="chat-msg-row">
                <div
                  className="chat-avatar"
                  style={{
                    background: `${avColor}2e`,
                    color: avColor,
                    visibility: showMeta ? 'visible' : 'hidden',
                  }}
                >
                  {m.sender?.[0]?.toUpperCase() || '?'}
                </div>

                <div className="chat-msg-group">
                  {showMeta && (
                    <div className="chat-msg-meta">
                      <span className={`chat-msg-sender ${own ? 'own' : ''}`}>{own ? 'You' : m.sender}</span>
                      {m.timestamp && <span className="chat-msg-time">{formatTime(m.timestamp)}</span>}
                    </div>
                  )}

                  {m.attachment?.kind === 'image' && (
                    <img
                      className="chat-image-bubble"
                      src={m.attachment.dataUrl}
                      alt={m.attachment.name}
                      onClick={() => setLightboxSrc(m.attachment.dataUrl)}
                    />
                  )}

                  {m.attachment?.kind === 'file' && (
                    <a
                      className="chat-file-card"
                      href={m.attachment.dataUrl}
                      download={m.attachment.name}
                      title={`Download ${m.attachment.name}`}
                    >
                      <span className="chat-file-icon"><FileText size={14} /></span>
                      <span className="chat-file-info">
                        <span className="chat-file-name">{m.attachment.name}</span>
                        <span className="chat-file-size">{formatBytes(m.attachment.size)}</span>
                      </span>
                      <Download size={13} className="chat-file-download" />
                    </a>
                  )}

                  {m.message && (
                    <div className="chat-text">
                      {m.message}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
          <div ref={chatEndRef} />
        </div>

        <div className="chat-input-area">
          {(pendingAttachment || isAttaching) && (
            <div className="chat-pending-attachment">
              {isAttaching ? (
                <span className="chat-pending-loading">Reading file…</span>
              ) : pendingAttachment.kind === 'image' ? (
                <img className="chat-pending-thumb" src={pendingAttachment.dataUrl} alt={pendingAttachment.name} />
              ) : (
                <span className="chat-pending-icon"><FileText size={13} /></span>
              )}
              {!isAttaching && (
                <>
                  <span className="chat-pending-name">{pendingAttachment.name}</span>
                  <button
                    className="chat-pending-remove"
                    onClick={removePendingAttachment}
                    title="Remove attachment"
                  >
                    <X size={12} />
                  </button>
                </>
              )}
            </div>
          )}

          <div className="chat-input-row">
            <input
              type="file"
              ref={fileInputRef}
              onChange={handleFileSelected}
              style={{ display: 'none' }}
            />
            <button
              className="chat-attach-btn"
              onClick={handleAttachClick}
              title="Attach image or file"
              disabled={isAttaching}
            >
              <Paperclip size={15} />
            </button>
            <input
              className="chat-inp"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyPress={(e) => e.key === 'Enter' && sendMessage()}
              placeholder="Message the room…"
            />
            <button
              className="chat-send-btn"
              onClick={sendMessage}
              disabled={isAttaching || (!input.trim() && !pendingAttachment)}
              title="Send"
            >
              <Send size={15} />
            </button>
          </div>
        </div>
      </div>

      {/* THE TOGGLE BUTTON */}
      <button
        className={`chat-toggle-btn ${isOpen ? 'active' : ''}`}
        onClick={toggleChat}
        ref={toggleBtnRef}
      >
        <MessageCircle size={19} />
        {unreadCount > 0 && (
          <span className="notification-badge">{unreadCount}</span>
        )}
      </button>

      {/* IMAGE LIGHTBOX
          Rendered via a portal straight into document.body rather than
          inline here. If any ancestor in the app has a CSS `transform`
          set (e.g. a "scale app to fit window" wrapper), that ancestor
          becomes the containing block for position:fixed descendants —
          so the overlay would end up sized/positioned relative to that
          ancestor's box instead of the real viewport, which is exactly
          the misplaced-no-backdrop look this was producing. A portal
          sidesteps that entirely by escaping the component tree. */}
      {lightboxSrc && createPortal(
        <div className="chat-lightbox" onClick={() => setLightboxSrc(null)}>
          <button className="chat-lightbox-close" onClick={() => setLightboxSrc(null)}>
            <X size={20} />
          </button>
          <img src={lightboxSrc} alt="" onClick={(e) => e.stopPropagation()} />
        </div>,
        document.body
      )}

    </div>
  );
};

export default ChatBox;
