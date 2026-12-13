#!/usr/bin/env node
/*!
 * Delad Mapp Online · Desktop sync agent (server/server.js)
 * © 2026 Vinicio Atiencia · MIT License
 *
 * Links folders on this computer with folders in Delad Mapp Online:
 *   - local → cloud: new/changed files are uploaded (same storage as the web app)
 *   - cloud → local: files uploaded by others are downloaded
 *   - local deletion → the file goes to the cloud TRASH (never hard-deleted)
 *   - cloud deletion → nothing is deleted locally (safety first)
 *
 * Security:
 *   - listens on 127.0.0.1 only, rejects foreign Host headers (DNS rebinding)
 *   - every API call needs the per-installation token (X-Agent-Token)
 *   - CORS restricted to an allowlist of origins
 *
 * Requires Node.js 18+. Run: npm install && npm start
 */
'use strict';

const express = require('express');
const chokidar = require('chokidar');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const vm = require('vm');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

/* =====================================================================
   CONFIGURATION (single source of truth: public/js/config.js)
   ===================================================================== */
const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

function loadWebConfig() {
    const code = fs.readFileSync(path.join(PUBLIC_DIR, 'js', 'config.js'), 'utf8');
    const sandbox = { window: {} };
    vm.runInNewContext(code, sandbox, { timeout: 1000 });
    return { firebase: sandbox.window.DM_FIREBASE_CONFIG, app: sandbox.window.DM_CONFIG };
}
const WEB = loadWebConfig();
const PORT = Number(process.env.DM_PORT || 3001);
const HOST = '127.0.0.1';
const DATA_DIR = process.env.DM_DATA_DIR || path.join(os.homedir(), '.delad-mapp');
const POLL_MS = Math.max(5000, Number(process.env.DM_POLL_MS || 20000));
const AGENT_USER = process.env.DM_USER || `${os.userInfo().username} (${os.hostname()})`;
const ALLOWED_ORIGINS = new Set([
    `http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`,
    ...String(process.env.DM_ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean)
]);
const PROVIDER = process.env.DM_STORAGE_PROVIDER || WEB.app.STORAGE_PROVIDER || 'cloudinary';
const IGNORE = /(^|[\/\\])(\.|~\$|Thumbs\.db$|desktop\.ini$|.*\.(tmp|temp|part|crdownload|swp|bak)$)/i;

fs.mkdirSync(path.join(DATA_DIR, 'manifests'), { recursive: true });
const CONFIG_FILE = path.join(DATA_DIR, 'agent.json');

/* =====================================================================
   SMALL HELPERS
   ===================================================================== */
