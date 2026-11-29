const { parsePhoneNumber } = require('libphonenumber-js');

/**
 * Normalize a raw phone string to E.164 format.
 * Supports explicit +/00 international numbers, Moroccan local numbers (06/07/05xxxxxxxx),
 * Turkish mobile numbers (05xxxxxxxxx), and international numbers without leading +.
 * Returns null if invalid.
 */
function normalize(raw, defaultCountry = 'MA') {
  if (!raw) return null;
  try {
    let cleaned = String(raw).replace(/\s+/g, '').replace(/[^\d+]/g, '');
    if (cleaned.startsWith('00')) {
      cleaned = '+' + cleaned.slice(2);
    }

    // Explicit international format
    if (cleaned.startsWith('+')) {
      const phone = parsePhoneNumber(cleaned);
      return phone && phone.isValid() ? phone.format('E.164') : null;
    }

    // Turkish 11-digit mobile (05xxxxxxxxx)
    if (/^05\d{9}$/.test(cleaned)) {
      const phone = parsePhoneNumber('+9' + cleaned);
      return phone && phone.isValid() ? phone.format('E.164') : null;
    }

    // Moroccan 10-digit local format (06xxxxxxxx, 07xxxxxxxx, 05xxxxxxxx)
    if (/^0[567]\d{8}$/.test(cleaned)) {
      const phone = parsePhoneNumber(cleaned, 'MA');
      return phone && phone.isValid() ? phone.format('E.164') : null;
    }

    // 9-digit Moroccan mobile without leading 0 (6xxxxxxxx / 7xxxxxxxx)
    if (/^[67]\d{8}$/.test(cleaned)) {
      const phone = parsePhoneNumber('0' + cleaned, 'MA');
      return phone && phone.isValid() ? phone.format('E.164') : null;
    }

    // Try with + prefix first if 10-15 digits (e.g. 2126..., 336..., 905...)
    if (/^\d{10,15}$/.test(cleaned)) {
      const intl = parsePhoneNumber('+' + cleaned);
      if (intl && intl.isValid()) return intl.format('E.164');
    }

    const phone = parsePhoneNumber(cleaned, defaultCountry);
    if (phone && phone.isValid()) {
      return phone.format('E.164');
    }
    return null;
  } catch (_) {
    return null;
  }
}

function normalizeList(rawList, defaultCountry = 'MA') {
  const valid = [];
  const invalid = [];
  const seen = new Set();

  for (const raw of rawList) {
    const e164 = normalize(raw, defaultCountry);
    if (!e164) {
      invalid.push(String(raw));
    } else if (!seen.has(e164)) {
      seen.add(e164);
      valid.push(e164);
    }
  }
  return { valid, invalid };
}

module.exports = { normalize, normalizeList };
