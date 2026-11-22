'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const MAP_NAMES = ['City Ruins', 'Military Base', 'Desert', 'Warehouse'];
  const STORAGE_CODE = 'toyblasters.roomCode';
  const STORAGE_TOKEN = 'toyblasters.playerToken';
  const state = { socket: null, room: null, playerId: null, match: null, loadingSocket: null };

  const elements = {
    menu: $('menu'), lobby: $('onlineLobby'), wait: $('onlineWait'), status: $('onlineStatus'),
    joinPanel: $('onlineJoinPanel'), roomPanel: $('onlineRoomPanel'), codeInput: $('roomCodeInput'),
    codeDisplay: $('roomCodeDisplay'), count: $('playerCount'), teamA: $('teamAList'), teamB: $('teamBList'),
    mapSelect: $('onlineMapSelect'), mapReadOnly: $('mapReadOnly'), readySummary: $('readySummary'),
    start: $('startMatch'), matchSummary: $('matchSummary'),
  };

  function storageGet(key) {
    try { return window.localStorage.getItem(key) || ''; } catch (_error) { return ''; }
  }
  function storageSet(key, value) {
    try { window.localStorage.setItem(key, value); } catch (_error) { /* Storage is optional. */ }
  }
  function storageRemove(key) {
    try { window.localStorage.removeItem(key); } catch (_error) { /* Storage is optional. */ }
  }
  function clearSavedRoom() {
    storageRemove(STORAGE_CODE);
    storageRemove(STORAGE_TOKEN);
  }
  function setStatus(message, kind) {
    elements.status.textContent = message;
    elements.status.dataset.kind = kind || 'info';
  }
  function showLobby() {
    document.body.classList.add('online-active');
    elements.menu.classList.remove('on');
    $('end').classList.remove('on');
    $('pause').classList.remove('on');
    elements.wait.classList.remove('on');
    elements.lobby.classList.add('on');
  }
  function showMenu() {
    elements.lobby.classList.remove('on');
    elements.wait.classList.remove('on');
    document.body.classList.remove('online-active');
    elements.menu.classList.add('on');
  }
  function showWaiting(match) {
    if (!match) return;
    state.match = match;
    elements.lobby.classList.remove('on');
    elements.wait.classList.add('on');
    document.body.classList.add('online-active');
    elements.matchSummary.textContent = `${match.mapName} · Team battle · Team A ${match.settings.teams.A} vs Team B ${match.settings.teams.B} · ${Math.round(match.settings.durationSeconds / 60)} minutes`;
  }
  function errorText(code) {
    const messages = {
      RATE_LIMITED: 'Too many requests. Wait a moment and try again.',
      INVALID_SETTINGS: 'Those match settings are not valid.',
      ALREADY_IN_ROOM: 'Leave your current room before joining another one.',
      INVALID_REQUEST: 'That request could not be understood.',
      INVALID_CODE: 'Enter a valid five-character room code.',
      ROOM_NOT_FOUND: 'No room was found with that code.',
      INVALID_TOKEN: 'This reconnect token is not valid. Join using the room code instead.',
      SLOT_EXPIRED: 'Your 30-second reservation expired. Join again with the room code if a slot is open.',
      SLOT_ACTIVE: 'That player is already connected in this room.',
      ROOM_FULL: 'The room is full. Disconnected players keep their slots for 30 seconds.',
      NOT_IN_ROOM: 'You are not connected to a room. Reopen the lobby and try again.',
      HOST_ONLY: 'Only the room host can change the map or start the match.',
      MATCH_ALREADY_STARTED: 'This room has already started its match setup.',
      PLAYERS_NOT_READY: 'All four players must be connected and ready before the host can start.',
      SERVER_ERROR: 'The server could not complete that request. Try again.',
    };
    return messages[code] || 'The room request failed. Check the code and try again.';
  }
  function handleRoomError(payload) {
    const code = payload && typeof payload.code === 'string' ? payload.code : '';
    if (code === 'SLOT_EXPIRED' || code === 'INVALID_TOKEN') {
      storageRemove(STORAGE_TOKEN);
      if (code === 'SLOT_EXPIRED') state.room = null;
    }
    setStatus(errorText(code), 'error');
    if (!state.room) {
      elements.joinPanel.hidden = false;
      elements.roomPanel.hidden = true;
    }
  }
  function safeLoadSocketClient() {
    if (typeof window.io === 'function') return Promise.resolve();
    if (state.loadingSocket) return state.loadingSocket;
    state.loadingSocket = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/socket.io/socket.io.js';
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error('Socket.IO client could not load'));
      document.head.appendChild(script);
    });
    return state.loadingSocket;
  }
  function connectSocket() {
    if (state.socket) return Promise.resolve(state.socket);
    return safeLoadSocketClient().then(() => {
      if (state.socket) return state.socket;
      state.socket = window.io({
        reconnection: true,
        reconnectionAttempts: Infinity,
        reconnectionDelay: 500,
        reconnectionDelayMax: 5000,
        timeout: 8000,
      });
      bindSocket(state.socket);
      return state.socket;
    }).catch(() => {
      setStatus('Could not reach the lobby server. Check the server address and network, then try again.', 'error');
      throw new Error('Socket connection unavailable');
    });
  }
  function bindSocket(socket) {
    socket.on('connect', () => {
      setStatus('Connected to the room server.', 'success');
      const code = storageGet(STORAGE_CODE);
      const playerToken = storageGet(STORAGE_TOKEN);
      if (code && playerToken) socket.emit('room:join', { code, playerToken });
    });
    socket.on('connect_error', () => setStatus('Waiting for the room server connection...', 'error'));
    socket.on('disconnect', () => {
      setStatus('Connection lost. Reconnecting; your room slot is reserved for 30 seconds.', 'error');
    });
    socket.on('room:joined', (payload) => {
      if (!payload || !payload.room || typeof payload.playerId !== 'string' || typeof payload.playerToken !== 'string') {
        setStatus('The server sent an incomplete room response.', 'error');
        return;
      }
      state.room = payload.room;
      state.playerId = payload.playerId;
      storageSet(STORAGE_CODE, payload.room.code);
      storageSet(STORAGE_TOKEN, payload.playerToken);
      elements.codeInput.value = payload.room.code;
      showLobby();
      renderRoom(payload.room);
      if (payload.room.status === 'started' && payload.room.match) showWaiting(payload.room.match);
      setStatus(`Connected to room ${payload.room.code}.`, 'success');
    });
    socket.on('room:update', (room) => {
      if (!room || typeof room.code !== 'string') return;
      if (state.room && room.code !== state.room.code) return;
      state.room = room;
      renderRoom(room);
      if (room.status === 'started' && room.match) showWaiting(room.match);
    });
    socket.on('match:start', (match) => {
      if (!match || typeof match.mapName !== 'string' || !match.settings || !match.settings.teams) return;
      showWaiting(match);
    });
    socket.on('room:error', handleRoomError);
  }
  function makeStatus(text, className) {
    const node = document.createElement('span');
    node.className = className;
    node.textContent = text;
    return node;
  }
  function renderSlot(slot) {
    const row = document.createElement('div');
    row.className = `online-slot ${slot.state}`;
    const details = document.createElement('div');
    details.className = 'online-player';
    const name = document.createElement('span');
    name.className = 'online-player-name';
    name.textContent = slot.name || `Slot ${slot.position}`;
    const meta = document.createElement('span');
    meta.className = 'online-player-meta';
    if (slot.isHost) meta.appendChild(makeStatus('HOST', 'online-badge'));
    if (slot.state === 'connected') {
      meta.appendChild(makeStatus('Connected', 'online-state'));
      meta.appendChild(makeStatus(slot.ready ? 'Ready' : 'Not ready', 'online-state'));
    } else if (slot.state === 'disconnected') {
      meta.appendChild(makeStatus('Disconnected · reserved for 30 seconds', 'online-state disconnected'));
    } else {
      meta.appendChild(makeStatus('Open slot', 'online-state open'));
    }
    details.append(name, meta);
    row.appendChild(details);
    if (slot.playerId && slot.playerId === state.playerId && slot.state === 'connected' && state.room && state.room.status === 'lobby') {
      const button = document.createElement('button');
      button.className = 'g ready-toggle';
      button.type = 'button';
      button.textContent = slot.ready ? 'Cancel ready' : 'Ready';
      button.setAttribute('aria-label', slot.ready ? 'Cancel your ready status' : 'Mark yourself ready');
      button.addEventListener('click', () => {
        if (state.socket && state.socket.connected) state.socket.emit('player:ready', { ready: !slot.ready });
      });
      row.appendChild(button);
    }
    return row;
  }
  function renderRoom(room) {
    const hasCurrentPlayer = room.slots.some((slot) => slot.playerId === state.playerId);
    if (!hasCurrentPlayer && room.status !== 'started') {
      state.room = null;
      elements.joinPanel.hidden = false;
      elements.roomPanel.hidden = true;
      return;
    }
    elements.joinPanel.hidden = true;
    elements.roomPanel.hidden = false;
    elements.codeDisplay.textContent = room.code;
    elements.count.textContent = `${room.playerCount}/4`;
    elements.teamA.replaceChildren(...room.slots.filter((slot) => slot.team === 'A').map(renderSlot));
    elements.teamB.replaceChildren(...room.slots.filter((slot) => slot.team === 'B').map(renderSlot));
    const mySlot = room.slots.find((slot) => slot.playerId === state.playerId);
    const isHost = !!(mySlot && mySlot.isHost && mySlot.state === 'connected');
    elements.mapSelect.value = String(room.mapIndex);
    elements.mapSelect.hidden = !isHost || room.status !== 'lobby';
    elements.mapReadOnly.hidden = isHost || room.status !== 'lobby';
    elements.mapReadOnly.textContent = `Map selected by the host: ${room.mapName}`;
    elements.start.hidden = !isHost || room.status !== 'lobby';
    const connectedAndReady = room.slots.filter((slot) => slot.state === 'connected' && slot.ready).length;
    const allReady = room.playerCount === 4 && connectedAndReady === 4;
    elements.start.disabled = !allReady;
    elements.readySummary.textContent = room.status === 'started'
      ? 'Match setup has started. Online gameplay synchronization is not part of this phase.'
      : `${room.playerCount}/4 connected · ${connectedAndReady}/4 ready. All four players must be connected and ready.`;
  }
  function ensureConnectedAndEmit(event, payload) {
    showLobby();
    setStatus('Connecting to the room server...', 'info');
    connectSocket().then((socket) => {
      if (socket.connected) socket.emit(event, payload);
      else socket.once('connect', () => socket.emit(event, payload));
    }).catch(() => {});
  }
  function leaveCurrentRoom() {
    if (state.socket && state.socket.connected && state.room) state.socket.emit('room:leave');
    clearSavedRoom();
    state.room = null;
    state.playerId = null;
    state.match = null;
    elements.joinPanel.hidden = false;
    elements.roomPanel.hidden = true;
    showMenu();
  }

  $('openOnline').addEventListener('click', () => {
    showLobby();
    const code = storageGet(STORAGE_CODE);
    if (code) elements.codeInput.value = code;
    setStatus('Connecting to the room server...', 'info');
    connectSocket().then(() => {
      if (!state.room && storageGet(STORAGE_CODE) && storageGet(STORAGE_TOKEN)) {
        setStatus('Rejoining your reserved room slot...', 'info');
      }
    }).catch(() => {});
  });
  $('portraitOnlineButton').addEventListener('click', () => $('openOnline').click());
  $('onlineBack').addEventListener('click', showMenu);
  $('onlineCreate').addEventListener('click', () => {
    const offlineMap = typeof G !== 'undefined' && Number.isInteger(G.map) ? G.map : 0;
    ensureConnectedAndEmit('room:create', { mapIndex: offlineMap });
  });
  $('onlineJoin').addEventListener('click', () => {
    const code = elements.codeInput.value.trim().toUpperCase();
    elements.codeInput.value = code;
    if (!/^[A-HJ-NP-Z2-9]{5}$/.test(code)) {
      setStatus('Enter a valid five-character room code.', 'error');
      return;
    }
    const savedCode = storageGet(STORAGE_CODE).toUpperCase();
    const playerToken = savedCode === code ? storageGet(STORAGE_TOKEN) : '';
    const request = { code };
    if (playerToken) request.playerToken = playerToken;
    ensureConnectedAndEmit('room:join', request);
  });
  elements.codeInput.addEventListener('input', () => {
    elements.codeInput.value = elements.codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
  });
  $('copyRoomCode').addEventListener('click', async () => {
    const code = elements.codeDisplay.textContent;
    try {
      if (!navigator.clipboard || !navigator.clipboard.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(code);
      setStatus('Room code copied.', 'success');
    } catch (_error) {
      setStatus(`Copy is unavailable here. Room code: ${code}`, 'info');
    }
  });
  elements.mapSelect.addEventListener('change', () => {
    if (!state.socket || !state.socket.connected || !state.room) return;
    state.socket.emit('room:settings', { mapIndex: Number(elements.mapSelect.value) });
  });
  elements.start.addEventListener('click', () => {
    if (!state.socket || !state.socket.connected) {
      setStatus('Reconnect to the room server before starting.', 'error');
      return;
    }
    state.socket.emit('match:start', {});
  });
  $('leaveRoom').addEventListener('click', leaveCurrentRoom);
  $('leaveMatch').addEventListener('click', leaveCurrentRoom);
})();
