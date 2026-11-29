require('dotenv').config();
const { runMigrations } = require('../db/migrations');
const { setCredentials } = require('../middleware/panel-auth');

function fromB64(val) {
  return val ? Buffer.from(val, 'base64').toString('utf8') : '';
}

runMigrations();

const username = process.env.PANEL_USER_B64
  ? fromB64(process.env.PANEL_USER_B64)
  : (process.env.PANEL_USER || process.argv[2] || '');

const password = process.env.PANEL_PASS_B64
  ? fromB64(process.env.PANEL_PASS_B64)
  : (process.env.PANEL_PASS || process.argv[3] || '');

if (!username || !password) {
  console.error('Usage: node --experimental-sqlite src/utils/set-admin.js <username> <password>');
  process.exit(1);
}

const saved = setCredentials(username, password);
console.log(`ADMIN_CONFIGURED:${saved}`);