const log = (...a) => console.log(new Date().toLocaleTimeString(), ...a);
const sha1 = s => crypto.createHash('sha1').update(s).digest('hex');
function readJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; } }
function writeJson(file, data) {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
}
function getExt(n) { const i = n.lastIndexOf('.'); return i > 0 ? n.slice(i + 1).toLowerCase() : ''; }
function slugify(s) { return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24) || 'mapp'; }
function safeFsName(s) { return String(s).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '_').trim().slice(0, 180) || 'file'; }
function sanitizeFilename(n) { return String(n).normalize('NFC').replace(/[\\/:*?"<>|#\[\]\u0000-\u001f]/g, '_').replace(/\s+/g, '_').replace(/_+/g, '_').slice(0, 180) || 'file'; }
async function sha256File(file) {
    const h = crypto.createHash('sha256');
    await pipeline(fs.createReadStream(file), h);
    return h.digest('hex');
}
function contentTypeOf(name) {
    const map = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
        mp4: 'video/mp4', mov: 'video/quicktime', mp3: 'audio/mpeg', wav: 'audio/wav', txt: 'text/plain', csv: 'text/csv', zip: 'application/zip',
        dwg: 'application/acad', dxf: 'application/dxf', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
    return map[getExt(name)] || 'application/octet-stream';
}
const PREVIEWABLE = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'mp4', 'webm', 'mov', 'mp3', 'wav', 'ogg', 'pdf', 'txt', 'csv']);
function disposition(name) {
    const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
    return `${PREVIEWABLE.has(getExt(name)) ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}
function isTooBroad(p) {
    const resolved = path.resolve(p);
    const parts = resolved.split(path.sep).filter(Boolean);
    return parts.length < 2 || resolved === os.homedir() || /^[a-z]:\\?$/i.test(resolved);
}
function overlaps(a, b) {
    const A = path.resolve(a) + path.sep, B = path.resolve(b) + path.sep;
    return A.startsWith(B) || B.startsWith(A);
}

/* =====================================================================
   PERSISTENT AGENT STATE (token + linked folders)
   ===================================================================== */
const agent = readJson(CONFIG_FILE, {});
if (!agent.token || process.argv.includes('--new-token')) agent.token = crypto.randomBytes(24).toString('hex');
agent.pairs = Array.isArray(agent.pairs) ? agent.pairs : [];
writeJson(CONFIG_FILE, agent);
const saveAgent = () => writeJson(CONFIG_FILE, { token: agent.token, pairs: agent.pairs.map(({ id, localPath, folderKey, direction, enabled }) => ({ id, localPath, folderKey, direction, enabled })) });

/* =====================================================================
   FIREBASE REST (anonymous auth + Realtime Database)
   ===================================================================== */
const Firebase = {
    idToken: null, refreshToken: null, expiresAt: 0,
    async token() {
        if (WEB.app.USE_ANONYMOUS_AUTH === false) return null;
        if (this.idToken && Date.now() < this.expiresAt - 60000) return this.idToken;
        try {
            const key = WEB.firebase.apiKey;
            let res;
            if (this.refreshToken) {
                res = await fetch(`https://securetoken.googleapis.com/v1/token?key=${key}`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(this.refreshToken)}` });
                const d = await res.json();
                if (!res.ok) throw new Error(d.error && d.error.message);
                this.idToken = d.id_token; this.refreshToken = d.refresh_token; this.expiresAt = Date.now() + Number(d.expires_in) * 1000;
            } else {
                res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${key}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ returnSecureToken: true }) });
                const d = await res.json();
                if (!res.ok) throw new Error(d.error && d.error.message);
                this.idToken = d.idToken; this.refreshToken = d.refreshToken; this.expiresAt = Date.now() + Number(d.expiresIn) * 1000;
            }
            return this.idToken;
        } catch (e) {
            if (!this.warned) { log('⚠ Anonymous auth unavailable, continuing without token:', e.message); this.warned = true; }
            return null;
        }
    },
    async db(method, dbPath, body) {
        const tok = await this.token();
        const url = `${WEB.firebase.databaseURL}/${dbPath}.json${tok ? `?auth=${tok}` : ''}`;
        const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new Error(`Firebase ${method} ${dbPath}: ${(data && data.error) || res.status}`);
        return data;
    },
    get: p => Firebase.db('GET', p),
    patch: (p, b) => Firebase.db('PATCH', p, b),
    post: (p, b) => Firebase.db('POST', p, b),
    put: (p, b) => Firebase.db('PUT', p, b)
};

/* =====================================================================
   STORAGE PROVIDERS (same as the web app)
   ===================================================================== */
