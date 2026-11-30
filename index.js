const express = require('express');
const cors = require('cors');
const manager = require('./src/sessionManager');

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 3000;
const ADMIN_KEY = process.env.ADMIN_KEY || 'shadow-admin-123'; // change this in Uppcoder later!

app.get('/', (req, res) => res.json({ bot: 'ShadowXMD', status: 'running', ...manager.getPublicStatus() }));

// Public: users only see count like 7/50
app.get('/api/status', (req, res) => res.json(manager.getPublicStatus()));

// Pair: site will call this
app.post('/api/pair', async (req, res) => {
  try {
    const { phone } = req.body;
    if (!phone) return res.status(400).json({ error: 'phone required, e.g 2348012345678' });
    const clean = String(phone).replace(/[^0-9]/g, '');
    const result = await manager.requestPairCode(clean);
    res.json({ success: true, ...result });
  } catch (e) {
    res.status(400).json({ success: false, error: e.message });
  }
});

// Admin middleware
function isAdmin(req, res, next) {
  if (req.headers['x-admin-key'] === ADMIN_KEY) return next();
  return res.status(401).json({ error: 'unauthorized' });
}

// Admin: full list
app.get('/api/admin/sessions', isAdmin, (req, res) => res.json(manager.getAllSlots()));

// Admin: logout anyone
app.post('/api/admin/logout', isAdmin, async (req, res) => {
  const { session } = req.body; // e.g "06"
  await manager.logoutSession(session);
  res.json({ success: true, session });
});

// Admin: pause / resume / restart
app.post('/api/admin/pause', isAdmin, (req, res) => { manager.setPaused(true); res.json({ paused: true }); });
app.post('/api/admin/resume', isAdmin, (req, res) => { manager.setPaused(false); res.json({ paused: false }); });
app.post('/api/admin/restart', isAdmin, (req, res) => { res.json({ restarting: true }); setTimeout(() => process.exit(0), 500); });

app.listen(PORT, async () => {
  console.log(`ShadowXMD running on ${PORT}`);
  await manager.restoreSessions();
});
