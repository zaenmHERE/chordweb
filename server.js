'use strict';

require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const path = require('path');
const { Readable } = require('stream');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const REQUEST_TIMEOUT_MS = 18_000;
const STREAM_CACHE_TTL_MS = 4 * 60 * 1000;
const streamCache = new Map();

// This app serves its own frontend, so browser requests are same-origin.
// CSP is disabled because the single-file frontend uses inline CSS/JS and remote artwork.
app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(express.json({ limit: '32kb' }));

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 90,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Terlalu banyak permintaan. Coba lagi sebentar.' }
});
app.use('/api', apiLimiter);

const SOURCES = [
  { name: 'Piped', kind: 'piped', base: 'https://api.piped.private.coffee' },
  { name: 'Invidious', kind: 'invidious', base: 'https://invidious.f5.si' },
  { name: 'Invidious', kind: 'invidious', base: 'https://invidious.private.coffee' },
  { name: 'Invidious', kind: 'invidious', base: 'https://yewtu.be' }
];

function cleanText(value, max = 180) {
  return String(value || '').trim().slice(0, max);
}
function validVideoId(value) {
  // YouTube video IDs are normally 11 URL-safe characters.
  const id = cleanText(value, 32);
  return /^[a-zA-Z0-9_-]{6,20}$/.test(id) ? id : null;
}
function videoIdFromUrl(value) {
  try {
    const url = new URL(value, 'https://www.youtube.com');
    return validVideoId(url.searchParams.get('v') || url.pathname.split('/').filter(Boolean).pop());
  } catch { return null; }
}
function timeoutSignal() {
  return AbortSignal.timeout(REQUEST_TIMEOUT_MS);
}
async function fetchJson(url) {
  const response = await fetch(url, {
    signal: timeoutSignal(),
    headers: { 'user-agent': 'ChordWeb/1.0 (+self-hosted music web client)', accept: 'application/json' }
  });
  if (!response.ok) throw new Error(`Upstream HTTP ${response.status}`);
  return response.json();
}
function thumbnailFromInvidious(item) {
  const thumbnails = Array.isArray(item.videoThumbnails) ? item.videoThumbnails : [];
  return thumbnails.length ? thumbnails[thumbnails.length - 1].url || '' : '';
}

async function searchPiped(query) {
  const url = new URL('/search', SOURCES[0].base);
  url.search = new URLSearchParams({ q: query, filter: 'music_songs' }).toString();
  const data = await fetchJson(url);
  if (!Array.isArray(data)) throw new Error('Format hasil Piped tidak dikenal');
  return data.map(item => ({
    videoId: videoIdFromUrl(item.url || item.id),
    name: cleanText(item.title || 'Unknown title'),
    artist: cleanText(item.uploaderName || item.uploader || 'Unknown artist'),
    duration: Number(item.durationSeconds || item.duration || 0),
    cover: item.thumbnail || '',
    source: 'Piped'
  })).filter(item => item.videoId).slice(0, 20);
}
async function searchInvidious(source, query) {
  const url = new URL('/api/v1/search', source.base);
  url.search = new URLSearchParams({ q: query, type: 'video' }).toString();
  const data = await fetchJson(url);
  if (!Array.isArray(data)) throw new Error('Format hasil Invidious tidak dikenal');
  return data.map(item => ({
    videoId: validVideoId(item.videoId),
    name: cleanText(item.title || 'Unknown title'),
    artist: cleanText(item.author || 'Unknown artist'),
    duration: Number(item.lengthSeconds || 0),
    cover: thumbnailFromInvidious(item),
    source: 'Invidious'
  })).filter(item => item.videoId).slice(0, 20);
}
async function searchMusic(query) {
  let lastError;
  for (const source of SOURCES) {
    try {
      const results = source.kind === 'piped'
        ? await searchPiped(query)
        : await searchInvidious(source, query);
      if (results.length) return results;
      lastError = new Error(`${source.name} tidak memberikan hasil`);
    } catch (error) { lastError = error; }
  }
  throw lastError || new Error('Semua sumber pencarian sedang tidak tersedia');
}

