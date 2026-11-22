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
    mapSelect: $('onlineMapSelect'), teamASize: $('teamASizeSelect'), teamBSize: $('teamBSizeSelect'),
    hostSettings: $('onlineHostSettings'), mapReadOnly: $('mapReadOnly'), readySummary: $('readySummary'),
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
  function showWaiting(match, snapshot) {
    if (!match) return;
    state.match = match;
    if (typeof window.startOnlineMatch === 'function') {
      window.startOnlineMatch(match, snapshot || null);
      return;
    }
    elements.lobby.classList.remove('on');
    elements.wait.classList.add('on');
    document.body.classList.add('online-active');
    elements.matchSummary.textContent = `${match.mapName} · Team battle · Team A ${match.settings.teams.A} vs Team B ${match.settings.teams.B} · ${Math.round(match.settings.durationSeconds / 60)} minutes`;
  }
  function errorText(code) {
    const messages = {
      RATE_LIMITED: 'Too many requests. Wait a moment and try again.',
      INVALID_SETTINGS: 'Those match settings are not valid.',
      INVALID_COMPOSITION: `Choose at least one player per team and no more than the server maximum.`,
      SLOTS_OCCUPIED: 'That team-size change would remove an occupied seat. Ask players to leave first.',
      MATCH_NOT_RUNNING: 'The match is not accepting gameplay inputs.',
      INVALID_INPUT: 'A gameplay input was rejected by the server.',
      INVALID_ACTION: 'That gameplay action was rejected by the server.',
      STALE_INPUT: 'A delayed input was ignored. Keep playing; the connection is catching up.',
      STALE_ACTION: 'A duplicate action was ignored.',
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
      MATCH_ALREADY_STARTED: 'This room’s match has already started.',
      PLAYERS_NOT_READY: 'Every selected player must be connected and ready before the host can start.',
      SERVER_ERROR: 'The server could not complete that request. Try again.',
    };
    return messages[code] || 'The room request failed. Check the code and try again.';
  }
  function handleRoomError(payload) {
    const code = payload && typeof payload.code === 'string' ? payload.code : '';
    if (code === 'SLOT_EXPIRED' || code === 'INVALID_TOKEN' || code === 'ROOM_NOT_FOUND') {
      storageRemove(STORAGE_TOKEN);
      if (code === 'ROOM_NOT_FOUND') storageRemove(STORAGE_CODE);
      state.room = null;
      state.playerId = null;
      window.toyBlastersPlayerId = null;
      if (typeof window.stopOnlineMatch === 'function') window.stopOnlineMatch();
      showLobby();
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
      window.toyBlastersSocket = state.socket;
      return state.socket;
    }).catch(() => {
      setStatus('Could not reach the lobby server. Check the server address and network, then try again.', 'error');
      throw new Error('Socket connection unavailable');
    });
  }
  function bindSocket(socket) {
    socket.on('connect', () => {
      setStatus('Connected to the room server.', 'success');
      if (typeof window.setOnlineConnectionStatus === 'function') window.setOnlineConnectionStatus(true);
      const code = storageGet(STORAGE_CODE);
      const playerToken = storageGet(STORAGE_TOKEN);
      if (code && playerToken) socket.emit('room:join', { code, playerToken });
    });
    socket.on('connect_error', () => setStatus('Waiting for the room server connection...', 'error'));
    socket.on('disconnect', () => {
      setStatus('Connection lost. Reconnecting; your room slot is reserved for 30 seconds.', 'error');
      if (typeof window.setOnlineConnectionStatus === 'function') window.setOnlineConnectionStatus(false);
    });
    socket.on('room:joined', (payload) => {
      if (!payload || !payload.room || typeof payload.playerId !== 'string' || typeof payload.playerToken !== 'string') {
        setStatus('The server sent an incomplete room response.', 'error');
        return;
      }
      state.room = payload.room;
      state.playerId = payload.playerId;
      window.toyBlastersPlayerId = payload.playerId;
      storageSet(STORAGE_CODE, payload.room.code);
      storageSet(STORAGE_TOKEN, payload.playerToken);
      elements.codeInput.value = payload.room.code;
      showLobby();
      renderRoom(payload.room);
      if (payload.room.status === 'started' && payload.room.match) showWaiting(payload.room.match);
      if (payload.room.status === 'ended' && payload.room.match) showWaiting(payload.room.match);
      setStatus(`Connected to room ${payload.room.code}.`, 'success');
    });
    socket.on('room:update', (room) => {
      if (!room || typeof room.code !== 'string') return;
      if (state.room && room.code !== state.room.code) return;
      state.room = room;
      renderRoom(room);
      if ((room.status === 'started' || room.status === 'ended') && room.match) showWaiting(room.match);
    });
    socket.on('match:start', (match) => {
      if (!match || typeof match.mapName !== 'string' || !match.settings || !match.settings.teams) return;
      showWaiting(match);
    });
    socket.on('match:resume', (payload) => {
      if (!payload || !payload.match) return;
      showWaiting(payload.match, payload.state || null);
    });
    socket.on('game:state', (snapshot) => {
      if (typeof window.receiveOnlineSnapshot === 'function') window.receiveOnlineSnapshot(snapshot);
    });
    socket.on('match:ended', (result) => {
      if (typeof window.finishOnlineMatch === 'function') window.finishOnlineMatch(result);
    });
    socket.on('room:error', handleRoomError);
  }
  function makeStatus(text, className) {
    const node = document.createElement('span');
    node.className = className;
    node.textContent = text;
    return node;
  }
  function populateTeamSizes(maximum) {
    for (const select of [elements.teamASize, elements.teamBSize]) {
      const previous = select.value;
      select.replaceChildren();
      for (let count = 1; count <= maximum; count += 1) {
        const option = document.createElement('option');
        option.value = String(count);
        option.textContent = String(count);
        select.appendChild(option);
      }
      if (previous && Number(previous) <= maximum) select.value = previous;
    }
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
    elements.count.textContent = `${room.playerCount}/${room.capacity}`;
    elements.teamA.replaceChildren(...room.slots.filter((slot) => slot.team === 'A').map(renderSlot));
    elements.teamB.replaceChildren(...room.slots.filter((slot) => slot.team === 'B').map(renderSlot));
    const mySlot = room.slots.find((slot) => slot.playerId === state.playerId);
    const isHost = !!(mySlot && mySlot.isHost && mySlot.state === 'connected');
    elements.mapSelect.value = String(room.mapIndex);
    elements.mapSelect.hidden = !isHost || room.status !== 'lobby';
    elements.hostSettings.hidden = !isHost || room.status !== 'lobby';
    elements.mapReadOnly.hidden = isHost || room.status !== 'lobby';
    populateTeamSizes(room.maxCapacity || room.capacity);
    elements.teamASize.value = String(room.teamSizes.A);
    elements.teamBSize.value = String(room.teamSizes.B);
    elements.mapReadOnly.textContent = `Host settings: ${room.mapName} · Team A ${room.teamSizes.A} vs Team B ${room.teamSizes.B}`;
    elements.start.hidden = !isHost || room.status !== 'lobby';
    const connectedAndReady = room.slots.filter((slot) => slot.state === 'connected' && slot.ready).length;
    const allReady = room.playerCount === room.capacity && connectedAndReady === room.capacity;
    elements.start.disabled = !allReady;
    elements.readySummary.textContent = room.status === 'started'
      ? (room.status === 'ended' ? 'Match complete. Leave the room to play again.' : 'Match in progress. Gameplay is synchronized for everyone in this room.')
      : `${room.playerCount}/${room.capacity} connected · ${connectedAndReady}/${room.capacity} ready. Every selected slot must be filled and ready.`;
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
    if (typeof window.stopOnlineMatch === 'function') window.stopOnlineMatch();
    if (state.socket && state.socket.connected && state.room) state.socket.emit('room:leave');
    clearSavedRoom();
    state.room = null;
    state.playerId = null;
    window.toyBlastersPlayerId = null;
    state.match = null;
    elements.joinPanel.hidden = false;
    elements.roomPanel.hidden = true;
    showMenu();
  }

  $('openOnline').addEventListener('click', () => {
    if (typeof A === 'function') A();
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
    if (typeof A === 'function') A();
    const offlineMap = typeof G !== 'undefined' && Number.isInteger(G.map) ? G.map : 0;
    ensureConnectedAndEmit('room:create', { mapIndex: offlineMap });
  });
  $('onlineJoin').addEventListener('click', () => {
    if (typeof A === 'function') A();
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
  function sendHostSettings() {
    if (!state.socket || !state.socket.connected || !state.room) return;
    const teamASize = Number(elements.teamASize.value);
    const teamBSize = Number(elements.teamBSize.value);
    if (teamASize + teamBSize > (state.room.maxCapacity || state.room.capacity)) {
      setStatus('Combined team sizes cannot exceed the server maximum.', 'error');
      renderRoom(state.room);
      return;
    }
    state.socket.emit('room:settings', {
      mapIndex: Number(elements.mapSelect.value), teamASize, teamBSize,
    });
  }
  elements.mapSelect.addEventListener('change', sendHostSettings);
  elements.teamASize.addEventListener('change', sendHostSettings);
  elements.teamBSize.addEventListener('change', sendHostSettings);
  elements.start.addEventListener('click', () => {
    if (!state.socket || !state.socket.connected) {
      setStatus('Reconnect to the room server before starting.', 'error');
      return;
    }
    state.socket.emit('match:start', {});
  });
  $('leaveRoom').addEventListener('click', leaveCurrentRoom);
  $('leaveMatch').addEventListener('click', leaveCurrentRoom);
  window.leaveOnlineRoom = leaveCurrentRoom;
})();
