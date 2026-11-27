import React, { useRef, useEffect, useState, useCallback } from 'react';
import { jsPDF } from 'jspdf';
import './Whiteboard.css';

/* ─────────────────────────────────────────────
   GEOMETRY HELPERS (module scope — pure functions,
   no React/canvas-context dependency beyond the ctx
   passed in, so they're safe to reuse for both live
   drawing and preview).
───────────────────────────────────────────── */

function regularPolygonPath(ctx, cx, cy, radius, sides, rotation = -Math.PI / 2) {
  ctx.moveTo(cx + radius * Math.cos(rotation), cy + radius * Math.sin(rotation));
  for (let i = 1; i <= sides; i++) {
    const angle = rotation + (i * 2 * Math.PI) / sides;
    ctx.lineTo(cx + radius * Math.cos(angle), cy + radius * Math.sin(angle));
  }
  ctx.closePath();
}

function starPath(ctx, cx, cy, outerR, innerR, points, rotation = -Math.PI / 2) {
  const step = Math.PI / points;
  for (let i = 0; i < points * 2; i++) {
    const rad = i % 2 === 0 ? outerR : innerR;
    const angle = rotation + i * step;
    const x = cx + rad * Math.cos(angle);
    const y = cy + rad * Math.sin(angle);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

/**
 * drawArrowHead — a single filled triangular head at (tipX, tipY) pointing
 * along `angle`. headlen is capped by the caller so thick strokes never
 * balloon into an oversized triangle (the original "weird arrow" bug).
 */
function drawArrowHead(ctx, tipX, tipY, angle, headlen, headAngle) {
  ctx.beginPath();
  ctx.moveTo(tipX, tipY);
  ctx.lineTo(tipX - headlen * Math.cos(angle - headAngle), tipY - headlen * Math.sin(angle - headAngle));
  ctx.lineTo(tipX - headlen * Math.cos(angle + headAngle), tipY - headlen * Math.sin(angle + headAngle));
  ctx.closePath();
  ctx.fill();
}

/**
 * drawArrowWithHead — shared by 'arrow' and 'doublearrow'.
 *
 * Fix for the original bug: headlen used to be `15 + size` with no cap, so
 * thick strokes produced a huge floating triangle barely connected to the
 * shaft. Now headlen is capped (never past 32px, and never more than half
 * the arrow's own length), and the shaft is trimmed back so it tucks fully
 * under the head instead of poking through the tip.
 */
function drawArrowWithHead(ctx, startX, startY, endX, endY, size, doubleHeaded = false) {
  const angle = Math.atan2(endY - startY, endX - startX);
  const dist = Math.hypot(endX - startX, endY - startY);
  const headlen = Math.min(8 + size * 1.2, 32, dist * (doubleHeaded ? 0.4 : 0.5));
  const headAngle = Math.PI / 7;

  const shaftStartX = doubleHeaded ? startX + headlen * 0.6 * Math.cos(angle) : startX;
  const shaftStartY = doubleHeaded ? startY + headlen * 0.6 * Math.sin(angle) : startY;
  const shaftEndX = endX - headlen * 0.6 * Math.cos(angle);
  const shaftEndY = endY - headlen * 0.6 * Math.sin(angle);

  ctx.moveTo(shaftStartX, shaftStartY);
  ctx.lineTo(shaftEndX, shaftEndY);
  ctx.stroke();

  drawArrowHead(ctx, endX, endY, angle, headlen, headAngle);
  if (doubleHeaded) drawArrowHead(ctx, startX, startY, angle + Math.PI, headlen, headAngle);
}

/* ─────────────────────────────────────────────
   SHAPE CATALOG
   Each entry's `icon` is the inner SVG content (no
   wrapping <svg>) so the same definition can be reused
   both in the popover grid and in the toolbar button's
   "currently selected shape" preview.

   Cloud and Heart were deliberately left out — both need
   hand-tuned bezier/multi-arc curves that are hard to get
   looking right without live visual iteration, so rather
   than ship something that might look broken, they're
   skipped for now. Everything else is built from straight
   lines, arcs, or a single predictable bezier, so it's
   deterministic and safe.
───────────────────────────────────────────── */
const SHAPES = [
  { id: 'rect',          label: 'Rectangle',     icon: <rect x="4" y="4" width="16" height="16" /> },
  { id: 'rounded',       label: 'Rounded',        icon: <rect x="4" y="4" width="16" height="16" rx="5" /> },
  { id: 'circle',        label: 'Circle',         icon: <circle cx="12" cy="12" r="9" /> },
  { id: 'ellipse',       label: 'Ellipse',        icon: <ellipse cx="12" cy="12" rx="10" ry="6" /> },
  { id: 'triangle',      label: 'Triangle',       icon: <polygon points="12,4 21,20 3,20" /> },
  { id: 'righttriangle', label: 'Right Triangle', icon: <polygon points="4,4 4,20 20,20" /> },
  { id: 'diamond',       label: 'Diamond',        icon: <polygon points="12,3 21,12 12,21 3,12" /> },
  { id: 'pentagon',      label: 'Pentagon',       icon: <polygon points="12,2 21,9 17.5,20 6.5,20 3,9" /> },
  { id: 'hexagon',       label: 'Hexagon',        icon: <polygon points="7,3 17,3 22,12 17,21 7,21 2,12" /> },
  { id: 'octagon',       label: 'Octagon',        icon: <polygon points="8,3 16,3 21,8 21,16 16,21 8,21 3,16 3,8" /> },
  { id: 'parallelogram', label: 'Parallelogram',  icon: <polygon points="8,5 21,5 16,19 3,19" /> },
  { id: 'trapezoid',     label: 'Trapezoid',      icon: <polygon points="8,5 16,5 21,19 3,19" /> },
  { id: 'star',          label: 'Star',           icon: <polygon points="12,2 14.9,9 22,9.2 16.3,13.9 18.4,21 12,16.9 5.6,21 7.7,13.9 2,9.2 9.1,9" /> },
  {
    id: 'star6', label: 'Star 6', icon: (
      <>
        <polygon points="12,2 20,17 4,17" />
        <polygon points="12,22 4,7 20,7" />
      </>
    )
  },
  { id: 'cross',   label: 'Cross',    icon: <polygon points="9,3 15,3 15,9 21,9 21,15 15,15 15,21 9,21 9,15 3,15 3,9 9,9" /> },
  {
    id: 'noentry', label: 'No Entry', icon: (
      <>
        <circle cx="12" cy="12" r="9" />
        <line x1="6" y1="6" x2="18" y2="18" />
      </>
    )
  },
  { id: 'chevron',     label: 'Chevron',      icon: <polygon points="5,3 15,12 5,21 9,21 19,12 9,3" /> },
  { id: 'doublearrow', label: 'Double Arrow', icon: <path d="M2 12h20M6 6l-4 6 4 6M18 6l4 6-4 6" /> },
  { id: 'arrow',       label: 'Arrow',        icon: <path d="M2 12h16m0 0l-5-5m5 5l-5 5" /> },
  { id: 'line',        label: 'Line',         icon: <line x1="3" y1="19" x2="21" y2="5" /> },
  { id: 'document',    label: 'Document',     icon: <path d="M4 3h16v13c-3 3-6-3-9 0s-4.5 0-7-1V3z" /> },
  { id: 'manualinput', label: 'Manual Input', icon: <polygon points="3,9 21,3 21,20 3,20" /> },
  { id: 'speech',      label: 'Speech',       icon: <path d="M4 4h16v11H9l-4 4v-4H4z" /> },
];

const PRESET_COLORS = [
  '#000000', '#ffffff', '#ef4444', '#f97316', '#facc15',
  '#22c55e', '#06b6d4', '#3b82f6', '#8b5cf6', '#ec4899',
];

const ShapeIcon = ({ children, className = '', size = 22 }) => (
  <svg
    viewBox="0 0 24 24"
    width={size}
    height={size}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
  >
    {children}
  </svg>
);

const Whiteboard = ({ socket, roomId, onClose }) => {
  const canvasRef = useRef(null);
  const containerRef = useRef(null);

  // State
  const [tool, setTool] = useState('pencil');
  const [selectedShape, setSelectedShape] = useState('rect');
  const [isShapeMenuOpen, setIsShapeMenuOpen] = useState(false);
  const [shapePopoverPos, setShapePopoverPos] = useState({ top: 0, left: 0 });

  const [color, setColor] = useState('#000000');
  const [isColorMenuOpen, setIsColorMenuOpen] = useState(false);
  const [colorPopoverPos, setColorPopoverPos] = useState({ top: 0, left: 0 });

  const [fillMode, setFillMode] = useState(false);
  const [brushSize, setBrushSize] = useState(5);
  const [textSize, setTextSize] = useState(20);

  const [isDrawing, setIsDrawing] = useState(false);
  const [textInput, setTextInput] = useState({ x: 0, y: 0, canvasX: 0, canvasY: 0, visible: false, value: '' });

  const ctxRef = useRef(null);
  const startPos = useRef({ x: 0, y: 0 });
  const snapshot = useRef(null);

  // Popover refs — used for both positioning (getBoundingClientRect) and
  // click-outside detection (same pattern as ChatBox.jsx's click-outside logic)
  const shapeBtnRef = useRef(null);
  const shapePopoverRef = useRef(null);
  const colorBtnRef = useRef(null);
  const colorPopoverRef = useRef(null);
  const nativeColorInputRef = useRef(null);

  // Close both popovers on window resize (their positions were computed
  // against the old layout, so keep it simple and just close them —
  // reopening recalculates fresh coordinates).
  useEffect(() => {
    const handleResize = () => {
      setIsShapeMenuOpen(false);
      setIsColorMenuOpen(false);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Click-outside-to-close for the shapes popover
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (
        isShapeMenuOpen &&
        shapePopoverRef.current && !shapePopoverRef.current.contains(e.target) &&
        shapeBtnRef.current && !shapeBtnRef.current.contains(e.target)
      ) {
        setIsShapeMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isShapeMenuOpen]);

  // Click-outside-to-close for the color popover (same pattern, also fixes
  // the "clicking the swatch again doesn't close it" bug — a native
  // <input type="color"> can't be told to close via a second click, so this
  // is now a fully custom, React-state-driven popover instead).
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (
        isColorMenuOpen &&
        colorPopoverRef.current && !colorPopoverRef.current.contains(e.target) &&
        colorBtnRef.current && !colorBtnRef.current.contains(e.target)
      ) {
        setIsColorMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isColorMenuOpen]);

  // --- DRAWING ENGINE ---
  const drawShape = useCallback((data, shouldEmit = false) => {
    const ctx = canvasRef.current.getContext('2d');
    ctx.beginPath();
    ctx.strokeStyle = data.color;
    ctx.lineWidth = data.size;
    ctx.fillStyle = data.color;

    if (data.tool === 'pencil' || data.tool === 'eraser' || data.tool === 'marker' || data.tool === 'highlighter') {
      // Per-tool pen behavior. Saved/restored per call so one tool's tweak
      // (e.g. highlighter transparency) never leaks into the next stroke.
      const prevAlpha = ctx.globalAlpha;
      const prevCap = ctx.lineCap;

      if (data.tool === 'highlighter') {
        ctx.globalAlpha = 0.35;
        ctx.lineWidth = Math.max(data.size, 14);
      } else if (data.tool === 'marker') {
        ctx.lineCap = 'square';
        ctx.lineWidth = Math.max(data.size, 8);
      }

      ctx.moveTo(data.prevX, data.prevY);
      ctx.lineTo(data.currX, data.currY);
      ctx.stroke();

      ctx.globalAlpha = prevAlpha;
      ctx.lineCap = prevCap;
    }
    else if (data.tool === 'shape') {
      const { shapeType, startX, startY, endX, endY } = data;
      const w = endX - startX;
      const h = endY - startY;
      const cx = (startX + endX) / 2;
      const cy = (startY + endY) / 2;
      const halfW = Math.abs(w) / 2;
      const halfH = Math.abs(h) / 2;
      const minDim = Math.min(Math.abs(w), Math.abs(h));
      const l = Math.min(startX, endX);
      const r = Math.max(startX, endX);
      const t = Math.min(startY, endY);
      const b = Math.max(startY, endY);

      const finish = () => { if (data.fill) ctx.fill(); else ctx.stroke(); };

      if (shapeType === 'line') {
        ctx.moveTo(startX, startY);
        ctx.lineTo(endX, endY);
        ctx.stroke();
      }
      else if (shapeType === 'rect') {
        if (data.fill) ctx.fillRect(l, t, r - l, b - t); else ctx.strokeRect(l, t, r - l, b - t);
      }
      else if (shapeType === 'rounded') {
        const rad = Math.min(r - l, b - t) * 0.2;
        ctx.roundRect(l, t, r - l, b - t, rad);
        finish();
      }
      else if (shapeType === 'circle') {
        const radius = Math.sqrt(w * w + h * h);
        ctx.arc(startX, startY, radius, 0, 2 * Math.PI);
        finish();
      }
      else if (shapeType === 'ellipse') {
        ctx.ellipse(cx, cy, halfW, halfH, 0, 0, 2 * Math.PI);
        finish();
      }
      else if (shapeType === 'triangle') {
        ctx.moveTo(cx, t);
        ctx.lineTo(r, b);
        ctx.lineTo(l, b);
        ctx.closePath();
        finish();
      }
      else if (shapeType === 'righttriangle') {
        ctx.moveTo(l, t);
        ctx.lineTo(l, b);
        ctx.lineTo(r, b);
        ctx.closePath();
        finish();
      }
      else if (shapeType === 'diamond') {
        ctx.moveTo(cx, t);
        ctx.lineTo(r, cy);
        ctx.lineTo(cx, b);
        ctx.lineTo(l, cy);
        ctx.closePath();
        finish();
      }
      else if (shapeType === 'pentagon') {
        regularPolygonPath(ctx, cx, cy, minDim / 2, 5);
        finish();
      }
      else if (shapeType === 'hexagon') {
        regularPolygonPath(ctx, cx, cy, minDim / 2, 6);
        finish();
      }
      else if (shapeType === 'octagon') {
        regularPolygonPath(ctx, cx, cy, minDim / 2, 8, -Math.PI / 8);
        finish();
      }
      else if (shapeType === 'parallelogram') {
        const off = (r - l) * 0.25;
        ctx.moveTo(l + off, t);
        ctx.lineTo(r, t);
        ctx.lineTo(r - off, b);
        ctx.lineTo(l, b);
        ctx.closePath();
        finish();
      }
      else if (shapeType === 'trapezoid') {
        const off = (r - l) * 0.2;
        ctx.moveTo(l + off, t);
        ctx.lineTo(r - off, t);
        ctx.lineTo(r, b);
        ctx.lineTo(l, b);
        ctx.closePath();
        finish();
      }
      else if (shapeType === 'star') {
        starPath(ctx, cx, cy, minDim / 2, minDim / 2 * 0.42, 5);
        finish();
      }
      else if (shapeType === 'star6') {
        starPath(ctx, cx, cy, minDim / 2, minDim / 2 * 0.55, 6);
        finish();
      }
      else if (shapeType === 'cross') {
        const arm = minDim * 0.35;
        ctx.moveTo(cx - arm / 2, t);
        ctx.lineTo(cx + arm / 2, t);
        ctx.lineTo(cx + arm / 2, cy - arm / 2);
        ctx.lineTo(r, cy - arm / 2);
        ctx.lineTo(r, cy + arm / 2);
        ctx.lineTo(cx + arm / 2, cy + arm / 2);
        ctx.lineTo(cx + arm / 2, b);
        ctx.lineTo(cx - arm / 2, b);
        ctx.lineTo(cx - arm / 2, cy + arm / 2);
        ctx.lineTo(l, cy + arm / 2);
        ctx.lineTo(l, cy - arm / 2);
        ctx.lineTo(cx - arm / 2, cy - arm / 2);
        ctx.closePath();
        finish();
      }
      else if (shapeType === 'noentry') {
        const radius = minDim / 2;
        ctx.arc(cx, cy, radius, 0, 2 * Math.PI);
        finish();
        ctx.beginPath();
        const dx = radius * Math.cos(Math.PI / 4);
        const dy = radius * Math.sin(Math.PI / 4);
        ctx.moveTo(cx - dx, cy - dy);
        ctx.lineTo(cx + dx, cy + dy);
        ctx.stroke();
      }
      else if (shapeType === 'chevron') {
        const notch = (r - l) * 0.4;
        ctx.moveTo(l, t);
        ctx.lineTo(r - notch, cy);
        ctx.lineTo(l, b);
        ctx.lineTo(l + notch * 0.5, b);
        ctx.lineTo(r, cy);
        ctx.lineTo(l + notch * 0.5, t);
        ctx.closePath();
        finish();
      }
      else if (shapeType === 'document') {
        const waveH = (b - t) * 0.08;
        ctx.moveTo(l, t);
        ctx.lineTo(r, t);
        ctx.lineTo(r, b - waveH);
        ctx.bezierCurveTo(r - (r - l) * 0.25, b + waveH, l + (r - l) * 0.25, b - waveH * 2, l, b - waveH);
        ctx.closePath();
        finish();
      }
      else if (shapeType === 'manualinput') {
        const slant = (b - t) * 0.25;
        ctx.moveTo(l, t + slant);
        ctx.lineTo(r, t);
        ctx.lineTo(r, b);
        ctx.lineTo(l, b);
        ctx.closePath();
        finish();
      }
      else if (shapeType === 'speech') {
        const bodyB = b - (b - t) * 0.15;
        const rad = Math.min(r - l, bodyB - t) * 0.15;
        ctx.roundRect(l, t, r - l, bodyB - t, rad);
        ctx.moveTo(l + (r - l) * 0.15, bodyB);
        ctx.lineTo(l + (r - l) * 0.05, b);
        ctx.lineTo(l + (r - l) * 0.32, bodyB);
        ctx.closePath();
        finish();
      }
      else if (shapeType === 'arrow') {
        drawArrowWithHead(ctx, startX, startY, endX, endY, data.size);
      }
      else if (shapeType === 'doublearrow') {
        drawArrowWithHead(ctx, startX, startY, endX, endY, data.size, true);
      }
    }
    else if (data.tool === 'text') {
      ctx.font = `${data.size}px Arial`;
      ctx.fillText(data.text, data.x, data.y);
    }

    if (shouldEmit && socket) socket.emit('draw-line', data);
  }, [socket]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');

    // Canvas Setup
    const CANVAS_WIDTH = 2000;
    const CANVAS_HEIGHT = 3000;
    canvas.width = CANVAS_WIDTH;
    canvas.height = CANVAS_HEIGHT;
    canvas.style.width = `${CANVAS_WIDTH}px`;
    canvas.style.height = `${CANVAS_HEIGHT}px`;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctxRef.current = ctx;

    const clearCanvas = () => {
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    };
    clearCanvas();

    const onHistory = (history) => {
      clearCanvas();
      history.forEach(item => drawShape(item));
    };
    const onLine = (data) => drawShape(data);
    const onClear = () => {
      clearCanvas();
      setTextInput(previous => ({ ...previous, visible: false }));
    };
    socket.on('load-history', onHistory);
    socket.on('draw-line', onLine);
    socket.on('clear-board', onClear);
    return () => {
      socket.off('load-history', onHistory);
      socket.off('draw-line', onLine);
      socket.off('clear-board', onClear);
    };
  }, [socket, drawShape]);

  const getMousePos = (e) => {
    const rect = canvasRef.current.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      clientX: e.clientX,
      clientY: e.clientY
    };
  };

  const startDrawing = (e) => {
    const pos = getMousePos(e);
    startPos.current = { x: pos.x, y: pos.y };

    if (tool === 'text') {
      setIsShapeMenuOpen(false);
      setTextInput({
        x: pos.clientX,
        y: pos.clientY,
        canvasX: pos.x,
        canvasY: pos.y,
        visible: true,
        value: ''
      });
      return;
    }

    setIsDrawing(true);
    ctxRef.current.beginPath();
    snapshot.current = ctxRef.current.getImageData(0, 0, canvasRef.current.width, canvasRef.current.height);
    setIsShapeMenuOpen(false);
  };

  const draw = (e) => {
    if (!isDrawing) return;
    const pos = getMousePos(e);

    if (tool === 'pencil' || tool === 'eraser' || tool === 'marker' || tool === 'highlighter') {
      drawShape({
        tool,
        roomId,
        prevX: startPos.current.x,
        prevY: startPos.current.y,
        currX: pos.x,
        currY: pos.y,
        color: tool === 'eraser' ? '#ffffff' : color,
        size: brushSize
      }, true);
      startPos.current = { x: pos.x, y: pos.y };
    }
    else if (tool === 'shape') {
      ctxRef.current.putImageData(snapshot.current, 0, 0);
      drawShape({
        tool: 'shape',
        shapeType: selectedShape,
        startX: startPos.current.x,
        startY: startPos.current.y,
        endX: pos.x,
        endY: pos.y,
        color,
        size: brushSize,
        fill: fillMode
      }, false);
    }
  };

  const stopDrawing = (e) => {
    if (!isDrawing) return;
    setIsDrawing(false);
    if (tool === 'shape') {
      const pos = getMousePos(e);
      drawShape({
        tool: 'shape',
        shapeType: selectedShape,
        roomId,
        startX: startPos.current.x,
        startY: startPos.current.y,
        endX: pos.x,
        endY: pos.y,
        color,
        size: brushSize,
        fill: fillMode
      }, true);
    }
  };

  const handleTextSubmit = (e) => {
    if (e.key === 'Enter') {
      drawShape({
        tool: 'text',
        roomId,
        x: textInput.canvasX,
        y: textInput.canvasY,
        text: textInput.value,
        color,
        size: textSize
      }, true);
      setTextInput({ ...textInput, visible: false });
    }
  };

  const clearBoard = () => {
    const ctx = canvasRef.current.getContext('2d');
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvasRef.current.width, canvasRef.current.height);
    setTextInput({ ...textInput, visible: false });
    if (socket) socket.emit('clear-board', { roomId });
  };

  const downloadPDF = () => {
    const canvas = canvasRef.current;
    const imgData = canvas.toDataURL('image/png');
    const pdf = new jsPDF({ orientation: 'portrait', unit: 'px', format: [canvas.width, canvas.height] });
    pdf.addImage(imgData, 'PNG', 0, 0, canvas.width, canvas.height);
    pdf.save('StudySync_Notes.pdf');
  };

  const toggleShapeMenu = () => {
    if (!isShapeMenuOpen && shapeBtnRef.current) {
      const rect = shapeBtnRef.current.getBoundingClientRect();
      setShapePopoverPos({ top: rect.top, left: rect.right + 10 });
    }
    setIsShapeMenuOpen(prev => !prev);
    setTool('shape');
  };

  const selectShape = (shape) => {
    setSelectedShape(shape);
    setTool('shape');
    setIsShapeMenuOpen(false);
  };

  const toggleColorMenu = () => {
    if (!isColorMenuOpen && colorBtnRef.current) {
      const rect = colorBtnRef.current.getBoundingClientRect();
      setColorPopoverPos({ top: rect.top, left: rect.right + 10 });
    }
    setIsColorMenuOpen(prev => !prev);
  };

  const pickColor = (c) => {
    setColor(c);
    setIsColorMenuOpen(false);
  };

  return (
    <div className={`whiteboard-wrapper ${tool === 'eraser' ? 'eraser-mode' : ''}`}>

      <div className="whiteboard-sidebar">

        <div className="sidebar-top">
          <div className="sidebar-group">
            <button
              ref={colorBtnRef}
              className="sidebar-color-btn"
              style={{ background: color }}
              onClick={toggleColorMenu}
              title="Color"
            />

            <div
              ref={colorPopoverRef}
              className="color-popover"
              style={{ display: isColorMenuOpen ? 'block' : 'none', top: colorPopoverPos.top, left: colorPopoverPos.left }}
            >
              <div className="color-popover-inner">
                <div className="color-grid">
                  {PRESET_COLORS.map((c) => (
                    <button
                      key={c}
                      className={`color-swatch ${color === c ? 'selected' : ''}`}
                      style={{ background: c }}
                      onClick={() => pickColor(c)}
                      title={c}
                    />
                  ))}
                </div>
                <button
                  type="button"
                  className="color-custom-btn"
                  onClick={() => nativeColorInputRef.current?.click()}
                >
                  Custom…
                </button>
                <input
                  ref={nativeColorInputRef}
                  type="color"
                  value={color}
                  onChange={(e) => setColor(e.target.value)}
                  className="color-native-hidden"
                  tabIndex={-1}
                />
              </div>
            </div>
          </div>

          <div className="sidebar-divider"></div>

          <div className="sidebar-group">
            <button className={`sidebar-btn ${tool === 'pencil' ? 'active' : ''}`} onClick={() => setTool('pencil')} title="Pencil">
              <svg viewBox="0 0 24 24" width={32} height={32}><path strokeLinecap="round" strokeLinejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" /></svg>
            </button>
            <button className={`sidebar-btn ${tool === 'marker' ? 'active' : ''}`} onClick={() => setTool('marker')} title="Marker">
              <svg viewBox="0 0 24 24" width={32} height={32} className="icon-fill"><path d="M3 21l3-1 11-11-2-2L4 18l-1 3z" /><path d="M16 6l2 2 3-3-2-2-3 3z" /></svg>
            </button>
            <button className={`sidebar-btn ${tool === 'highlighter' ? 'active' : ''}`} onClick={() => setTool('highlighter')} title="Highlighter">
              <svg viewBox="0 0 24 24" width={32} height={32}><path strokeLinecap="round" strokeLinejoin="round" d="M4 20h4L18.5 9.5a2.121 2.121 0 00-3-3L5 17v3z" /><path strokeLinecap="round" strokeLinejoin="round" d="M13.5 6.5l4 4" /></svg>
            </button>
            <button className={`sidebar-btn ${tool === 'eraser' ? 'active' : ''}`} onClick={() => setTool('eraser')} title="Eraser">
              <svg viewBox="0 0 24 24" width={32} height={32} className="icon-fill"><path d="M16.24 3.56l4.95 4.94c.78.79.78 2.05 0 2.84L12 20.53a4.008 4.008 0 01-5.66 0L2.81 17c-.78-.79-.78-2.05 0-2.84l10.6-10.6c.79-.78 2.05-.78 2.83 0zM4.22 15.58l3.54 3.53c.78.79 2.04.79 2.83 0l1.41-1.41-6.36-6.36-1.42 1.41c-.78.79-.78 2.05 0 2.83z" /></svg>
            </button>
            <button className={`sidebar-btn ${tool === 'text' ? 'active' : ''}`} onClick={() => setTool('text')} title="Text">
              <svg viewBox="0 0 24 24" width={32} height={32}><path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h7" /></svg>
            </button>
          </div>

          <div className="sidebar-divider"></div>

          {/* SHAPES */}
          <div className="sidebar-group">
            <button
              ref={shapeBtnRef}
              className={`sidebar-btn ${tool === 'shape' ? 'active' : ''}`}
              onClick={toggleShapeMenu}
              title="Shapes"
            >
              <ShapeIcon className="shape-icon" size={32}>{SHAPES.find(s => s.id === selectedShape)?.icon}</ShapeIcon>
            </button>

            <div
              ref={shapePopoverRef}
              className="shape-popover"
              style={{ display: isShapeMenuOpen ? 'block' : 'none', top: shapePopoverPos.top, left: shapePopoverPos.left }}
            >
              <div className="shape-popover-inner">
                <div className="shape-grid">
                  {SHAPES.map((s) => (
                    <button
                      key={s.id}
                      className={`shape-grid-btn ${selectedShape === s.id ? 'selected' : ''}`}
                      onClick={() => selectShape(s.id)}
                      title={s.label}
                    >
                      <ShapeIcon>{s.icon}</ShapeIcon>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div className="sidebar-group">
            <button
              className={`sidebar-btn ${fillMode ? 'active' : ''}`}
              onClick={() => setFillMode(f => !f)}
              title={fillMode ? 'Filled shapes (on)' : 'Filled shapes (off)'}
            >
              <svg viewBox="0 0 24 24" width={32} height={32} className={fillMode ? 'icon-fill' : ''} strokeLinecap="round" strokeLinejoin="round">
                <rect x="4" y="4" width="16" height="16" rx="3" />
              </svg>
            </button>
          </div>

          <div className="sidebar-divider"></div>

          <div className="sidebar-group slider-group">
            {tool === 'text' ? (
              <div className="slider-container" title="Font Size">
                <span className="slider-label">Text</span>
                <input type="range" min="10" max="100" value={textSize} onChange={(e) => setTextSize(parseInt(e.target.value))} className="vertical-range" />
              </div>
            ) : (
              <div className="slider-container" title="Brush Size">
                <span className="slider-label">Size</span>
                <input type="range" min="1" max="50" value={brushSize} onChange={(e) => setBrushSize(parseInt(e.target.value))} className="vertical-range" />
              </div>
            )}
          </div>
        </div>

        {/* BOTTOM: Actions */}
        <div className="sidebar-bottom">
          <div className="sidebar-group action-group">
            <button onClick={clearBoard} className="sidebar-btn danger" title="Clear Board">
              <svg viewBox="0 0 24 24" width={32} height={32}><path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
            </button>
            <button onClick={downloadPDF} className="sidebar-btn success" title="Save PDF">
              <svg viewBox="0 0 24 24" width={32} height={32}><path strokeLinecap="round" strokeLinejoin="round" d="M8 7H5a2 2 0 00-2 2v9a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-3m-1 4l-3 3m0 0l-3-3m3 3V4" /></svg>
            </button>
          </div>

          <button onClick={onClose} className="sidebar-btn close-btn" title="Close Board">
            <svg viewBox="0 0 24 24" width={32} height={32}><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
          </button>
        </div>

      </div>

      <div className="canvas-scroll-container" ref={containerRef}>
        <canvas
          ref={canvasRef}
          onMouseDown={startDrawing}
          onMouseMove={draw}
          onMouseUp={stopDrawing}
          onMouseLeave={stopDrawing}
        />
        {textInput.visible && (
          <input
            type="text"
            autoFocus
            value={textInput.value}
            maxLength={500}
            onChange={(e) => setTextInput({ ...textInput, value: e.target.value })}
            onKeyDown={handleTextSubmit}
            style={{
              position: 'fixed',
              left: textInput.x,
              top: textInput.y - 15,
              fontSize: `${textSize}px`,
              color: color,
              border: '1px dashed #333',
              background: 'rgba(255, 255, 255, 0.9)',
              outline: 'none',
              minWidth: '50px',
              zIndex: 20000,
              padding: '2px 5px',
              borderRadius: '4px'
            }}
            placeholder="Type..."
          />
        )}
      </div>
    </div>
  );
};

export default Whiteboard;