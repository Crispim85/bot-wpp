const INSTAGRAM_URL_REGEX =
  /https?:\/\/(?:www\.|m\.)?(?:instagram\.com|instagr\.am|ddinstagram\.com|vxinstagram\.com|kkinstagram\.com)\/(?:[A-Za-z0-9_.]{1,30}\/)?(p|reel|reels|tv)\/([A-Za-z0-9_-]{5,25})(?:[/?#][^\s]*)?/gi;

const REQUEST_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
  'Accept-Language': 'pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7',
};

const IG_APP_ID = '936619743392459';
const IG_GRAPHQL_DOC_ID = '8845758582119845';

/**
 * Decodes basic HTML entities found in attribute values and meta tags.
 * @param {string} value
 * @returns {string}
 */
function decodeHtmlEntities(value) {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/gi, "'");
}

/**
 * Rejects static UI assets/logos so only actual post media URLs are accepted.
 * @param {string | undefined | null} url
 * @returns {boolean}
 */
function isValidMediaUrl(url) {
  if (!url || typeof url !== 'string') return false;
  if (!/^https?:\/\//i.test(url)) return false;
  const lower = url.toLowerCase();
  if (
    lower.includes('static.cdninstagram.com') ||
    lower.includes('/static/') ||
    lower.includes('favicon') ||
    lower.includes('apple-touch-icon') ||
    lower.includes('rsrc.php')
  ) {
    return false;
  }
  return true;
}

/**
 * Extracts Instagram post/reel/tv references from text.
 * Supports optional username prefix and `?img_index=N` carousel selection.
 * @param {string} text
 * @returns {Array<{ url: string, kind: 'p' | 'reel' | 'tv', shortcode: string, mediaIndex: number | null }>}
 */
export function parseInstagramUrls(text) {
  if (!text || typeof text !== 'string') return [];

  const refs = [];
  const seen = new Set();

  for (const match of text.matchAll(INSTAGRAM_URL_REGEX)) {
    const [fullUrl, rawKind, shortcode] = match;
    const kind = rawKind.toLowerCase() === 'reels' ? 'reel' : rawKind.toLowerCase();

    let mediaIndex = null;
    try {
      const parsed = new URL(fullUrl);
      const rawIdx = parsed.searchParams.get('img_index');
      if (rawIdx) {
        const idx = Number.parseInt(rawIdx, 10);
        if (Number.isFinite(idx) && idx > 0) {
          mediaIndex = idx;
        }
      }
    } catch {
      // Ignore malformed trailing characters around query string
    }

    const dedupeKey = `${shortcode}:${mediaIndex ?? 'all'}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    refs.push({
      url: fullUrl,
      kind,
      shortcode,
      mediaIndex,
    });
  }

  return refs;
}

/**
 * Picks the highest-resolution video URL from an array of `video_versions`.
 * @param {Array<{ url?: string, width?: number, height?: number }> | undefined} versions
 * @returns {string | null}
 */
function pickVideoVersion(versions) {
  if (!Array.isArray(versions) || versions.length === 0) return null;
  const valid = versions
    .filter((v) => isValidMediaUrl(v?.url))
    .sort((a, b) => (b.width ?? 0) * (b.height ?? 0) - (a.width ?? 0) * (a.height ?? 0));
  return valid[0]?.url || null;
}

/**
 * Picks the highest-resolution image URL from `image_versions2.candidates` or `display_resources`.
 * @param {Array<{ url?: string, src?: string, width?: number, config_width?: number }> | undefined} candidates
 * @returns {string | null}
 */
function pickImageCandidate(candidates) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  const valid = candidates
    .map((c) => ({ url: c?.url || c?.src, width: c?.width ?? c?.config_width ?? 0 }))
    .filter((c) => isValidMediaUrl(c.url))
    .sort((a, b) => b.width - a.width);
  return valid[0]?.url || null;
}

/**
 * Extracts normalized `{ type: 'photo' | 'video', url }` items from an Instagram media node.
 * @param {any} media
 * @returns {Array<{ type: 'photo' | 'video', url: string }>}
 */
function extractItemsFromMediaNode(media) {
  if (!media || typeof media !== 'object') return [];

  const sidecarEdges = media.edge_sidecar_to_children?.edges;
  if (Array.isArray(sidecarEdges) && sidecarEdges.length > 0) {
    const items = [];
    for (const edge of sidecarEdges) {
      items.push(...extractItemsFromMediaNode(edge?.node));
    }
    return items;
  }

  if (Array.isArray(media.carousel_media) && media.carousel_media.length > 0) {
    const items = [];
    for (const child of media.carousel_media) {
      items.push(...extractItemsFromMediaNode(child));
    }
    return items;
  }

  const videoUrl = isValidMediaUrl(media.video_url)
    ? media.video_url
    : pickVideoVersion(media.video_versions);
  if (media.is_video || media.media_type === 2 || videoUrl) {
    if (videoUrl) {
      return [{ type: 'video', url: videoUrl }];
    }
  }

  const imageUrl =
    (isValidMediaUrl(media.display_url) ? media.display_url : null) ||
    pickImageCandidate(media.display_resources) ||
    pickImageCandidate(media.image_versions2?.candidates) ||
    (isValidMediaUrl(media.thumbnail_src) ? media.thumbnail_src : null);

  if (imageUrl) {
    return [{ type: 'photo', url: imageUrl }];
  }

  return [];
}

/**
 * Normalizes Instagram GraphQL `xdt_shortcode_media` (or legacy `shortcode_media`) responses.
 * @param {any} data
 */
export function normalizeInstagramGraphQLResponse(data) {
  const media =
    data?.data?.xdt_shortcode_media ||
    data?.data?.shortcode_media ||
    data?.items?.[0] ||
    null;
  if (!media) return null;

  const items = extractItemsFromMediaNode(media);
  return {
    id: media.shortcode || media.code || media.id || '',
    author: media.owner?.username || media.user?.username || 'unknown',
    items,
  };
}

/**
 * Extracts OpenGraph media URLs (`og:video` / `og:image`) from HTML.
 * @param {string} html
 * @returns {Array<{ type: 'photo' | 'video', url: string }>}
 */
export function parseOpenGraphMedia(html) {
  if (!html || typeof html !== 'string') return [];

  const metaValue = (property) => {
    const re1 = new RegExp(
      `<meta[^>]+(?:property|name)=["']${property}["'][^>]+content=["']([^"']+)["']`,
      'i'
    );
    const re2 = new RegExp(
      `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${property}["']`,
      'i'
    );
    const raw = html.match(re1)?.[1] || html.match(re2)?.[1] || null;
    return raw ? decodeHtmlEntities(raw) : null;
  };

  const videoUrl = metaValue('og:video:secure_url') || metaValue('og:video');
  if (isValidMediaUrl(videoUrl)) {
    return [{ type: 'video', url: videoUrl }];
  }

  const imageUrl = metaValue('og:image:secure_url') || metaValue('og:image');
  if (isValidMediaUrl(imageUrl)) {
    return [{ type: 'photo', url: imageUrl }];
  }

  return [];
}

/**
 * Extracts media items from Instagram's `/embed/captioned/` HTML payload.
 * @param {string} html
 * @returns {{ id: string, author: string, items: Array<{ type: 'photo' | 'video', url: string }> } | null}
 */
export function parseInstagramEmbedHtml(html) {
  if (!html || typeof html !== 'string') return null;

  // 1. Try serialized `contextJSON` inside the embed page script
  const contextMatch = html.match(/"contextJSON"\s*:\s*("(?:[^"\\]|\\.)*")/);
  if (contextMatch) {
    try {
      const outer = JSON.parse(contextMatch[1]);
      const inner = typeof outer === 'string' ? JSON.parse(outer) : outer;
      const media = inner?.context?.media || inner?.gql_data?.shortcode_media || null;
      const items = extractItemsFromMediaNode(media);
      if (items.length > 0) {
        return {
          id: media?.shortcode || media?.code || '',
          author: media?.owner?.username || media?.user?.username || 'unknown',
          items,
        };
      }
    } catch {
      // Fall through to HTML element parsing
    }
  }

  // 2. Try direct `<video>` or `EmbeddedMediaImage` tags
  const videoTag =
    html.match(/<video[^>]+src=["']([^"']+)["']/i)?.[1] ||
    html.match(/<source[^>]+src=["']([^"']+)["'][^>]+type=["']video\/mp4["']/i)?.[1];
  if (videoTag) {
    const decoded = decodeHtmlEntities(videoTag);
    if (isValidMediaUrl(decoded)) {
      return { id: '', author: 'unknown', items: [{ type: 'video', url: decoded }] };
    }
  }

  const embedImg = html.match(
    /<img[^>]+class=["'][^"']*EmbeddedMediaImage[^"']*["'][^>]+src=["']([^"']+)["']/i
  )?.[1];
  if (embedImg) {
    const decoded = decodeHtmlEntities(embedImg);
    if (isValidMediaUrl(decoded)) {
      return { id: '', author: 'unknown', items: [{ type: 'photo', url: decoded }] };
    }
  }

  // 3. Fall back to OpenGraph tags if present
  const ogItems = parseOpenGraphMedia(html);
  if (ogItems.length > 0) {
    return { id: '', author: 'unknown', items: ogItems };
  }

  return null;
}

const SHORTCODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/**
 * Converts an Instagram shortcode (e.g. `DIjyDIgx1v4`) to its numeric media ID.
 * @param {string} shortcode
 * @returns {string}
 */
export function shortcodeToMediaId(shortcode) {
  let id = 0n;
  for (const ch of shortcode) {
    const idx = SHORTCODE_ALPHABET.indexOf(ch);
    if (idx === -1) {
      throw new Error(`Shortcode do Instagram inválido: ${shortcode}`);
    }
    id = id * 64n + BigInt(idx);
  }
  return id.toString();
}

/**
 * Extracts a single cookie value (such as `csrftoken`) from a Cookie header string.
 * @param {string} cookie
 * @param {string} name
 * @returns {string}
 */
export function extractCookieValue(cookie, name) {
  if (!cookie || !name) return '';
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${escaped}=([^;]+)`));
  return match ? match[1].trim() : '';
}

function buildHeaders(extra = {}, cookie = '') {
  const headers = { ...REQUEST_HEADERS, ...extra };
  if (cookie) {
    headers.Cookie = cookie;
  }
  return headers;
}

async function tryMediaInfoApiProvider(igRef, cookie) {
  const mediaId = shortcodeToMediaId(igRef.shortcode);
  const csrfToken = extractCookieValue(cookie, 'csrftoken');
  const res = await fetch(`https://www.instagram.com/api/v1/media/${mediaId}/info/`, {
    headers: buildHeaders(
      {
        Accept: '*/*',
        'X-IG-App-ID': IG_APP_ID,
        ...(csrfToken ? { 'X-CSRFToken': csrfToken } : {}),
        'X-Requested-With': 'XMLHttpRequest',
        'Sec-Fetch-Site': 'same-origin',
        'Sec-Fetch-Mode': 'cors',
        'Sec-Fetch-Dest': 'empty',
        Referer: `https://www.instagram.com/${igRef.kind}/${igRef.shortcode}/`,
      },
      cookie
    ),
    signal: AbortSignal.timeout(12000),
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from media info`);
  }

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('json')) {
    throw new Error('media info retornou HTML em vez de JSON');
  }

  const json = await res.json();
  return normalizeInstagramGraphQLResponse(json);
}

async function tryGraphQLProvider(igRef, cookie) {
  const csrfToken = extractCookieValue(cookie, 'csrftoken');
  const variables = JSON.stringify({
    shortcode: igRef.shortcode,
    fetch_tagged_user_count: null,
    hoisted_comment_id: null,
    hoisted_reply_id: null,
  });

  const res = await fetch('https://www.instagram.com/graphql/query', {
    method: 'POST',
    headers: buildHeaders(
      {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-IG-App-ID': IG_APP_ID,
        ...(csrfToken ? { 'X-CSRFToken': csrfToken } : {}),
        'X-Requested-With': 'XMLHttpRequest',
        'Sec-Fetch-Site': 'same-origin',
        'Sec-Fetch-Mode': 'cors',
        'Sec-Fetch-Dest': 'empty',
        Origin: 'https://www.instagram.com',
        Referer: `https://www.instagram.com/${igRef.kind}/${igRef.shortcode}/`,
        Accept: '*/*',
      },
      cookie
    ),
    body: new URLSearchParams({
      variables,
      doc_id: IG_GRAPHQL_DOC_ID,
    }),
    signal: AbortSignal.timeout(12000),
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from graphql`);
  }

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('json')) {
    throw new Error('graphql retornou HTML em vez de JSON');
  }

  const json = await res.json();
  return normalizeInstagramGraphQLResponse(json);
}

async function tryEmbedProvider(igRef, cookie) {
  const embedUrl = `https://www.instagram.com/${igRef.kind}/${igRef.shortcode}/embed/captioned/`;
  const res = await fetch(embedUrl, {
    headers: buildHeaders({ Accept: 'text/html' }, cookie),
    signal: AbortSignal.timeout(12000),
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from embed`);
  }

  const html = await res.text();
  return parseInstagramEmbedHtml(html);
}

async function tryOpenGraphUrl(url, cookie) {
  const res = await fetch(url, {
    headers: buildHeaders({ Accept: 'text/html' }, cookie),
    signal: AbortSignal.timeout(12000),
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}`);
  }

  const html = await res.text();
  const items = parseOpenGraphMedia(html);
  if (items.length === 0) return null;
  return { id: '', author: 'unknown', items };
}

/**
 * Fetches media items from a public Instagram post/reel URL using a fallback chain.
 * Optional `cookie` enables authenticated access if `INSTAGRAM_COOKIE` is set in `.env`.
 * @param {{ kind: 'p' | 'reel' | 'tv', shortcode: string, mediaIndex: number | null }} igRef
 * @param {{ cookie?: string }} options
 */
export async function fetchInstagramMedia(igRef, options = {}) {
  const cookie = (options.cookie || '').trim();
  const providers = [
    ...(cookie ? [() => tryMediaInfoApiProvider(igRef, cookie)] : []),
    () => tryGraphQLProvider(igRef, cookie),
    () => tryEmbedProvider(igRef, cookie),
    () => tryOpenGraphUrl(`https://www.instagram.com/${igRef.kind}/${igRef.shortcode}/`, cookie),
    () => tryOpenGraphUrl(`https://kkinstagram.com/${igRef.kind}/${igRef.shortcode}/`, ''),
    () => tryOpenGraphUrl(`https://vxinstagram.com/${igRef.kind}/${igRef.shortcode}/`, ''),
  ];

  let lastError = null;
  let result = null;

  for (const runProvider of providers) {
    try {
      const normalized = await runProvider();
      if (normalized && normalized.items.length > 0) {
        result = normalized;
        break;
      }
    } catch (err) {
      lastError = err;
    }
  }

  if (!result || result.items.length === 0) {
    const detail = lastError?.message ? ` (${lastError.message})` : '';
    throw new Error(
      `Não foi possível obter a mídia do Instagram${detail}. Posts privados, Stories ou bloqueados por login não são acessíveis sem sessão (você pode configurar INSTAGRAM_COOKIE no .env).`
    );
  }

  let selectedItems = result.items;
  if (igRef.mediaIndex !== null) {
    const idx = igRef.mediaIndex - 1;
    if (idx < 0 || idx >= result.items.length) {
      throw new Error(
        `A mídia #${igRef.mediaIndex} não existe nesse post do Instagram (total: ${result.items.length}).`
      );
    }
    selectedItems = [result.items[idx]];
  }

  return {
    ...result,
    items: selectedItems,
  };
}
