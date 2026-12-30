import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import qrcode from 'qrcode-terminal';
import { config } from './config.js';
import { fetchInstagramMedia, parseInstagramUrls } from './instagramExtractor.js';
import { mediaToSticker } from './stickerConverter.js';
import { downloadMediaBuffer, extractTweetRefs, fetchTweetMedia } from './xExtractor.js';

const MAX_REFS_PER_MESSAGE = 2;
const MAX_MEDIA_PER_POST = 4;

const INSTAGRAM_DOWNLOAD_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
  Referer: 'https://www.instagram.com/',
};

/**
 * Unwraps nested Baileys message wrappers (ephemeral, viewOnce, edited, etc.).
 * @param {any} message
 * @returns {any}
 */
export function unwrapMessageContent(message) {
  let current = message;
  for (let i = 0; i < 5 && current; i += 1) {
    if (current.ephemeralMessage?.message) {
      current = current.ephemeralMessage.message;
    } else if (current.viewOnceMessage?.message) {
      current = current.viewOnceMessage.message;
    } else if (current.viewOnceMessageV2?.message) {
      current = current.viewOnceMessageV2.message;
    } else if (current.documentWithCaptionMessage?.message) {
      current = current.documentWithCaptionMessage.message;
    } else if (current.editedMessage?.message) {
      current = current.editedMessage.message;
    } else {
      break;
    }
  }
  return current;
}

/**
 * Extracts `contextInfo` from a WhatsApp message (for quoted replies).
 * @param {any} rawMessage
 * @returns {any}
 */
export function getMessageContextInfo(rawMessage) {
  const content = unwrapMessageContent(rawMessage);
  if (!content) return null;
  return (
    content.extendedTextMessage?.contextInfo ||
    content.imageMessage?.contextInfo ||
    content.videoMessage?.contextInfo ||
    content.documentMessage?.contextInfo ||
    null
  );
}

/**
 * Extracts text from a WhatsApp message (including captions and optional quoted text).
 * @param {any} rawMessage
 * @returns {{ text: string, quotedText: string }}
 */
export function extractMessageText(rawMessage) {
  const content = unwrapMessageContent(rawMessage);
  if (!content) return { text: '', quotedText: '' };

  const text =
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.videoMessage?.caption ||
    content.documentMessage?.caption ||
    '';

  const quotedRaw = getMessageContextInfo(content)?.quotedMessage;
  const quotedContent = unwrapMessageContent(quotedRaw);
  const quotedText =
    quotedContent?.conversation ||
    quotedContent?.extendedTextMessage?.text ||
    quotedContent?.imageMessage?.caption ||
    quotedContent?.videoMessage?.caption ||
    quotedContent?.documentMessage?.caption ||
    '';

  return { text: text.trim(), quotedText: quotedText.trim() };
}

/**
 * Detects whether a WhatsApp message (after unwrapping) contains a photo, video, or GIF.
 * @param {any} rawMessage
 * @returns {{ type: 'photo' | 'video' | 'gif', contentType: string } | null}
 */
export function extractWhatsAppMedia(rawMessage) {
  const content = unwrapMessageContent(rawMessage);
  if (!content) return null;

  if (content.imageMessage) {
    return {
      type: 'photo',
      contentType: content.imageMessage.mimetype || 'image/jpeg',
    };
  }

  if (content.videoMessage) {
    return {
      type: content.videoMessage.gifPlayback ? 'gif' : 'video',
      contentType: content.videoMessage.mimetype || 'video/mp4',
    };
  }

  if (content.documentMessage) {
    const mime = (content.documentMessage.mimetype || '').toLowerCase();
    if (mime === 'image/gif') {
      return { type: 'gif', contentType: mime };
    }
    if (mime.startsWith('image/')) {
      return { type: 'photo', contentType: mime };
    }
    if (mime.startsWith('video/')) {
      return { type: 'video', contentType: mime };
    }
  }

  return null;
}

/**
 * Parses fit mode override tags (#crop / #cortar / #estender / #esticar / #full / #inteira) from message text.
 * @param {string} text
 * @param {'contain' | 'cover' | 'fill'} defaultMode
 * @returns {'contain' | 'cover' | 'fill'}
 */
