import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import ffmpegPath from 'ffmpeg-static';
import webp from 'node-webpmux';
import sharp from 'sharp';
import {
  extractMessageText,
  extractWhatsAppMedia,
  formatJidInfo,
  formatStickerMetadata,
  getMessageContextInfo,
  hasStickerCommand,
  isJidAllowed,
  resolveFitMode,
  resolveRequesterName,
  resolveStickerTrigger,
} from '../src/bot.js';
import { imageToSticker, videoToSticker } from '../src/stickerConverter.js';
import {
  normalizeFxTwitterResponse,
  normalizeSyndicationResponse,
  normalizeVxTwitterResponse,
  parseTweetUrls,
  pickBestMp4Url,
} from '../src/xExtractor.js';

const execFileAsync = promisify(execFile);

test('parseTweetUrls parses x.com, twitter.com, fxtwitter.com and media index', () => {
  const text = [
    'Olha isso https://x.com/nasa/status/123456789012345?s=20',
    'e esse aqui https://twitter.com/user_name/status/987654321/photo/2',
    'e https://fxtwitter.com/i/web/status/11223344/video/1',
  ].join(' ');

  const refs = parseTweetUrls(text);
  assert.equal(refs.length, 3);
  assert.deepEqual(refs[0], {
    url: 'https://x.com/nasa/status/123456789012345?s=20',
    username: 'nasa',
    tweetId: '123456789012345',
    mediaIndex: null,
  });
  assert.deepEqual(refs[1], {
    url: 'https://twitter.com/user_name/status/987654321/photo/2',
    username: 'user_name',
    tweetId: '987654321',
    mediaIndex: 2,
  });
  assert.deepEqual(refs[2], {
    url: 'https://fxtwitter.com/i/web/status/11223344/video/1',
    username: null,
    tweetId: '11223344',
    mediaIndex: 1,
  });
});

