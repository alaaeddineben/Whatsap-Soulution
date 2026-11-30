const fs = require('fs');
const { MessageMedia } = require('whatsapp-web.js');
const BotRuleModel = require('../db/models/bot-rule.model');
const AccountModel = require('../db/models/account.model');
const { createContextLogger } = require('../utils/logger');

const log = createContextLogger('bot');
const processedIds = new Set();

function rememberMessageId(id) {
  if (!id) return false;
  if (processedIds.has(id)) return true;
  processedIds.add(id);
  if (processedIds.size > 500) {
    const first = processedIds.values().next().value;
    processedIds.delete(first);
  }
  return false;
}

function normalizeText(str) {
  return String(str || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

function stripTrailingPunct(str) {
  return str.replace(/[?!.,;:…]+$/g, '').trim();
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function variantMatches(normIncoming, normVariant, matchType) {
  if (!normVariant) return false;
  if (matchType === 'exact') {
    return normIncoming === normVariant || stripTrailingPunct(normIncoming) === stripTrailingPunct(normVariant);
  }
  if (matchType === 'starts_with') {
    return normIncoming.startsWith(normVariant);
  }
  // contains: whole word/phrase boundary when alphanumeric, fallback to substring
  if (/[\p{L}\p{N}]/u.test(normVariant)) {
    const re = new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegex(normVariant)}(?:$|[^\\p{L}\\p{N}])`, 'u');
    return re.test(normIncoming);
  }
  return normIncoming.includes(normVariant);
}

function findMatchingRule(accountId, incomingText) {
  const normIncoming = normalizeText(incomingText);
  if (!normIncoming) return null;

  const rules = BotRuleModel.findActiveForAccount(accountId);
  for (const rule of rules) {
    const variants = String(rule.trigger_text || '')
      .split(/[|\n,;]+/)
      .map((v) => normalizeText(v))
      .filter(Boolean);

    for (const v of variants) {
      if (variantMatches(normIncoming, v, rule.match_type || 'contains')) {
        return rule;
      }
    }
  }
  return null;
}

async function handleIncomingMessage(accountId, msg, wClient, readyAtSec = 0) {
  try {
    if (!msg || msg.fromMe) return;
    if (!msg.from || msg.from === 'status@broadcast' || String(msg.from).endsWith('@g.us')) return;
    const msgId = msg.id && msg.id._serialized ? msg.id._serialized : '';
    if (rememberMessageId(msgId)) return;

    // Ignore historical messages synced right before client became ready
    if (readyAtSec && msg.timestamp && msg.timestamp < (readyAtSec - 15)) return;

    const incomingText = String(msg.body || '').trim();
    if (!incomingText) return;

    const acc = AccountModel.findById(accountId);
    if (!acc || !acc.bot_enabled) return;

    const rule = findMatchingRule(accountId, incomingText);
    if (!rule) return;

    // Slight natural pause before sending auto-reply
    await new Promise((r) => setTimeout(r, 700 + Math.floor(Math.random() * 800)));

    if (rule.media_path && fs.existsSync(rule.media_path)) {
      const media = MessageMedia.fromFilePath(rule.media_path);
      if (rule.media_name) media.filename = rule.media_name;
      const opts = rule.reply_text ? { caption: rule.reply_text } : {};
      await wClient.sendMessage(msg.from, media, opts);
    } else if (rule.reply_text) {
      await wClient.sendMessage(msg.from, rule.reply_text);
    } else {
      return;
    }

    BotRuleModel.incrementHit(rule.id);
    log.info(`Bot auto-reply [#${acc.id} ${acc.name}] règle #${rule.id} (« ${rule.trigger_text} ») → ${msg.from}`);
  } catch (err) {
    log.error('Bot auto-reply error', { accountId, error: err.message });
  }
}

module.exports = {
  normalizeText,
  findMatchingRule,
  handleIncomingMessage,
};
