const fs = require('fs');
const path = require('path');
const { default: makeWASocket, useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const pino = require('pino');

const MAX_SESSIONS = 50;
const SESSIONS_DIR = path.join(__dirname, '..', 'sessions');
if (!fs.existsSync(SESSIONS_DIR)) fs.mkdirSync(SESSIONS_DIR, { recursive: true });

const sessions = new Map(); // slotId -> { sock, status, number, phone }
let paused = false;

function getAllSlots() {
  const used = [];
  for (let i = 1; i <= MAX_SESSIONS; i++) {
    const id = String(i).padStart(2, '0');
    const dir = path.join(SESSIONS_DIR, `session-${id}`);
    const hasCreds = fs.existsSync(path.join(dir, 'creds.json'));
    const live = sessions.get(id);
    used.push({
      id,
      status: live ? live.status : (hasCreds ? 'saved' : 'free'),
      number: live ? live.number : null
    });
  }
  return used;
}

function getFreeSlot() {
  const slots = getAllSlots();
  return slots.find(s => s.status === 'free' || s.status === 'saved' && !sessions.has(s.id)) || null;
  // Note: we treat 'saved' as free to reuse if not live, but we will wipe it on new pair
}

function getPublicStatus() {
  const slots = getAllSlots();
  const connected = slots.filter(s => s.status === 'connected').length;
  return { connected, total: MAX_SESSIONS, text: `${connected}/${MAX_SESSIONS}` };
}

async function createSession(slotId) {
  const dir = path.join(SESSIONS_DIR, `session-${slotId}`);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const { state, saveCreds } = await useMultiFileAuthState(dir);

  const sock = makeWASocket({
    auth: state,
    logger: pino({ level: 'silent' }),
    printQRInTerminal: false,
    browser: ['ShadowXMD', 'Chrome', '1.0'],
  });

  const entry = { sock, status: 'connecting', number: state.creds?.me?.id?.split(':')[0] || null, phone: null };
  sessions.set(slotId, entry);

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect } = update;
    if (connection === 'open') {
      entry.status = 'connected';
      entry.number = sock.user?.id?.split(':')[0] || entry.number;
      console.log(`[session-${slotId}] CONNECTED as ${entry.number}`);
    }
    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      const shouldReconnect = code !== DisconnectReason.loggedOut;
      console.log(`[session-${slotId}] CLOSED code=${code} reconnect=${shouldReconnect}`);
      if (code === DisconnectReason.loggedOut || code === 401) {
        // free the slot completely
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
        sessions.delete(slotId);
      } else {
        entry.status = 'disconnected';
        if (!paused && shouldReconnect) {
          setTimeout(() => createSession(slotId), 3000);
        }
      }
    }
  });

  return entry;
}

async function requestPairCode(phone) {
  if (paused) throw new Error('BOT_PAUSED');
  // Find free slot
  let slot = getAllSlots().find(s => s.status === 'free');
  if (!slot) throw new Error('NO_FREE_SLOT');
  const slotId = slot.id;

  // Wipe old saved data if any (flexible reuse)
  const dir = path.join(SESSIONS_DIR, `session-${slotId}`);
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });

  const entry = await createSession(slotId);
  entry.phone = phone;

  // Wait a bit for socket to be ready
  await new Promise(r => setTimeout(r, 1500));

  if (!entry.sock.authState?.creds?.registered) {
    const code = await entry.sock.requestPairingCode(phone);
    return { slotId: `session-${slotId}`, session: slotId, code, phone };
  }
  return { slotId: `session-${slotId}`, session: slotId, code: null, alreadyRegistered: true };
}

async function logoutSession(slotId) {
  const entry = sessions.get(slotId);
  const dir = path.join(SESSIONS_DIR, `session-${slotId}`);
  try { if (entry) await entry.sock.logout(); } catch {}
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  sessions.delete(slotId);
  return true;
}

async function restoreSessions() {
  // On restart, reconnect saved sessions
  for (let i = 1; i <= MAX_SESSIONS; i++) {
    const id = String(i).padStart(2, '0');
    const dir = path.join(SESSIONS_DIR, `session-${id}`);
    if (fs.existsSync(path.join(dir, 'creds.json'))) {
      console.log(`Restoring session-${id}...`);
      await createSession(id);
      await new Promise(r => setTimeout(r, 500));
    }
  }
}

module.exports = {
  MAX_SESSIONS,
  getAllSlots,
  getPublicStatus,
  requestPairCode,
  logoutSession,
  restoreSessions,
  setPaused: (v) => { paused = v; },
  isPaused: () => paused,
  sessions
};
