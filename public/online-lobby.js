'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const MAP_NAMES = ['City Ruins', 'Military Base', 'Desert', 'Warehouse'];
  const STORAGE_CODE = 'toyblasters.roomCode';
  const STORAGE_TOKEN = 'toyblasters.playerToken';
  const state = { socket: null, room: null, playerId: null, match: null, loadingSocket: null, pendingRoomRequest: null, savedRoomCode: '', savedPlayerToken: '' };
  const chatState = { roomCode: '', messages: [], ui: null };

  const elements = {
    menu: $('menu'), lobby: $('onlineLobby'), wait: $('onlineWait'), status: $('onlineStatus'),
    joinPanel: $('onlineJoinPanel'), roomPanel: $('onlineRoomPanel'), codeInput: $('roomCodeInput'),
    codeDisplay: $('roomCodeDisplay'), count: $('playerCount'), teamA: $('teamAList'), teamB: $('teamBList'),
    mapSelect: $('onlineMapSelect'), teamASize: $('teamASizeSelect'), teamBSize: $('teamBSizeSelect'),
    hostSettings: $('onlineHostSettings'), mapReadOnly: $('mapReadOnly'), readySummary: $('readySummary'),
    start: $('startMatch'), matchSummary: $('matchSummary'),
    teamACount: $('teamACount'), teamBCount: $('teamBCount'), joinTeamA: $('joinTeamA'), joinTeamB: $('joinTeamB'),
    presets: $('teamPresets'), readyToggle: $('readyToggle'), joinTeam: $('joinTeamSelect'),
    teamAPanel: $('teamAList').parentElement || null, teamBPanel: $('teamBList').parentElement || null,
  };

  function storageGet(key) {
    try {
      const value = window.localStorage.getItem(key) || '';
      if (value) {
        if (key === STORAGE_CODE) state.savedRoomCode = value;
        if (key === STORAGE_TOKEN) state.savedPlayerToken = value;
        return value;
      }
    } catch (_error) { /* Fall back to the current page's memory. */ }
    return key === STORAGE_CODE ? state.savedRoomCode : key === STORAGE_TOKEN ? state.savedPlayerToken : '';
  }
  function storageSet(key, value) {
    if (key === STORAGE_CODE) state.savedRoomCode = value;
    if (key === STORAGE_TOKEN) state.savedPlayerToken = value;
    try { window.localStorage.setItem(key, value); } catch (_error) { /* Storage is optional. */ }
  }
  function storageRemove(key) {
    if (key === STORAGE_CODE) state.savedRoomCode = '';
    if (key === STORAGE_TOKEN) state.savedPlayerToken = '';
    try { window.localStorage.removeItem(key); } catch (_error) { /* Storage is optional. */ }
  }
  function unlockAudio() {
    try { if (typeof A === 'function') A(); } catch (_error) { /* Audio must never block lobby navigation. */ }
  }
  function clearSavedRoom() {
    storageRemove(STORAGE_CODE);
    storageRemove(STORAGE_TOKEN);
  }
  function setStatus(message, kind) {
    elements.status.textContent = message;
    elements.status.dataset.kind = kind || 'info';
  }
  function setChatStatus(message, kind) {
    if (!chatState.ui) return;
    chatState.ui.status.textContent = message;
    chatState.ui.status.dataset.kind = kind || 'info';
  }
  function ensureChatStyles() {
    if ($('onlineChatStyles')) return;
    const style = document.createElement('style');
    style.id = 'onlineChatStyles';
    style.textContent = `
      #onlineChat{display:grid;gap:8px;padding:10px;background:#1a2014;border:1px solid #485633;min-width:0}
      #onlineChat[hidden]{display:none!important}
      #onlineChat .chat-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
      #onlineChat h2{margin:0;color:#d9b44a;font:900 16px Impact,Arial Black,sans-serif;letter-spacing:.04em}
      #onlineChat .chat-hint{margin:0;color:#aeb79b;font-size:11px}
      #onlineChatLog{height:clamp(128px,22vh,210px);overflow-y:auto;overscroll-behavior:contain;display:flex;flex-direction:column;gap:6px;padding:8px;background:#11150d;border:1px solid #38432a;scrollbar-color:#68784a #11150d}
      #onlineChatLog:empty:before{content:'No messages yet. Say hello to your room.';color:#899277;font-size:12px;padding:5px}
      #onlineChat .chat-line{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 8px;padding:5px 7px;background:#202719;border-left:3px solid #68784a;overflow-wrap:anywhere}
      #onlineChat .chat-line.team-a{border-left-color:#2f7be8}
      #onlineChat .chat-line.team-b{border-left-color:#d84a3f}
      #onlineChat .chat-meta{display:flex;flex-wrap:wrap;gap:5px;align-items:baseline;min-width:0}
      #onlineChat .chat-name{color:#f0eedc;font-size:12px;font-weight:900;overflow-wrap:anywhere}
      #onlineChat .chat-team{color:#c3c8b3;font-size:10px;font-weight:800}
      #onlineChat .chat-time{color:#879078;font-size:10px;white-space:nowrap}
      #onlineChat .chat-message{grid-column:1/-1;color:#e8e6d4;font-size:13px;line-height:1.4;white-space:pre-wrap;overflow-wrap:anywhere}
      #onlineChatForm{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:7px}
      #onlineChatInput{width:100%;min-width:0;height:44px;padding:9px 10px;background:#11150d;color:#f0eedc;border:1px solid #69784b;border-radius:0;font:14px system-ui,Tahoma,sans-serif;user-select:text}
      #onlineChatInput:focus-visible,#onlineChatSend:focus-visible{outline:2px solid #f2c230;outline-offset:2px}
      #onlineChatSend{min-width:78px;min-height:44px;padding:8px 12px;font-weight:900}
      #onlineChatStatus{margin:0;min-height:16px;color:#aeb79b;font-size:11px;line-height:1.35}
      #onlineChatStatus[data-kind="error"]{color:#ff9c8f}
      @media(max-width:360px){#onlineChat{padding:7px}#onlineChatForm{grid-template-columns:minmax(0,1fr) 70px}#onlineChatSend{min-width:0;padding:7px}#onlineChatLog{height:150px}}
    `;
    document.head.appendChild(style);
  }
  function ensureChatUI() {
    if (chatState.ui) return chatState.ui;
    const anchor = document.querySelector('#onlineRoomPanel .online-settings');
    if (!anchor || !anchor.parentNode) return null;
    ensureChatStyles();
    const root = document.createElement('section');
    root.id = 'onlineChat';
    root.setAttribute('aria-labelledby', 'onlineChatTitle');
    root.hidden = true;
    const head = document.createElement('div');
    head.className = 'chat-head';
    const title = document.createElement('h2');
    title.id = 'onlineChatTitle';
    title.textContent = 'Lobby chat';
    const hint = document.createElement('p');
    hint.className = 'chat-hint';
    hint.textContent = 'Visible to everyone in this room';
    head.append(title, hint);
    const log = document.createElement('div');
    log.id = 'onlineChatLog';
    log.setAttribute('role', 'log');
    log.setAttribute('aria-live', 'polite');
    log.setAttribute('aria-relevant', 'additions text');
    const form = document.createElement('form');
    form.id = 'onlineChatForm';
    const input = document.createElement('input');
    input.id = 'onlineChatInput';
    input.type = 'text';
    input.maxLength = 240;
    input.autocomplete = 'off';
    input.placeholder = 'Write a message…';
    input.setAttribute('aria-label', 'Lobby chat message');
    const send = document.createElement('button');
    send.id = 'onlineChatSend';
    send.type = 'submit';
    send.textContent = 'Send';
    form.append(input, send);
    const status = document.createElement('p');
    status.id = 'onlineChatStatus';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.textContent = 'Plain-text chat · max 240 characters';
    root.append(head, log, form, status);
    anchor.parentNode.insertBefore(root, anchor);
    chatState.ui = { root, log, form, input, send, status };
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      sendChatMessage();
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        sendChatMessage();
      }
    });
    return chatState.ui;
  }
  function renderChat() {
    const ui = ensureChatUI();
    if (!ui) return;
    ui.log.replaceChildren();
    for (const entry of chatState.messages) {
      const row = document.createElement('div');
      row.className = `chat-line${entry.team === 'A' ? ' team-a' : entry.team === 'B' ? ' team-b' : ''}`;
      const meta = document.createElement('div');
      meta.className = 'chat-meta';
      const name = document.createElement('strong');
      name.className = 'chat-name';
      name.textContent = typeof entry.name === 'string' ? entry.name.slice(0, 40) : 'Player';
      const team = document.createElement('span');
      team.className = 'chat-team';
      team.textContent = entry.team === 'A' || entry.team === 'B' ? `Team ${entry.team}` : '';
      const time = document.createElement('time');
      time.className = 'chat-time';
      const sentAt = Number(entry.sentAt);
      time.textContent = Number.isFinite(sentAt) ? new Date(sentAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
      meta.append(name, team);
      const message = document.createElement('span');
      message.className = 'chat-message';
      message.textContent = typeof entry.message === 'string' ? entry.message : '';
      row.append(meta, time, message);
      ui.log.appendChild(row);
    }
    ui.log.scrollTop = ui.log.scrollHeight;
  }
  function acceptChatEntry(entry) {
    if (!entry || entry.roomCode !== chatState.roomCode || typeof entry.message !== 'string' || [...entry.message].length > 240) return;
    if (chatState.messages.some((item) => item.id === entry.id)) return;
    chatState.messages.push(entry);
    if (chatState.messages.length > 100) chatState.messages.shift();
    renderChat();
  }
  function sendChatMessage() {
    const ui = ensureChatUI();
    if (!ui) return;
    const message = ui.input.value.replace(/\s+/g, ' ').trim();
    if (!message) { setChatStatus('Write a message before sending.', 'error'); return; }
    if ([...message].length > 240) { setChatStatus('Messages can contain up to 240 characters.', 'error'); return; }
    if (!state.room || state.room.status !== 'lobby' || !state.socket || !state.socket.connected) {
      setChatStatus('Chat is unavailable while disconnected or during a match.', 'error');
      return;
    }
    state.socket.emit('room:chat:send', { message });
    ui.input.value = '';
    setChatStatus('Message sent.', 'info');
    ui.input.focus();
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
      TEAM_FULL: 'That team is full. Pick the other team or ask the host for more slots.',
      TEAM_EMPTY: 'Each team needs at least one player before the match can start.',
      CHAT_EMPTY: 'Write a message before sending.',
      CHAT_TOO_LONG: 'Messages can contain up to 240 characters.',
      CHAT_INVALID: 'That chat message was rejected. Remove markup and try again.',
      CHAT_CLOSED: 'Lobby chat is closed while a match is running.',
      NOT_IN_ROOM: 'You are not connected to a room. Reopen the lobby and try again.',
      HOST_ONLY: 'Only the room host can change the map or start the match.',
      MATCH_ALREADY_STARTED: 'A match is in progress in this room. Teams and settings are locked until it ends.',
      PLAYERS_NOT_READY: 'Every player in the room must be connected and ready before the host can start.',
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
      chatState.roomCode = '';
      chatState.messages = [];
      renderChat();
      window.toyBlastersPlayerId = null;
      if (typeof window.stopOnlineMatch === 'function') window.stopOnlineMatch();
      showLobby();
    }
    setStatus(errorText(code), 'error');
    if (state.room && ['SLOTS_OCCUPIED', 'INVALID_SETTINGS', 'INVALID_COMPOSITION', 'TEAM_FULL'].includes(code)) renderRoom(state.room);
    if (!state.room) {
      elements.joinPanel.hidden = false;
      elements.roomPanel.hidden = true;
    }
  }
  function safeLoadSocketClient() {
    if (typeof window.io === 'function') return Promise.resolve();
    if (state.loadingSocket) return state.loadingSocket;
    const loading = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/socket.io/socket.io.js';
      script.async = true;
      const fail = () => {
        script.onload = null;
        script.onerror = null;
        if (script.parentNode) script.parentNode.removeChild(script);
        reject(new Error('Socket.IO client could not load'));
      };
      script.onload = () => {
        if (typeof window.io !== 'function') { fail(); return; }
        script.onload = null;
        script.onerror = null;
        resolve();
      };
      script.onerror = fail;
      document.head.appendChild(script);
    });
    state.loadingSocket = loading.catch((error) => {
      state.loadingSocket = null;
      throw error;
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
  function sendPendingRoomRequest(socket) {
    if (!socket || !socket.connected || !state.pendingRoomRequest) return false;
    const request = state.pendingRoomRequest;
    state.pendingRoomRequest = null;
    socket.emit(request.event, request.payload);
    return true;
  }
  function bindSocket(socket) {
    socket.on('connect', () => {
      setStatus('Connected to the room server.', 'success');
      if (chatState.roomCode) setChatStatus('Connected to lobby chat.', 'info');
      if (typeof window.setOnlineConnectionStatus === 'function') window.setOnlineConnectionStatus(true);
      if (sendPendingRoomRequest(socket)) return;
      const code = storageGet(STORAGE_CODE);
      const playerToken = storageGet(STORAGE_TOKEN);
      if (code && playerToken) socket.emit('room:join', { code, playerToken });
    });
    socket.on('connect_error', () => setStatus('Waiting for the room server connection...', 'error'));
    socket.on('disconnect', () => {
      setStatus('Connection lost. Reconnecting; your room slot is reserved for 30 seconds.', 'error');
      setChatStatus('Connection lost. Chat will resume when you reconnect.', 'error');
      if (typeof window.setOnlineConnectionStatus === 'function') window.setOnlineConnectionStatus(false);
    });
    socket.on('room:joined', (payload) => {
      if (!payload || !payload.room || typeof payload.playerId !== 'string' || typeof payload.playerToken !== 'string') {
        setStatus('The server sent an incomplete room response.', 'error');
        return;
      }
      if (chatState.roomCode !== payload.room.code) chatState.messages = [];
      chatState.roomCode = payload.room.code;
      state.pendingRoomRequest = null;
      state.room = payload.room;
      ensureChatUI();
      renderChat();
      state.playerId = payload.playerId;
      window.toyBlastersPlayerId = payload.playerId;
      storageSet(STORAGE_CODE, payload.room.code);
      storageSet(STORAGE_TOKEN, payload.playerToken);
      elements.codeInput.value = payload.room.code;
      showLobby();
      renderRoom(payload.room);
      if (payload.room.status === 'started' && payload.room.match) showWaiting(payload.room.match);
      syncMatchView(payload.room);
      setStatus(`Connected to room ${payload.room.code}.`, 'success');
    });
    socket.on('room:update', (room) => {
      if (!room || typeof room.code !== 'string') return;
      if (state.room && room.code !== state.room.code) return;
      state.room = room;
      renderRoom(room);
      if (room.status === 'started' && room.match) showWaiting(room.match);
      syncMatchView(room);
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
    socket.on('room:chat:history', (payload) => {
      if (!payload || payload.roomCode !== chatState.roomCode || !Array.isArray(payload.messages)) return;
      chatState.messages = payload.messages.filter((entry) => entry && entry.roomCode === chatState.roomCode
        && typeof entry.message === 'string' && [...entry.message].length <= 240).slice(-100);
      renderChat();
    });
    socket.on('room:chat:message', acceptChatEntry);
    socket.on('room:error', (payload) => {
      handleRoomError(payload);
      const code = payload && payload.code;
      if (typeof code === 'string' && code.startsWith('CHAT_')) setChatStatus(errorText(code), 'error');
      else if (code === 'RATE_LIMITED') setChatStatus('You are sending messages too quickly. Wait a few seconds.', 'error');
    });
  }
  function makeStatus(text, className) {
    const node = document.createElement('span');
    node.className = className;
    node.textContent = text;
    return node;
  }
  const PRESETS = [[1, 1], [2, 2], [3, 3], [4, 4]];
  function populateTeamSizes(maximum) {
    const perTeam = Math.max(1, maximum - 1);
    for (const select of [elements.teamASize, elements.teamBSize]) {
      if (select.dataset.max === String(perTeam)) continue;
      select.dataset.max = String(perTeam);
      select.replaceChildren();
      for (let count = 1; count <= perTeam; count += 1) {
        const option = document.createElement('option');
        option.value = String(count);
        option.textContent = count === 1 ? '1 player' : `${count} players`;
        select.appendChild(option);
      }
    }
  }
  function teamCounts(room) {
    if (room.teamCounts && Number.isInteger(room.teamCounts.A) && Number.isInteger(room.teamCounts.B)) return room.teamCounts;
    const count = (team) => room.slots.filter((slot) => slot.team === team && slot.state === 'connected').length;
    return { A: count('A'), B: count('B') };
  }
  function renderPresets(room, counts, isHost) {
    const maximum = room.maxCapacity || room.capacity;
    const buttons = PRESETS.map(([a, b]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = `${a}v${b}`;
      const active = room.teamSizes.A === a && room.teamSizes.B === b;
      const tooBig = a + b > maximum;
      const occupied = counts.A > a || counts.B > b;
      button.className = active ? 'active' : '';
      button.disabled = !isHost || tooBig || occupied;
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
      button.title = tooBig ? `This server allows at most ${maximum} players per room.`
        : occupied ? 'Players already fill more seats than this size allows.' : `${a} versus ${b}`;
      button.addEventListener('click', () => sendHostSettings(a, b));
      return button;
    });
    elements.presets.replaceChildren(...buttons);
  }
  function renderSlot(slot) {
    const row = document.createElement('div');
    const mine = !!slot.playerId && slot.playerId === state.playerId;
    row.className = `online-slot ${slot.state}${mine ? ' me' : ''}`;
    const details = document.createElement('div');
    details.className = 'online-player';
    const name = document.createElement('span');
    name.className = 'online-player-name';
    name.textContent = slot.name || 'Open slot';
    const meta = document.createElement('span');
    meta.className = 'online-player-meta';
    if (mine) meta.appendChild(makeStatus('YOU', 'online-you'));
    if (slot.isHost) meta.appendChild(makeStatus('HOST', 'online-badge'));
    if (slot.state === 'disconnected') meta.appendChild(makeStatus('Reconnecting · seat held 30 s', 'online-state disconnected'));
    else if (slot.state === 'open') meta.appendChild(makeStatus('Waiting for a player', 'online-state open'));
    details.append(name, meta);
    row.appendChild(details);
    if (slot.state === 'connected') row.appendChild(makeStatus(slot.ready ? 'READY' : 'NOT READY', `online-ready-pill${slot.ready ? ' ready' : ''}`));
    else if (slot.state === 'disconnected') row.appendChild(makeStatus('AWAY', 'online-ready-pill away'));
    return row;
  }
  function startBlocker(room, counts) {
    const present = room.slots.filter((slot) => slot.state !== 'open');
    const occupiedA = present.filter((slot) => slot.team === 'A').length;
    const occupiedB = present.filter((slot) => slot.team === 'B').length;
    if (occupiedA < 1 || occupiedB < 1) return 'Each team needs at least one player.';
    if (present.some((slot) => slot.state === 'disconnected')) return 'Waiting for a disconnected player to return (seat held for 30 seconds).';
    const waiting = present.filter((slot) => !slot.ready).length;
    if (waiting > 0) return waiting === 1 ? 'Waiting for 1 player to press Ready.' : `Waiting for ${waiting} players to press Ready.`;
    return '';
  }
  function renderRoom(room) {
    const hasCurrentPlayer = room.slots.some((slot) => slot.playerId === state.playerId);
    if (!hasCurrentPlayer && room.status !== 'started') {
      state.room = null;
      elements.joinPanel.hidden = false;
      elements.roomPanel.hidden = true;
      return;
    }
    const counts = teamCounts(room);
    const occupied = room.teamOccupied || {
      A: room.slots.filter((slot) => slot.team === 'A' && slot.state !== 'open').length,
      B: room.slots.filter((slot) => slot.team === 'B' && slot.state !== 'open').length,
    };
    const inLobby = room.status === 'lobby';
    const mySlot = room.slots.find((slot) => slot.playerId === state.playerId);
    const isHost = !!(mySlot && mySlot.isHost && mySlot.state === 'connected');
    elements.joinPanel.hidden = true;
    elements.roomPanel.hidden = false;
    elements.codeDisplay.textContent = room.code;
    elements.count.textContent = `${counts.A + counts.B}/${room.capacity}`;
    elements.teamA.replaceChildren(...room.slots.filter((slot) => slot.team === 'A').map(renderSlot));
    elements.teamB.replaceChildren(...room.slots.filter((slot) => slot.team === 'B').map(renderSlot));
    for (const team of ['A', 'B']) {
      const countNode = team === 'A' ? elements.teamACount : elements.teamBCount;
      const joinButton = team === 'A' ? elements.joinTeamA : elements.joinTeamB;
      const panel = team === 'A' ? elements.teamAPanel : elements.teamBPanel;
      const full = occupied[team] >= room.teamSizes[team];
      countNode.textContent = `${counts[team]}/${room.teamSizes[team]}`;
      countNode.classList.toggle('full', full);
      if (panel) panel.classList.toggle('mine', !!mySlot && mySlot.team === team);
      joinButton.hidden = !inLobby || !mySlot || mySlot.team === team;
      joinButton.disabled = full;
      joinButton.textContent = full ? `Team ${team} is full` : `Switch to Team ${team}`;
    }
    elements.mapSelect.value = String(room.mapIndex);
    elements.mapSelect.hidden = !isHost || !inLobby;
    elements.hostSettings.hidden = !isHost || !inLobby;
    elements.mapReadOnly.hidden = isHost && inLobby;
    populateTeamSizes(room.maxCapacity || room.capacity);
    elements.teamASize.value = String(room.teamSizes.A);
    elements.teamBSize.value = String(room.teamSizes.B);
    renderPresets(room, occupied, isHost && inLobby);
    elements.mapReadOnly.textContent = `${room.mapName} · ${room.teamSizes.A}v${room.teamSizes.B} · the host chooses the map and team sizes`;
    const iAmReady = !!(mySlot && mySlot.ready);
    const canSetReady = !!(mySlot && mySlot.state === 'connected' && inLobby);
    elements.readyToggle.hidden = !canSetReady;
    elements.readyToggle.disabled = !state.socket || !state.socket.connected || !canSetReady;
    elements.readyToggle.dataset.role = isHost ? 'host' : 'player';
    elements.readyToggle.setAttribute('aria-label', `${isHost ? 'Host' : 'Player'} ready status: ${iAmReady ? 'ready' : 'not ready'}. Activate to change.`);
    elements.readyToggle.textContent = iAmReady ? 'Ready ✓ (tap to cancel)' : 'Ready';
    elements.readyToggle.classList.toggle('is-ready', iAmReady);
    elements.readyToggle.setAttribute('aria-pressed', iAmReady ? 'true' : 'false');
    const blocker = startBlocker(room, counts);
    if (chatState.ui) chatState.ui.root.hidden = !inLobby;
    elements.start.hidden = !isHost || !inLobby || blocker !== '';
    elements.start.disabled = !state.socket || !state.socket.connected;
    if (!inLobby) elements.readySummary.textContent = 'Match in progress. Teams and settings are locked until it ends.';
    else if (blocker) elements.readySummary.textContent = blocker;
    else elements.readySummary.textContent = isHost ? 'Everyone is ready. Press Start match.' : 'Everyone is ready. Waiting for the host to start.';
  }
  function returnToLobbyView() {
    if (typeof window.stopOnlineMatch === 'function') window.stopOnlineMatch();
    try { st = 'menu'; } catch (_error) { /* The game script owns this state. */ }
    $('hud').classList.remove('on');
    $('end').classList.remove('on');
    $('pause').classList.remove('on');
    if (!state.room) { leaveCurrentRoom(); return; }
    showLobby();
    renderRoom(state.room);
    setStatus('Back in the room. Pick teams and press Ready for the next match.', 'info');
  }
  // A match that ended while this device was away (or whose result message
  // was missed) must not leave the player on a frozen game screen.
  function syncMatchView(room) {
    if (room.status === 'lobby' && typeof window.isOnlineMatchRunning === 'function' && window.isOnlineMatchRunning()) returnToLobbyView();
  }
  function ensureConnectedAndEmit(event, payload) {
    showLobby();
    if (state.pendingRoomRequest) {
      setStatus('A room request is already waiting for the connection. Please wait a moment.', 'info');
      return;
    }
    state.pendingRoomRequest = { event, payload };
    setStatus('Connecting to the room server...', 'info');
    connectSocket().then((socket) => {
      sendPendingRoomRequest(socket);
    }).catch(() => {
      state.pendingRoomRequest = null;
    });
  }
  function leaveCurrentRoom() {
    if (typeof window.stopOnlineMatch === 'function') window.stopOnlineMatch();
    if (state.socket && state.socket.connected && state.room) state.socket.emit('room:leave');
    clearSavedRoom();
    state.pendingRoomRequest = null;
    state.room = null;
    state.playerId = null;
    window.toyBlastersPlayerId = null;
    state.match = null;
    chatState.roomCode = '';
    chatState.messages = [];
    renderChat();
    elements.joinPanel.hidden = false;
    elements.roomPanel.hidden = true;
    try { st = 'menu'; } catch (_error) { /* The game script owns this state. */ }
    $('end').classList.remove('on');
    $('hud').classList.remove('on');
    showMenu();
  }

  $('openOnline').addEventListener('click', () => {
    showLobby();
    unlockAudio();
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
    unlockAudio();
    const offlineMap = typeof G !== 'undefined' && Number.isInteger(G.map) ? G.map : 0;
    ensureConnectedAndEmit('room:create', { mapIndex: offlineMap });
  });
  $('onlineJoin').addEventListener('click', () => {
    unlockAudio();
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
    else if (elements.joinTeam.value === 'A' || elements.joinTeam.value === 'B') request.team = elements.joinTeam.value;
    ensureConnectedAndEmit('room:join', request);
  });
  elements.codeInput.addEventListener('input', () => {
    elements.codeInput.value = elements.codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
  });
  elements.codeInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); $('onlineJoin').click(); }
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
  function sendHostSettings(presetA, presetB) {
    if (!state.socket || !state.socket.connected || !state.room) return;
    const usePreset = Number.isInteger(presetA) && Number.isInteger(presetB);
    const teamASize = usePreset ? presetA : Number(elements.teamASize.value);
    const teamBSize = usePreset ? presetB : Number(elements.teamBSize.value);
    const maximum = state.room.maxCapacity || state.room.capacity;
    if (teamASize + teamBSize > maximum) {
      setStatus(`This server allows at most ${maximum} players per room.`, 'error');
      renderRoom(state.room);
      return;
    }
    state.socket.emit('room:settings', {
      mapIndex: Number(elements.mapSelect.value), teamASize, teamBSize,
    });
  }
  function requestTeam(team) {
    if (!state.socket || !state.socket.connected || !state.room) {
      setStatus('Reconnect to the room server before changing teams.', 'error');
      return;
    }
    state.socket.emit('player:team', { team });
  }
  elements.joinTeamA.addEventListener('click', () => requestTeam('A'));
  elements.joinTeamB.addEventListener('click', () => requestTeam('B'));
  elements.readyToggle.addEventListener('click', () => {
    if (!state.socket || !state.socket.connected || !state.room) {
      setStatus('Reconnect to the room server before changing Ready.', 'error');
      return;
    }
    const mine = state.room.slots.find((slot) => slot.playerId === state.playerId);
    if (!mine || mine.state !== 'connected') { setStatus('Your room seat is not connected yet.', 'error'); return; }
    state.socket.emit('player:ready', { ready: !mine.ready });
  });
  elements.mapSelect.addEventListener('change', () => sendHostSettings());
  elements.teamASize.addEventListener('change', () => sendHostSettings());
  elements.teamBSize.addEventListener('change', () => sendHostSettings());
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
  window.returnToOnlineLobby = returnToLobbyView;
})();
