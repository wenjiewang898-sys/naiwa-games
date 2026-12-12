// Naiwa Games server: static files + WebSocket room relay, zero dependencies.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 8080;
const ROOT = __dirname;
const MIME = { '.html':'text/html; charset=utf-8', '.htm':'text/html; charset=utf-8',
  '.js':'text/javascript', '.css':'text/css', '.png':'image/png', '.jpg':'image/jpeg',
  '.mp3':'audio/mpeg', '.wav':'audio/wav', '.json':'application/json', '.md':'text/plain; charset=utf-8' };

const rooms = new Map();
// ---- friends: code -> {name, friends:[codes]} ; presence via live sockets ----
const FRIEND_FILE = path.join(ROOT, 'friends.json');
let friendStore = {};
try { friendStore = JSON.parse(fs.readFileSync(FRIEND_FILE, 'utf8')); } catch (e) { friendStore = {}; }
let saveTimer = null;
function saveFriends() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { try { fs.writeFileSync(FRIEND_FILE, JSON.stringify(friendStore)); } catch (e) {} }, 500);
}
const presence = new Map(); // code -> socket
function makeFriendCode() {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  for (let i = 0; i < 100; i++) {
    let c = ''; for (let j = 0; j < 6; j++) c += chars[Math.floor(Math.random() * chars.length)];
    if (!friendStore[c]) return c;
  }
  return 'F' + Date.now().toString(36).toUpperCase().slice(-5);
}
function friendListPayload(code) {
  const me = friendStore[code]; if (!me) return [];
  return me.friends.map((fc) => ({ code: fc, name: (friendStore[fc] || {}).name || fc, online: presence.has(fc) }));
}
function pushFriendLists(code) {
  const me = friendStore[code]; if (!me) return;
  const targets = [code, ...me.friends];
  for (const t of targets) {
    const sock = presence.get(t);
    if (sock) wsSend(sock, JSON.stringify({ t: 'friend-list', friends: friendListPayload(t) }));
  }
}
function makeCode() {
  for (let i = 0; i < 50; i++) {
    const c = String(Math.floor(10000 + Math.random() * 90000));
    let taken = false;
    for (const k of rooms.keys()) if (k.endsWith(':' + c)) { taken = true; break; }
    if (!taken) return c;
  }
  return String(Date.now() % 100000).padStart(5, '0');
}

