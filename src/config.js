import 'dotenv/config';

/**
 * Parses a boolean environment variable with a fallback default.
 * @param {string | undefined} value
 * @param {boolean} fallback
 * @returns {boolean}
 */
function parseBoolean(value, fallback) {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'sim'].includes(value.trim().toLowerCase());
}

/**
 * Parses a positive number environment variable with a fallback default.
 * @param {string | undefined} value
 * @param {number} fallback
 * @returns {number}
 */
function parsePositiveInt(value, fallback) {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const rawFitMode = (process.env.FIT_MODE || 'contain').trim().toLowerCase();
const normalizedFitMode = ['cover', 'fill'].includes(rawFitMode) ? rawFitMode : 'contain';

export const config = {
  stickerPackName: (process.env.STICKER_PACK_NAME || 'X Stickers').trim(),
  stickerAuthor: (process.env.STICKER_AUTHOR || 'Bot Figurinhas').trim(),
  fitMode: normalizedFitMode,
  maxVideoSeconds: Math.min(parsePositiveInt(process.env.MAX_VIDEO_SECONDS, 7), 10),
  requireCommand: parseBoolean(process.env.REQUIRE_COMMAND, true),
  allowGroups: parseBoolean(process.env.ALLOW_GROUPS, true),
  allowedJids: (process.env.ALLOWED_JIDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  authDir: (process.env.AUTH_DIR || './auth_info').trim(),
  logLevel: (process.env.LOG_LEVEL || 'warn').trim(),
  instagramCookie: (process.env.INSTAGRAM_COOKIE || '').trim(),
};