async function fileBlob(file, type) {
    if (typeof fs.openAsBlob === 'function') return fs.openAsBlob(file, { type });
    return new Blob([await fsp.readFile(file)], { type });
}
const Storage = {
    maxBytes(name) {
        if (PROVIDER !== 'cloudinary') return Number(WEB.app.MAX_FILE_BYTES) || 2 * 1024 ** 3;
        return ['mp4', 'webm', 'mov', 'avi', 'mkv', 'm4v'].includes(getExt(name)) ? 100 * 1024 * 1024 : WEB.app.CLOUDINARY.MAX_RAW_BYTES;
    },
    async upload(file, name, folderKey) {
        const type = contentTypeOf(name);
        if (PROVIDER === 'firebase') {
            const objectPath = `${WEB.app.STORAGE_ROOT}/${folderKey}/${Date.now()}_${sanitizeFilename(name)}`;
            const bucket = WEB.firebase.storageBucket;
            const tok = await Firebase.token();
            const headers = { 'Content-Type': type, ...(tok ? { Authorization: `Firebase ${tok}` } : {}) };
            const res = await fetch(`https://firebasestorage.googleapis.com/v0/b/${bucket}/o?uploadType=media&name=${encodeURIComponent(objectPath)}`, {
                method: 'POST', headers, body: Readable.toWeb(fs.createReadStream(file)), duplex: 'half'
            });
            const d = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(`Storage: ${(d.error && d.error.message) || res.status}`);
            fetch(`https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodeURIComponent(objectPath)}`, {
                method: 'PATCH', headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: `Firebase ${tok}` } : {}) },
                body: JSON.stringify({ contentDisposition: disposition(name), metadata: { originalName: name, folder: folderKey } })
            }).catch(() => { });
            const token = String(d.downloadTokens || '').split(',')[0];
            const url = `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodeURIComponent(objectPath)}?alt=media&token=${token}`;
            return { provider: 'firebase', url, downloadUrl: url, storagePath: objectPath, contentType: type };
        }
        const form = new FormData();
        form.append('file', await fileBlob(file, type), name);
        form.append('upload_preset', WEB.app.CLOUDINARY.UPLOAD_PRESET);
        const res = await fetch(`https://api.cloudinary.com/v1_1/${WEB.app.CLOUDINARY.CLOUD_NAME}/auto/upload`, { method: 'POST', body: form });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(`Cloudinary: ${(d.error && d.error.message) || res.status}`);
        return { provider: 'cloudinary', url: d.secure_url, downloadUrl: d.secure_url, cloudinaryId: d.public_id, contentType: type };
    }
};

/* =====================================================================
   EVENTS (Server-Sent Events to the web panel)
   ===================================================================== */
const clients = new Set();
const recent = [];
function publicPair(p) {
    const { watcher, timer, queue, manifest, ...rest } = p;
    return rest;
}
function emit(type, data = {}) {
    const ev = { type, at: Date.now(), ...data, pairs: agent.pairs.map(publicPair) };
    recent.push(ev); if (recent.length > 100) recent.shift();
    const line = `data: ${JSON.stringify(ev)}\n\n`;
    clients.forEach(res => { try { res.write(line); } catch (e) { /* closed */ } });
    if (type === 'error') log('✖', data.message); else if (data.name) log(type, data.name);
}

/* =====================================================================
   SYNC ENGINE
   ===================================================================== */
function manifestFile(p) { return path.join(DATA_DIR, 'manifests', `${p.id}.json`); }
function saveManifest(p) { writeJson(manifestFile(p), p.manifest); }
function enqueue(p, fn) {
    p.queue = (p.queue || Promise.resolve()).then(fn).catch(e => { p.errors = (p.errors || 0) + 1; emit('error', { message: e.message, folder: p.folderKey }); });
    return p.queue;
}

