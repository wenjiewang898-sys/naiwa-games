// Naiwa Games server: static files + WebSocket room relay on one port.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 8080;
const ROOT = __dirname;
const MIME = { '.html':'text/html; charset=utf-8', '.htm':'text/html; charset=utf-8',
  '.js':'text/javascript', '.css':'text/css', '.png':'image/png', '.jpg':'image/jpeg',
  '.mp3':'audio/mpeg', '.wav':'audio/wav', '.json':'application/json', '.md':'text/plain; charset=utf-8' };

const rooms = new Map();
function makeCode() {
  for (let i = 0; i < 50; i++) {
    const c = String(Math.floor(10000 + Math.random() * 90000));
    let taken = false;
    for (const k of rooms.keys()) if (k.endsWith(':' + c)) { taken = true; break; }
    if (!taken) return c;
  }
  return String(Date.now() % 100000).padStart(5, '0');
}

const server = http.createServer((req, res) => {
  let urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  if (urlPath === '/') urlPath = '/index.html';
  if (urlPath.endsWith('/')) urlPath += 'index.html';
  const file = path.normalize(path.join(ROOT, urlPath));
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('not found');
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
    'Cache-Control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
});

const wss = new WebSocketServer({ server });
wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  let roomKey = null, role = null;
  const send = (o) => { try { ws.send(JSON.stringify(o)); } catch (e) {} };
  const peer = () => { const r = rooms.get(roomKey); return r ? (role === 'host' ? r.guest : r.host) : null; };
  ws.on('message', (data) => {
    let m; try { m = JSON.parse(data.toString()); } catch (e) { return; }
    if (m.t === 'ping') return send({ t: 'pong' });
    if (m.t === 'create') {
      const game = String(m.game || 'naiwa').slice(0, 32);
      const code = makeCode();
      roomKey = game + ':' + code; role = 'host';
      rooms.set(roomKey, { host: ws, guest: null, created: Date.now() });
      return send({ t: 'created', code });
    }
    if (m.t === 'join') {
      const game = String(m.game || 'naiwa').slice(0, 32);
      const code = String(m.code || '');
      const r = rooms.get(game + ':' + code);
      if (!r) return send({ t: 'error', msg: 'room-not-found' });
      if (r.guest) return send({ t: 'error', msg: 'room-full' });
      roomKey = game + ':' + code; role = 'guest'; r.guest = ws;
      send({ t: 'joined', code });
      try { r.host.send(JSON.stringify({ t: 'peer-joined' })); } catch (e) {}
      return;
    }
    if (m.t === 'msg') {
      const p = peer();
      if (p && p.readyState === 1) { try { p.send(JSON.stringify({ t: 'msg', d: m.d })); } catch (e) {} }
    }
  });
  ws.on('close', () => {
    const r = rooms.get(roomKey); if (!r) return;
    const p = peer();
    if (p && p.readyState === 1) { try { p.send(JSON.stringify({ t: 'peer-left' })); } catch (e) {} }
    if (role === 'host') rooms.delete(roomKey); else r.guest = null;
  });
});
setInterval(() => {
  wss.clients.forEach((ws) => { if (!ws.isAlive) return ws.terminate(); ws.isAlive = false; try { ws.ping(); } catch (e) {} });
  const now = Date.now();
  for (const [k, r] of rooms) if (!r.guest && now - r.created > 30 * 60 * 1000) rooms.delete(k);
}, 30000);

server.listen(PORT, '0.0.0.0', () => console.log('naiwa-games+relay listening on', PORT));
