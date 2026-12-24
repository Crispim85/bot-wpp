import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import ffmpegPath from 'ffmpeg-static';
import webp from 'node-webpmux';
import sharp from 'sharp';

const execFileAsync = promisify(execFile);

const MAX_STATIC_BYTES = 98 * 1024; // Leave room for EXIF within WhatsApp's 100 KB static limit
const MAX_ANIMATED_BYTES = 485 * 1024; // Leave room for EXIF within WhatsApp's 500 KB animated limit

/**
 * Builds the WhatsApp sticker EXIF buffer containing pack name and author metadata.
 * @param {{ packName?: string, author?: string, emojis?: string[] }} metadata
 * @returns {Buffer}
 */
export function buildStickerExif({
  packName = 'X Stickers',
  author = 'Bot Figurinhas',
  emojis = ['✨'],
} = {}) {
  const payload = {
    'sticker-pack-id': 'com.botfigurinhas.x',
    'sticker-pack-name': packName,
    'sticker-pack-publisher': author,
    emojis,
  };

  const exifAttr = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x16, 0x00, 0x00, 0x00,
  ]);

  const jsonBuffer = Buffer.from(JSON.stringify(payload), 'utf8');
  exifAttr.writeUInt32LE(jsonBuffer.length, 14);
  return Buffer.concat([exifAttr, jsonBuffer]);
}

/**
 * Attaches WhatsApp EXIF metadata (pack name & author) to a WebP buffer.
 * @param {Buffer} webpBuffer
 * @param {{ packName?: string, author?: string, emojis?: string[] }} metadata
 * @returns {Promise<Buffer>}
 */
export async function addStickerExif(webpBuffer, metadata = {}) {
  const { Image } = webp;
  const img = new Image();
  await img.load(webpBuffer);
  img.exif = buildStickerExif(metadata);
  return img.save(null);
}

/**
 * Normalizes the sticker fit mode.
 * @param {string | undefined} mode
 * @returns {'contain' | 'cover' | 'fill'}
 */
function normalizeFitMode(mode) {
  if (mode === 'cover' || mode === 'fill') return mode;
  return 'contain';
}

/**
 * Converts a static image buffer into a 512x512 WebP WhatsApp sticker (< 100 KB).
 * @param {Buffer} inputBuffer
 * @param {{ fitMode?: 'contain' | 'cover' | 'fill', packName?: string, author?: string }} options
 * @returns {Promise<{ buffer: Buffer, isAnimated: false }>}
 */
export async function imageToSticker(inputBuffer, options = {}) {
  const fitMode = normalizeFitMode(options.fitMode);
  const qualitySteps = [85, 70, 55, 40, 25];

  const basePipeline = sharp(inputBuffer)
    .rotate()
    .resize(512, 512, {
      fit: fitMode,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    });

  let webpBuffer = null;
  for (const quality of qualitySteps) {
    const candidate = await basePipeline.clone().webp({ quality }).toBuffer();
    webpBuffer = candidate;
    if (candidate.length <= MAX_STATIC_BYTES) {
      break;
    }
  }

  const finalBuffer = await addStickerExif(webpBuffer, {
    packName: options.packName,
    author: options.author,
  });

  return {
    buffer: finalBuffer,
    isAnimated: false,
  };
}

/**
 * Builds the FFmpeg video filter string for 512x512 sticker scaling.
 * @param {number} fps
 * @param {'contain' | 'cover' | 'fill'} fitMode
 * @returns {string}
 */
function buildVideoFilter(fps, fitMode) {
  if (fitMode === 'cover') {
    return `fps=${fps},scale=512:512:force_original_aspect_ratio=increase,crop=512:512,format=rgba,setsar=1`;
  }
  if (fitMode === 'fill') {
    return `fps=${fps},scale=512:512,format=rgba,setsar=1`;
  }
  return `fps=${fps},scale=512:512:force_original_aspect_ratio=decrease,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000,setsar=1`;
}

/**
 * Converts a video or GIF buffer into an animated 512x512 WebP WhatsApp sticker (< 500 KB).
 * @param {Buffer} inputBuffer
 * @param {{ fitMode?: 'contain' | 'cover' | 'fill', maxSeconds?: number, packName?: string, author?: string, extension?: string }} options
 * @returns {Promise<{ buffer: Buffer, isAnimated: true }>}
 */
export async function videoToSticker(inputBuffer, options = {}) {
  if (!ffmpegPath) {
    throw new Error('Binário do FFmpeg não encontrado.');
  }

  const fitMode = normalizeFitMode(options.fitMode);
  const maxSeconds = Math.min(Math.max(options.maxSeconds ?? 7, 1), 10);
  const ext = options.extension || 'mp4';

  const presets = [
    { fps: 15, quality: 55, compressionLevel: 4, duration: maxSeconds },
    { fps: 12, quality: 40, compressionLevel: 6, duration: Math.min(maxSeconds, 6) },
    { fps: 10, quality: 25, compressionLevel: 6, duration: Math.min(maxSeconds, 5) },
    { fps: 8, quality: 12, compressionLevel: 6, duration: Math.min(maxSeconds, 4) },
  ];

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bot-figurinhas-'));
  const inputPath = path.join(tempDir, `input.${ext}`);
  const outputPath = path.join(tempDir, 'output.webp');

  try {
    await fs.writeFile(inputPath, inputBuffer);

    let webpBuffer = null;
    for (const preset of presets) {
      const vf = buildVideoFilter(preset.fps, fitMode);
      const args = [
        '-y',
        '-i',
        inputPath,
        '-t',
        String(preset.duration),
        '-vf',
        vf,
        '-vcodec',
        'libwebp',
        '-lossless',
        '0',
        '-q:v',
        String(preset.quality),
        '-compression_level',
        String(preset.compressionLevel),
        '-loop',
        '0',
        '-preset',
        'default',
        '-an',
        outputPath,
      ];

      await execFileAsync(ffmpegPath, args, {
        windowsHide: true,
        timeout: 45_000,
        maxBuffer: 10 * 1024 * 1024,
      });

      const candidate = await fs.readFile(outputPath);
      webpBuffer = candidate;
      if (candidate.length <= MAX_ANIMATED_BYTES) {
        break;
      }
    }

    const finalBuffer = await addStickerExif(webpBuffer, {
      packName: options.packName,
      author: options.author,
    });

    return {
      buffer: finalBuffer,
      isAnimated: true,
    };
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Converts a normalized X media item and downloaded buffer into a WhatsApp sticker.
 * @param {{ type: 'photo' | 'video' | 'gif' }} mediaItem
 * @param {Buffer} inputBuffer
 * @param {string} contentType
 * @param {{ fitMode?: 'contain' | 'cover', maxSeconds?: number, packName?: string, author?: string }} options
 */
export async function mediaToSticker(mediaItem, inputBuffer, contentType = '', options = {}) {
  const isGifFile = contentType.toLowerCase().includes('gif');
  if (mediaItem.type === 'photo' && !isGifFile) {
    return imageToSticker(inputBuffer, options);
  }

  return videoToSticker(inputBuffer, {
    ...options,
    extension: isGifFile ? 'gif' : 'mp4',
  });
}