/** Remote subtree of a pair: maps relative dir ("" | "Sub/Dir") ↔ folder key. */
async function remoteTree(p) {
    const folders = (await Firebase.get('folders')) || {};
    const dirToKey = { '': p.folderKey }, keyToDir = { [p.folderKey]: '' };
    let added = true;
    while (added) {
        added = false;
        for (const [k, f] of Object.entries(folders)) {
            if (!f || keyToDir[k] !== undefined || !f.parent || keyToDir[f.parent] === undefined) continue;
            const dir = (keyToDir[f.parent] ? keyToDir[f.parent] + '/' : '') + safeFsName(f.name || k);
            keyToDir[k] = dir; dirToKey[dir] = k; added = true;
        }
    }
    return { folders, dirToKey, keyToDir };
}
async function ensureRemoteFolder(p, tree, relDir) {
    if (tree.dirToKey[relDir]) return tree.dirToKey[relDir];
    const parts = relDir.split('/');
    const parentDir = parts.slice(0, -1).join('/');
    const parentKey = await ensureRemoteFolder(p, tree, parentDir);
    const name = parts[parts.length - 1];
    const key = `${p.folderKey}__${slugify(name)}_${sha1(relDir).slice(0, 6)}`;
    await Firebase.put(`folders/${key}`, { name, parent: parentKey, icon: 'fa-folder', color: 'slate', order: 99, createdAt: Date.now(), createdBy: AGENT_USER, syncedFrom: os.hostname() });
    tree.dirToKey[relDir] = key; tree.keyToDir[key] = relDir;
    return key;
}
async function remoteFiles(tree) {
    const byRel = new Map();
    for (const [key, dir] of Object.entries(tree.keyToDir)) {
        const group = (await Firebase.get(`shared_files/${key}`)) || {};
        for (const [id, rec] of Object.entries(group)) {
            if (!rec || !rec.filename || rec.deletedAt) continue;
            const rel = (dir ? dir + '/' : '') + safeFsName(rec.filename);
            const prev = byRel.get(rel);
            if (!prev || String(rec.date) > String(prev.rec.date)) byRel.set(rel, { id, key, rec });
        }
    }
    return byRel;
}
async function scanLocal(root) {
    const out = new Map();
    async function walk(dir, rel) {
        let items = [];
        try { items = await fsp.readdir(dir, { withFileTypes: true }); } catch (e) { return; }
        for (const it of items) {
            const r = rel ? `${rel}/${it.name}` : it.name;
            if (IGNORE.test(it.name)) continue;
            const full = path.join(dir, it.name);
            if (it.isDirectory()) await walk(full, r);
            else if (it.isFile()) { const st = await fsp.stat(full); out.set(r, { full, size: st.size, mtimeMs: Math.round(st.mtimeMs) }); }
        }
    }
    await walk(root, '');
    return out;
}
async function uploadOne(p, tree, rel, full, remote) {
    const st = await fsp.stat(full);
    const m = p.manifest[rel];
    if (m && m.size === st.size && m.mtimeMs === Math.round(st.mtimeMs)) return 'skip';
    const name = path.basename(full);
    if (st.size === 0) return 'skip';
    if (st.size > Storage.maxBytes(name)) throw new Error(`${name}: ${Math.round(st.size / 1048576)} MB > ${Math.round(Storage.maxBytes(name) / 1048576)} MB (${PROVIDER})`);
    const hash = await sha256File(full);
    const relDir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
    const key = await ensureRemoteFolder(p, tree, relDir);
    if (remote && (remote.rec.sha256 === hash || (!remote.rec.sha256 && Number(remote.rec.size) === st.size && m))) {
        p.manifest[rel] = { id: remote.id, key: remote.key, size: st.size, mtimeMs: Math.round(st.mtimeMs), sha256: hash };
        return 'skip';
    }
    const up = await Storage.upload(full, name, key);
    const now = new Date().toISOString();
    const hk = 'h' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
    const rec = {
        filename: name, size: st.size, url: up.url, downloadUrl: up.downloadUrl, type: getExt(name), contentType: up.contentType,
        date: now, uploadedBy: AGENT_USER, folder: key, provider: up.provider, sha256: hash, relativePath: rel, syncedFrom: os.hostname(), syncedAt: now
    };
    if (up.storagePath) rec.storagePath = up.storagePath;
    if (up.cloudinaryId) rec.cloudinaryId = up.cloudinaryId;
    let id;
    if (remote && remote.key === key) {
        // New version of an existing cloud file: keep the same record (favorites, tags, history stay)
        id = remote.id;
        await Firebase.patch(`shared_files/${key}/${id}`, { ...rec, [`history/${hk}`]: { action: 'sync', detail: 'v+', by: AGENT_USER, at: Date.now() } });
    } else {
        rec.favorite = false;
        rec.history = { [hk]: { action: 'upload', detail: os.hostname(), by: AGENT_USER, at: Date.now() } };
        id = (await Firebase.post(`shared_files/${key}`, rec)).name;
    }
    p.manifest[rel] = { id, key, size: st.size, mtimeMs: Math.round(st.mtimeMs), sha256: hash };
    p.uploaded = (p.uploaded || 0) + 1;
    emit('uploaded', { name, folder: key });
    return 'uploaded';
}
async function downloadOne(p, rel, remote) {
    const target = path.join(p.localPath, ...rel.split('/'));
    if (!path.resolve(target).startsWith(path.resolve(p.localPath) + path.sep)) throw new Error('Path traversal blocked: ' + rel);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    const url = remote.rec.downloadUrl || remote.rec.url;
    if (!/^https:\/\//.test(String(url))) return;
    const res = await fetch(url);
    if (!res.ok || !res.body) throw new Error(`Download ${remote.rec.filename}: HTTP ${res.status}`);
    const tmp = target + '.delad-part';
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmp));
    await fsp.rename(tmp, target);
    const st = await fsp.stat(target);
    p.manifest[rel] = { id: remote.id, key: remote.key, size: st.size, mtimeMs: Math.round(st.mtimeMs), sha256: remote.rec.sha256 || null, downloaded: true };
    p.downloaded = (p.downloaded || 0) + 1;
    emit('downloaded', { name: remote.rec.filename, folder: remote.key });
}
async function fullSync(p) {
    p.status = 'syncing'; p.progress = 0;
    emit('scan', { folder: p.folderKey });
    const tree = await remoteTree(p);
    if (!tree.folders[p.folderKey]) throw new Error(`Cloud folder "${p.folderKey}" does not exist`);
    const remote = await remoteFiles(tree);
    const local = await scanLocal(p.localPath);
    const up = p.direction !== 'down', down = p.direction !== 'up';
    const total = (down ? remote.size : 0) + (up ? local.size : 0) || 1;
    let done = 0;
    const tick = () => { p.progress = Math.round((++done / total) * 100); if (done % 10 === 0) emit('info', { message: `${p.progress}%` }); };
    if (down) {
        for (const [rel, r] of remote) {
            tick();
            const l = local.get(rel), m = p.manifest[rel];
            if (!l) { if (!m) await downloadOne(p, rel, r).catch(e => { p.errors++; emit('error', { message: e.message }); }); }
            else if (!m && r.rec.sha256 && Number(r.rec.size) !== l.size) emit('conflict', { name: rel });
        }
    }
    if (up) {
        for (const [rel, l] of local) {
            tick();
            const r = remote.get(rel), m = p.manifest[rel];
            if (r && !m && Number(r.rec.size) !== l.size && down) { emit('conflict', { name: rel }); continue; }
            await uploadOne(p, tree, rel, l.full, r).catch(e => { p.errors++; emit('error', { message: e.message }); });
        }
    }
    saveManifest(p);
    p.lastSync = Date.now(); p.progress = 100;
    p.status = 'watching';
    emit('info', { message: `✔ ${p.folderKey}: ↑${p.uploaded || 0} ↓${p.downloaded || 0}` });
}
function startPair(p) {
    stopPair(p, true);
    p.enabled = true; p.errors = 0;
    p.manifest = readJson(manifestFile(p), {});
    emit('started', { folder: p.folderKey });
    enqueue(p, () => fullSync(p)).then(() => {
        if (!p.enabled) return;
        if (p.direction !== 'down') {
            p.watcher = chokidar.watch(p.localPath, { ignoreInitial: true, ignored: IGNORE, depth: 20, awaitWriteFinish: { stabilityThreshold: 2500, pollInterval: 200 } });
            const onChange = full => {
                const rel = path.relative(p.localPath, full).split(path.sep).join('/');
                enqueue(p, async () => { const tree = await remoteTree(p); const remote = await remoteFiles(tree); await uploadOne(p, tree, rel, full, remote.get(rel)); saveManifest(p); p.lastSync = Date.now(); });
            };
            p.watcher.on('add', onChange).on('change', onChange).on('unlink', full => {
                const rel = path.relative(p.localPath, full).split(path.sep).join('/');
                const m = p.manifest[rel];
                if (!m || !m.id) return;
                enqueue(p, async () => {
                    // Local delete → soft delete in the cloud (recoverable from the trash)
                    await Firebase.patch(`shared_files/${m.key}/${m.id}`, { deletedAt: Date.now(), deletedBy: AGENT_USER });
                    delete p.manifest[rel]; saveManifest(p);
                    emit('deleted', { name: rel });
                });
            }).on('error', e => emit('error', { message: e.message }));
        }
        if (p.direction !== 'up') {
            p.timer = setInterval(() => enqueue(p, async () => {
                const tree = await remoteTree(p);
                const remote = await remoteFiles(tree);
                for (const [rel, r] of remote) {
                    const target = path.join(p.localPath, ...rel.split('/'));
                    if (!p.manifest[rel] && !fs.existsSync(target)) await downloadOne(p, rel, r);
                    else if (p.manifest[rel] && p.manifest[rel].id === r.id && r.rec.sha256 && p.manifest[rel].sha256 && r.rec.sha256 !== p.manifest[rel].sha256 && p.manifest[rel].downloaded) await downloadOne(p, rel, r); // newer cloud version of a file we downloaded
                }
                saveManifest(p);
                p.lastSync = Date.now();
            }), POLL_MS);
        }
    });
}
function stopPair(p, silent) {
    if (p.watcher) { p.watcher.close().catch(() => { }); p.watcher = null; }
    if (p.timer) { clearInterval(p.timer); p.timer = null; }
    if (!silent) { p.enabled = false; p.status = 'stopped'; emit('stopped', { folder: p.folderKey }); }
}

