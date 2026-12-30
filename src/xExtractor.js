const X_STATUS_REGEX =
  /https?:\/\/(?:www\.|mobile\.)?(?:x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com|fixupx\.com|fixvx\.com|twittpr\.com)\/(?:i\/web\/status|([A-Za-z0-9_]{1,30})\/status)\/(\d{1,25})(?:\/(?:photo|video)\/(\d+))?(?:[/?#][^\s]*)?/gi;

const TCO_REGEX = /https?:\/\/t\.co\/[A-Za-z0-9]+/gi;

const REQUEST_HEADERS = {
  'User-Agent': 'bot-figurinhas/1.0 (+https://github.com)',
  Accept: 'application/json',
};

const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024; // 50 MB

/**
 * Extracts tweet references (ID, optional username, optional 1-based media index)
 * directly from text containing X/Twitter URLs.
 * @param {string} text
 * @returns {Array<{ url: string, username: string | null, tweetId: string, mediaIndex: number | null }>}
 */
export function parseTweetUrls(text) {
  if (!text || typeof text !== 'string') return [];

  const refs = [];
  const seen = new Set();

  for (const match of text.matchAll(X_STATUS_REGEX)) {
    const [fullUrl, username, tweetId, mediaIndexRaw] = match;
    const mediaIndex = mediaIndexRaw ? Number.parseInt(mediaIndexRaw, 10) : null;
    const dedupeKey = `${tweetId}:${mediaIndex ?? 'all'}`;

    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    refs.push({
      url: fullUrl,
      username: username || null,
      tweetId,
      mediaIndex: Number.isFinite(mediaIndex) && mediaIndex > 0 ? mediaIndex : null,
    });
  }

  return refs;
}

/**
 * Resolves shortened t.co URLs and parses any resulting X/Twitter status links.
 * @param {string} text
 * @returns {Promise<Array<{ url: string, username: string | null, tweetId: string, mediaIndex: number | null }>>}
 */
export async function extractTweetRefs(text) {
  const directRefs = parseTweetUrls(text);
  const tcoLinks = text?.match(TCO_REGEX) ?? [];

  if (tcoLinks.length === 0) {
    return directRefs;
  }

  const seen = new Set(directRefs.map((r) => `${r.tweetId}:${r.mediaIndex ?? 'all'}`));
  const allRefs = [...directRefs];

  for (const shortUrl of tcoLinks.slice(0, 3)) {
    try {
      const res = await fetch(shortUrl, {
        method: 'GET',
        redirect: 'follow',
        signal: AbortSignal.timeout(8000),
        headers: { 'User-Agent': REQUEST_HEADERS['User-Agent'] },
      });
      // Cancel body immediately; we only need the resolved final URL
      await res.body?.cancel();
      for (const ref of parseTweetUrls(res.url)) {
        const key = `${ref.tweetId}:${ref.mediaIndex ?? 'all'}`;
        if (!seen.has(key)) {
          seen.add(key);
          allRefs.push(ref);
        }
      }
    } catch {
      // Ignore unreachable short links
    }
  }

  return allRefs;
}

/**
 * Picks an MP4 URL suitable for 512x512 sticker conversion without downloading huge 4K streams unnecessarily.
 * @param {Array<{ url?: string, container?: string, content_type?: string, bitrate?: number }> | undefined} variants
 * @param {string | undefined} fallbackUrl
 * @returns {string | null}
 */
export function pickBestMp4Url(variants, fallbackUrl) {
  if (Array.isArray(variants) && variants.length > 0) {
    const mp4s = variants
      .filter((v) => {
        if (!v?.url) return false;
        const type = (v.content_type || v.container || '').toLowerCase();
        return type.includes('mp4') || v.url.includes('.mp4');
      })
      .sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0));

    if (mp4s.length > 0) {
      // Prefer a crisp mid/high-bitrate stream (<= 2.5 Mbps) so conversion is fast and sharp
      const ideal = mp4s.find((v) => (v.bitrate ?? 0) > 0 && v.bitrate <= 2_500_000);
      return (ideal || mp4s[mp4s.length - 1]).url;
    }
  }

  return fallbackUrl || null;
}

/**
 * Normalizes media items from FxTwitter API response.
 * @param {any} data
 */
export function normalizeFxTwitterResponse(data) {
  const tweet = data?.tweet;
  if (!tweet) return null;

  const rawMedia =
    tweet.media?.all?.length > 0
      ? tweet.media.all
      : tweet.quote?.media?.all?.length > 0
        ? tweet.quote.media.all
        : [];

  const items = [];
  for (const item of rawMedia) {
    if (item.type === 'photo' && item.url) {
      items.push({ type: 'photo', url: item.url });
    } else if (item.type === 'gif' || item.type === 'video') {
      const mp4Url = pickBestMp4Url(item.formats || item.variants, item.url);
      if (mp4Url) {
        items.push({
          type: item.type === 'gif' ? 'gif' : 'video',
          url: mp4Url,
          duration: item.duration,
        });
      }
    }
  }

  return {
    id: tweet.id,
    author: tweet.author?.screen_name || 'unknown',
    text: tweet.text || '',
    items,
  };
}

/**
 * Normalizes media items from VxTwitter API response.
 * @param {any} data
 */