// ---- minimal RFC6455 WebSocket ----
function wsAccept(key) {
  return crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
}
function wsSend(socket, text) {
  const data = Buffer.from(text);
  const len = data.length;
  let head;
  if (len < 126) { head = Buffer.alloc(2); head[1] = len; }
  else if (len < 65536) { head = Buffer.alloc(4); head[1] = 126; head.writeUInt16BE(len, 2); }
  else { head = Buffer.alloc(10); head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
  head[0] = 0x81;
  try { socket.write(Buffer.concat([head, data])); } catch (e) {}
}
function wsSendFrame(socket, opcode, payload) {
  const head = Buffer.alloc(2);
  head[0] = 0x80 | opcode;
  head[1] = Math.min(payload.length, 125);
  try { socket.write(Buffer.concat([head, payload.subarray(0, 125)])); } catch (e) {}
}

function handleClient(socket) {
  let buf = Buffer.alloc(0);
  let frags = [];
  let roomKey = null, role = null, closed = false, myFriendCode = null;
  const send = (o) => wsSend(socket, JSON.stringify(o));
  const peerSock = () => { const r = rooms.get(roomKey); return r ? (role === 'host' ? r.guest : r.host) : null; };

  function onMessage(text) {
    let m; try { m = JSON.parse(text); } catch (e) { return; }
    if (m.t === 'ping') return send({ t: 'pong' });
    if (m.t === 'create') {
      const game = String(m.game || 'naiwa').slice(0, 32);
      const code = makeCode();
      roomKey = game + ':' + code; role = 'host';
      rooms.set(roomKey, { host: socket, guest: null, created: Date.now() });
      return send({ t: 'created', code });
    }
    if (m.t === 'join') {
      const game = String(m.game || 'naiwa').slice(0, 32);
      const code = String(m.code || '');
      const r = rooms.get(game + ':' + code);
      if (!r) return send({ t: 'error', msg: 'room-not-found' });
      if (r.guest) return send({ t: 'error', msg: 'room-full' });
      roomKey = game + ':' + code; role = 'guest'; r.guest = socket;
      send({ t: 'joined', code });
      wsSend(r.host, JSON.stringify({ t: 'peer-joined' }));
      return;
    }
    if (m.t === 'friend-register') {
      let code = String(m.code || '').toUpperCase().slice(0, 8);
      const name = String(m.name || '奶蛙玩家').slice(0, 16);
      if (!code || !friendStore[code]) { code = makeFriendCode(); friendStore[code] = { name, friends: [] }; }
      else friendStore[code].name = name;
      myFriendCode = code;
      presence.set(code, socket);
      saveFriends();
      send({ t: 'friend-registered', code, name, friends: friendListPayload(code) });
      pushFriendLists(code);
      return;
    }
    if (m.t === 'friend-add') {
      if (!myFriendCode) return send({ t: 'friend-error', msg: 'not-registered' });
      const target = String(m.code || '').toUpperCase().trim();
      if (target === myFriendCode) return send({ t: 'friend-error', msg: 'self' });
      if (!friendStore[target]) return send({ t: 'friend-error', msg: 'not-found' });
      const me = friendStore[myFriendCode], them = friendStore[target];
      if (!me.friends.includes(target)) me.friends.push(target);
      if (!them.friends.includes(myFriendCode)) them.friends.push(myFriendCode);
      saveFriends();
      send({ t: 'friend-added', code: target, name: them.name, friends: friendListPayload(myFriendCode) });
      pushFriendLists(myFriendCode);
      return;
    }
    if (m.t === 'friend-remove') {
      if (!myFriendCode) return;
      const target = String(m.code || '').toUpperCase().trim();
      const me = friendStore[myFriendCode];
      if (me) me.friends = me.friends.filter((c) => c !== target);
      if (friendStore[target]) friendStore[target].friends = friendStore[target].friends.filter((c) => c !== myFriendCode);
      saveFriends();
      send({ t: 'friend-list', friends: friendListPayload(myFriendCode) });
      pushFriendLists(myFriendCode);
      return;
    }
    if (m.t === 'friend-invite') {
      if (!myFriendCode) return;
      const target = String(m.code || '').toUpperCase().trim();
      const sock = presence.get(target);
      if (!sock) return send({ t: 'friend-error', msg: 'offline' });
      wsSend(sock, JSON.stringify({ t: 'friend-invite', from: myFriendCode,
        name: (friendStore[myFriendCode] || {}).name || myFriendCode,
        room: String(m.room || ''), game: String(m.game || 'nai-jing'),
        direct: m.direct ? 1 : 0 }));
      return send({ t: 'friend-invite-sent', code: target });
    }
    if (m.t === 'friend-signal') {
      // WebRTC 信令转发:仅好友之间,限大小,服务端不解析 data
      if (!myFriendCode) return;
      const target = String(m.code || '').toUpperCase().trim();
      const me = friendStore[myFriendCode];
      if (!me || !me.friends.includes(target)) return;
      const sock = presence.get(target);
      if (!sock) return;
      let payload;
      try { payload = JSON.stringify({ t: 'friend-signal', from: myFriendCode, data: m.data }); }
      catch (e) { return; }
      if (payload.length > 65536) return;
      wsSend(sock, payload);
      return;
    }
    if (m.t === 'msg') {
      const p = peerSock();
      if (p) wsSend(p, JSON.stringify({ t: 'msg', d: m.d }));
    }
  }

  function cleanup() {
    if (closed) return; closed = true;
    if (myFriendCode && presence.get(myFriendCode) === socket) {
      presence.delete(myFriendCode);
      pushFriendLists(myFriendCode);
    }
    const r = rooms.get(roomKey); if (!r) return;
    const p = peerSock();
    if (p) wsSend(p, JSON.stringify({ t: 'peer-left' }));
    if (role === 'host') rooms.delete(roomKey); else r.guest = null;
  }

  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (true) {
      if (buf.length < 2) return;
      const fin = (buf[0] & 0x80) !== 0;
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) { if (buf.length < off + 2) return; len = buf.readUInt16BE(off); off += 2; }
      else if (len === 127) { if (buf.length < off + 8) return; len = Number(buf.readBigUInt64BE(off)); off += 8; }
      let mask = null;
      if (masked) { if (buf.length < off + 4) return; mask = buf.subarray(off, off + 4); off += 4; }
      if (buf.length < off + len) return;
      let payload = Buffer.from(buf.subarray(off, off + len));
      buf = buf.subarray(off + len);
      if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      if (opcode === 0x8) { wsSendFrame(socket, 0x8, Buffer.alloc(0)); cleanup(); socket.end(); return; }
      if (opcode === 0x9) { wsSendFrame(socket, 0xA, payload); continue; }
      if (opcode === 0xA) continue;
      if (opcode === 0x1 || opcode === 0x2 || opcode === 0x0) {
        frags.push(payload);
        if (fin) { const full = Buffer.concat(frags); frags = []; onMessage(full.toString('utf8')); }
      }
    }
  });
  socket.on('close', cleanup);
  socket.on('error', cleanup);
}

process.on('uncaughtException', (e) => console.error('uncaught', e && e.message));
process.on('unhandledRejection', (e) => console.error('unhandled', e && e.message));

const server = http.createServer((req, res) => {
  if ((req.url || '').split('?')[0] === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok rooms=' + rooms.size + ' friends=' + Object.keys(friendStore).length + ' online=' + presence.size + ' v=friends2-signal');
  }
  let urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  if (urlPath === '/') urlPath = '/index.html';
  if (urlPath.endsWith('/')) urlPath += 'index.html';
  const file = path.normalize(path.join(ROOT, urlPath));
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('not found');
  }
  const st = fs.statSync(file);
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
    'Content-Length': st.size, 'Cache-Control': 'no-cache' });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).on('error', () => { try { res.end(); } catch (e) {} }).pipe(res);
});

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) { socket.destroy(); return; }
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
    'Sec-WebSocket-Accept: ' + wsAccept(key) + '\r\n\r\n');
  socket.setNoDelay(true);
  handleClient(socket);
});

setInterval(() => {
  const now = Date.now();
  for (const [k, r] of rooms) if (!r.guest && now - r.created > 30 * 60 * 1000) rooms.delete(k);
}, 30000);

server.listen(PORT, '0.0.0.0', () => console.log('naiwa-games+relay+friends listening on', PORT));
