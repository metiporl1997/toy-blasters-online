'use strict';

const path = require('node:path');
const http = require('node:http');
const express = require('express');
const { Server } = require('socket.io');
const { LobbyManager } = require('./lobby');

const PORT = Number.parseInt(process.env.PORT || '3000', 10);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const app = express();
const server = http.createServer(app);

app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss:; img-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'self'");
  next();
});
app.get('/healthz', (_req, res) => res.status(200).json({ ok: true }));
app.get('/', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));
app.use(express.static(PUBLIC_DIR, { dotfiles: 'deny', index: false, etag: true, maxAge: '1h' }));
app.use((_req, res) => res.status(404).type('text').send('Not found'));

const io = new Server(server, {
  maxHttpBufferSize: 16 * 1024,
  perMessageDeflate: false,
});

const connectionWindows = new Map();
io.use((socket, next) => {
  const address = socket.handshake.address || 'unknown';
  const now = Date.now();
  let window = connectionWindows.get(address);
  if (!window || now >= window.resetAt) {
    window = { count: 0, resetAt: now + 5 * 60_000 };
    connectionWindows.set(address, window);
  }
  window.count += 1;
  if (window.count > 60) return next(new Error('Connection rate limit exceeded'));
  if (connectionWindows.size > 2000) {
    for (const [key, value] of connectionWindows) {
      if (now >= value.resetAt) connectionWindows.delete(key);
    }
  }
  next();
});

const lobby = new LobbyManager(io);
io.on('connection', (socket) => lobby.attachSocket(socket));

server.listen(PORT, HOST, () => {
  console.log(`TOY BLASTERS lobby server listening on http://${HOST}:${PORT}`);
});

function shutdown() {
  io.close(() => server.close(() => process.exit(0)));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