/* =====================================================================
   HTTP SERVER
   ===================================================================== */
const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
    // Security headers
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    next();
});
app.use('/api', (req, res, next) => {
    // DNS-rebinding protection: only accept our own host names
    const host = String(req.headers.host || '').toLowerCase();
    if (host !== `127.0.0.1:${PORT}` && host !== `localhost:${PORT}`) return res.status(403).json({ error: 'Forbidden host', code: 'agent/host' });
    const origin = req.headers.origin;
    if (origin) {
        if (!ALLOWED_ORIGINS.has(origin)) return res.status(403).json({ error: 'Origin not allowed', code: 'agent/origin' });
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Agent-Token');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
        res.setHeader('Access-Control-Allow-Private-Network', 'true');
        if (req.method === 'OPTIONS') return res.sendStatus(204);
    }
    next();
});
app.use(express.json({ limit: '64kb' }));

function tokenOk(given) {
    const a = Buffer.from(String(given || '')), b = Buffer.from(agent.token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function auth(req, res, next) {
    const given = req.get('X-Agent-Token') || (req.path === '/api/events' ? req.query.token : ''); // EventSource cannot send headers
    if (!tokenOk(given)) return res.status(401).json({ error: 'Unauthorized', code: 'agent/unauthorized' });
    next();
}

app.get('/api/health', (req, res) => res.json({ ok: true, name: 'delad-mapp-agent', version: PKG.version }));
app.get('/api/session', (req, res) => {
    // Hands the token only to the page served by this agent itself
    const site = req.get('sec-fetch-site');
    const origin = req.get('origin');
    const sameOrigin = site === 'same-origin' || (!site && (!origin || ALLOWED_ORIGINS.has(origin)) && /^(127\.0\.0\.1|localhost):/.test(req.headers.host));
    if (!sameOrigin || (origin && !origin.endsWith(`:${PORT}`))) return res.status(403).json({ error: 'Same-origin only', code: 'agent/origin' });
    res.json({ token: agent.token });
});
app.get('/api/status', auth, (req, res) => res.json({ running: agent.pairs.some(p => p.enabled), version: PKG.version, hostname: os.hostname(), user: AGENT_USER, provider: PROVIDER, pairs: agent.pairs.map(publicPair) }));
app.post('/api/pairs', auth, async (req, res) => {
    let { localPath, folderKey, direction } = req.body || {};
    localPath = String(localPath || '').trim();
    direction = ['both', 'up', 'down'].includes(direction) ? direction : 'both';
    if (!/^[A-Za-z0-9_\-]{1,80}$/.test(String(folderKey || ''))) return res.status(400).json({ error: 'Invalid cloud folder' });
    if (!localPath || !path.isAbsolute(localPath)) return res.status(400).json({ error: 'The local folder must be an absolute path' });
    localPath = path.resolve(localPath);
    if (isTooBroad(localPath)) return res.status(400).json({ error: 'That folder is too broad (drive root or home). Choose a specific project folder.' });
    if (agent.pairs.some(p => overlaps(p.localPath, localPath))) return res.status(400).json({ error: 'This folder overlaps another linked folder' });
    try {
        if (!fs.existsSync(localPath)) {
            if (!fs.existsSync(path.dirname(localPath))) return res.status(400).json({ error: 'The parent folder does not exist' });
            await fsp.mkdir(localPath);
        }
        if (!(await fsp.stat(localPath)).isDirectory()) return res.status(400).json({ error: 'Not a folder' });
        const exists = await Firebase.get(`folders/${folderKey}`);
        if (!exists) return res.status(400).json({ error: 'The cloud folder does not exist' });
    } catch (e) { return res.status(500).json({ error: e.message }); }
    const p = { id: crypto.randomBytes(6).toString('hex'), localPath, folderKey, direction, enabled: true, status: 'idle', uploaded: 0, downloaded: 0, errors: 0 };
    agent.pairs.push(p); saveAgent();
    startPair(p);
    res.json(publicPair(p));
});
app.delete('/api/pairs/:id', auth, (req, res) => {
    const p = agent.pairs.find(x => x.id === req.params.id);
    if (!p) return res.status(404).json({ error: 'Not found' });
    stopPair(p);
    agent.pairs = agent.pairs.filter(x => x !== p); saveAgent();
    try { fs.unlinkSync(manifestFile(p)); } catch (e) { /* ignore */ }
    emit('info', { message: `Unlinked ${p.localPath}` });
    res.json({ ok: true });
});
app.post('/api/pairs/:id/:action(start|stop|sync)', auth, (req, res) => {
    const p = agent.pairs.find(x => x.id === req.params.id);
    if (!p) return res.status(404).json({ error: 'Not found' });
    if (req.params.action === 'start') startPair(p);
    if (req.params.action === 'stop') stopPair(p);
    if (req.params.action === 'sync') enqueue(p, () => fullSync(p));
    saveAgent();
    res.json(publicPair(p));
});
app.get('/api/events', auth, (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();
    recent.slice(-20).forEach(ev => res.write(`data: ${JSON.stringify({ ...ev, pairs: agent.pairs.map(publicPair) })}\n\n`));
    clients.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    req.on('close', () => { clearInterval(ping); clients.delete(res); });
});
app.use(express.static(PUBLIC_DIR, { index: 'index.html', extensions: ['html'], maxAge: '1h' }));

const server = app.listen(PORT, HOST, () => {
    const url = `http://${HOST}:${PORT}`;
    console.log('');
    console.log('  ┌──────────────────────────────────────────────────────────┐');
    console.log(`  │  Delad Mapp Online · sync agent v${PKG.version.padEnd(24)}│`);
    console.log('  │  © 2026 Vinicio Atiencia                                 │');
    console.log('  └──────────────────────────────────────────────────────────┘');
    console.log(`  ➜ App:       ${url}`);
    console.log(`  ➜ Storage:   ${PROVIDER}`);
    console.log(`  ➜ Data:      ${DATA_DIR}`);
    console.log(`  ➜ Token:     ${agent.token}`);
    console.log('    (paste it in "Sync with computer" if you open the app from another address)');
    console.log('');
    agent.pairs.forEach(p => { p.status = 'idle'; p.uploaded = 0; p.downloaded = 0; p.errors = 0; if (p.enabled !== false) startPair(p); else p.status = 'stopped'; });
    if (process.env.DM_OPEN_BROWSER !== '0' && !process.argv.includes('--no-browser')) {
        const cmd = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
        try { spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true }).on('error', () => { }).unref(); } catch (e) { /* headless */ }
    }
});
server.on('error', e => {
    if (e.code === 'EADDRINUSE') console.error(`✖ Port ${PORT} is busy. Is the agent already running? Set DM_PORT to use another port.`);
    else console.error(e);
    process.exit(1);
});
function shutdown() {
    log('Stopping…');
    agent.pairs.forEach(p => { stopPair(p, true); if (p.manifest) saveManifest(p); });
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