async function resolveFromSource(source, videoId) {
  if (source.kind === 'piped') {
    const detail = await fetchJson(new URL(`/streams/${encodeURIComponent(videoId)}`, source.base));
    if (detail.error) throw new Error(cleanText(detail.error));
    const audio = (detail.audioStreams || [])
      .filter(item => item.url)
      .map(item => ({ url: item.url, bitrate: Number(item.bitrate || 0), mimeType: item.mimeType || '' }))
      .sort((a, b) => b.bitrate - a.bitrate);
    if (!audio.length) throw new Error('Audio stream tidak ditemukan');
    return {
      videoId,
      name: cleanText(detail.title || ''),
      artist: cleanText(detail.uploader || detail.uploaderName || ''),
      duration: Number(detail.duration || 0),
      cover: detail.thumbnailUrl || detail.thumbnail || '',
      source: source.name,
      streamUrl: audio[0].url,
      mimeType: audio[0].mimeType,
      bitrate: audio[0].bitrate
    };
  }

  const detail = await fetchJson(new URL(`/api/v1/videos/${encodeURIComponent(videoId)}`, source.base));
  const audio = (detail.adaptiveFormats || [])
    .filter(item => item.url && String(item.type || '').startsWith('audio/'))
    .map(item => ({ url: item.url, bitrate: Number(item.bitrate || 0), mimeType: item.type || '' }))
    .sort((a, b) => b.bitrate - a.bitrate);
  if (!audio.length) throw new Error('Audio stream tidak ditemukan');
  return {
    videoId,
    name: cleanText(detail.title || ''),
    artist: cleanText(detail.author || ''),
    duration: Number(detail.lengthSeconds || 0),
    cover: thumbnailFromInvidious(detail),
    source: source.name,
    streamUrl: audio[0].url,
    mimeType: audio[0].mimeType,
    bitrate: audio[0].bitrate
  };
}
async function resolveStream(videoId, forceRefresh = false) {
  const cached = streamCache.get(videoId);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) return cached.value;
  let lastError;
  for (const source of SOURCES) {
    try {
      const result = await resolveFromSource(source, videoId);
      streamCache.set(videoId, { value: result, expiresAt: Date.now() + STREAM_CACHE_TTL_MS });
      return result;
    } catch (error) { lastError = error; }
  }
  throw lastError || new Error('Tidak ada sumber audio yang tersedia');
}

app.get('/api/health', (req, res) => res.json({ ok: true, service: 'Chord Web API' }));

app.get('/api/search', async (req, res) => {
  const q = cleanText(req.query.q, 100);
  if (q.length < 2) return res.status(400).json({ error: 'Kata pencarian minimal 2 karakter.' });
  try {
    const results = await searchMusic(q);
    res.set('Cache-Control', 'public, max-age=30');
    res.json({ results });
  } catch (error) {
    res.status(502).json({ error: 'Semua sumber pencarian gagal.', detail: cleanText(error.message, 220) });
  }
});

app.get('/api/metadata/:videoId', async (req, res) => {
  const videoId = validVideoId(req.params.videoId);
  if (!videoId) return res.status(400).json({ error: 'ID video tidak valid.' });
  try {
    const data = await resolveStream(videoId);
    res.json({
      videoId: data.videoId,
      title: data.name,
      artist: data.artist,
      duration: data.duration,
      thumbnail: data.cover,
      source: data.source,
      mimeType: data.mimeType,
      bitrate: data.bitrate
    });
  } catch (error) {
    res.status(502).json({ error: 'Metadata tidak dapat diambil.', detail: cleanText(error.message, 220) });
  }
});

// Resolve endpoint returns a same-origin audio URL. The audio endpoint below
// relays byte ranges so HTMLAudioElement seeking can work without browser CORS.
app.get('/api/stream/:videoId', async (req, res) => {
  const videoId = validVideoId(req.params.videoId);
  if (!videoId) return res.status(400).json({ error: 'ID video tidak valid.' });
  try {
    const data = await resolveStream(videoId);
    res.json({
      videoId,
      title: data.name,
      artist: data.artist,
      duration: data.duration,
      thumbnail: data.cover,
      source: data.source,
      mimeType: data.mimeType,
      audioUrl: `/api/stream/${encodeURIComponent(videoId)}/audio`
    });
  } catch (error) {
    res.status(502).json({ error: 'Stream tidak dapat disiapkan.', detail: cleanText(error.message, 220) });
  }
});