test('pickBestMp4Url selects mid/high mp4 variant <= 2.5 Mbps', () => {
  const url = pickBestMp4Url([
    { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/playlist.m3u8' },
    { content_type: 'video/mp4', bitrate: 432000, url: 'https://video.twimg.com/low.mp4' },
    { content_type: 'video/mp4', bitrate: 2176000, url: 'https://video.twimg.com/med.mp4' },
    { content_type: 'video/mp4', bitrate: 10368000, url: 'https://video.twimg.com/4k.mp4' },
  ]);
  assert.equal(url, 'https://video.twimg.com/med.mp4');
});

test('normalizers handle FxTwitter, VxTwitter and Syndication payloads', () => {
  const fx = normalizeFxTwitterResponse({
    tweet: {
      id: '100',
      author: { screen_name: 'alice' },
      text: 'hi',
      media: {
        all: [
          { type: 'photo', url: 'https://pbs.twimg.com/media/abc.jpg' },
          {
            type: 'gif',
            url: 'https://video.twimg.com/tweet_video/gif.mp4',
            formats: [{ container: 'mp4', bitrate: 0, url: 'https://video.twimg.com/tweet_video/gif.mp4' }],
          },
        ],
      },
    },
  });
  assert.equal(fx.items.length, 2);
  assert.equal(fx.items[0].type, 'photo');
  assert.equal(fx.items[1].type, 'gif');

  const vx = normalizeVxTwitterResponse({
    tweetID: '200',
    user_screen_name: 'bob',
    text: 'video',
    media_extended: [{ type: 'video', url: 'https://video.twimg.com/v.mp4', duration_millis: 4500 }],
  });
  assert.equal(vx.items.length, 1);
  assert.equal(vx.items[0].type, 'video');
  assert.equal(vx.items[0].duration, 4.5);

  const syn = normalizeSyndicationResponse({
    id_str: '300',
    user: { screen_name: 'carol' },
    text: 'gif',
    mediaDetails: [
      {
        type: 'animated_gif',
        video_info: {
          variants: [{ content_type: 'video/mp4', bitrate: 0, url: 'https://video.twimg.com/g.mp4' }],
        },
      },
    ],
  });
  assert.equal(syn.items.length, 1);
  assert.equal(syn.items[0].type, 'gif');
  assert.equal(syn.items[0].url, 'https://video.twimg.com/g.mp4');
});

test('extractMessageText unwraps ephemeral messages and resolveFitMode parses tags', () => {
  const msg = {
    ephemeralMessage: {
      message: {
        extendedTextMessage: {
          text: '!fig #crop',
          contextInfo: {
            quotedMessage: {
              conversation: 'https://x.com/user/status/123',
            },
          },
        },
      },
    },
  };

  const { text, quotedText } = extractMessageText(msg);
  assert.equal(text, '!fig #crop');
  assert.equal(quotedText, 'https://x.com/user/status/123');
  assert.equal(resolveFitMode(text, 'contain'), 'cover');
  assert.equal(resolveFitMode('https://x.com/a/status/1 #full', 'cover'), 'contain');
  assert.equal(resolveFitMode('!fig #estender https://x.com/a/status/1', 'contain'), 'fill');
  assert.equal(resolveFitMode('!fig #esticar', 'cover'), 'fill');
  assert.equal(resolveFitMode('!fig #stretch', 'contain'), 'fill');
});

test('hasStickerCommand requires !fig, !figurinha or !sticker along with message', () => {
  assert.equal(hasStickerCommand('!fig https://x.com/user/status/123'), true);
  assert.equal(hasStickerCommand('https://x.com/user/status/123 !fig'), true);
  assert.equal(hasStickerCommand('!FIGURINHA #crop https://x.com/user/status/123'), true);
  assert.equal(hasStickerCommand('!sticker'), true);
  assert.equal(hasStickerCommand('https://x.com/user/status/123'), false);
  assert.equal(hasStickerCommand('!figurinhas https://x.com/user/status/123'), false);
});

test('resolveStickerTrigger respects REQUIRE_COMMAND flag', () => {
  assert.deepEqual(resolveStickerTrigger('https://x.com/user/status/123', true), {
    shouldCheckText: false,
    allowQuotedFallback: false,
  });
  assert.deepEqual(resolveStickerTrigger('!fig https://x.com/user/status/123', true), {
    shouldCheckText: true,
    allowQuotedFallback: true,
  });
  assert.deepEqual(resolveStickerTrigger('https://x.com/user/status/123', false), {
    shouldCheckText: true,
    allowQuotedFallback: false,
  });
  assert.deepEqual(resolveStickerTrigger('!fig', false), {
    shouldCheckText: true,
    allowQuotedFallback: true,
  });
});

test('extractWhatsAppMedia detects direct photos, videos, GIFs and documents', () => {
  assert.deepEqual(extractWhatsAppMedia({ imageMessage: { mimetype: 'image/jpeg' } }), {
    type: 'photo',
    contentType: 'image/jpeg',
  });
  assert.deepEqual(extractWhatsAppMedia({ videoMessage: { mimetype: 'video/mp4', gifPlayback: false } }), {
    type: 'video',
    contentType: 'video/mp4',
  });
  assert.deepEqual(extractWhatsAppMedia({ videoMessage: { mimetype: 'video/mp4', gifPlayback: true } }), {
    type: 'gif',
    contentType: 'video/mp4',
  });
  assert.deepEqual(
    extractWhatsAppMedia({
      documentWithCaptionMessage: {
        message: { documentMessage: { mimetype: 'image/gif', caption: '!fig' } },
      },
    }),
    {
      type: 'gif',
      contentType: 'image/gif',
    }
  );
  assert.equal(extractWhatsAppMedia({ stickerMessage: { mimetype: 'image/webp' } }), null);

  const reply = {
    extendedTextMessage: {
      text: '!fig',
      contextInfo: {
        stanzaId: 'MSG1',
        quotedMessage: { imageMessage: { mimetype: 'image/png' } },
      },
    },
  };
  const ctx = getMessageContextInfo(reply);
  assert.equal(ctx.stanzaId, 'MSG1');
  assert.deepEqual(extractWhatsAppMedia(ctx.quotedMessage), {
    type: 'photo',
    contentType: 'image/png',
  });
});

test('isJidAllowed matches primary and alternate JIDs and formatJidInfo formats output', () => {
  assert.equal(isJidAllowed({ remoteJid: '5511999999999@s.whatsapp.net' }, []), true);
  assert.equal(
    isJidAllowed({ remoteJid: '123456@lid', remoteJidAlt: '5511999999999@s.whatsapp.net' }, [
      '5511999999999@s.whatsapp.net',
    ]),
    true
  );
  assert.equal(
    isJidAllowed({ remoteJid: '5511888888888@s.whatsapp.net' }, ['5511999999999@s.whatsapp.net']),
    false
  );

  const output = formatJidInfo({
    remoteJid: '120363012345678901@g.us',
    participant: '5511999999999@s.whatsapp.net',
  });
  assert.ok(output.includes('120363012345678901@g.us'));
  assert.ok(output.includes('5511999999999@s.whatsapp.net'));
});

test('resolveRequesterName and formatStickerMetadata expand {user} placeholder', () => {
  assert.equal(resolveRequesterName({ pushName: 'Lucas', key: { remoteJid: '1@s.whatsapp.net' } }), 'Lucas');
  assert.equal(
    resolveRequesterName({ key: { fromMe: true, remoteJid: '1@s.whatsapp.net' } }, 'Meu Perfil'),
    'Meu Perfil'
  );
  assert.equal(
    resolveRequesterName({ key: { remoteJid: '120363@g.us', participant: '5511999999999:2@s.whatsapp.net' } }),
    '5511999999999'
  );

  assert.equal(formatStickerMetadata('{user}', 'Lucas'), 'Lucas');
  assert.equal(formatStickerMetadata('Pedido por {USER}', 'Lucas'), 'Pedido por Lucas');
  assert.equal(formatStickerMetadata('Bot Figurinhas', 'Lucas'), 'Bot Figurinhas');
});

test('imageToSticker generates a valid 512x512 WebP <= 100 KB with EXIF metadata', async () => {
  const pngBuffer = await sharp({
    create: {
      width: 800,
      height: 400,
      channels: 4,
      background: { r: 29, g: 155, b: 240, alpha: 1 },
    },
  })
    .png()
    .toBuffer();

  const res = await imageToSticker(pngBuffer, {
    fitMode: 'contain',
    packName: 'Meu Pacote',
    author: 'Meu Bot',
  });

  assert.equal(res.isAnimated, false);
  assert.ok(res.buffer.length <= 100 * 1024, `Expected <= 100KB, got ${res.buffer.length}`);

  const meta = await sharp(res.buffer).metadata();
  assert.equal(meta.format, 'webp');
  assert.equal(meta.width, 512);
  assert.equal(meta.height, 512);

  const img = new webp.Image();
  await img.load(res.buffer);
  assert.ok(img.exif, 'Expected EXIF chunk to be present');
  assert.ok(img.exif.toString('utf8').includes('Meu Pacote'));

  const stretched = await imageToSticker(pngBuffer, {
    fitMode: 'fill',
    packName: 'Meu Pacote',
    author: 'Meu Bot',
  });
  const stretchedMeta = await sharp(stretched.buffer).metadata();
  assert.equal(stretchedMeta.width, 512);
  assert.equal(stretchedMeta.height, 512);
  const { data: rawPixels, info: rawInfo } = await sharp(stretched.buffer)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  // Top-left pixel (0,0) must be opaque because the 800x400 image was stretched to fill 512x512
  assert.equal(rawInfo.channels, 4);
  assert.equal(rawPixels[3], 255);
});

test('videoToSticker generates a valid animated 512x512 WebP <= 500 KB with EXIF metadata', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bot-fig-test-'));
  const mp4Path = path.join(tmpDir, 'sample.mp4');

  try {
    await execFileAsync(
      ffmpegPath,
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc=duration=2:size=640x360:rate=15',
        '-pix_fmt',
        'yuv420p',
        mp4Path,
      ],
      { windowsHide: true, timeout: 20_000 }
    );

    const mp4Buffer = await fs.readFile(mp4Path);
    const res = await videoToSticker(mp4Buffer, {
      fitMode: 'contain',
      maxSeconds: 5,
      packName: 'Pack Animado',
      author: 'Bot X',
    });

    assert.equal(res.isAnimated, true);
    assert.ok(res.buffer.length <= 500 * 1024, `Expected <= 500KB, got ${res.buffer.length}`);

    const img = new webp.Image();
    await img.load(res.buffer);
    assert.equal(img.hasAnim, true);
    assert.equal(img.width, 512);
    assert.equal(img.height, 512);
    assert.ok(img.exif, 'Expected EXIF chunk to be present');
    assert.ok(img.exif.toString('utf8').includes('Pack Animado'));

    const stretchedVideo = await videoToSticker(mp4Buffer, {
      fitMode: 'fill',
      maxSeconds: 3,
      packName: 'Pack Esticado',
      author: 'Bot X',
    });
    assert.equal(stretchedVideo.isAnimated, true);
    assert.ok(stretchedVideo.buffer.length <= 500 * 1024);
    const stretchedImg = new webp.Image();
    await stretchedImg.load(stretchedVideo.buffer);
    assert.equal(stretchedImg.hasAnim, true);
    assert.equal(stretchedImg.width, 512);
    assert.equal(stretchedImg.height, 512);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
