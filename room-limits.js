const MIB = 1024 * 1024;
const MAX_ATTACHMENT_BYTES = 5 * MIB;
const ROOMS_MAX = 32;
const TODO_MAX = 200;
const ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

const strokeTools = new Set(['pencil', 'eraser', 'marker', 'highlighter']);
const shapes = new Set([
  'rect', 'rounded', 'circle', 'ellipse', 'triangle', 'righttriangle', 'diamond',
  'pentagon', 'hexagon', 'octagon', 'parallelogram', 'trapezoid', 'star', 'star6',
  'cross', 'noentry', 'chevron', 'doublearrow', 'arrow', 'line', 'document',
  'manualinput', 'speech',
]);
const inlineImages = new Set([
  'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif',
  'image/bmp', 'image/x-icon', 'image/vnd.microsoft.icon',
]);

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isRoomId(value) {
  return typeof value === 'string' && ROOM_ID_PATTERN.test(value);
}

function readAttachment(value) {
  if (!isObject(value) || typeof value.name !== 'string' || !value.name.trim() ||
      typeof value.dataUrl !== 'string' || !['image', 'file'].includes(value.kind)) return null;
  const comma = value.dataUrl.indexOf(',');
  if (comma < 0 || comma > 150) return null;
  const match = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64$/i.exec(value.dataUrl.slice(0, comma));
  if (!match) return null;
  const base64 = value.dataUrl.slice(comma + 1);
  if (base64.length > Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4 ||
      base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) return null;
  const padding = base64.endsWith('==') ? 2 : Number(base64.endsWith('='));
  const size = base64.length * 3 / 4 - padding;
  if (size > MAX_ATTACHMENT_BYTES) return null;

  const mimeType = match[1].toLowerCase();
  const inline = value.kind === 'image' && inlineImages.has(mimeType);
  const urlType = inline ? mimeType : 'application/octet-stream';
  return {
    name: value.name.trim().slice(0, 150),
    size,
    mimeType,
    dataUrl: `data:${urlType};base64,${base64}`,
    kind: inline ? 'image' : 'file',
  };
}

function readDrawing(data) {
  const { roomId, tool, color, size } = data;
  if (typeof color !== 'string' || !/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(color) ||
      !Number.isFinite(size) || size < 1 || size > 100) return null;
  const drawing = { roomId, tool, color, size };
  let coordinates;
  if (strokeTools.has(tool)) {
    coordinates = ['prevX', 'prevY', 'currX', 'currY'];
  } else if (tool === 'shape' && shapes.has(data.shapeType) && typeof data.fill === 'boolean') {
    coordinates = ['startX', 'startY', 'endX', 'endY'];
    drawing.shapeType = data.shapeType;
    drawing.fill = data.fill;
  } else if (tool === 'text' && typeof data.text === 'string' && data.text.length <= 500) {
    coordinates = ['x', 'y'];
    drawing.text = data.text;
  } else {
    return null;
  }
  for (const key of coordinates) {
    if (!Number.isFinite(data[key]) || Math.abs(data[key]) > 100_000) return null;
    drawing[key] = data[key];
  }
  return drawing;
}

// Keep a byte budget across all rooms and evict the oldest entries within a room.
function createHistory({ maxEntries, maxRoomBytes, maxTotalBytes }) {
  const rooms = new Map();
  let totalBytes = 0;
  return {
    get(roomId) {
      return rooms.get(roomId)?.entries.map(({ value }) => value) ?? [];
    },
    append(roomId, value, bytes) {
      const history = rooms.get(roomId) ?? { entries: [], bytes: 0 };
      if (bytes > maxRoomBytes || totalBytes - history.bytes + bytes > maxTotalBytes) return null;
      while (history.entries.length >= maxEntries || history.bytes + bytes > maxRoomBytes ||
             totalBytes + bytes > maxTotalBytes) {
        const oldest = history.entries.shift();
        history.bytes -= oldest.bytes;
        totalBytes -= oldest.bytes;
      }
      history.entries.push({ value, bytes });
      history.bytes += bytes;
      totalBytes += bytes;
      rooms.set(roomId, history);
      return history.entries[0].value;
    },
    clear(roomId) {
      totalBytes -= rooms.get(roomId)?.bytes ?? 0;
      rooms.delete(roomId);
    },
  };
}

module.exports = { MIB, ROOMS_MAX, TODO_MAX, isObject, isRoomId, readAttachment, readDrawing, createHistory };
