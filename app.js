require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');

const config = require('./config/config');
const { runMigrations } = require('./src/db/migrations');
const { logger } = require('./src/utils/logger');

const waClient = require('./src/core/whatsapp-client');
const queueEngine = require('./src/core/queue-engine');
const scheduler = require('./src/core/scheduler');

const panelAuthRoutes = require('./src/routes/panel-auth.routes');
const {
  ensureDefaultAdmin,
  getSessionFromRequest,
  requirePanelAuthApi,
  requirePanelAuthSocket,
} = require('./src/middleware/panel-auth');

const authRoutes = require('./src/routes/auth.routes');
const contactRoutes = require('./src/routes/contact.routes');
const messageRoutes = require('./src/routes/message.routes');
const campaignRoutes = require('./src/routes/campaign.routes');
const logRoutes = require('./src/routes/log.routes');
const settingRoutes = require('./src/routes/setting.routes');
const chatRoutes = require('./src/routes/chat.routes');
const botRoutes = require('./src/routes/bot.routes');
const { errorHandler } = require('./src/middleware/error-handler');

// Ensure dirs
[config.uploadPath, config.logPath, path.dirname(config.dbPath)].forEach((d) => {
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
});

// DB
runMigrations();
ensureDefaultAdmin();
logger.info('Database migrations complete');

// Express
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Public panel login endpoints & page
app.use('/api/panel-auth', panelAuthRoutes);
app.get('/login', (req, res) => {
  if (getSessionFromRequest(req)) return res.redirect('/');
  res.sendFile(path.join(__dirname, 'src/web/login.html'));
});

// Require valid panel session for all other API endpoints
app.use('/api', requirePanelAuthApi);

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/contacts', contactRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api/campaigns', campaignRoutes);
app.use('/api/logs', logRoutes);
app.use('/api/settings', settingRoutes);
app.use('/api/chats', chatRoutes);
app.use('/api/bot', botRoutes);

// Protect index page, SPA routes, and static assets
app.use((req, res, next) => {
  if (req.path === '/favicon.ico') return next();
  if (!getSessionFromRequest(req)) {
    return res.redirect('/login');
  }
  next();
});

app.use(express.static(path.join(__dirname, 'src/web')));

// SPA fallback
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'src/web/index.html'));
});

// Error handler
app.use(errorHandler);

// Socket.io auth & events
io.use(requirePanelAuthSocket);
io.on('connection', (socket) => {
  logger.info('Panel client connected');
  const accounts = waClient.listAccounts();
  socket.emit('wa:accounts', { accounts });
  for (const acc of accounts) {
    socket.emit('wa:state', { accountId: acc.id, state: acc.state, phoneNumber: acc.phoneNumber, pushname: acc.pushname });
    if (acc.state === 'QR_PENDING' && (acc.qr || acc.qrDataUrl)) {
      socket.emit('wa:qr', { accountId: acc.id, qr: acc.qr, qrDataUrl: acc.qrDataUrl });
    }
  }
});

// Inject io into modules
waClient.setIo(io);
queueEngine.setIo(io);

// Start services
queueEngine.start();
scheduler.start();

// Try to restore WA session on startup
waClient.initAll().catch((err) => {
  logger.warn('Initial WA connect failed', { error: err.message });
});

// Graceful shutdown
process.on('SIGINT', async () => {
  logger.info('Shutting down...');
  queueEngine.stop();
  await waClient.destroy();
  process.exit(0);
});

process.on('unhandledRejection', (err) => {
  logger.error('Unhandled rejection', { error: err?.message, stack: err?.stack });
});

process.on('uncaughtException', (err) => {
  logger.error('Uncaught exception', { error: err?.message, stack: err?.stack });
});

server.listen(config.port, () => {
  logger.info(`🚀 Server running at http://localhost:${config.port}`);
});