app.get('/api/stream/:videoId/audio', async (req, res) => {
  const videoId = validVideoId(req.params.videoId);
  if (!videoId) return res.status(400).end('ID video tidak valid');

  let upstream;
  try {
    let metadata = await resolveStream(videoId);
    const headers = { 'user-agent': 'Mozilla/5.0 (compatible; ChordWeb/1.0)' };
    if (req.headers.range) headers.range = req.headers.range;
    const controller = new AbortController();
    let headerTimer = setTimeout(() => controller.abort(new Error('Upstream audio timeout')), REQUEST_TIMEOUT_MS);
    const fetchAudio = async url => {
      const response = await fetch(url, { method: 'GET', headers, signal: controller.signal, redirect: 'follow' });
      clearTimeout(headerTimer); // Do not apply the header timeout to the full-length audio body.
      return response;
    };
    upstream = await fetchAudio(metadata.streamUrl);

    // Refresh an expired/signed URL once if the upstream rejects it.
    if ([401, 403, 404, 410].includes(upstream.status)) {
      metadata = await resolveStream(videoId, true);
      headerTimer = setTimeout(() => controller.abort(new Error('Upstream audio timeout')), REQUEST_TIMEOUT_MS);
      upstream = await fetchAudio(metadata.streamUrl);
    }
    if (!upstream.ok && upstream.status !== 206) {
      return res.status(502).json({ error: `Penyedia audio merespons HTTP ${upstream.status}.` });
    }

    res.status(upstream.status);
    res.set('Content-Type', upstream.headers.get('content-type') || metadata.mimeType || 'audio/mpeg');
    res.set('Accept-Ranges', upstream.headers.get('accept-ranges') || 'bytes');
    for (const header of ['content-length', 'content-range', 'last-modified', 'etag']) {
      const value = upstream.headers.get(header);
      if (value) res.set(header, value);
    }
    res.set('Cache-Control', 'private, max-age=60');
    if (!upstream.body) return res.end();

    const body = Readable.fromWeb(upstream.body);
    res.on('close', () => {
      if (!res.writableEnded) { controller.abort(); body.destroy(); }
    });
    body.on('error', error => {
      if (!res.headersSent) res.status(502).end('Audio upstream gagal.');
      else res.destroy(error);
    });
    body.pipe(res);
  } catch (error) {
    if (!res.headersSent) res.status(502).json({ error: 'Gagal meneruskan audio.', detail: cleanText(error.message, 220) });
    else res.destroy(error);
  }
});

app.get('/api/lyrics', async (req, res) => {
  const trackName = cleanText(req.query.track_name, 160);
  const artistName = cleanText(req.query.artist_name, 160);
  if (!trackName) return res.status(400).json({ error: 'Judul lagu wajib diisi.' });
  try {
    const url = new URL('/api/get', 'https://lrclib.net');
    url.search = new URLSearchParams({ track_name: trackName, artist_name: artistName }).toString();
    const response = await fetch(url, {
      signal: timeoutSignal(),
      headers: { 'user-agent': 'ChordWeb/1.0 (self-hosted music player)', accept: 'application/json' }
    });
    if (response.status === 404) return res.status(404).json({ error: 'Lirik tidak ditemukan.' });
    if (!response.ok) throw new Error(`LRCLIB HTTP ${response.status}`);
    const data = await response.json();
    res.set('Cache-Control', 'public, max-age=300');
    res.json({
      id: data.id,
      trackName: data.trackName,
      artistName: data.artistName,
      syncedLyrics: data.syncedLyrics || null,
      plainLyrics: data.plainLyrics || null
    });
  } catch (error) {
    res.status(502).json({ error: 'Layanan lirik sedang tidak tersedia.', detail: cleanText(error.message, 220) });
  }
});

app.use(express.static(PUBLIC_DIR, { extensions: ['html'] }));
app.get('*', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));

// Vercel detects this Express entrypoint and runs the exported app as a Function.
// Keep the listener only for ordinary Node.js hosting/local `npm start`.
if (require.main === module) {
  app.listen(PORT, HOST, () => {
    console.log(`Chord Web berjalan di http://localhost:${PORT}`);
    console.log('API: /api/health | /api/search | /api/metadata/:id | /api/stream/:id | /api/lyrics');
  });
}

module.exports = app;