export function normalizeVxTwitterResponse(data) {
  if (!data || !data.tweetID) return null;

  const rawMedia =
    Array.isArray(data.media_extended) && data.media_extended.length > 0
      ? data.media_extended
      : Array.isArray(data.qrt?.media_extended)
        ? data.qrt.media_extended
        : [];

  const items = [];
  for (const item of rawMedia) {
    if (!item?.url) continue;
    if (item.type === 'image' || item.type === 'photo') {
      items.push({ type: 'photo', url: item.url });
    } else if (item.type === 'gif' || item.type === 'video') {
      items.push({
        type: item.type === 'gif' ? 'gif' : 'video',
        url: item.url,
        duration: item.duration_millis ? item.duration_millis / 1000 : undefined,
      });
    }
  }

  return {
    id: data.tweetID,
    author: data.user_screen_name || 'unknown',
    text: data.text || '',
    items,
  };
}

/**
 * Normalizes media items from Twitter Syndication API response.
 * @param {any} data
 */
export function normalizeSyndicationResponse(data) {
  if (!data || !data.id_str) return null;

  const rawMedia =
    Array.isArray(data.mediaDetails) && data.mediaDetails.length > 0
      ? data.mediaDetails
      : Array.isArray(data.quoted_tweet?.mediaDetails)
        ? data.quoted_tweet.mediaDetails
        : [];

  const items = [];
  for (const item of rawMedia) {
    if (item.type === 'photo' && item.media_url_https) {
      items.push({ type: 'photo', url: `${item.media_url_https}?name=large` });
    } else if (item.type === 'animated_gif' || item.type === 'video') {
      const mp4Url = pickBestMp4Url(item.video_info?.variants, null);
      if (mp4Url) {
        items.push({
          type: item.type === 'animated_gif' ? 'gif' : 'video',
          url: mp4Url,
          duration: item.video_info?.duration_millis
            ? item.video_info.duration_millis / 1000
            : undefined,
        });
      }
    }
  }

  return {
    id: data.id_str,
    author: data.user?.screen_name || 'unknown',
    text: data.text || '',
    items,
  };
}

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: REQUEST_HEADERS,
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}`);
  }
  return res.json();
}

/**
 * Fetches tweet metadata and extracts normalized media items using a multi-provider fallback chain.
 * @param {{ username: string | null, tweetId: string, mediaIndex: number | null }} tweetRef
 */
export async function fetchTweetMedia(tweetRef) {
  const userSegment = tweetRef.username || 'i';
  const providers = [
    {
      name: 'fxtwitter',
      url: `https://api.fxtwitter.com/${userSegment}/status/${tweetRef.tweetId}`,
      normalize: normalizeFxTwitterResponse,
    },
    {
      name: 'vxtwitter',
      url: `https://api.vxtwitter.com/${tweetRef.username || 'Twitter'}/status/${tweetRef.tweetId}`,
      normalize: normalizeVxTwitterResponse,
    },
    {
      name: 'syndication',
      url: `https://cdn.syndication.twimg.com/tweet-result?id=${tweetRef.tweetId}&token=x`,
      normalize: normalizeSyndicationResponse,
    },
  ];

  let lastError = null;
  let tweetData = null;

  for (const provider of providers) {
    try {
      const raw = await fetchJson(provider.url);
      const normalized = provider.normalize(raw);
      if (normalized) {
        tweetData = normalized;
        if (normalized.items.length > 0) {
          break;
        }
      }
    } catch (err) {
      lastError = err;
    }
  }

  if (!tweetData) {
    throw new Error(
      `Não foi possível obter os dados do post (${lastError?.message || 'post privado, apagado ou indisponível'}).`
    );
  }

  if (tweetData.items.length === 0) {
    throw new Error('Esse post do X não contém foto, vídeo ou GIF.');
  }

  let selectedItems = tweetData.items;
  if (tweetRef.mediaIndex !== null) {
    const idx = tweetRef.mediaIndex - 1;
    if (idx < 0 || idx >= tweetData.items.length) {
      throw new Error(
        `A mídia #${tweetRef.mediaIndex} não existe nesse post (total: ${tweetData.items.length}).`
      );
    }
    selectedItems = [tweetData.items[idx]];
  }

  return {
    ...tweetData,
    items: selectedItems,
  };
}

/**
 * Downloads media bytes into a Buffer with size and timeout guards.
 * @param {string} mediaUrl
 * @param {{ headers?: Record<string, string> }} options
 * @returns {Promise<{ buffer: Buffer, contentType: string }>}
 */
export async function downloadMediaBuffer(mediaUrl, options = {}) {
  const res = await fetch(mediaUrl, {
    headers: {
      'User-Agent': REQUEST_HEADERS['User-Agent'],
      ...(options.headers || {}),
    },
    signal: AbortSignal.timeout(30000),
  });

  if (!res.ok) {
    throw new Error(`Falha ao baixar mídia (HTTP ${res.status}).`);
  }

  const contentLength = Number.parseInt(res.headers.get('content-length') || '0', 10);
  if (contentLength > MAX_DOWNLOAD_BYTES) {
    await res.body?.cancel();
    throw new Error('A mídia é muito grande para converter em figurinha.');
  }

  const arrayBuffer = await res.arrayBuffer();
  if (arrayBuffer.byteLength > MAX_DOWNLOAD_BYTES) {
    throw new Error('A mídia excedeu o limite máximo de 50 MB.');
  }

  return {
    buffer: Buffer.from(arrayBuffer),
    contentType: res.headers.get('content-type') || '',
  };
}
