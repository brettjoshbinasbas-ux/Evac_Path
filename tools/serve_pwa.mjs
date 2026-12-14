#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

function parseArgs(argv) {
  let port = Number(process.env.PORT || 8080);
  let dir = path.join(repoRoot, 'build', 'web');

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--port' && argv[i + 1]) {
      port = Number(argv[++i]);
    } else if (arg.startsWith('--port=')) {
      port = Number(arg.slice('--port='.length));
    } else if (arg === '--dir' && argv[i + 1]) {
      dir = path.resolve(argv[++i]);
    } else if (arg.startsWith('--dir=')) {
      dir = path.resolve(arg.slice('--dir='.length));
    }
  }

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`Invalid port: ${port}`);
    process.exit(1);
  }
  return { port, dir };
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.frag': 'application/octet-stream',
  '.bin': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
};

const COMPRESSIBLE_EXTS = new Set([
  '.html',
  '.js',
  '.mjs',
  '.css',
  '.json',
  '.webmanifest',
  '.wasm',
  '.svg',
  '.ttf',
  '.otf',
  '.frag',
  '.txt',
]);

const compressedCache = new Map();

function pickEncoding(req, ext, size) {
  if (!COMPRESSIBLE_EXTS.has(ext) || size < 1024) return null;
  const accept = String(req.headers['accept-encoding'] || '');
  if (/\bbr\b/i.test(accept)) return 'br';
  if (/\bgzip\b/i.test(accept)) return 'gzip';
  return null;
}

function getCompressed(filePath, mtimeMs, encoding) {
  const key = `${filePath}:${mtimeMs}:${encoding}`;
  const hit = compressedCache.get(key);
  if (hit) return hit;

  const raw = fs.readFileSync(filePath);
  const buf =
    encoding === 'br'
      ? zlib.brotliCompressSync(raw, {
          params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
        })
      : zlib.gzipSync(raw, { level: 6 });

  if (compressedCache.size > 128) compressedCache.clear();
  compressedCache.set(key, buf);
  return buf;
}

const NO_CACHE_FILES = new Set([
  'index.html',
  'flutter_bootstrap.js',
  'sw.js',
  'precache_manifest.json',
  'manifest.json',
]);

function cacheControlFor(relPosixPath) {
  const base = path.posix.basename(relPosixPath);
  if (NO_CACHE_FILES.has(base)) {
    return 'no-cache';
  }
  if (relPosixPath.startsWith('canvaskit/')) {
    return 'public, max-age=86400';
  }
  if (/\.[0-9a-f]{8,}\./i.test(base)) {
    return 'public, max-age=31536000, immutable';
  }
  return 'public, max-age=3600';
}

function getLanIps() {
  const ips = [];
  const nets = os.networkInterfaces();
  for (const entries of Object.values(nets)) {
    if (!entries) continue;
    for (const net of entries) {
      if (net.family === 'IPv4' && !net.internal) {
        ips.push(net.address);
      }
    }
  }
  return ips;
}

const { port, dir: rootDir } = parseArgs(process.argv.slice(2));
const indexPath = path.join(rootDir, 'index.html');

if (!fs.existsSync(indexPath)) {
  console.error(`Missing built PWA at ${indexPath}`);
  console.error('Run: flutter build web --release --no-web-resources-cdn --web-content-hash');
  process.exit(1);
}

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url || '/', `http://localhost:${port}`).pathname);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

  if (pathname === '/' || pathname.endsWith('/')) {
    pathname = pathname + 'index.html';
  }

  const relPath = pathname.replace(/^\/+/, '');
  const resolved = path.resolve(rootDir, relPath);
  const rootPrefix = rootDir.endsWith(path.sep) ? rootDir : rootDir + path.sep;

  if (resolved !== rootDir && !resolved.startsWith(rootPrefix)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  fs.stat(resolved, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.end('Not Found');
      return;
    }

    const ext = path.extname(resolved).toLowerCase();
    const baseName = path.basename(resolved).toLowerCase();
    const relPosix = path.relative(rootDir, resolved).split(path.sep).join('/');
    const contentType =
      baseName === 'manifest.json'
        ? 'application/manifest+json; charset=utf-8'
        : MIME_TYPES[ext] || 'application/octet-stream';
    const headers = {
      'Content-Type': contentType,
      'Cache-Control': cacheControlFor(relPosix),
      'X-Content-Type-Options': 'nosniff',
    };

    const encoding = pickEncoding(req, ext, stat.size);
    if (encoding) {
      let body;
      try {
        body = getCompressed(resolved, stat.mtimeMs, encoding);
      } catch {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end();
        return;
      }
      headers['Content-Encoding'] = encoding;
      headers['Vary'] = 'Accept-Encoding';
      headers['Content-Length'] = body.length;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      res.end(body);
      return;
    }

    headers['Content-Length'] = stat.size;
    res.writeHead(200, headers);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    const stream = fs.createReadStream(resolved);
    stream.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      }
      res.end();
    });
    stream.pipe(res);
  });
});

server.listen(port, '0.0.0.0', () => {
  console.log('');
  console.log('EvacPath PWA server running');
  console.log(`  Serving: ${rootDir}`);
  console.log(`  Local PWA URL (recommended for ESP32 testing): http://localhost:${port}`);
  for (const ip of getLanIps()) {
    console.log(`  LAN URL:                                       http://${ip}:${port}`);
  }
  console.log('');
  console.log('Tips:');
  console.log(`  - Android phone over USB (no Mixed Content):   adb reverse tcp:${port} tcp:${port}`);
  console.log(`    Then open http://localhost:${port} on the phone, install PWA, and unplug USB.`);
  console.log(`  - Optional HTTPS preview (Cloudflare Tunnel):  npx cloudflared tunnel --url http://localhost:${port}`);
  console.log('    (Note: HTTPS pages cannot poll plain http://192.168.4.1/status due to browser Mixed Content.)');
  console.log('');
});
