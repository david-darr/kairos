// The picture on a room's message, for bots-roomfiles-checks.cjs: GET /api/bot-rooms/{id}/files/{id}, the bytes the real route
// (routes/bot_room_routes.py room_file) would send. Only while that check has host feature bot_room_files on.
const fs = require('fs'), path = require('path');
const PICTURE = path.join(__dirname, '../../static/img/kairos-logo.png');
module.exports = state => (url, req, res) => {
  if (!state.hostOn?.('bot_room_files') || req.method !== 'GET' || !/^\/api\/bot-rooms\/[^/]+\/files\/[^/]+$/.test(url.pathname)) return false;
  res.setHeader('Content-Type', 'image/png'); res.end(fs.readFileSync(PICTURE));
  return true;
};