export function resolveFitMode(text, defaultMode = 'contain') {
  const lower = (text || '').toLowerCase();
  if (/(^|\s)#(crop|cortar)\b/.test(lower)) return 'cover';
  if (/(^|\s)#(estender|esticar|stretch|fill)\b/.test(lower)) return 'fill';
  if (/(^|\s)#(full|inteira|contain)\b/.test(lower)) return 'contain';
  return defaultMode;
}

/**
 * Checks whether the message contains an explicit sticker command (`!fig`, `!figurinha`, or `!sticker`).
 * @param {string} text
 * @returns {boolean}
 */
export function hasStickerCommand(text) {
  return /(?:^|\s)!(fig|figurinha|sticker)(?=\s|$)/i.test(text || '');
}

/**
 * Determines whether a message should be checked for tweet URLs and whether quoted text may be used.
 * @param {string} text
 * @param {boolean} requireCommand
 * @returns {{ shouldCheckText: boolean, allowQuotedFallback: boolean }}
 */
export function resolveStickerTrigger(text, requireCommand = true) {
  const hasCmd = hasStickerCommand(text);
  if (requireCommand) {
    return { shouldCheckText: hasCmd, allowQuotedFallback: hasCmd };
  }
  return { shouldCheckText: true, allowQuotedFallback: hasCmd };
}

function getHelpText(requireCommand = config.requireCommand) {
  const intro = requireCommand
    ? 'Envie `!fig` (ou `!figurinha` / `!sticker`) junto com uma *foto, vídeo, GIF* ou um link do *X (Twitter)* / *Instagram* (posts e Reels públicos) para gerar a figurinha!'
    : 'Envie uma *foto, vídeo, GIF* ou qualquer link público do *X (Twitter)* / *Instagram* (posts e Reels) para gerar a figurinha!';

  const examples = requireCommand
    ? [
        '*Exemplos:*',
        '• Envie uma foto/vídeo/GIF com legenda `!fig`',
        '• Responda a uma foto/vídeo/GIF ou link com `!fig`',
        '• `!fig https://x.com/usuario/status/123456`',
        '• `!fig https://www.instagram.com/reel/ABC123/`',
        '• `!fig #crop https://x.com/usuario/status/123456`',
      ]
    : [
        '*Exemplos:*',
        '• Envie uma foto, vídeo ou GIF diretamente',
        '• `https://x.com/usuario/status/123456`',
        '• `https://www.instagram.com/reel/ABC123/`',
        '• `#crop https://x.com/usuario/status/123456`',
      ];

  return [
    '*Crispim`s Bot*',
    '',
    intro,
    '',
    ...examples,
    '',
    '*Dicas:*',
    '• Adicione `#crop` ou `#cortar` para preencher o quadrado 512×512 cortando as bordas.',
    '• Adicione `#esticar` ou `#fill` para esticar a mídia até preencher 512×512 sem cortar.',
    '• Adicione `#full` para manter inteiro com fundo transparente.',
    '• Para escolher apenas uma mídia de um post com várias fotos, envie o link específico (ex: `.../status/123/photo/2` no X ou `.../p/ABC/?img_index=2` no Instagram).',
    '• Também funciona respondendo a uma mídia ou mensagem com link usando `!fig` (ou `!figurinha`).',
    '• `!jid` — mostra o JID da conversa/grupo atual (para usar no `ALLOWED_JIDS`).',
    '• `!ping` — verifica se o bot está online.',
  ].join('\n');
}

/**
 * Checks whether a message's chat JID (or alternate JID in Baileys v7 LID chats) is permitted.
 * @param {{ remoteJid?: string | null, remoteJidAlt?: string | null }} key
 * @param {string[]} allowedJids
 * @returns {boolean}
 */
export function isJidAllowed(key, allowedJids) {
  if (!Array.isArray(allowedJids) || allowedJids.length === 0) return true;
  const candidates = [key?.remoteJid, key?.remoteJidAlt].filter(Boolean);
  return candidates.some((candidate) => allowedJids.includes(candidate));
}

/**
 * Formats JID details for the `!jid` command output.
 * @param {any} key
 * @returns {string}
 */
export function formatJidInfo(key) {
  const lines = [`*JID desta conversa:* \`${key.remoteJid}\``];
  if (key.remoteJidAlt) {
    lines.push(`*JID alternativo:* \`${key.remoteJidAlt}\``);
  }
  const senderJid = key.participantAlt || key.participant;
  if (senderJid) {
    lines.push(`*Seu JID:* \`${senderJid}\``);
  }
  return lines.join('\n');
}

/**
 * Resolves the display name of the user who requested the sticker.
 * @param {any} msg
 * @param {string | undefined} ownProfileName
 * @returns {string}
 */
export function resolveRequesterName(msg, ownProfileName) {
  const pushName = msg?.pushName?.trim();
  if (pushName) return pushName;

  if (msg?.key?.fromMe && ownProfileName?.trim()) {
    return ownProfileName.trim();
  }

  const candidateJid =
    msg?.key?.participantAlt ||
    msg?.key?.participant ||
    msg?.key?.remoteJidAlt ||
    msg?.key?.remoteJid ||
    '';

  if (candidateJid && !candidateJid.endsWith('@g.us')) {
    const bare = candidateJid.split('@')[0].split(':')[0].trim();
    if (bare) return bare;
  }

  return 'Usuário';
}

/**
 * Expands `{user}` placeholders in sticker metadata fields (pack name / author).
 * @param {string} template
 * @param {string} requesterName
 * @returns {string}
 */
export function formatStickerMetadata(template, requesterName) {
  return (template || '').replace(/\{user\}/gi, requesterName).trim();
}

export async function startBot() {
  const logger = pino({ level: config.logLevel });
  const { state, saveCreds } = await useMultiFileAuthState(config.authDir);

  let version;
  try {
    const latest = await fetchLatestBaileysVersion();
    version = latest.version;
  } catch {
    version = undefined;
  }

  const sock = makeWASocket({
    ...(version ? { version } : {}),
    auth: state,
    logger,
    browser: Browsers.ubuntu('Crispim`s Bot'),
    markOnlineOnConnect: false,
  });

  // Track messages sent by this bot instance to avoid processing our own replies
  const sentMessageIds = new Set();
  const trackSent = (sent) => {
    const id = sent?.key?.id;
    if (!id) return;
    sentMessageIds.add(id);
    if (sentMessageIds.size > 500) {
      const oldest = sentMessageIds.values().next().value;
      sentMessageIds.delete(oldest);
    }
  };

  const processedIncomingIds = new Set();
  const markProcessed = (id) => {
    if (!id) return false;
    if (processedIncomingIds.has(id)) return true;
    processedIncomingIds.add(id);
    if (processedIncomingIds.size > 500) {
      const oldest = processedIncomingIds.values().next().value;
      processedIncomingIds.delete(oldest);
    }
    return false;
  };

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      console.log('\nEscaneie o QR Code abaixo com o WhatsApp (Aparelhos conectados):\n');
      qrcode.generate(qr, { small: true });
    }

    if (connection === 'open') {
      console.log('Bot conectado ao WhatsApp e pronto para ser usado');
    }

    if (connection === 'close') {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const isLoggedOut = statusCode === DisconnectReason.loggedOut;

      if (isLoggedOut) {
        console.error(
          `Sessão desconectada (loggedOut). Apague a pasta "${config.authDir}" e reinicie o bot para escanear o QR Code novamente.`
        );
        return;
      }

      console.warn(`Conexão fechada (código ${statusCode ?? 'desconhecido'}). Reconectando em 3s...`);
      setTimeout(() => {
        startBot().catch((err) => {
          console.error('Erro ao reconectar:', err);
        });
      }, 3000);
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    for (const msg of messages) {
      try {
        await handleIncomingMessage(sock, msg, { trackSent, markProcessed, sentMessageIds, logger });
      } catch (err) {
        console.error('Erro inesperado ao processar mensagem:', err);
      }
    }
  });

  return sock;
}

async function handleIncomingMessage(sock, msg, { trackSent, markProcessed, sentMessageIds, logger }) {
  if (!msg?.message || !msg.key?.remoteJid) return;

  const jid = msg.key.remoteJid;
  if (jid === 'status@broadcast' || jid.endsWith('@newsletter')) return;
  if (sentMessageIds.has(msg.key.id)) return;
  if (markProcessed(msg.key.id)) return;

  const { text, quotedText } = extractMessageText(msg.message);
  const directMedia = extractWhatsAppMedia(msg.message);
  if (!text && !directMedia) return;

  const lower = text.toLowerCase();
  const allowed = isJidAllowed(msg.key, config.allowedJids);

  if (lower === '!jid' && (msg.key.fromMe || allowed)) {
    const jidText = formatJidInfo(msg.key);
    console.log(`[JID] ${msg.key.remoteJid}${msg.key.remoteJidAlt ? ` (alt: ${msg.key.remoteJidAlt})` : ''}`);
    const sent = await sock.sendMessage(jid, { text: jidText }, { quoted: msg });
    trackSent(sent);
    return;
  }

  const isGroup = jid.endsWith('@g.us');
  if (!config.allowGroups && isGroup) return;
  if (!allowed) return;

  if (lower === '!ajuda' || lower === '!help') {
    const sent = await sock.sendMessage(jid, { text: getHelpText() }, { quoted: msg });
    trackSent(sent);
    return;
  }

  if (lower === '!ping') {
    const pingText = config.requireCommand
      ? 'Online! Envie `!fig` junto com uma foto, vídeo, GIF ou link do X / Instagram.'
      : 'Online! Envie uma foto, vídeo, GIF ou link do X / Instagram.';
    const sent = await sock.sendMessage(jid, { text: pingText }, { quoted: msg });
    trackSent(sent);
    return;
  }

  const { shouldCheckText, allowQuotedFallback } = resolveStickerTrigger(text, config.requireCommand);
  if (!shouldCheckText) return;

  const contextInfo = getMessageContextInfo(msg.message);
  const quotedMedia = allowQuotedFallback && contextInfo?.quotedMessage
    ? extractWhatsAppMedia(contextInfo.quotedMessage)
    : null;

  let xRefs = text ? await extractTweetRefs(text) : [];
  let igRefs = text ? parseInstagramUrls(text) : [];

  if (xRefs.length === 0 && igRefs.length === 0 && allowQuotedFallback && !quotedMedia && quotedText) {
    xRefs = await extractTweetRefs(quotedText);
    igRefs = parseInstagramUrls(quotedText);
  }

  let waMediaSource = null;
  if (directMedia) {
    waMediaSource = { media: directMedia, targetMsg: msg };
  } else if (xRefs.length === 0 && igRefs.length === 0 && quotedMedia) {
    waMediaSource = {
      media: quotedMedia,
      targetMsg: {
        key: {
          remoteJid: jid,
          id: contextInfo.stanzaId,
          participant: contextInfo.participant,
        },
        message: contextInfo.quotedMessage,
      },
    };
  }

  if (!waMediaSource && xRefs.length === 0 && igRefs.length === 0) return;

  const fitMode = resolveFitMode(text, config.fitMode);
  const requesterName = resolveRequesterName(msg, sock.user?.name);
  const packName = formatStickerMetadata(config.stickerPackName, requesterName);
  const author = formatStickerMetadata(config.stickerAuthor, requesterName);
  const sendReact = async (emoji) => {
    try {
      const sent = await sock.sendMessage(jid, { react: { text: emoji, key: msg.key } });
      trackSent(sent);
    } catch {
      // Ignore reaction errors on unsupported chats
    }
  };

  let sentCount = 0;
  const sendStickerFromBuffer = async (item, buffer, contentType) => {
    const sticker = await mediaToSticker(item, buffer, contentType, {
      fitMode,
      maxSeconds: config.maxVideoSeconds,
      packName,
      author,
    });

    const sent = await sock.sendMessage(
      jid,
      {
        sticker: sticker.buffer,
        isAnimated: sticker.isAnimated,
      },
      { quoted: msg }
    );
    trackSent(sent);
    sentCount += 1;
  };

  await sendReact('⏳');

  try {
    if (waMediaSource) {
      const buffer = await downloadMediaMessage(
        waMediaSource.targetMsg,
        'buffer',
        {},
        { logger, reuploadRequest: sock.updateMediaMessage }
      );
      await sendStickerFromBuffer(
        { type: waMediaSource.media.type },
        buffer,
        waMediaSource.media.contentType
      );
    }

    const linkJobs = [
      ...xRefs.map((ref) => ({ source: 'x', ref })),
      ...igRefs.map((ref) => ({ source: 'instagram', ref })),
    ].slice(0, MAX_REFS_PER_MESSAGE);

    for (const job of linkJobs) {
      const post =
        job.source === 'x'
          ? await fetchTweetMedia(job.ref)
          : await fetchInstagramMedia(job.ref, { cookie: config.instagramCookie });
      const items = post.items.slice(0, MAX_MEDIA_PER_POST);
      const downloadOptions =
        job.source === 'instagram' ? { headers: INSTAGRAM_DOWNLOAD_HEADERS } : undefined;

      for (const item of items) {
        const { buffer, contentType } = await downloadMediaBuffer(item.url, downloadOptions);
        await sendStickerFromBuffer(item, buffer, contentType);
      }
    }

    if (sentCount > 0) {
      await sendReact('✅');
    }
  } catch (err) {
    await sendReact('❌');
    const errorMsg = err instanceof Error ? err.message : 'Erro desconhecido ao processar o link.';
    const sent = await sock.sendMessage(
      jid,
      { text: `Não foi possível criar a figurinha.\nMotivo: ${errorMsg}` },
      { quoted: msg }
    );
    trackSent(sent);
  }
}
