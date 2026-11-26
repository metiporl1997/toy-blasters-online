'use strict';

/*
 * TOY BLASTERS - online lobby client.
 *
 * Opens from the "Online Lobby" buttons, connects to the Socket.IO server that
 * serves this page, and drives the room / team / ready / chat UI. Match hooks
 * live in online-play.js (startOnlineMatch, receiveOnlineSnapshot, ...).
 */
(() => {
  const el = (id) => document.getElementById(id);
  const TOKEN_KEY = 'toyBlastersRoom';
  const ERRORS = {
    RATE_LIMITED: 'Too many requests. Wait a moment and try again.',
    INVALID_CODE: 'Enter a valid 5-character room code.',
    ROOM_NOT_FOUND: 'Room not found. Check the code.',
    ALREADY_IN_ROOM: 'You are already in a room.',
    ROOM_FULL: 'This room is full.',
    TEAM_FULL: 'That team is full.',
    MATCH_ALREADY_STARTED: 'The match has already started.',
    SLOT_EXPIRED: 'Your seat expired. Join the room again.',
    SLOT_ACTIVE: 'This seat is already connected elsewhere.',
    INVALID_TOKEN: 'Saved seat is invalid. Join the room again.',
    HOST_ONLY: 'Only the host can do that.',
    SLOTS_OCCUPIED: 'Those team sizes are smaller than the players already seated.',
    TEAM_EMPTY: 'Both teams need at least one player.',
    PLAYERS_NOT_READY: 'Every player must be Ready.',
    NOT_IN_ROOM: 'You are not in a room.',
    CHAT_EMPTY: 'Type a message first.',
    CHAT_TOO_LONG: 'Message is too long (max 240 characters).',
    CHAT_INVALID: 'That message is not allowed.',
    CHAT_CLOSED: 'Chat is closed during a match.',
    MATCH_NOT_RUNNING: '',
    STALE_INPUT: '',
    INVALID_INPUT: '',
    INVALID_ACTION: '',
  };

  const L = {
    socket: null, loading: false, open: false, room: null, playerId: null, token: null,
    chatIds: new Set(), wasConnected: false,
  };

  // ------------------------------------------------------------- helpers
  function setClass(id, name, on) { const n = el(id); if (n && n.classList) n.classList.toggle(name, !!on); }
  function setText(id, text) { const n = el(id); if (n) n.textContent = text; }
  function setHidden(id, hidden) { const n = el(id); if (n) n.hidden = !!hidden; }
  function status(text) { setText('onlineStatus', text); }
  function bodyClass(on) { if (document.body && document.body.classList) document.body.classList.toggle('online-active', !!on); }
  function on(id, handler) { const n = el(id); if (n) n.addEventListener('click', handler); }
  function matchRunning() { return typeof window.isOnlineMatchRunning === 'function' && window.isOnlineMatchRunning(); }
  function safeCall(name, ...args) {
    try { if (typeof window[name] === 'function') return window[name](...args); } catch (error) {
      try { console.warn('[online-lobby]', error); } catch (_e) { /* console optional */ }
    }
    return undefined;
  }
  function store(value) {
    try {
      if (typeof sessionStorage === 'undefined') return;
      if (value) sessionStorage.setItem(TOKEN_KEY, JSON.stringify(value)); else sessionStorage.removeItem(TOKEN_KEY);
    } catch (_error) { /* storage can be blocked */ }
  }
  function stored() {
    try {
      if (typeof sessionStorage === 'undefined') return null;
      const value = JSON.parse(sessionStorage.getItem(TOKEN_KEY) || 'null');
      return value && typeof value.code === 'string' && typeof value.token === 'string' ? value : null;
    } catch (_error) { return null; }
  }
  function emit(event, payload) {
    const s = L.socket;
    if (!s || !s.connected) { status('Not connected to the server. Retrying…'); return false; }
    if (payload === undefined) s.emit(event); else s.emit(event, payload);
    return true;
  }

  // ------------------------------------------------------------- screens
  function showLobby() {
    L.open = true;
    setClass('menu', 'on', false);
    setClass('onlineWait', 'on', false);
    setClass('onlineLobby', 'on', true);
    bodyClass(true);
  }
  function showMenu() {
    L.open = false;
    setClass('onlineLobby', 'on', false);
    setClass('onlineWait', 'on', false);
    bodyClass(false);
    if (!matchRunning()) setClass('menu', 'on', true);
  }

  // ---------------------------------------------------------- connection
  function attachSocket(socket) {
    L.socket = socket;
    window.toyBlastersSocket = socket;
    socket.on('connect', () => {
      L.loading = false;
      safeCall('setOnlineConnectionStatus', true);
      const saved = stored();
      if (L.room || saved) {
        const code = L.room ? L.room.code : saved.code;
        const token = L.token || (saved && saved.token);
        if (code && token) { status('Reconnecting to your room…'); socket.emit('room:join', { code, playerToken: token }); return; }
      }
      status('Connected. Create a room or join with a code.');
      renderRoom();
    });
    socket.on('disconnect', () => {
      safeCall('setOnlineConnectionStatus', false);
      status('Connection lost. Reconnecting…');
    });
    socket.on('connect_error', () => {
      L.loading = false;
      status('Cannot reach the server. Check your connection and try again.');
    });
    socket.on('room:error', (payload) => onError(payload && payload.code));
    socket.on('room:joined', onJoined);
    socket.on('room:update', onUpdate);
    socket.on('room:chat:history', (payload) => {
      const log = el('onlineChatLog');
      if (log) log.replaceChildren();
      L.chatIds = new Set();
      ((payload && payload.messages) || []).forEach(addChat);
    });
    socket.on('room:chat:message', addChat);
    socket.on('match:start', (match) => { showWait(match); safeCall('startOnlineMatch', match); });
    socket.on('match:resume', (payload) => { if (payload && payload.match) safeCall('startOnlineMatch', payload.match, payload.state); });
    socket.on('game:state', (snapshot) => safeCall('receiveOnlineSnapshot', snapshot));
    socket.on('match:ended', (result) => safeCall('finishOnlineMatch', result));
  }

  function loadClient(done) {
    if (typeof io === 'function') { done(true); return; }
    if (typeof document.createElement !== 'function' || !document.head) { done(false); return; }
    const script = document.createElement('script');
    script.src = '/socket.io/socket.io.js';
    script.onload = () => done(typeof io === 'function');
    script.onerror = () => done(false);
    document.head.appendChild(script);
  }

  function connect() {
    if (L.socket || L.loading) return;
    L.loading = true;
    status('Connecting to the server…');
    loadClient((ok) => {
      if (!ok) {
        L.loading = false;
        status('Could not load the online client. Make sure you opened the game from the server URL.');
        return;
      }
      try {
        attachSocket(io({ transports: ['websocket', 'polling'], reconnection: true }));
        if (L.socket.connected) {
          L.loading = false;
          status('Connected. Create a room or join with a code.');
        }
      } catch (_error) {
        L.loading = false;
        L.socket = null;
        status('Could not connect to the server.');
      }
    });
  }

  function openLobby() {
    showLobby();
    renderRoom();
    if (!L.socket) connect();
    else if (!L.socket.connected && L.socket.connect) L.socket.connect();
  }

  // --------------------------------------------------------------- events
  function onError(code) {
    if (code === 'SLOT_EXPIRED' || code === 'INVALID_TOKEN' || code === 'ROOM_NOT_FOUND') {
      if (L.token) { L.room = null; L.token = null; L.playerId = null; window.toyBlastersPlayerId = null; store(null); renderRoom(); }
    }
    const message = Object.prototype.hasOwnProperty.call(ERRORS, code) ? ERRORS[code] : 'Something went wrong. Try again.';
    if (message) { status(message); setChatStatus(message, true); }
  }

  function onJoined(payload) {
    if (!payload || !payload.room) return;
    L.playerId = payload.playerId;
    L.token = payload.playerToken;
    window.toyBlastersPlayerId = payload.playerId;
    store({ code: payload.room.code, token: payload.playerToken });
    L.room = payload.room;
    showLobby();
    status('You are in room ' + payload.room.code + '.');
    renderRoom();
  }

  function onUpdate(room) {
    if (!room) return;
    L.room = room;
    if (room.status === 'started' && room.match && !matchRunning() && !L.open) { /* resume arrives separately */ }
    renderRoom();
  }

  function showWait(match) {
    setClass('onlineLobby', 'on', false);
    setClass('onlineWait', 'on', true);
    const name = match && match.mapName ? match.mapName : 'Match';
    const teams = match && match.settings && match.settings.teams ? match.settings.teams : null;
    setText('matchSummary', teams ? name + ' · ' + teams.A + ' vs ' + teams.B : name);
  }

  // --------------------------------------------------------------- render
  function mySlot() {
    return L.room && L.playerId ? L.room.slots.find((s) => s.playerId === L.playerId) || null : null;
  }

  function renderRoom() {
    const room = L.room;
    setHidden('onlineJoinPanel', !!room);
    setHidden('onlineRoomPanel', !room);
    if (!room) return;
    const me = mySlot();
    const isHost = !!(me && me.isHost);
    const inLobby = room.status === 'lobby';

    setText('roomCodeDisplay', room.code);
    setText('playerCount', room.playerCount + '/' + room.capacity);
    setText('teamACount', room.teamCounts.A + '/' + room.teamSizes.A);
    setText('teamBCount', room.teamCounts.B + '/' + room.teamSizes.B);
    ['A', 'B'].forEach((team) => {
      const list = el('team' + team + 'List');
      if (!list) return;
      const rows = room.slots.filter((s) => s.team === team).map((s) => slotRow(s, me));
      list.replaceChildren(...rows);
      const join = el('joinTeam' + team);
      if (join) {
        const open = room.slots.some((s) => s.team === team && s.playerId === null);
        join.hidden = !(inLobby && !(me && me.team === team));
        join.disabled = !open;
      }
    });

    setHidden('onlineHostSettings', !isHost);
    const mapSelect = el('onlineMapSelect');
    if (mapSelect) mapSelect.value = String(room.mapIndex);
    setHidden('mapReadOnly', isHost);
    setText('mapReadOnly', 'Map: ' + room.mapName + ' · Teams: ' + room.teamSizes.A + 'v' + room.teamSizes.B);
    renderPresets(room, isHost && inLobby);

    const ready = !!(me && me.ready);
    const readyButton = el('readyToggle');
    if (readyButton) {
      readyButton.hidden = !(me && inLobby);
      readyButton.textContent = ready ? 'Not ready' : 'Ready';
      if (readyButton.classList) readyButton.classList.toggle('is-ready', ready);
    }
    const present = room.slots.filter((s) => s.playerId !== null);
    const allReady = present.length > 0 && present.every((s) => s.state === 'connected' && s.ready);
    const bothTeams = room.teamOccupied.A > 0 && room.teamOccupied.B > 0;
    const start = el('startMatch');
    if (start) {
      start.hidden = !(isHost && inLobby);
      start.disabled = !(allReady && bothTeams);
    }
    const readyCount = present.filter((s) => s.state === 'connected' && s.ready).length;
    setText('readySummary', inLobby ? readyCount + '/' + present.length + ' ready' + (isHost ? ' · host starts the match' : '') : 'Match in progress');
    setHidden('onlineChat', !(me && inLobby));
  }

  function slotRow(slot, me) {
    const row = document.createElement('div');
    if (row.classList) { row.classList.add('online-slot'); if (slot.playerId === null) row.classList.add('open'); if (me && slot.playerId === me.playerId) row.classList.add('me'); }
    const info = document.createElement('div');
    if (info.classList) info.classList.add('online-player');
    const name = document.createElement('span');
    if (name.classList) name.classList.add('online-player-name');
    name.textContent = slot.playerId === null ? 'Open slot ' + slot.number : (slot.name || 'Player') + (me && slot.playerId === me.playerId ? ' (you)' : '') + (slot.isHost ? ' ★' : '');
    info.appendChild(name);
    const pill = document.createElement('span');
    if (pill.classList) pill.classList.add('online-ready-pill');
    if (slot.state === 'open') pill.textContent = 'Open';
    else if (slot.state === 'disconnected') { pill.textContent = 'Away'; if (pill.classList) pill.classList.add('away'); }
    else if (slot.ready) { pill.textContent = 'Ready'; if (pill.classList) pill.classList.add('ready'); }
    else pill.textContent = 'Not ready';
    row.appendChild(info);
    row.appendChild(pill);
    return row;
  }

  function renderPresets(room, editable) {
    const box = el('teamPresets');
    if (!box) return;
    const half = Math.max(1, Math.floor(room.maxCapacity / 2));
    const buttons = [];
    for (let size = 1; size <= half; size += 1) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = size + 'v' + size;
      const fits = room.teamCounts.A <= size && room.teamCounts.B <= size;
      button.disabled = !editable || !fits;
      if (button.classList && room.teamSizes.A === size && room.teamSizes.B === size) button.classList.add('active');
      button.addEventListener('click', () => sendSettings({ teamASize: size, teamBSize: size }));
      buttons.push(button);
    }
    box.replaceChildren(...buttons);
    [['teamASizeSelect', 'A'], ['teamBSizeSelect', 'B']].forEach(([id, team]) => {
      const select = el(id);
      if (!select) return;
      const options = [];
      for (let n = 1; n <= room.maxCapacity - 1; n += 1) {
        const opt = document.createElement('option');
        opt.value = String(n); opt.textContent = String(n);
        options.push(opt);
      }
      select.replaceChildren(...options);
      select.value = String(room.teamSizes[team]);
      select.disabled = !editable;
    });
  }

  function sendSettings(change) {
    if (!L.room) return;
    const mapSelect = el('onlineMapSelect');
    const mapIndex = mapSelect && mapSelect.value !== '' && Number.isInteger(Number(mapSelect.value)) ? Number(mapSelect.value) : L.room.mapIndex;
    emit('room:settings', {
      mapIndex,
      teamASize: change.teamASize ?? L.room.teamSizes.A,
      teamBSize: change.teamBSize ?? L.room.teamSizes.B,
    });
  }

  // ----------------------------------------------------------------- chat
  function setChatStatus(text, isError) {
    const n = el('onlineChatStatus');
    if (!n) return;
    n.textContent = text;
    if (n.dataset) n.dataset.kind = isError ? 'error' : '';
  }

  function addChat(entry) {
    if (!entry || typeof entry.message !== 'string' || L.chatIds.has(entry.id)) return;
    L.chatIds.add(entry.id);
    const log = el('onlineChatLog');
    if (!log) return;
    const line = document.createElement('div');
    if (line.classList) { line.classList.add('chat-line'); line.classList.add(entry.team === 'B' ? 'team-b' : 'team-a'); }
    const meta = document.createElement('div');
    if (meta.classList) meta.classList.add('chat-meta');
    const name = document.createElement('span');
    if (name.classList) name.classList.add('chat-name');
    name.textContent = entry.name || 'Player';
    meta.appendChild(name);
    const text = document.createElement('div');
    if (text.classList) text.classList.add('chat-message');
    text.textContent = entry.message;          // plain text only, never innerHTML
    line.appendChild(meta);
    line.appendChild(text);
    log.appendChild(line);
    while (log.children && log.children.length > 100) log.removeChild(log.children[0]);
    log.scrollTop = log.scrollHeight;
  }

  // -------------------------------------------------------------- actions
  function leaveRoom() {
    if (L.socket && L.socket.connected) L.socket.emit('room:leave');
    L.room = null; L.token = null; L.playerId = null; L.chatIds = new Set();
    window.toyBlastersPlayerId = null;
    store(null);
    safeCall('stopOnlineMatch');
    const log = el('onlineChatLog'); if (log) log.replaceChildren();
    status('You left the room.');
    renderRoom();
    showMenu();
  }

  function returnToLobby() {
    safeCall('stopOnlineMatch');
    setClass('end', 'on', false);
    setClass('menu', 'on', false);
    showLobby();
    renderRoom();
  }

  function join() {
    const input = el('roomCodeInput');
    const code = input ? String(input.value || '').trim().toUpperCase() : '';
    if (!/^[A-Z0-9]{5}$/.test(code)) { status(ERRORS.INVALID_CODE); return; }
    const select = el('joinTeamSelect');
    const payload = { code };
    if (select && (select.value === 'A' || select.value === 'B')) payload.team = select.value;
    emit('room:join', payload);
  }

  function create() {
    const mapSelect = el('onlineMapSelect');
    const mapIndex = mapSelect && Number.isInteger(Number(mapSelect.value)) && mapSelect.value !== '' ? Number(mapSelect.value) : 0;
    emit('room:create', { mapIndex });
  }

  function bind() {
    on('openOnline', openLobby);
    on('portraitOnlineButton', openLobby);
    on('onlineBack', () => { if (L.room) leaveRoom(); else showMenu(); });
    on('onlineCreate', create);
    on('onlineJoin', join);
    on('leaveRoom', leaveRoom);
    on('leaveMatch', leaveRoom);
    on('joinTeamA', () => emit('player:team', { team: 'A' }));
    on('joinTeamB', () => emit('player:team', { team: 'B' }));
    on('readyToggle', () => { const me = mySlot(); emit('player:ready', { ready: !(me && me.ready) }); });
    on('startMatch', () => emit('match:start', {}));
    on('copyRoomCode', () => {
      if (!L.room) return;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(L.room.code).then(() => status('Room code copied.'), () => status('Room code: ' + L.room.code));
          return;
        }
      } catch (_error) { /* fall through */ }
      status('Room code: ' + L.room.code);
    });
    const map = el('onlineMapSelect');
    if (map) map.addEventListener('change', () => { if (L.room) sendSettings({}); });
    ['teamASizeSelect', 'teamBSizeSelect'].forEach((id) => {
      const select = el(id);
      if (select) select.addEventListener('change', () => {
        sendSettings({ teamASize: Number(el('teamASizeSelect').value), teamBSize: Number(el('teamBSizeSelect').value) });
      });
    });
    const form = el('onlineChatForm');
    if (form) form.addEventListener('submit', (event) => {
      if (event && event.preventDefault) event.preventDefault();
      const input = el('onlineChatInput');
      const message = input ? String(input.value || '').trim() : '';
      if (!message) return;
      if (emit('room:chat:send', { message }) && input) input.value = '';
    });
  }

  window.openOnlineLobby = openLobby;
  window.leaveOnlineRoom = leaveRoom;
  window.returnToOnlineLobby = returnToLobby;
  bind();
})();
