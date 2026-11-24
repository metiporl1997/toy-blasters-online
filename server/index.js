'use strict';

const path = require('node:path');
const http = require('node:http');
const express = require('express');
const { Server } = require('socket.io');
const { LobbyManager, normalizeMaxPlayers, DEFAULT_MAX_ROOM_PLAYERS } = require('./lobby');

const DEFAULT_PORT = 3000;
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

function createServer(options = {}) {
  const maxPlayers = normalizeMaxPlayers(options.maxPlayers ?? process.env.MAX_ROOM_PLAYERS ?? String(DEFAULT_MAX_ROOM_PLAYERS));
  const app = express();
  const server = http.createServer(app);
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss:; img-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'self'");
    next();
  });
  app.get('/healthz', (_req, res) => res.status(200).json({ ok: true, maxRoomPlayers: maxPlayers }));
  app.get('/', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });
  app.use(express.static(PUBLIC_DIR, { dotfiles: 'deny', index: false, etag: true, maxAge: 0 }));
  app.use((_req, res) => res.status(404).type('text').send('Not found'));

  const io = new Server(server, { maxHttpBufferSize: 32 * 1024, perMessageDeflate: false });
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
      for (const [key, value] of connectionWindows) if (now >= value.resetAt) connectionWindows.delete(key);
    }
    return next();
  });
  const lobby = new LobbyManager(io, { ...options, maxPlayers });
  io.on('connection', (socket) => lobby.attachSocket(socket));
  return { app, server, io, lobby, maxPlayers };
}

if (require.main === module) {
  const PORT = Number.parseInt(process.env.PORT || String(DEFAULT_PORT), 10);
  const HOST = process.env.HOST || '0.0.0.0';
  const instance = createServer();
  instance.server.listen(PORT, HOST, () => {
    console.log(`TOY BLASTERS server listening on ${HOST}:${PORT} (room capacity max ${instance.maxPlayers})`);
  });
  const shutdown = () => instance.io.close(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { createServer };
