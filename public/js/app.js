/*!
 * Delad Mapp Online · app.js
 * © 2026 Vinicio Atiencia
 *
 * Main application: folders, files, uploads, trash, search, rendering and UI.
 * Data model (compatible with v2):
 *   folders/{key}            { name, parent, icon, color, order, system, createdAt }
 *   custom_folders/{id}      v2 folders (imported automatically, kept in sync)
 *   shared_files/{key}/{id}  { filename, size, url, downloadUrl, type, date,
 *                              uploadedBy, folder, provider, cloudinaryId?,
 *                              storagePath?, favorite, tags, deletedAt, history }
 */
(function () {
    'use strict';
    const C = window.DM_CONFIG;
    const D = window.DM;
    const S = window.DMStorage;
    const { $, $$, escapeHtml, highlight, formatSize, formatNumber, relativeTime, formatDate, debounce, sleep, getExt,
        validateName, normalizeName, slugify, safeUrl, uid, initials, TAG_COLORS, colorFromString, colorVar, isTypingTarget,
        announce, copyText, CATEGORIES, categoryOf, categoryLabel, fileIcon, fileColor, previewKind, state, bus, Prefs,
        defaultFilters, errorCode, handleError, RETRYABLE_CODES, CRITICAL_CODES, Toast, undoToast, Modal, trapFocus, toMs, DAY_MS, MOD_LABEL } = D;
    const t = (k, p) => window.I18n.t(k, p);
    const plural = (key, count) => t(key, { count, n: formatNumber(count) });

    /* =====================================================================
       FIREBASE + AUTH
       ===================================================================== */
    firebase.initializeApp(window.DM_FIREBASE_CONFIG);
    const database = firebase.database();
    window.database = database; // backwards compatibility for external scripts
    const auth = typeof firebase.auth === 'function' ? firebase.auth() : null;
    const TS = () => firebase.database.ServerValue.TIMESTAMP;

    const Auth = {
        init() {
            if (!C.USE_ANONYMOUS_AUTH || !auth) return Promise.resolve();
            const attempt = auth.signInAnonymously()
                .then(cred => { state.user.uid = cred.user && cred.user.uid; })
                .catch(e => console.warn('[Auth] anonymous sign-in unavailable:', e.code));
            return Promise.race([attempt, sleep(C.AUTH_TIMEOUT_MS)]);
        }
    };
    function displayName() { return (window.DMUser && window.DMUser.fullName()) || t('user.guest'); }

    /* =====================================================================
       NETWORK
       ===================================================================== */
    const Network = {
        init() {
            window.addEventListener('online', () => {
                state.online = true; this.update(); database.goOnline();
                Toast.success(t('network.restored'));
                Upload.retryAll({ auto: true });
            });
            window.addEventListener('offline', () => { state.online = false; this.update(); });
            database.ref('.info/connected').on('value', snap => {
                state.dbConnected = !!snap.val();
                this.update();
                if (state.dbConnected) Presence.announce();
            });
            $('#offlineRetryBtn').addEventListener('click', () => {
                database.goOffline(); database.goOnline();
                if (navigator.onLine) { state.online = true; Upload.retryAll({ auto: true }); }
                this.update();
            });
            this.update();
        },
        update() {
            $('#offlineBanner').hidden = state.online;
            const el = $('#connStatus');
            el.classList.toggle('ok', state.online && state.dbConnected);
            el.classList.toggle('off', !state.online);
            $('#connText').textContent = !state.online ? t('network.offline') : (state.dbConnected ? t('network.synced') : t('network.connecting'));
        }
    };

    /* =====================================================================
       PRESENCE
       ===================================================================== */
    const Presence = {
        ref: null, users: [],
        init() {
            const root = database.ref('presence');
            this.ref = root.push();
            this.announce();
            root.on('value', snap => {
                const users = [];
                snap.forEach(c => {
                    const v = c.val();
                    users.push(v && typeof v === 'object' ? { id: c.key, name: String(v.name || t('user.anonymous')).slice(0, 40) } : { id: c.key, name: t('user.anonymous') });
                });
                this.users = users;
                this.render();
            }, err => handleError(err, t('ctx.presence'), { silent: true }));
        },
        announce() {
            if (!this.ref) return;
            this.ref.onDisconnect().remove();
            this.ref.set({ name: displayName(), lang: window.I18n.lang, since: TS() }).catch(e => handleError(e, t('ctx.presence'), { silent: true }));
        },
        render() {
            const users = this.users;
            const n = Math.max(1, users.length);
            $('#onlineUsers').textContent = n;
            $('#onlineLabel').textContent = t('presence.online', { count: n });
            $('#userCount').title = users.map(u => u.name + (this.ref && u.id === this.ref.key ? ` (${t('presence.you')})` : '')).join('\n');
            $('#presenceAvatars').innerHTML = users.slice(0, 4).map(u =>
                `<span class="avatar" style="background:${colorVar(colorFromString(u.name))}" title="${escapeHtml(u.name)}">${escapeHtml(initials(u.name))}</span>`
            ).join('') + (users.length > 4 ? `<span class="avatar more">+${users.length - 4}</span>` : '');
        }
    };

    /* =====================================================================
       FOLDERS (hierarchy in folders/, v2 import, duplicate detection)
       ===================================================================== */
    const FOLDER_ICONS = ['fa-folder', 'fa-file-lines', 'fa-image', 'fa-film', 'fa-compass-drafting', 'fa-map-location-dot', 'fa-ruler-combined', 'fa-helmet-safety',
        'fa-briefcase', 'fa-box-archive', 'fa-users', 'fa-star', 'fa-building', 'fa-road', 'fa-satellite-dish', 'fa-camera'];
    const SYSTEM_FOLDERS = {
        general: { icon: 'fa-folder', color: 'blue', order: 0 },
        documentos: { icon: 'fa-file-lines', color: 'cyan', order: 1 },
        imagenes: { icon: 'fa-image', color: 'pink', order: 2 },
        videos: { icon: 'fa-film', color: 'violet', order: 3 },
        otros: { icon: 'fa-box-archive', color: 'amber', order: 4 }
    };
    function validKey(k) { return /^[A-Za-z0-9_\-]{1,80}$/.test(String(k || '')); }
    function sanitizeFolder(key, raw) {
        const f = raw && typeof raw === 'object' ? raw : {};
        const sys = SYSTEM_FOLDERS[key];
        return {
            name: String(f.name || f.displayName || key).slice(0, 60),
            parent: typeof f.parent === 'string' && f.parent ? f.parent : null,
            icon: /^fa-[a-z0-9-]+$/.test(f.icon || '') ? f.icon : (sys ? sys.icon : 'fa-folder'),
            color: TAG_COLORS.includes(f.color) || /^#[0-9a-f]{3,8}$/i.test(f.color || '') ? f.color : (sys ? sys.color : 'blue'),
            order: Number.isFinite(f.order) ? f.order : (sys ? sys.order : 99),
            system: !!sys,
            renamed: !!f.renamed,
            createdAt: Number(f.createdAt) || toMs(f.createdAt) || 0
        };
    }
    const Folders = {
        seeded: false,
        init() {
            database.ref('custom_folders').on('value', snap => {
                state.legacyFolders = snap.val() || {};
                Migration.importLegacyFolders();
            }, err => handleError(err, t('ctx.loadFolders'), { silent: true }));
            database.ref('folders').on('value', snap => {
                const v = snap.val();
                const out = {};
                if (!v) {
                    if (!this.seeded) {
                        this.seeded = true;
                        const now = Date.now(), upd = {};
                        Object.entries(SYSTEM_FOLDERS).forEach(([k, f]) => { upd[k] = { ...f, name: k, parent: null, system: true, createdAt: now }; });
                        database.ref('folders').update(upd).catch(e => handleError(e, t('ctx.createDefaults')));
                    }
                    Object.keys(SYSTEM_FOLDERS).forEach(k => { out[k] = sanitizeFolder(k, SYSTEM_FOLDERS[k]); });
                } else {
                    Object.keys(v).forEach(k => { if (validKey(k)) out[k] = sanitizeFolder(k, v[k]); });
                    Object.keys(out).forEach(k => {
                        if (out[k].parent && (!out[out[k].parent] || out[k].parent === k || this.isAncestor(k, out[k].parent, out))) out[k].parent = null;
                    });
                }
                state.folders = out;
                state.foldersLoaded = true;
                if (state.pendingFolder && out[state.pendingFolder]) {
                    const k = state.pendingFolder; state.pendingFolder = null; switchFolder(k);
                } else if (!out[state.currentFolder]) {
                    const fb = out.general ? 'general' : Object.keys(out)[0];
                    if (fb) switchFolder(fb, { silent: true });
                }
                Migration.importLegacyFolders();
                Migration.checkOrphans();
                bus.emit('folders:changed');
            }, err => handleError(err, t('ctx.loadFolders')));
        },
        isAncestor(ancestor, key, map = state.folders) {
            let k = key, guard = 0;
            while (k && map[k] && guard++ < 50) { if (map[k].parent === ancestor) return true; k = map[k].parent; }
            return false;
        },
        children(parent) {
            return Object.entries(state.folders)
                .filter(([, f]) => (f.parent || null) === (parent || null))
                .sort((a, b) => (a[1].order - b[1].order) || this.name(a[0]).localeCompare(this.name(b[0]), window.I18n.locale));
        },
        path(key) {
            const out = []; let k = key, guard = 0;
            while (k && state.folders[k] && guard++ < 50) { out.unshift(k); k = state.folders[k].parent; }
            return out;
        },
        name(key) {
            const f = state.folders[key];
            if (!f) return key;
            if (f.system && !f.renamed) return t('folder.sys.' + key);
            return f.name;
        },
        /** All names a folder is known by (all languages) for duplicate detection. */
        aliases(key) {
            const f = state.folders[key];
            const set = new Set([normalizeName(this.name(key)), normalizeName(f && f.name), normalizeName(key)]);
            if (f && f.system) C.LANGS.forEach(l => { const v = (window.DM_LOCALES[l] || {})['folder.sys.' + key]; if (v) set.add(normalizeName(v)); });
            set.delete('');
            return set;
        },
        descendants(key) {
            const out = [];
            const walk = k => this.children(k).forEach(([ck]) => { out.push(ck); walk(ck); });
            walk(key);
            return out;
        },
        flat(excludeKey = null) {
            const out = [];
            const walk = (parent, depth) => this.children(parent).forEach(([k, f]) => {
                if (excludeKey && (k === excludeKey || this.isAncestor(excludeKey, k))) return;
                out.push({ key: k, depth, ...f, label: this.name(k) });
                walk(k, depth + 1);
            });
            walk(null, 0);
            return out;
        },
        legacyIdsFor(key) { return Object.keys(state.legacyFolders).filter(id => state.legacyFolders[id] && state.legacyFolders[id].name === key); },
        formHtml(fid, { name = '', parent = null, icon = 'fa-folder', color = 'blue', showParent = true, exclude = null } = {}) {
            const opts = [`<option value="">${escapeHtml(t('folder.root'))}</option>`].concat(
                this.flat(exclude).map(f => `<option value="${escapeHtml(f.key)}" ${f.key === parent ? 'selected' : ''}>${'  '.repeat(f.depth)}${escapeHtml(f.label)}</option>`)
            ).join('');
            const colorIsHex = !TAG_COLORS.includes(color);
            return `
              <div class="field"><label class="field-label" for="${fid}-n">${escapeHtml(t('folder.form.name'))}</label>
                <input class="input" id="${fid}-n" maxlength="40" autocomplete="off" value="${escapeHtml(name)}" placeholder="${escapeHtml(t('folder.form.placeholder'))}" aria-describedby="${fid}-e">
                <p class="field-error" id="${fid}-e" role="alert"></p></div>
              ${showParent ? `<div class="field"><label class="field-label" for="${fid}-p">${escapeHtml(t('folder.form.location'))}</label><select class="select" id="${fid}-p">${opts}</select></div>` : ''}
              <fieldset class="field"><legend>${escapeHtml(t('folder.form.icon'))}</legend><div class="icon-choices">
                ${FOLDER_ICONS.concat(FOLDER_ICONS.includes(icon) ? [] : [icon]).map(ic => `<label class="icon-choice"><input type="radio" name="${fid}-i" value="${ic}" ${ic === icon ? 'checked' : ''} aria-label="${ic.replace('fa-', '')}"><span><i class="fa-solid ${ic}" aria-hidden="true"></i></span></label>`).join('')}
              </div></fieldset>
              <fieldset class="field"><legend>${escapeHtml(t('folder.form.color'))}</legend><div class="swatches">
                ${TAG_COLORS.map(c => `<label class="swatch"><input type="radio" name="${fid}-c" value="${c}" ${c === color ? 'checked' : ''} aria-label="${escapeHtml(t('color.' + c))}"><span style="--sw:var(--tag-${c})"></span></label>`).join('')}
                ${colorIsHex ? `<label class="swatch"><input type="radio" name="${fid}-c" value="${escapeHtml(color)}" checked aria-label="${escapeHtml(color)}"><span style="--sw:${escapeHtml(color)}"></span></label>` : ''}
              </div></fieldset>`;
        },
        readForm(dlg, fid, showParent = true) {
            return {
                name: dlg.querySelector(`#${fid}-n`).value.trim(),
                parent: showParent ? (dlg.querySelector(`#${fid}-p`).value || null) : undefined,
                icon: dlg.querySelector(`input[name="${fid}-i"]:checked`).value,
                color: dlg.querySelector(`input[name="${fid}-c"]:checked`).value
            };
        },
        nameTaken(name, parent, exceptKey = null) {
            const n = normalizeName(name);
            return this.children(parent).some(([k]) => k !== exceptKey && this.aliases(k).has(n));
        },
        async create(defaultParent = null) {
            const fid = uid();
            const result = await Modal.open({
                title: defaultParent ? t('folder.newSubIn', { name: this.name(defaultParent) }) : t('folder.new'),
                body: this.formHtml(fid, { parent: defaultParent }), size: 'sm',
                actions: [
                    { label: t('common.cancel'), value: null },
                    {
                        label: t('folder.create'), variant: 'primary', primary: true, icon: 'fa-folder-plus',
                        handler: dlg => {
                            const r = this.readForm(dlg, fid);
                            let err = validateName(r.name, { max: 40 });
                            if (!err && this.nameTaken(r.name, r.parent)) err = t('folder.exists');
                            if (err) { dlg.querySelector(`#${fid}-e`).textContent = err; dlg.querySelector(`#${fid}-n`).focus(); return false; }
                            return r;
                        }
                    }
                ]
            });
            if (!result) return;
            const key = `${slugify(result.name)}_${Date.now().toString(36)}`;
            const updates = { [`folders/${key}`]: { ...result, order: 99, createdAt: TS(), createdBy: displayName() } };
            if (C.LEGACY_FOLDER_SYNC && !result.parent) {
                updates[`custom_folders/${key}`] = { name: key, displayName: result.name, icon: result.icon, color: TAG_COLORS.includes(result.color) ? getComputedStyle(document.documentElement).getPropertyValue(`--tag-${result.color}`).trim() : result.color, createdAt: new Date().toISOString() };
            }
            try {
                await database.ref().update(updates);
                if (result.parent) state.expanded[result.parent] = true;
                switchFolder(key);
                Toast.success(t('folder.created', { name: result.name }));
            } catch (e) { handleError(e, t('ctx.createFolder')); }
        },
        async edit(key) {
            const f = state.folders[key];
            if (!f) return;
            const fid = uid();
            const result = await Modal.open({
                title: t('folder.edit'), size: 'sm',
                body: this.formHtml(fid, { name: this.name(key), icon: f.icon, color: f.color, showParent: false }),
                actions: [
                    { label: t('common.cancel'), value: null },
                    {
                        label: t('common.save'), variant: 'primary', primary: true, icon: 'fa-floppy-disk',
                        handler: dlg => {
                            const r = this.readForm(dlg, fid, false);
                            let err = validateName(r.name, { max: 40 });
                            if (!err && this.nameTaken(r.name, f.parent, key)) err = t('folder.exists');
                            if (err) { dlg.querySelector(`#${fid}-e`).textContent = err; return false; }
                            return r;
                        }
                    }
                ]
            });
            if (!result) return;
            const nameChanged = result.name !== this.name(key);
            const upd = { [`folders/${key}/icon`]: result.icon, [`folders/${key}/color`]: result.color };
            if (nameChanged) { upd[`folders/${key}/name`] = result.name; if (f.system) upd[`folders/${key}/renamed`] = true; }
            this.legacyIdsFor(key).forEach(id => { upd[`custom_folders/${id}/displayName`] = result.name; upd[`custom_folders/${id}/icon`] = result.icon; });
            try { await database.ref().update(upd); Toast.success(t('folder.updated')); }
            catch (e) { handleError(e, t('ctx.editFolder')); }
        },
        async remove(key) {
            if (key === 'general') { Toast.warning(t('folder.cantDeleteGeneral')); return; }
            const keys = [key, ...this.descendants(key)];
            const files = state.allFiles.filter(f => keys.includes(f._fk) && !f.deletedAt);
            const ok = await Modal.confirm(
                keys.length > 1 ? t('folder.deleteWithSubs', { name: this.name(key), count: keys.length - 1 }) : t('folder.deleteConfirm', { name: this.name(key) }),
                { title: t('folder.delete'), confirmLabel: t('common.delete'), danger: true, detail: files.length ? t('folder.deleteFilesToTrash', { count: files.length, days: C.TRASH_DAYS }) : '' }
            );
            if (!ok) return;
            const updates = {}, now = Date.now();
            keys.forEach(k => { Migration.removed.add(k); updates[`folders/${k}`] = null; this.legacyIdsFor(k).forEach(id => { updates[`custom_folders/${id}`] = null; }); });
            files.forEach(f => { updates[`${Files.path(f)}/deletedAt`] = now; updates[`${Files.path(f)}/deletedBy`] = displayName(); });
            try {
                await database.ref().update(updates);
                if (keys.includes(state.currentFolder)) switchFolder('general');
                Toast.success(t('folder.deleted'));
            } catch (e) { handleError(e, t('ctx.deleteFolder')); }
        },
        async pick(title, exclude = null) {
            const list = this.flat();
            const name = 'p' + uid();
            const firstOk = list.findIndex(x => x.key !== exclude);
            const body = `<div class="folder-pick" role="radiogroup" aria-label="${escapeHtml(t('folder.destination'))}">${list.map((f, i) =>
                `<label style="--depth:${f.depth};--fc:${colorVar(f.color)}"><input type="radio" name="${name}" value="${escapeHtml(f.key)}" ${i === firstOk ? 'checked' : ''} ${f.key === exclude ? 'disabled' : ''}><i class="fa-solid ${f.icon}" aria-hidden="true"></i> ${escapeHtml(f.label)}${f.key === exclude ? ` <small>(${escapeHtml(t('folder.current'))})</small>` : ''}</label>`
            ).join('')}</div>`;
            return Modal.open({
                title, body, size: 'sm',
                actions: [
                    { label: t('common.cancel'), value: null },
                    { label: t('folder.moveHere'), variant: 'primary', primary: true, handler: dlg => { const c = dlg.querySelector(`input[name="${name}"]:checked`); return c ? c.value : false; } }
                ]
            });
        },
        /** Groups of duplicated folders (same parent + same name in any language). */
        duplicates() {
            const groups = [];
            const seen = new Set();
            const keys = Object.keys(state.folders);
            keys.forEach(a => {
                if (seen.has(a)) return;
                const pa = state.folders[a].parent || null;
                const al = this.aliases(a);
                const group = [a];
                keys.forEach(b => {
                    if (b === a || seen.has(b) || (state.folders[b].parent || null) !== pa) return;
                    const bl = this.aliases(b);
                    if ([...bl].some(x => al.has(x))) group.push(b);
                });
                if (group.length > 1) { group.forEach(k => seen.add(k)); groups.push(group); }
            });
            const counts = state.index ? state.index.folderCounts : {};
            return groups.map(g => {
                const sorted = g.slice().sort((x, y) =>
                    (state.folders[y].system - state.folders[x].system) || ((counts[y] || 0) - (counts[x] || 0)) || (state.folders[x].createdAt - state.folders[y].createdAt));
                return { keep: sorted[0], merge: sorted.slice(1) };
            });
        },
        async mergeDuplicates() {
            const groups = this.duplicates();
            if (!groups.length) { Toast.info(t('dup.none')); return; }
            const list = groups.map(g => `<li><strong>${escapeHtml(this.name(g.keep))}</strong> ← ${g.merge.map(k => escapeHtml(`${this.name(k)} (${k})`)).join(', ')}</li>`).join('');
            const ok = await Modal.open({
                title: t('dup.title'), size: 'md',
                body: `<p>${escapeHtml(t('dup.explain'))}</p><ul class="dup-list">${list}</ul><p class="field-hint">${escapeHtml(t('dup.safe'))}</p>`,
                actions: [{ label: t('common.cancel'), value: false }, { label: t('dup.mergeBtn'), value: true, variant: 'primary', primary: true, icon: 'fa-code-merge' }]
            });
            if (!ok) return;
            const updates = {};
            let moved = 0;
            groups.forEach(g => g.merge.forEach(dup => {
                state.allFiles.filter(f => f._fk === dup).forEach(f => {
                    const rec = toRecord(f);
                    rec.folder = g.keep;
                    updates[`shared_files/${g.keep}/${f.id}`] = rec;
                    updates[Files.path(f)] = null;
                    moved++;
                });
                this.children(dup).forEach(([ck]) => { updates[`folders/${ck}/parent`] = g.keep; });
                updates[`folders/${dup}`] = null;
                Migration.removed.add(dup);
                this.legacyIdsFor(dup).forEach(id => { updates[`custom_folders/${id}`] = null; });
                if (state.currentFolder === dup) state.currentFolder = g.keep;
            }));
            try {
                await database.ref().update(updates);
                Files.subscribeFolder(state.currentFolder);
                Toast.success(t('dup.done', { count: groups.reduce((s, g) => s + g.merge.length, 0), files: moved }));
            } catch (e) { handleError(e, t('dup.title')); }
        }
    };

    /* =====================================================================
       FILES DATA
       ===================================================================== */
    function normalizeTags(tags) {
        const arr = Array.isArray(tags) ? tags : (tags && typeof tags === 'object' ? Object.values(tags) : []);
        return arr.filter(x => x && x.name).slice(0, C.MAX_TAGS).map(x => ({ name: String(x.name).slice(0, 20), color: x.color || 'slate' }));
    }
    function normalizeFile(id, fk, raw) {
        const filename = String(raw.filename || raw.name || 'file');
        return {
            ...raw, id, _fk: fk, filename,
            size: Number(raw.size) || 0,
            dateMs: toMs(raw.date),
            deletedAt: raw.deletedAt ? (Number(raw.deletedAt) || toMs(raw.deletedAt)) : null,
            favorite: !!raw.favorite,
            tags: normalizeTags(raw.tags),
            provider: raw.provider || (raw.storagePath ? 'firebase' : 'cloudinary'),
            category: categoryOf(filename)
        };
    }
    function isValidRecord(raw) { return raw && typeof raw === 'object' && (raw.filename || raw.url); }
    function toRecord(file) { const { id, _fk, dateMs, category, ...rest } = file; return rest; }
    const Files = {
        folderRef: null, folderHandler: null,
        initAll() {
            database.ref('shared_files').on('value', snap => {
                const v = snap.val() || {};
                const all = [];
                Object.keys(v).forEach(fk => {
                    const group = v[fk];
                    if (!group || typeof group !== 'object') return;
                    Object.keys(group).forEach(id => { if (isValidRecord(group[id])) all.push(normalizeFile(id, fk, group[id])); });
                });
                state.allFiles = all;
                state.filesLoaded = true;
                Trash.purgeExpired();
                Migration.checkOrphans();
                pruneSelection();
                bus.emit('files:changed');
            }, err => handleError(err, t('ctx.loadFiles')));
        },
        /** Active folder listener: ALWAYS off() the previous one first. */
        subscribeFolder(folder) {
            if (this.folderRef && this.folderHandler) this.folderRef.off('value', this.folderHandler);
            this.folderRef = database.ref(`shared_files/${folder}`);
            this.folderHandler = snap => {
                const v = snap.val() || {};
                state.folderFiles = Object.keys(v).filter(id => isValidRecord(v[id])).map(id => normalizeFile(id, folder, v[id]));
                bus.emit('files:changed');
            };
            this.folderRef.on('value', this.folderHandler, err => handleError(err, t('ctx.loadFolder')));
        },
        byId(id) { return state.allFiles.find(f => f.id === id) || state.folderFiles.find(f => f.id === id) || null; },
        path(file) { return `shared_files/${file._fk}/${file.id}`; },
        ref(file) { return database.ref(this.path(file)); },
        usedBytes() { return state.allFiles.reduce((s, f) => s + (f.provider === 'firebase' ? f.size : 0), 0); },
        totalBytes() { return state.allFiles.reduce((s, f) => s + f.size, 0); }
    };
    function logActivity(file, action, detail = '') {
        return Files.ref(file).child('history').push({ action, detail, by: displayName(), at: TS() }).catch(() => { });
    }
    function historyEntry(action, detail = '') {
        return [database.ref().push().key, { action, detail, by: displayName(), at: Date.now() }];
    }

    /* =====================================================================
       MIGRATION (v2 custom_folders + orphaned file groups)
       ===================================================================== */
    const Migration = {
        pending: false,
        removed: new Set(),   // keys deleted/merged in this session: never resurrect them
        importLegacyFolders() {
            if (!state.foldersLoaded || this.pending) return;
            const upd = {};
            Object.values(state.legacyFolders || {}).forEach(item => {
                if (!item || !validKey(item.name) || state.folders[item.name] || this.removed.has(item.name)) return;
                upd[item.name] = { name: String(item.displayName || item.name).slice(0, 60), parent: null, icon: item.icon || 'fa-folder', color: item.color || 'blue', order: 50, createdAt: toMs(item.createdAt) || Date.now(), importedFromV2: true };
            });
            this.write(upd);
        },
        checkOrphans() {
            if (!state.foldersLoaded || !state.filesLoaded || this.pending) return;
            const keys = new Set(state.allFiles.filter(f => !f.deletedAt).map(f => f._fk));
            const upd = {};
            keys.forEach(k => {
                if (!state.folders[k] && validKey(k) && !this.removed.has(k)) upd[k] = { name: k.replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase()), parent: null, icon: 'fa-folder', color: 'slate', order: 50, createdAt: Date.now(), recovered: true };
            });
            this.write(upd);
        },
        written: new Set(),
        write(upd) {
            Object.keys(upd).forEach(k => { if (this.written.has(k)) delete upd[k]; });
            Object.keys(upd).forEach(k => this.written.add(k));
            const n = Object.keys(upd).length;
            if (!n) return;
            this.pending = true;
            database.ref('folders').update(upd)
                .then(() => Toast.info(t('migration.recovered', { count: n })))
                .catch(e => handleError(e, t('ctx.migration'), { silent: true }))
                .finally(() => { this.pending = false; });
        }
    };

    /* =====================================================================
       TRASH (soft delete + automatic purge after N days)
       ===================================================================== */
    async function permanentDelete(f) {
        await S.remove(f);
        await database.ref(Files.path(f)).remove();
    }
    const Trash = {
        running: false,
        daysLeft(f) { return Math.max(0, Math.ceil((f.deletedAt + C.TRASH_DAYS * DAY_MS - Date.now()) / DAY_MS)); },
        purgeExpired() {
            if (this.running || !state.online) return;
            const limit = Date.now() - C.TRASH_DAYS * DAY_MS;
            const expired = state.allFiles.filter(f => f.deletedAt && f.deletedAt < limit);
            if (!expired.length) return;
            this.running = true;
            Promise.allSettled(expired.map(permanentDelete)).then(res => {
                const ok = res.filter(r => r.status === 'fulfilled').length;
                if (ok) Toast.info(t('trash.purged', { count: ok, days: C.TRASH_DAYS }));
            }).finally(() => { this.running = false; });
        }
    };

    /* =====================================================================
       FILE ACTIONS
       ===================================================================== */
    const Actions = {
        files(ids) { return ids.map(id => Files.byId(id)).filter(Boolean); },
        async rename(id) {
            const file = Files.byId(id);
            if (!file || file.deletedAt) return;
            const name = await Modal.prompt({ title: t('file.rename'), label: t('file.newName'), value: file.filename, selectBase: true, validate: v => validateName(v) });
            if (!name || name === file.filename) return;
            if (getExt(name) !== getExt(file.filename)) {
                const ok = await Modal.confirm(t('file.extChange', { from: getExt(file.filename) || '—', to: getExt(name) || '—' }), { title: t('file.extChangeTitle'), confirmLabel: t('file.extChangeConfirm') });
                if (!ok) return;
            }
            const old = file.filename;
            try {
                await Files.ref(file).update({ filename: name, type: getExt(name), renamedAt: Date.now() });
                logActivity(file, 'rename', `${old} → ${name}`);
                S.rename(file, name);
                undoToast(t('file.renamed'), () => {
                    Files.ref(file).update({ filename: old, type: getExt(old) })
                        .then(() => { logActivity(file, 'rename', `${name} → ${old}`); Toast.info(t('file.renameUndone')); })
                        .catch(e => handleError(e, t('common.undo')));
                });
            } catch (e) { handleError(e, t('file.rename')); }
        },
        async softDelete(ids) {
            const files = this.files(ids).filter(f => !f.deletedAt);
            if (!files.length) return;
            const updates = {}, now = Date.now();
            files.forEach(f => { updates[`${Files.path(f)}/deletedAt`] = now; updates[`${Files.path(f)}/deletedBy`] = displayName(); });
            try {
                await database.ref().update(updates);
                files.forEach(f => logActivity(f, 'delete'));
                Selection.clear();
                if (files.some(f => f.id === state.detailsId)) Details.close();
                const restoreIds = files.map(f => f.id);
                undoToast(t('trash.moved', { count: files.length }), () => this.restore(restoreIds, { silent: true }));
            } catch (e) { handleError(e, t('common.delete')); }
        },
        async restore(ids, { silent = false } = {}) {
            const files = this.files(ids).filter(f => f.deletedAt);
            if (!files.length) return;
            const updates = {};
            let moved = 0;
            files.forEach(f => {
                if (state.folders[f._fk]) {
                    updates[`${Files.path(f)}/deletedAt`] = null;
                    updates[`${Files.path(f)}/deletedBy`] = null;
                } else {
                    const rec = toRecord(f);
                    rec.deletedAt = null; rec.deletedBy = null; rec.folder = 'general';
                    const [hk, hv] = historyEntry('restore', Folders.name('general'));
                    rec.history = { ...(rec.history || {}), [hk]: hv };
                    updates[`shared_files/general/${f.id}`] = rec;
                    updates[Files.path(f)] = null;
                    moved++;
                }
            });
            try {
                await database.ref().update(updates);
                files.filter(f => state.folders[f._fk]).forEach(f => logActivity(f, 'restore'));
                Selection.clear();
                Toast.success(silent ? t('trash.undone') : t('trash.restored', { count: files.length }) + (moved ? ' · ' + t('trash.restoredToGeneral', { count: moved }) : ''));
            } catch (e) { handleError(e, t('trash.restore')); }
        },
        async deleteForever(ids) {
            const files = this.files(ids).filter(f => f.deletedAt);
            if (!files.length) return;
            const cloud = files.filter(f => f.provider === 'cloudinary');
            const ok = await Modal.confirm(t('trash.purgeConfirm', { count: files.length }), {
                title: t('trash.purgeTitle'), confirmLabel: t('trash.purgeBtn'), danger: true,
                detail: t('trash.cantUndo') + (cloud.length ? ' ' + t('trash.cloudinaryKept', { count: cloud.length }) : '')
            });
            if (!ok) return;
            const tt = Toast.info(t('trash.deleting', { count: files.length }), { duration: 0 });
            const res = await Promise.allSettled(files.map(permanentDelete));
            tt.dismiss();
            const failed = res.filter(r => r.status === 'rejected');
            Selection.clear();
            if (files.some(f => f.id === state.detailsId)) Details.close();
            if (failed.length) handleError(failed[0].reason, t('trash.someFailed', { count: failed.length }));
            else Toast.success(t('trash.purgedNow', { count: files.length }));
        },
        async emptyTrash() {
            const ids = state.allFiles.filter(f => f.deletedAt).map(f => f.id);
            if (ids.length) await this.deleteForever(ids);
        },
        async toggleFavorite(ids, value) {
            const files = this.files(ids).filter(f => !f.deletedAt);
            if (!files.length) return;
            if (value === undefined) value = !files.every(f => f.favorite);
            const updates = {};
            files.forEach(f => { updates[`${Files.path(f)}/favorite`] = value; });
            try {
                await database.ref().update(updates);
                announce(value ? t('fav.added') : t('fav.removed'));
                if (files.length > 1) Toast.success(value ? t('fav.addedMany', { count: files.length }) : t('fav.removedMany', { count: files.length }));
            } catch (e) { handleError(e, t('fav.title')); }
        },
        async move(ids, target) {
            const files = this.files(ids).filter(f => !f.deletedAt);
            if (!files.length) return;
            if (!target) {
                const single = files.every(f => f._fk === files[0]._fk) ? files[0]._fk : null;
                target = await Folders.pick(t('file.moveTitle', { count: files.length }), single);
                if (!target) return;
            }
            if (!state.folders[target]) return;
            const toMove = files.filter(f => f._fk !== target);
            if (!toMove.length) { Toast.info(t('file.alreadyThere')); return; }
            const updates = {};
            toMove.forEach(f => {
                const rec = toRecord(f);
                rec.folder = target; rec.movedAt = Date.now();
                const [hk, hv] = historyEntry('move', `${Folders.name(f._fk)} → ${Folders.name(target)}`);
                rec.history = { ...(rec.history || {}), [hk]: hv };
                updates[`shared_files/${target}/${f.id}`] = rec;
                updates[Files.path(f)] = null;
            });
            try {
                await database.ref().update(updates);
                Selection.clear();
                Toast.success(t('file.moved', { count: toMove.length, folder: Folders.name(target) }));
            } catch (e) { handleError(e, t('file.move')); }
        },
        async setTags(file, tags) {
            try { await Files.ref(file).update({ tags: tags.length ? tags : null }); }
            catch (e) { handleError(e, t('tags.title')); }
        },
        async bulkTag(ids) {
            const files = this.files(ids).filter(f => !f.deletedAt);
            if (!files.length) return;
            const fid = 't' + uid();
            const existing = allTags();
            const onFiles = [...new Set(files.flatMap(f => f.tags.map(x => x.name)))];
            const body = `
              <fieldset class="field"><legend>${escapeHtml(t('tags.action'))}</legend><div class="segmented">
                <label><input type="radio" name="${fid}-m" value="add" checked><span>${escapeHtml(t('tags.add'))}</span></label>
                <label><input type="radio" name="${fid}-m" value="remove" ${onFiles.length ? '' : 'disabled'}><span>${escapeHtml(t('tags.remove'))}</span></label>
              </div></fieldset>
              <div data-mode="add">
                <div class="field"><label class="field-label" for="${fid}-n">${escapeHtml(t('tags.tag'))}</label>
                  <input class="input" id="${fid}-n" maxlength="20" list="${fid}-l" autocomplete="off" placeholder="${escapeHtml(t('tags.placeholder'))}">
                  <datalist id="${fid}-l">${existing.map(x => `<option value="${escapeHtml(x.name)}">`).join('')}</datalist></div>
                <fieldset class="field"><legend>${escapeHtml(t('folder.form.color'))}</legend><div class="swatches">${TAG_COLORS.map((c, i) => `<label class="swatch"><input type="radio" name="${fid}-c" value="${c}" ${i === 0 ? 'checked' : ''} aria-label="${escapeHtml(t('color.' + c))}"><span style="--sw:var(--tag-${c})"></span></label>`).join('')}</div></fieldset>
                <p class="field-hint">${escapeHtml(t('tags.maxHint', { max: C.MAX_TAGS }))}</p>
              </div>
              <div data-mode="remove" hidden><div class="field"><label class="field-label" for="${fid}-r">${escapeHtml(t('tags.toRemove'))}</label>
                <select class="select" id="${fid}-r">${onFiles.map(n => `<option>${escapeHtml(n)}</option>`).join('')}</select></div></div>
              <p class="field-error" id="${fid}-e" role="alert"></p>`;
            const res = await Modal.open({
                title: t('tags.bulkTitle', { count: files.length }), body, size: 'sm',
                onOpen: dlg => {
                    dlg.querySelectorAll(`input[name="${fid}-m"]`).forEach(r => r.addEventListener('change', () => {
                        const mode = dlg.querySelector(`input[name="${fid}-m"]:checked`).value;
                        dlg.querySelector('[data-mode="add"]').hidden = mode !== 'add';
                        dlg.querySelector('[data-mode="remove"]').hidden = mode !== 'remove';
                    }));
                    dlg.querySelector(`#${fid}-n`).addEventListener('input', e => {
                        const ex = existing.find(x => x.name.toLowerCase() === e.target.value.trim().toLowerCase());
                        if (ex && TAG_COLORS.includes(ex.color)) dlg.querySelector(`input[name="${fid}-c"][value="${ex.color}"]`).checked = true;
                    });
                },
                actions: [
                    { label: t('common.cancel'), value: null },
                    {
                        label: t('common.apply'), variant: 'primary', primary: true, handler: dlg => {
                            const mode = dlg.querySelector(`input[name="${fid}-m"]:checked`).value;
                            if (mode === 'remove') return { mode, name: dlg.querySelector(`#${fid}-r`).value };
                            const name = dlg.querySelector(`#${fid}-n`).value.trim();
                            if (!name || name.length > 20) { dlg.querySelector(`#${fid}-e`).textContent = t('tags.invalid'); return false; }
                            return { mode, name, color: dlg.querySelector(`input[name="${fid}-c"]:checked`).value };
                        }
                    }
                ]
            });
            if (!res) return;
            const updates = {};
            let skipped = 0, changed = 0;
            files.forEach(f => {
                let tags = f.tags.slice();
                const has = tags.some(x => x.name.toLowerCase() === res.name.toLowerCase());
                if (res.mode === 'add') {
                    if (has) return;
                    if (tags.length >= C.MAX_TAGS) { skipped++; return; }
                    tags.push({ name: res.name, color: res.color });
                } else {
                    if (!has) return;
                    tags = tags.filter(x => x.name.toLowerCase() !== res.name.toLowerCase());
                }
                updates[`${Files.path(f)}/tags`] = tags.length ? tags : null;
                changed++;
            });
            if (!changed) { Toast.info(skipped ? t('tags.noneSkipped', { count: skipped, max: C.MAX_TAGS }) : t('tags.noChange')); return; }
            try {
                await database.ref().update(updates);
                Toast.success(t(res.mode === 'add' ? 'tags.addedTo' : 'tags.removedFrom', { name: res.name, count: changed }) + (skipped ? ' · ' + t('tags.skipped', { count: skipped }) : ''));
            } catch (e) { handleError(e, t('tags.title')); }
        },
        async copyLink(id, btn) {
            const file = Files.byId(id);
            const url = file && safeUrl(file.url);
            if (!url) { handleError({ code: 'app/no-url' }); return; }
            if (!(await copyText(url))) { handleError({ code: 'clipboard' }); return; }
            Toast.success(t('file.linkCopied'));
            if (btn) {
                const span = btn.querySelector('span');
                if (span) { const prev = span.textContent; span.textContent = t('common.copied'); setTimeout(() => { span.textContent = prev; }, 1600); }
            }
        },
        async download(ids) {
            const files = this.files(ids);
            if (!files.length) return;
            if (files.length === 1) { S.download(files[0]).catch(e => handleError(e, t('file.download'))); return; }
            const tt = Toast.info(t('download.many', { i: 0, count: files.length }), { duration: 0 });
            for (let i = 0; i < files.length; i++) {
                tt.update(t('download.manyItem', { i: i + 1, count: files.length, name: files[i].filename }));
                try { await S.download(files[i], { silent: true }); } catch (e) { /* continue */ }
                await sleep(400);
            }
            tt.dismiss();
            Toast.success(t('download.manyDone', { count: files.length }));
        },
        preview(id) {
            const f = Files.byId(id);
            if (!f) return;
            const kind = previewKind(f.filename);
            const url = safeUrl(f.url);
            if (!kind || !url) { Toast.info(t('preview.unavailable')); S.download(f); return; }
            const u = escapeHtml(url), n = escapeHtml(f.filename);
            const media = {
                image: `<img class="preview-media" src="${u}" alt="${n}">`,
                video: `<video class="preview-media" src="${u}" controls autoplay playsinline></video>`,
                audio: `<audio src="${u}" controls autoplay style="width:100%"></audio>`,
                pdf: `<iframe class="preview-frame" src="${u}" title="${escapeHtml(t('preview.of', { name: f.filename }))}"></iframe>`,
                text: `<pre class="preview-text" data-text-preview>${escapeHtml(t('common.loading'))}</pre>`
            }[kind];
            Modal.open({
                title: f.filename, body: media, size: 'xl',
                onOpen: async dlg => {
                    const pre = dlg.querySelector('[data-text-preview]');
                    if (!pre) return;
                    try {
                        const res = await fetch(url);
                        const txt = await res.text();
                        pre.textContent = txt.length > 200000 ? txt.slice(0, 200000) + '\n…' : txt;
                    } catch (e) { pre.textContent = t('preview.textFailed'); }
                },
                actions: [
                    { label: t('file.copyLink'), icon: 'fa-link', handler: () => { this.copyLink(f.id); return false; } },
                    { label: t('file.download'), icon: 'fa-download', variant: 'primary', handler: () => { S.download(f); return false; } }
                ]
            });
        }
    };

    /* =====================================================================
       SECURITY (content inspection + SHA-256 fingerprint)
       ===================================================================== */
    const Security = {
        HASH_MAX_BYTES: 300 * 1024 * 1024,
        /** Blocks executables disguised with another extension (e.g. "plano.dwg" that is really an .exe). */
        async inspect(file) {
            try {
                const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
                const isPE = head[0] === 0x4d && head[1] === 0x5a;                                   // "MZ"
                const isELF = head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46;
                const isMachO = (head[0] === 0xcf || head[0] === 0xce) && head[1] === 0xfa && head[2] === 0xed && head[3] === 0xfe;
                if (isPE || isELF || isMachO) return t('security.disguisedExe');
            } catch (e) { /* unreadable: let the upload decide */ }
            if (/\.(exe|scr|bat|cmd|js|vbs|ps1)\.[a-z0-9]{1,5}$/i.test(file.name) || /\.[a-z0-9]{2,5}\.(exe|scr|com|pif)$/i.test(file.name)) return t('security.doubleExt');
            return null;
        },
        async sha256(blob) {
            if (!window.crypto || !crypto.subtle || blob.size > this.HASH_MAX_BYTES) return null;
            try {
                const buf = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
                return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
            } catch (e) { return null; }
        }
    };

    /* =====================================================================
       UPLOAD QUEUE (sequential, per-file state, cancel, retry)
       ===================================================================== */
    function validateUpload(file, pendingBytes) {
        const ext = getExt(file.name);
        if (C.BLOCKED_EXT.includes(ext)) return t('upload.blocked', { ext });
        if (file.size === 0) return t('upload.empty');
        const max = S.maxBytesFor(file);
        if (file.size > max) return S.provider === 'cloudinary' ? t('upload.tooLargeCloudinary', { max: formatSize(max) }) : t('upload.tooLarge', { max: formatSize(max) });
        if (S.provider === 'firebase' && Files.usedBytes() + pendingBytes + file.size > C.QUOTA_BYTES) return t('upload.noQuota');
        return null;
    }
    const Upload = {
        progressRaf: null,
        async enqueue(fileList, folder = state.currentFolder) {
            const files = Array.from(fileList || []);
            if (!files.length) return;
            if (!state.folders[folder]) folder = 'general';
            let added = 0;
            let pending = state.queue.filter(q => ['queued', 'uploading'].includes(q.status)).reduce((s, q) => s + q.size, 0);
            for (const f of files) {
                const err = validateUpload(f, pending) || await Security.inspect(f);
                if (err) { Toast.warning(`«${f.name}»: ${err}`); continue; }
                pending += f.size;
                state.queue.push({ qid: uid(), file: f, name: f.name, size: f.size, folder, status: 'queued', progress: 0, transferred: 0, cancel: null, error: null, retryable: false });
                added++;
            }
            if (!added) return;
            Toast.info(t('upload.queued', { count: added, folder: Folders.name(folder) }), { action: { label: t('upload.viewQueue'), fn: () => QueuePanel.open() } });
            bus.emit('queue:changed');
            this.next();
        },
        next() {
            if (state.queue.some(q => q.status === 'uploading')) return;
            const item = state.queue.find(q => q.status === 'queued');
            if (item) this.start(item);
        },
        async start(item) {
            item.status = 'uploading'; item.error = null; item.progress = 0;
            bus.emit('queue:changed');
            if (item.sha256 === undefined) item.sha256 = await Security.sha256(item.file);
            if (item.status !== 'uploading') return; // canceled while hashing
            let handle;
            try {
                handle = S.upload({
                    file: item.file, folder: item.folder,
                    onProgress: (loaded, total) => { item.transferred = loaded; item.progress = total ? (loaded / total) * 100 : 0; this.scheduleProgress(); }
                });
            } catch (e) { this.fail(item, e); return; }
            item.cancel = handle.cancel;
            bus.emit('queue:changed');
            handle.promise.then(async result => {
                const [hk, hv] = historyEntry('upload');
                const rec = {
                    filename: item.name, size: item.size, url: result.url, downloadUrl: result.downloadUrl,
                    type: getExt(item.name), contentType: item.file.type || result.contentType || 'application/octet-stream',
                    date: new Date().toISOString(), uploadedBy: displayName(), folder: item.folder,
                    provider: result.provider, favorite: false, history: { [hk]: hv }
                };
                if (result.storagePath) rec.storagePath = result.storagePath;
                if (result.cloudinaryId) rec.cloudinaryId = result.cloudinaryId;
                if (item.sha256) rec.sha256 = item.sha256;
                try {
                    const ref = database.ref(`shared_files/${item.folder}`).push();
                    await ref.set(rec);
                    item.status = 'success'; item.progress = 100; item.fileId = ref.key; item.cancel = null; item.file = null;
                    bus.emit('queue:changed');
                    if (!state.queue.some(q => ['queued', 'uploading'].includes(q.status))) {
                        Toast.success(t('upload.done', { count: state.queue.filter(q => q.status === 'success').length }));
                    }
                } catch (e) {
                    S.remove(rec).catch(() => { });
                    this.fail(item, e);
                    return;
                }
                this.next();
            }).catch(err => {
                item.cancel = null;
                if (err && err.code === 'storage/canceled') { item.status = 'canceled'; bus.emit('queue:changed'); this.next(); }
                else this.fail(item, err);
            });
        },
        fail(item, err) {
            item.status = 'error'; item.cancel = null;
            const code = errorCode(err);
            item.retryable = !state.online || RETRYABLE_CODES.has(code);
            item.error = handleError(err, t('upload.failed', { name: item.name }), { level: CRITICAL_CODES.has(code) ? 'modal' : 'toast' });
            bus.emit('queue:changed');
            this.next();
        },
        cancel(qid) {
            const item = state.queue.find(q => q.qid === qid);
            if (!item) return;
            if (item.status === 'uploading' && item.cancel) item.cancel();
            else if (item.status === 'queued' || item.status === 'uploading') { item.status = 'canceled'; bus.emit('queue:changed'); this.next(); }
        },
        retry(qid) {
            const item = state.queue.find(q => q.qid === qid);
            if (!item || !['error', 'canceled'].includes(item.status) || !item.file) return;
            item.status = 'queued'; item.progress = 0; item.error = null;
            bus.emit('queue:changed'); this.next();
        },
        retryAll({ auto = false } = {}) {
            let n = 0;
            state.queue.forEach(q => { if (q.status === 'error' && q.file && (!auto || q.retryable)) { q.status = 'queued'; q.progress = 0; q.error = null; n++; } });
            if (n) { bus.emit('queue:changed'); this.next(); if (!auto) Toast.info(t('upload.retrying', { count: n })); }
        },
        remove(qid) { state.queue = state.queue.filter(q => q.qid !== qid || q.status === 'uploading'); bus.emit('queue:changed'); },
        clearFinished() { state.queue = state.queue.filter(q => ['queued', 'uploading', 'error'].includes(q.status)); bus.emit('queue:changed'); },
        active() { return state.queue.filter(q => ['queued', 'uploading'].includes(q.status)); },
        scheduleProgress() {
            if (this.progressRaf) return;
            this.progressRaf = requestAnimationFrame(() => {
                this.progressRaf = null;
                state.queue.filter(q => q.status === 'uploading').forEach(q => {
                    const pct = Math.round(q.progress);
                    $$(`[data-qid="${q.qid}"] .q-bar span, [data-upload="${q.qid}"] .upload-progress-fill`).forEach(el => { el.style.width = pct + '%'; });
                    $$(`[data-qid="${q.qid}"] .q-pct, [data-upload="${q.qid}"] .upload-pct`).forEach(el => { el.textContent = pct + '%'; });
                    $$(`[data-qid="${q.qid}"] .q-bytes`).forEach(el => { el.textContent = `${formatSize(q.transferred)} / ${formatSize(q.size)}`; });
                });
                renderStatusBar();
            });
        }
    };
    window.addEventListener('beforeunload', e => { if (Upload.active().length) { e.preventDefault(); e.returnValue = ''; } });

    /* =====================================================================
       QUEUE PANEL + STATUS BAR
       ===================================================================== */
    const QueuePanel = {
        open() { $('#queuePanel').hidden = false; $('#queueToggle').setAttribute('aria-expanded', 'true'); renderQueue(); },
        close() { $('#queuePanel').hidden = true; $('#queueToggle').setAttribute('aria-expanded', 'false'); },
        toggle() { $('#queuePanel').hidden ? this.open() : this.close(); },
        isOpen() { return !$('#queuePanel').hidden; }
    };
    const qStatus = s => t('queue.status.' + s);
    function renderQueue() {
        if (!QueuePanel.isOpen()) return;
        const list = $('#queueList');
        if (!state.queue.length) { list.innerHTML = `<li class="queue-empty">${escapeHtml(t('queue.empty'))}</li>`; return; }
        list.innerHTML = state.queue.slice().reverse().map(q => {
            const pct = Math.round(q.progress);
            const nm = escapeHtml(q.name);
            const acts = [];
            if (q.status === 'uploading' || q.status === 'queued') acts.push(`<button class="icon-btn icon-btn-sm danger" data-q="cancel" data-id="${q.qid}" aria-label="${escapeHtml(t('queue.cancelOf', { name: q.name }))}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>`);
            if ((q.status === 'error' || q.status === 'canceled') && q.file) acts.push(`<button class="icon-btn icon-btn-sm" data-q="retry" data-id="${q.qid}" aria-label="${escapeHtml(t('queue.retryOf', { name: q.name }))}"><i class="fa-solid fa-rotate-right" aria-hidden="true"></i></button>`);
            if (q.status !== 'uploading' && q.status !== 'queued') acts.push(`<button class="icon-btn icon-btn-sm" data-q="remove" data-id="${q.qid}" aria-label="${escapeHtml(t('queue.removeFromList'))}"><i class="fa-solid fa-trash-can" aria-hidden="true"></i></button>`);
            return `<li class="queue-item q-status-${q.status}" data-qid="${q.qid}">
                <span class="q-icon" style="--c:${fileColor(q.name)}"><i class="fa-solid ${q.status === 'success' ? 'fa-circle-check' : fileIcon(q.name)}" aria-hidden="true"></i></span>
                <div style="min-width:0">
                  <div class="q-name" title="${nm}">${nm}</div>
                  <div class="q-meta"><span class="q-state">${escapeHtml(qStatus(q.status))}${q.status === 'uploading' ? ' · <span class="q-pct">' + pct + '%</span>' : ''}</span>
                    <span class="q-bytes">${q.status === 'uploading' ? `${formatSize(q.transferred)} / ${formatSize(q.size)}` : formatSize(q.size)}</span>
                    <span><i class="fa-solid fa-folder" aria-hidden="true"></i> ${escapeHtml(Folders.name(q.folder))}</span></div>
                  ${q.status === 'uploading' || q.status === 'queued' ? `<div class="q-bar"><span style="width:${pct}%"></span></div>` : ''}
                  ${q.error ? `<div class="upload-error-msg">${escapeHtml(q.error)}</div>` : ''}
                </div>
                <div class="q-actions">${acts.join('')}</div></li>`;
        }).join('');
    }
    function renderStatusBar() {
        const up = state.queue.find(q => q.status === 'uploading');
        const queued = state.queue.filter(q => q.status === 'queued').length;
        const errors = state.queue.filter(q => q.status === 'error').length;
        let text = t('queue.idle'), pct = 0;
        if (up) { pct = Math.round(up.progress); text = t('queue.uploadingItem', { name: up.name, pct }) + (queued ? ' · ' + t('queue.moreQueued', { count: queued }) : ''); }
        else if (queued) text = t('queue.queuedCount', { count: queued });
        else if (state.queue.some(q => q.status === 'success')) text = t('queue.doneCount', { count: state.queue.filter(q => q.status === 'success').length });
        $('#queueSummary').textContent = text;
        $('#queueMiniFill').style.width = pct + '%';
        $('#errorsBtn').hidden = !errors;
        $('#errorsLabel').textContent = t('queue.errors', { count: errors });
    }

    /* =====================================================================
       SELECTION
       ===================================================================== */
    const Selection = {
        set(ids) { state.selected = new Set(ids); this.changed(); },
        toggle(id) { if (state.selected.has(id)) state.selected.delete(id); else state.selected.add(id); state.lastSelectedId = id; this.changed(); },
        range(id) {
            const a = state.visibleIds.indexOf(state.lastSelectedId), b = state.visibleIds.indexOf(id);
            if (a < 0 || b < 0) { this.toggle(id); return; }
            const [s, e] = a < b ? [a, b] : [b, a];
            state.visibleIds.slice(s, e + 1).forEach(x => state.selected.add(x));
            this.changed();
        },
        single(id) { state.selected = new Set([id]); state.lastSelectedId = id; this.changed(); },
        all() { this.set(state.visibleIds); announce(t('selection.count', { count: state.visibleIds.length })); },
        clear() { if (state.selected.size) this.set([]); },
        ids() { return [...state.selected]; },
        changed() { updateSelectionDOM(); renderSelectionBar(); }
    };
    function pruneSelection() {
        const ids = new Set(state.allFiles.map(f => f.id));
        let changed = false;
        state.selected.forEach(id => { if (!ids.has(id)) { state.selected.delete(id); changed = true; } });
        if (changed) renderSelectionBar();
    }
    function updateSelectionDOM() {
        $$('#fileGrid .file-card[data-id]').forEach(c => {
            const on = state.selected.has(c.dataset.id);
            c.classList.toggle('selected', on);
            const cb = c.querySelector('.checkbox');
            if (cb) cb.checked = on;
        });
        document.body.classList.toggle('has-selection', state.selected.size > 0);
        $('#dropzone').hidden = state.tab !== 'files' || state.selected.size > 0;
    }
    function renderSelectionBar() {
        const n = state.selected.size;
        const bar = $('#selectionBar');
        bar.hidden = n === 0;
        document.body.classList.toggle('has-selection', n > 0);
        $('#dropzone').hidden = state.tab !== 'files' || n > 0;
        if (!n) return;
        $('#selectionCount').textContent = t('selection.count', { count: n });
        const trash = state.tab === 'trash';
        $$('[data-bulk]', bar).forEach(b => {
            const a = b.dataset.bulk;
            b.hidden = trash ? !['restore', 'purge'].includes(a) : ['restore', 'purge'].includes(a);
        });
        const files = Actions.files(Selection.ids());
        const allFav = files.length && files.every(f => f.favorite);
        $('[data-bulk="favorite"] .btn-label', bar).textContent = allFav ? t('fav.remove') : t('fav.title');
    }

    /* =====================================================================
       FILTERS, SEARCH, SORT
       ===================================================================== */
    function hasActiveFilters() {
        const F = state.filters;
        return !!(F.types.length || F.tags.length || F.dateFrom || F.dateTo || F.sizeMin || F.sizeMax || F.uploader);
    }
    function activeFilterCount() {
        const F = state.filters;
        return F.types.length + F.tags.length + (F.dateFrom || F.dateTo ? 1 : 0) + (F.sizeMin || F.sizeMax ? 1 : 0) + (F.uploader ? 1 : 0);
    }
    function baseSet() {
        const live = state.allFiles.filter(f => !f.deletedAt);
        switch (state.tab) {
            case 'files': return state.search ? live : state.folderFiles.filter(f => !f.deletedAt);
            case 'recent': return live.slice().sort((a, b) => b.dateMs - a.dateMs).slice(0, C.RECENT_LIMIT);
            case 'favorites': return live.filter(f => f.favorite);
            case 'trash': return state.allFiles.filter(f => f.deletedAt);
            default: return [];
        }
    }
    function matchesSearch(f, q) {
        if (!q) return true;
        q = q.toLowerCase();
        return f.filename.toLowerCase().includes(q) || f.tags.some(x => x.name.toLowerCase().includes(q)) ||
            String(f.uploadedBy || '').toLowerCase().includes(q) || getExt(f.filename) === q.replace(/^\./, '') ||
            Folders.name(f._fk).toLowerCase().includes(q) || categoryLabel(f.category).toLowerCase().includes(q);
    }
    function applyFilters(list) {
        const F = state.filters;
        const from = F.dateFrom ? Date.parse(F.dateFrom) : null;
        const to = F.dateTo ? Date.parse(F.dateTo) + DAY_MS - 1 : null;
        const min = F.sizeMin !== '' && F.sizeMin != null ? Number(F.sizeMin) * 1048576 : null;
        const max = F.sizeMax !== '' && F.sizeMax != null ? Number(F.sizeMax) * 1048576 : null;
        return list.filter(f =>
            (!F.types.length || F.types.includes(f.category)) &&
            (!F.tags.length || f.tags.some(x => F.tags.includes(x.name.toLowerCase()))) &&
            (from === null || f.dateMs >= from) && (to === null || f.dateMs <= to) &&
            (min === null || f.size >= min) && (max === null || f.size <= max) &&
            (!F.uploader || f.uploadedBy === F.uploader));
    }
    function sortList(list) {
        const loc = window.I18n.locale;
        const cmp = {
            'name-asc': (a, b) => a.filename.localeCompare(b.filename, loc, { numeric: true }),
            'name-desc': (a, b) => b.filename.localeCompare(a.filename, loc, { numeric: true }),
            'date-desc': (a, b) => (state.tab === 'trash' ? b.deletedAt - a.deletedAt : b.dateMs - a.dateMs),
            'date-asc': (a, b) => a.dateMs - b.dateMs,
            'size-desc': (a, b) => b.size - a.size,
            'size-asc': (a, b) => a.size - b.size
        }[state.sort] || ((a, b) => b.dateMs - a.dateMs);
        return list.slice().sort(cmp);
    }
    function getVisibleFiles() {
        let list = baseSet();
        if (state.search) list = list.filter(f => matchesSearch(f, state.search));
        list = applyFilters(list);
        if (state.tab !== 'recent') list = sortList(list);
        return list;
    }
    function allTags() {
        const map = new Map();
        state.allFiles.filter(f => !f.deletedAt).forEach(f => f.tags.forEach(x => {
            const k = x.name.toLowerCase();
            const e = map.get(k) || { name: x.name, color: x.color, count: 0 };
            e.count++; map.set(k, e);
        }));
        return [...map.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, window.I18n.locale));
    }
    function computeIndex() {
        const folderCounts = {};
        state.allFiles.forEach(f => { if (!f.deletedAt) folderCounts[f._fk] = (folderCounts[f._fk] || 0) + 1; });
        let scope = baseSet();
        if (state.search) scope = scope.filter(f => matchesSearch(f, state.search));
        const catCounts = {};
        scope.forEach(f => { catCounts[f.category] = (catCounts[f.category] || 0) + 1; });
        state.index = { folderCounts, catCounts, tags: allTags() };
    }

    /* =====================================================================
       RENDERING (batched with requestAnimationFrame)
       ===================================================================== */
    let renderQueued = false;
    function scheduleRender() {
        if (renderQueued) return;
        renderQueued = true;
        requestAnimationFrame(() => { renderQueued = false; renderAll(); });
    }
    function resolveTheme() {
        if (state.theme === 'auto') return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
        return state.theme === 'light' ? 'light' : 'dark';
    }
    function isMobile() { return window.matchMedia('(max-width: 767px)').matches; }
    function applyPrefsToDOM() {
        const root = document.documentElement;
        root.dataset.theme = resolveTheme();
        root.dataset.density = state.density;
        root.dataset.cardSize = state.cardSize;
        const mobile = isMobile();
        document.body.classList.toggle('sidebar-collapsed', !mobile && !state.sidebarOpen);
        $('#sidebarToggle').setAttribute('aria-expanded', String(mobile ? document.body.classList.contains('sidebar-open') : state.sidebarOpen));
    }
    function renderAll() {
        computeIndex();
        applyPrefsToDOM();
        renderTree();
        renderDuplicateBanner();
        renderQuickFilters();
        renderTypeList();
        renderTagList();
        renderTabs();
        renderHeader();
        renderToolbar();
        renderActiveFilters();
        renderMain();
        renderQuota();
        renderSelectionBar();
        renderStatusBar();
        renderQueue();
        if (state.detailsId) renderDetails();
        bus.emit('rendered');
    }

    /* ---------- Folder tree ---------- */
    function renderTree() {
        const tree = $('#folderTree');
        const hadFocus = tree.contains(document.activeElement);
        const focusKey = hadFocus ? (document.activeElement.closest('.tree-item') || {}).dataset?.folder : null;
        const counts = state.index.folderCounts;
        const build = (parent, level) => Folders.children(parent).map(([key, f]) => {
            const kids = Folders.children(key);
            const expanded = !!state.expanded[key];
            const active = key === state.currentFolder && state.tab === 'files' && !state.search;
            const count = counts[key] || 0;
            const name = Folders.name(key);
            return `<li role="treeitem" class="tree-item${active ? ' active' : ''}" data-folder="${escapeHtml(key)}" aria-level="${level}" aria-selected="${active}" ${kids.length ? `aria-expanded="${expanded}"` : ''} aria-label="${escapeHtml(name)}${count ? ', ' + escapeHtml(plural('count.files', count)) : ''}" tabindex="-1">
                <div class="tree-row" style="--level:${level - 1}">
                  <span class="tree-chevron${kids.length ? '' : ' invisible'}" data-chevron aria-hidden="true"><i class="fa-solid fa-chevron-right"></i></span>
                  <i class="fa-solid ${f.icon} tree-icon" style="--fc:${colorVar(f.color)}" aria-hidden="true"></i>
                  <span class="tree-label">${escapeHtml(name)}</span>
                  ${count ? `<span class="tree-count" aria-hidden="true">${count}</span>` : ''}
                  <button type="button" class="tree-more icon-btn icon-btn-xs" data-folder-menu tabindex="-1" aria-label="${escapeHtml(t('folder.optionsOf', { name }))}"><i class="fa-solid fa-ellipsis" aria-hidden="true"></i></button>
                </div>
                ${kids.length && expanded ? `<ul role="group">${build(key, level + 1)}</ul>` : ''}
              </li>`;
        }).join('');
        tree.innerHTML = state.foldersLoaded ? build(null, 1) : `<li class="side-empty">${escapeHtml(t('common.loading'))}</li>`;
        const items = $$('.tree-item', tree);
        const target = items.find(i => i.dataset.folder === (focusKey || state.currentFolder)) || items[0];
        if (target) target.tabIndex = 0;
        if (hadFocus && target) target.focus();
    }
    function renderDuplicateBanner() {
        const groups = state.foldersLoaded ? Folders.duplicates() : [];
        const n = groups.reduce((s, g) => s + g.merge.length, 0);
        const el = $('#dupBanner');
        el.hidden = !n;
        if (n) $('#dupBannerText').textContent = t('dup.banner', { count: n });
    }

    /* ---------- Quick filters, types, tags ---------- */
    function renderQuickFilters() {
        $$('#quickFilters .chip').forEach(c => {
            const q = c.dataset.quick;
            const on = (q === 'all' && state.tab === 'files' && !hasActiveFilters() && !state.search) ||
                (q === 'recent' && state.tab === 'recent') || (q === 'favorites' && state.tab === 'favorites') || (q === 'trash' && state.tab === 'trash');
            c.setAttribute('aria-pressed', String(on));
        });
    }
    function renderTypeList() {
        const counts = state.index.catCounts;
        $('#typeList').innerHTML = Object.entries(CATEGORIES).map(([k, c]) => {
            const on = state.filters.types.includes(k);
            return `<li><button type="button" data-type="${k}" aria-pressed="${on}" style="--c:var(--cat-${k})"><i class="fa-solid ${c.icon}" aria-hidden="true"></i><span class="label">${escapeHtml(categoryLabel(k))}</span><span class="count">${counts[k] || 0}</span></button></li>`;
        }).join('');
    }
    function renderTagList() {
        const tags = state.index.tags;
        $('#tagList').innerHTML = tags.length ? tags.map(x => {
            const on = state.filters.tags.includes(x.name.toLowerCase());
            return `<li><button type="button" data-tag="${escapeHtml(x.name.toLowerCase())}" aria-pressed="${on}" style="--c:${colorVar(x.color)}"><span class="tag-dot" aria-hidden="true"></span><span class="label">${escapeHtml(x.name)}</span><span class="count">${x.count}</span></button></li>`;
        }).join('') : `<li class="side-empty">${escapeHtml(t('tags.sidebarEmpty', { max: C.MAX_TAGS }))}</li>`;
    }

    /* ---------- Tabs ---------- */
    function renderTabs() {
        const live = state.allFiles.filter(f => !f.deletedAt);
        const badges = {
            files: state.folderFiles.filter(f => !f.deletedAt).length,
            recent: live.filter(f => Date.now() - f.dateMs < C.NEW_BADGE_MS).length,
            favorites: live.filter(f => f.favorite).length,
            trash: state.allFiles.filter(f => f.deletedAt).length
        };
        $$('#tabs [role="tab"]').forEach(tab => {
            const on = tab.dataset.tab === state.tab;
            tab.setAttribute('aria-selected', String(on));
            tab.tabIndex = on ? 0 : -1;
        });
        Object.entries(badges).forEach(([k, v]) => {
            const b = $(`#badge-${k}`);
            b.hidden = !v;
            b.textContent = v > 999 ? '999+' : v;
        });
        $('#tabPanel').setAttribute('aria-labelledby', `tab-${state.tab}`);
    }

    /* ---------- Header ---------- */
    function renderHeader() {
        const title = $('#currentFolder'), sub = $('#workspaceSubtitle'), bc = $('#breadcrumb');
        const tab = state.tab;
        const home = `<li><button type="button" data-crumb="general"><i class="fa-solid fa-house" aria-hidden="true"></i> ${escapeHtml(t('nav.home'))}</button></li>`;
        let crumbs = [home];
        if (tab === 'files' && !state.search) {
            const path = Folders.path(state.currentFolder);
            crumbs = crumbs.concat(path.map((k, i) => i === path.length - 1
                ? `<li aria-current="page">${escapeHtml(Folders.name(k))}</li>`
                : `<li><button type="button" data-crumb="${escapeHtml(k)}">${escapeHtml(Folders.name(k))}</button></li>`));
            title.textContent = Folders.name(state.currentFolder);
            const n = state.folderFiles.filter(f => !f.deletedAt);
            sub.textContent = `${plural('count.files', n.length)} · ${formatSize(n.reduce((s, f) => s + f.size, 0))}`;
        } else {
            const map = {
                files: [t('search.resultsFor', { q: state.search }), t('search.scope')],
                recent: [t('tab.recent'), t('recent.subtitle', { count: C.RECENT_LIMIT })],
                favorites: [t('tab.favorites'), t('favorites.subtitle')],
                trash: [t('tab.trash'), t('trash.subtitle', { days: C.TRASH_DAYS })],
                stats: [t('tab.stats'), t('stats.subtitle')]
            }[tab];
            crumbs.push(`<li aria-current="page">${escapeHtml(map[0])}</li>`);
            title.textContent = map[0];
            sub.textContent = map[1];
        }
        bc.innerHTML = `<ol>${crumbs.join('')}</ol>`;
        $('#uploadBtn').hidden = tab !== 'files';
        $('#newSubfolderBtn').hidden = tab !== 'files' || !!state.search;
        $('#emptyTrashBtn').hidden = tab !== 'trash' || !state.allFiles.some(f => f.deletedAt);
        $('#dropzoneTitle').textContent = t('dropzone.title', { folder: Folders.name(state.currentFolder) });
        const maxText = S.provider === 'cloudinary' ? t('dropzone.limitCloudinary', { max: formatSize(C.CLOUDINARY.MAX_RAW_BYTES) }) : t('dropzone.limit', { max: formatSize(C.MAX_FILE_BYTES) });
        $('#dropzoneHint').textContent = t('dropzone.hint') + ' ' + maxText;
    }
    function renderToolbar() {
        $('#toolbar').hidden = state.tab === 'stats';
        $('#viewGridBtn').setAttribute('aria-pressed', String(state.view === 'grid'));
        $('#viewListBtn').setAttribute('aria-pressed', String(state.view === 'list'));
        $('#densityBtn').setAttribute('aria-pressed', String(state.density === 'compact'));
        $('#densityBtn').setAttribute('aria-label', state.density === 'compact' ? t('toolbar.densityOff') : t('toolbar.densityOn'));
        $('#sortSelect').value = state.sort;
        const n = activeFilterCount();
        $('#filtersCount').hidden = !n;
        $('#filtersCount').textContent = n;
        $('#searchClear').hidden = !state.search;
    }
    function renderActiveFilters() {
        const F = state.filters;
        const chips = [];
        F.types.forEach(x => chips.push([`${t('filters.type')}: ${categoryLabel(x)}`, `type:${x}`]));
        F.tags.forEach(x => chips.push([`${t('filters.tag')}: ${x}`, `tag:${x}`]));
        if (F.dateFrom || F.dateTo) chips.push([`${t('filters.date')}: ${F.dateFrom || '…'} → ${F.dateTo || '…'}`, 'date']);
        if (F.sizeMin || F.sizeMax) chips.push([`${t('filters.size')}: ${F.sizeMin || 0}–${F.sizeMax || '∞'} MB`, 'size']);
        if (F.uploader) chips.push([`${t('filters.uploader')}: ${F.uploader}`, 'uploader']);
        const el = $('#activeFilters');
        el.hidden = !chips.length || state.tab === 'stats';
        el.innerHTML = chips.map(([label, key]) => `<span class="filter-chip">${escapeHtml(label)}<button type="button" data-remove-filter="${escapeHtml(key)}" aria-label="${escapeHtml(t('filters.removeOne', { name: label }))}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button></span>`).join('') +
            (chips.length ? `<button type="button" class="btn btn-ghost btn-sm" data-remove-filter="all">${escapeHtml(t('filters.clear'))}</button>` : '');
    }
    function renderQuota() {
        const firebaseMode = S.provider === 'firebase';
        const used = firebaseMode ? Files.usedBytes() : Files.totalBytes();
        const pct = Math.min(100, (used / C.QUOTA_BYTES) * 100);
        $('#quotaText').textContent = firebaseMode ? t('quota.of', { used: formatSize(used), total: formatSize(C.QUOTA_BYTES) }) : t('quota.shared', { used: formatSize(used) });
        const fill = $('#quotaFill');
        fill.style.width = (firebaseMode ? pct : 0) + '%';
        fill.classList.toggle('warn', pct >= 75 && pct < 90);
        fill.classList.toggle('danger', pct >= 90);
        $('#quotaMeter').hidden = !firebaseMode;
        $('#quotaMeter').setAttribute('aria-valuenow', Math.round(pct));
    }

    /* ---------- Main view ---------- */
    function renderMain() {
        const stats = state.tab === 'stats';
        $('#fileGrid').hidden = stats;
        $('#statsView').hidden = !stats;
        $('#dropzone').hidden = state.tab !== 'files' || state.selected.size > 0;
        if (stats) renderStats(); else renderFiles();
    }
    function tagsHtml(tags, q) { return tags.map(x => `<span class="tag" style="--c:${colorVar(x.color)}">${highlight(x.name, q)}</span>`).join(''); }
    function iconBtn(action, icon, label, extra = '') {
        return `<button type="button" class="icon-btn icon-btn-sm ${extra}" data-action="${action}" tabindex="-1" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}"><i class="fa-solid ${icon}" aria-hidden="true"></i></button>`;
    }
    function fileCardHtml(f) {
        const q = state.search;
        const sel = state.selected.has(f.id);
        const inTrash = !!f.deletedAt;
        const isNew = !inTrash && Date.now() - f.dateMs < C.NEW_BADGE_MS;
        const showFolder = state.tab !== 'files' || !!state.search;
        const name = f.filename;
        const timeText = state.tab === 'recent' ? relativeTime(f.dateMs) : (inTrash ? t('trash.deletedAgo', { when: relativeTime(f.deletedAt) }) : formatDate(f.dateMs));
        const thumbUrl = state.view === 'grid' && previewKind(name) === 'image' && f.size <= C.THUMB_MAX_BYTES ? safeUrl(f.url) : '';
        const thumb = thumbUrl ? `<img class="thumb" src="${escapeHtml(thumbUrl)}" alt="" loading="lazy" decoding="async" draggable="false">` : `<i class="fa-solid ${fileIcon(name)}" aria-hidden="true"></i>`;
        const canPreview = !!previewKind(name) && !!safeUrl(f.url);
        const actions = inTrash
            ? iconBtn('restore', 'fa-rotate-left', t('trash.restoreOf', { name })) + iconBtn('purge', 'fa-ban', t('trash.purgeOf', { name }), 'danger')
            : (canPreview ? iconBtn('preview', 'fa-eye', t('preview.of', { name })) : '') + iconBtn('download', 'fa-download', t('file.downloadOf', { name })) +
              `<button type="button" class="icon-btn icon-btn-sm" data-action="more" tabindex="-1" aria-haspopup="menu" aria-label="${escapeHtml(t('file.moreOf', { name }))}" title="${escapeHtml(t('file.more'))}"><i class="fa-solid fa-ellipsis-vertical" aria-hidden="true"></i></button>`;
        return `<div class="file-card${sel ? ' selected' : ''}${inTrash ? ' is-trash' : ''}" role="listitem" tabindex="-1" data-id="${escapeHtml(f.id)}" draggable="${!inTrash}" aria-label="${escapeHtml(name)}, ${formatSize(f.size)}${f.favorite ? ', ' + escapeHtml(t('fav.title')) : ''}">
            <label class="card-check"><input type="checkbox" class="checkbox" data-action="check" tabindex="-1" ${sel ? 'checked' : ''} aria-label="${escapeHtml(t('selection.selectOf', { name }))}"></label>
            ${inTrash ? '' : `<button type="button" class="card-fav${f.favorite ? ' on' : ''}" data-action="fav" tabindex="-1" aria-pressed="${f.favorite}" aria-label="${escapeHtml(f.favorite ? t('fav.remove') : t('fav.add'))}"><i class="fa-${f.favorite ? 'solid' : 'regular'} fa-star" aria-hidden="true"></i></button>`}
            <div class="file-icon" style="--c:${fileColor(name)}">${thumb}</div>
            <div class="file-info">
              <span class="file-name" title="${escapeHtml(name)}">${highlight(name, q)}</span>
              <div class="file-meta">
                <span>${formatSize(f.size)}</span>
                <span title="${escapeHtml(formatDate(f.dateMs))}">${escapeHtml(timeText)}</span>
                ${f.uploadedBy ? `<span><i class="fa-solid fa-user" aria-hidden="true"></i>${highlight(f.uploadedBy, q)}</span>` : ''}
                ${showFolder ? `<span><i class="fa-solid fa-folder" aria-hidden="true"></i>${highlight(Folders.name(f._fk), q)}</span>` : ''}
                ${inTrash ? `<span class="meta-warn">${escapeHtml(t('trash.daysLeft', { count: Trash.daysLeft(f) }))}</span>` : ''}
              </div>
              <div class="file-badges">${isNew ? `<span class="badge badge-new">${escapeHtml(t('badge.new'))}</span>` : ''}${f.uploadedBy === 'sincronizador_local' || f.syncedFrom ? `<span class="badge badge-info" title="${escapeHtml(t('badge.syncedHint'))}"><i class="fa-solid fa-desktop" aria-hidden="true"></i> ${escapeHtml(t('badge.synced'))}</span>` : ''}${tagsHtml(f.tags, q)}</div>
            </div>
            <div class="file-actions">${actions}</div>
          </div>`;
    }
    function folderCardHtml([key, f]) {
        const n = state.index.folderCounts[key] || 0;
        const name = Folders.name(key);
        return `<div class="file-card folder-card" role="listitem" tabindex="-1" data-folder-open="${escapeHtml(key)}" aria-label="${escapeHtml(t('folder.cardLabel', { name, count: n }))}">
            <div class="file-icon" style="--fc:${colorVar(f.color)}"><i class="fa-solid ${f.icon}" aria-hidden="true"></i></div>
            <div class="file-info"><span class="file-name">${escapeHtml(name)}</span><div class="file-meta"><span>${escapeHtml(t('folder.label'))}</span><span>${escapeHtml(plural('count.files', n))}</span></div></div>
          </div>`;
    }
    function uploadCardHtml(q) {
        const pct = Math.round(q.progress);
        const name = escapeHtml(q.name);
        const isErr = q.status === 'error';
        return `<div class="file-card upload-card${isErr ? ' is-error' : ''}" role="listitem" tabindex="-1" data-upload="${q.qid}" aria-label="${name}: ${escapeHtml(qStatus(q.status))}">
            <div class="file-icon" style="--c:${fileColor(q.name)}"><i class="fa-solid ${fileIcon(q.name)}" aria-hidden="true"></i></div>
            <div class="file-info">
              <span class="file-name">${name}</span>
              <div class="file-meta"><span>${formatSize(q.size)}</span><span>${escapeHtml(qStatus(q.status))}</span></div>
              ${isErr ? `<span class="upload-error-msg">${escapeHtml(q.error || '')}</span>` : ''}
            </div>
            ${isErr ? '' : `<div class="upload-overlay"><span class="upload-pct">${q.status === 'queued' ? escapeHtml(qStatus('queued')) : pct + '%'}</span><div class="upload-progress"><div class="upload-progress-fill" style="width:${pct}%"></div></div></div>`}
            <div class="file-actions upload-actions">
              ${isErr && q.file ? `<button type="button" class="btn btn-secondary btn-sm" data-action="retry-upload" data-qid="${q.qid}"><i class="fa-solid fa-rotate-right" aria-hidden="true"></i> ${escapeHtml(t('common.retry'))}</button>` : ''}
              ${isErr ? `<button type="button" class="icon-btn icon-btn-sm" data-action="remove-upload" data-qid="${q.qid}" aria-label="${escapeHtml(t('common.dismiss'))}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>`
                : `<button type="button" class="btn btn-secondary btn-sm" data-action="cancel-upload" data-qid="${q.qid}" aria-label="${escapeHtml(t('queue.cancelOf', { name: q.name }))}"><i class="fa-solid fa-xmark" aria-hidden="true"></i> ${escapeHtml(t('common.cancel'))}</button>`}
            </div>
          </div>`;
    }
    function emptyStateHtml() {
        if (state.search || hasActiveFilters()) return `<div class="empty-state"><div class="empty-illustration"><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i></div><h3>${escapeHtml(t('empty.noResults'))}</h3><p>${escapeHtml(t('empty.noResultsText'))}</p><button type="button" class="btn btn-secondary" data-action="clear-all">${escapeHtml(t('empty.clearAll'))}</button></div>`;
        const map = {
            files: ['fa-cloud-arrow-up', t('empty.folder'), t('empty.folderText'), `<button type="button" class="btn btn-primary" data-action="upload"><i class="fa-solid fa-cloud-arrow-up" aria-hidden="true"></i> ${escapeHtml(t('action.upload'))}</button>`],
            recent: ['fa-clock-rotate-left', t('empty.recent'), t('empty.recentText'), `<button type="button" class="btn btn-secondary" data-action="go-files">${escapeHtml(t('empty.goFiles'))}</button>`],
            favorites: ['fa-star', t('empty.favorites'), t('empty.favoritesText'), `<button type="button" class="btn btn-secondary" data-action="go-files">${escapeHtml(t('empty.goFiles'))}</button>`],
            trash: ['fa-trash-can', t('empty.trash'), t('empty.trashText', { days: C.TRASH_DAYS }), '']
        }[state.tab];
        return `<div class="empty-state"><div class="empty-illustration"><i class="fa-solid ${map[0]}" aria-hidden="true"></i></div><h3>${escapeHtml(map[1])}</h3><p>${escapeHtml(map[2])}</p>${map[3]}</div>`;
    }
    let loadMoreObserver = null;
    function cardKey(c) { return c.dataset.id || c.dataset.folderOpen || c.dataset.upload || null; }
    function renderFiles() {
        const grid = $('#fileGrid');
        const hadFocus = grid.contains(document.activeElement) && document.activeElement.classList.contains('file-card');
        grid.className = 'file-grid' + (state.view === 'list' ? ' list-view' : '');
        if (!state.filesLoaded) {
            grid.innerHTML = Array.from({ length: 8 }, () => '<div class="skeleton" aria-hidden="true"></div>').join('');
            grid.setAttribute('aria-busy', 'true');
            $('#countLabel').textContent = t('common.loading');
            return;
        }
        grid.removeAttribute('aria-busy');
        const list = getVisibleFiles();
        state.visibleIds = list.map(f => f.id);
        $('#countLabel').textContent = plural('count.items', list.length);
        let html = '';
        const plainFolderView = state.tab === 'files' && !state.search;
        if (plainFolderView && !hasActiveFilters()) html += Folders.children(state.currentFolder).map(folderCardHtml).join('');
        if (plainFolderView) html += state.queue.filter(q => q.folder === state.currentFolder && ['queued', 'uploading', 'error'].includes(q.status)).map(uploadCardHtml).join('');
        if (!list.length && !html) { grid.innerHTML = emptyStateHtml(); return; }
        html += list.slice(0, state.renderLimit).map(fileCardHtml).join('');
        const rest = list.length - state.renderLimit;
        if (rest > 0) html += `<div class="load-more" id="loadMore"><button type="button" class="btn btn-secondary" data-action="load-more">${escapeHtml(t('common.showMore', { count: rest }))}</button></div>`;
        if (!list.length) html += emptyStateHtml();
        grid.innerHTML = html;
        if (loadMoreObserver) loadMoreObserver.disconnect();
        const lm = $('#loadMore');
        if (lm && 'IntersectionObserver' in window) {
            loadMoreObserver = new IntersectionObserver(entries => {
                if (entries.some(e => e.isIntersecting)) { state.renderLimit += C.RENDER_BATCH; scheduleRender(); }
            }, { root: $('#workspace'), rootMargin: '400px' });
            loadMoreObserver.observe(lm);
        }
        const cards = $$('.file-card', grid);
        const target = cards.find(c => cardKey(c) === state.focusKey) || cards[0];
        if (target) { target.tabIndex = 0; if (hadFocus) target.focus({ preventScroll: true }); }
    }

    /* ---------- Statistics ---------- */
    function barRow(color, icon, label, pct, value) {
        return `<div class="bar-row" style="--c:${color}"><span class="bar-label"><i class="fa-solid ${icon}" aria-hidden="true"></i>${escapeHtml(label)}</span><div class="bar-track" aria-hidden="true"><div class="bar-fill" style="width:${pct}%"></div></div><span class="bar-value">${escapeHtml(value)}</span></div>`;
    }
    function renderStats() {
        const live = state.allFiles.filter(f => !f.deletedAt);
        const trash = state.allFiles.filter(f => f.deletedAt);
        const totalSize = live.reduce((s, f) => s + f.size, 0);
        const fbUsed = Files.usedBytes();
        const pct = Math.min(100, (fbUsed / C.QUOTA_BYTES) * 100);
        const byProvider = { cloudinary: live.filter(f => f.provider === 'cloudinary').length, firebase: live.filter(f => f.provider === 'firebase').length };
        const byCat = {};
        live.forEach(f => { const c = byCat[f.category] || (byCat[f.category] = { count: 0, size: 0 }); c.count++; c.size += f.size; });
        const maxCat = Math.max(1, ...Object.values(byCat).map(c => c.size));
        const byFolder = {};
        live.forEach(f => { byFolder[f._fk] = (byFolder[f._fk] || 0) + f.size; });
        const topFolders = Object.entries(byFolder).sort((a, b) => b[1] - a[1]).slice(0, 5);
        const maxFolder = Math.max(1, ...topFolders.map(x => x[1]));
        const days = [];
        const start = new Date(); start.setHours(0, 0, 0, 0);
        for (let i = 6; i >= 0; i--) {
            const d0 = start.getTime() - i * DAY_MS, d1 = d0 + DAY_MS;
            days.push({ label: new Date(d0).toLocaleDateString(window.I18n.locale, { weekday: 'short' }), date: new Date(d0).toLocaleDateString(window.I18n.locale), n: state.allFiles.filter(f => f.dateMs >= d0 && f.dateMs < d1).length });
        }
        const maxDay = Math.max(1, ...days.map(d => d.n));
        const uploaders = {};
        live.forEach(f => { if (f.uploadedBy) uploaders[f.uploadedBy] = (uploaders[f.uploadedBy] || 0) + 1; });
        const topUp = Object.entries(uploaders).sort((a, b) => b[1] - a[1]).slice(0, 5);
        const maxUp = Math.max(1, ...topUp.map(x => x[1]));
        const none = `<p class="side-empty">${escapeHtml(t('stats.noData'))}</p>`;
        $('#statsView').innerHTML = `<div class="stats">
          <div class="kpis">
            <div class="kpi"><div class="kpi-label"><i class="fa-solid fa-file" aria-hidden="true"></i> ${escapeHtml(t('stats.files'))}</div><div class="kpi-value">${formatNumber(live.length)}</div><div class="kpi-sub">${escapeHtml(t('stats.byProvider', { cloudinary: byProvider.cloudinary, firebase: byProvider.firebase }))}</div></div>
            <div class="kpi"><div class="kpi-label"><i class="fa-solid fa-weight-hanging" aria-hidden="true"></i> ${escapeHtml(t('stats.totalSize'))}</div><div class="kpi-value">${formatSize(totalSize)}</div><div class="kpi-sub">${escapeHtml(t('stats.average', { size: formatSize(live.length ? totalSize / live.length : 0) }))}</div></div>
            <div class="kpi"><div class="kpi-label"><i class="fa-solid fa-hard-drive" aria-hidden="true"></i> ${escapeHtml(t('stats.storage'))}</div><div class="kpi-value">${S.provider === 'firebase' ? Math.round(pct) + '%' : escapeHtml(t('stats.providerCloudinary'))}</div><div class="kpi-sub">${escapeHtml(S.provider === 'firebase' ? t('quota.of', { used: formatSize(fbUsed), total: formatSize(C.QUOTA_BYTES) }) : t('stats.cloudinaryLimit', { max: formatSize(C.CLOUDINARY.MAX_RAW_BYTES) }))}</div>
              ${S.provider === 'firebase' ? `<div class="meter"><div class="meter-fill${pct >= 90 ? ' danger' : pct >= 75 ? ' warn' : ''}" style="width:${pct}%"></div></div>` : ''}</div>
            <div class="kpi"><div class="kpi-label"><i class="fa-solid fa-trash-can" aria-hidden="true"></i> ${escapeHtml(t('tab.trash'))}</div><div class="kpi-value">${formatNumber(trash.length)}</div><div class="kpi-sub">${escapeHtml(t('stats.recoverable', { size: formatSize(trash.reduce((s, f) => s + f.size, 0)) }))}</div></div>
          </div>
          <div class="panels">
            <section class="panel" aria-labelledby="st-types"><h3 id="st-types">${escapeHtml(t('stats.byType'))}</h3>
              ${Object.keys(CATEGORIES).filter(k => byCat[k]).map(k => barRow(`var(--cat-${k})`, CATEGORIES[k].icon, categoryLabel(k), (byCat[k].size / maxCat) * 100, `${byCat[k].count} · ${formatSize(byCat[k].size)}`)).join('') || none}
            </section>
            <section class="panel" aria-labelledby="st-folders"><h3 id="st-folders">${escapeHtml(t('stats.topFolders'))}</h3>
              ${topFolders.map(([k, s]) => barRow(colorVar((state.folders[k] || {}).color || 'slate'), (state.folders[k] || {}).icon || 'fa-folder', Folders.name(k), (s / maxFolder) * 100, formatSize(s))).join('') || none}
            </section>
            <section class="panel" aria-labelledby="st-activity"><h3 id="st-activity">${escapeHtml(t('stats.activity'))}</h3>
              <div class="sparkline" role="img" aria-label="${escapeHtml(t('stats.activityAria', { list: days.map(d => `${d.label} ${d.n}`).join(', ') }))}">
                ${days.map(d => `<div class="spark-col" title="${escapeHtml(d.date)}: ${d.n}"><span class="spark-num">${d.n}</span><div class="spark-bar" style="height:${(d.n / maxDay) * 100}%"></div><span class="spark-day">${escapeHtml(d.label)}</span></div>`).join('')}
              </div>
            </section>
            <section class="panel" aria-labelledby="st-users"><h3 id="st-users">${escapeHtml(t('stats.topUploaders'))}</h3>
              ${topUp.map(([n, c]) => barRow(colorVar(colorFromString(n)), 'fa-user', n, (c / maxUp) * 100, String(c))).join('') || none}
            </section>
          </div></div>`;
    }

    /* =====================================================================
       DETAILS PANEL
       ===================================================================== */
    const HISTORY_ICONS = { upload: 'fa-cloud-arrow-up', rename: 'fa-pen', move: 'fa-folder-tree', delete: 'fa-trash-can', restore: 'fa-rotate-left', tag: 'fa-tag', sync: 'fa-desktop' };
    const Details = {
        returnFocus: null,
        open(id) {
            const panel = $('#detailsPanel');
            const wasOpen = !panel.hidden;
            state.detailsId = id;
            if (!wasOpen) this.returnFocus = document.activeElement;
            panel.hidden = false;
            document.body.classList.add('details-open');
            renderDetails();
            requestAnimationFrame(() => { panel.classList.add('open'); if (!wasOpen) $('#detailsTitle').focus(); });
        },
        close() {
            const panel = $('#detailsPanel');
            if (panel.hidden) return;
            state.detailsId = null;
            document.body.classList.remove('details-open');
            panel.classList.remove('open');
            setTimeout(() => { if (!state.detailsId) panel.hidden = true; }, 260);
            if (this.returnFocus && document.contains(this.returnFocus)) this.returnFocus.focus();
        },
        isOpen() { return !$('#detailsPanel').hidden && !!state.detailsId; }
    };
    function renderDetails() {
        const f = Files.byId(state.detailsId);
        const body = $('#detailsBody');
        if (!f) { Details.close(); return; }
        const active = document.activeElement;
        const keep = body.contains(active) && active.id ? { id: active.id, value: active.value, s: active.selectionStart } : null;
        const keepColor = (body.querySelector('input[name="tagColor"]:checked') || {}).value;
        const kind = previewKind(f.filename);
        const url = safeUrl(f.url);
        let preview = `<i class="fa-solid ${fileIcon(f.filename)}" aria-hidden="true"></i>`;
        if (url && kind === 'image') preview = `<img src="${escapeHtml(url)}" alt="${escapeHtml(t('preview.of', { name: f.filename }))}">`;
        else if (url && kind === 'video') preview = `<video src="${escapeHtml(url)}" controls preload="metadata"></video>`;
        else if (url && kind === 'audio') preview = `<audio src="${escapeHtml(url)}" controls preload="none"></audio>`;
        const inTrash = !!f.deletedAt;
        const btn = (action, icon, label, extra = '') => `<button type="button" class="details-action ${extra}" data-detail="${action}"><i class="fa-solid ${icon}" aria-hidden="true"></i><span>${escapeHtml(label)}</span></button>`;
        const actions = inTrash
            ? btn('restore', 'fa-rotate-left', t('trash.restore')) + btn('download', 'fa-download', t('file.download')) + btn('purge', 'fa-ban', t('trash.purgeShort'), 'danger')
            : (kind && url ? btn('preview', 'fa-eye', t('preview.short')) : '') + btn('download', 'fa-download', t('file.download')) + btn('rename', 'fa-pen', t('file.renameShort')) +
              btn('move', 'fa-folder-tree', t('file.move')) + btn('link', 'fa-link', t('file.copyLink')) + btn('share', 'fa-share-nodes', t('tools.share')) + btn('qr', 'fa-qrcode', t('tools.qr')) +
              `<button type="button" class="details-action ${f.favorite ? 'on' : ''}" data-detail="fav" aria-pressed="${f.favorite}"><i class="fa-${f.favorite ? 'solid' : 'regular'} fa-star" aria-hidden="true"></i><span>${escapeHtml(t('fav.title'))}</span></button>` +
              btn('delete', 'fa-trash-can', t('common.delete'), 'danger');
        const hist = f.history && typeof f.history === 'object'
            ? Object.values(f.history).filter(h => h && h.action).sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0)).slice(0, 15) : [];
        const path = Folders.path(f._fk).map(k => Folders.name(k)).join(' › ') || Folders.name(f._fk);
        const canAddTag = !inTrash && f.tags.length < C.MAX_TAGS;
        const providerText = f.provider === 'firebase' ? (f.storagePath || 'Firebase Storage') : t('details.cloudinaryLocation');
        body.innerHTML = `
          <div class="details-preview" style="--c:${fileColor(f.filename)}">${preview}</div>
          <div>
            <h3 class="details-name">${escapeHtml(f.filename)}</h3>
            <div class="file-badges" style="margin-top:var(--space-2)"><span class="badge badge-info">${escapeHtml(f.provider === 'firebase' ? 'Firebase Storage' : 'Cloudinary')}</span>${Date.now() - f.dateMs < C.NEW_BADGE_MS && !inTrash ? `<span class="badge badge-new">${escapeHtml(t('badge.new'))}</span>` : ''}${inTrash ? `<span class="badge badge-warn">${escapeHtml(t('details.inTrash', { count: Trash.daysLeft(f) }))}</span>` : ''}</div>
          </div>
          <div class="details-actions">${actions}</div>
          <section class="details-section" aria-labelledby="dt-meta"><h3 id="dt-meta">${escapeHtml(t('details.info'))}</h3>
            <dl class="meta-list">
              <dt>${escapeHtml(t('details.size'))}</dt><dd>${formatSize(f.size)} <span class="muted">(${formatNumber(f.size)} bytes)</span></dd>
              <dt>${escapeHtml(t('details.type'))}</dt><dd>${escapeHtml((getExt(f.filename) || '—').toUpperCase())} · ${escapeHtml(categoryLabel(f.category))}</dd>
              <dt>${escapeHtml(t('details.folder'))}</dt><dd>${escapeHtml(path)}</dd>
              <dt>${escapeHtml(t('details.uploadedBy'))}</dt><dd>${escapeHtml(f.uploadedBy || '—')}</dd>
              <dt>${escapeHtml(t('details.date'))}</dt><dd>${escapeHtml(formatDate(f.dateMs))} <span class="muted">(${escapeHtml(relativeTime(f.dateMs))})</span></dd>
              ${f.renamedAt ? `<dt>${escapeHtml(t('details.renamed'))}</dt><dd>${escapeHtml(formatDate(f.renamedAt))}</dd>` : ''}
              ${f.movedAt ? `<dt>${escapeHtml(t('details.moved'))}</dt><dd>${escapeHtml(formatDate(f.movedAt))}</dd>` : ''}
              ${inTrash ? `<dt>${escapeHtml(t('details.deleted'))}</dt><dd>${escapeHtml(formatDate(f.deletedAt))}${f.deletedBy ? ' · ' + escapeHtml(f.deletedBy) : ''}</dd>` : ''}
              ${f.relativePath ? `<dt>${escapeHtml(t('details.localPath'))}</dt><dd class="small">${escapeHtml(f.relativePath)}</dd>` : ''}
              <dt>${escapeHtml(t('details.location'))}</dt><dd class="small">${escapeHtml(providerText)}</dd>
              ${f.sha256 ? `<dt>SHA-256</dt><dd class="small mono" title="${escapeHtml(f.sha256)}">${escapeHtml(f.sha256.slice(0, 16))}… <button type="button" class="link-btn" data-detail="verify">${escapeHtml(t('tools.verify'))}</button></dd>` : ''}
            </dl>
          </section>
          <section class="details-section" aria-labelledby="dt-tags"><h3 id="dt-tags">${escapeHtml(t('tags.headerCount', { n: f.tags.length, max: C.MAX_TAGS }))}</h3>
            <div class="tag-editor">
              <div class="tag-editor-current">${f.tags.length ? f.tags.map((x, i) => `<span class="tag" style="--c:${colorVar(x.color)}">${escapeHtml(x.name)}${inTrash ? '' : `<button type="button" class="tag-remove" data-remove-tag="${i}" aria-label="${escapeHtml(t('tags.removeOne', { name: x.name }))}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>`}</span>`).join('') : `<span class="side-empty" style="padding:0">${escapeHtml(t('tags.none'))}</span>`}</div>
              ${canAddTag ? `<div class="tag-editor-form">
                <label class="sr-only" for="tagNameInput">${escapeHtml(t('tags.new'))}</label>
                <div class="row"><input class="input" id="tagNameInput" maxlength="20" placeholder="${escapeHtml(t('tags.newPlaceholder'))}" list="tagSuggestions" autocomplete="off"><button type="button" class="btn btn-secondary" data-detail="add-tag">${escapeHtml(t('tags.add'))}</button></div>
                <datalist id="tagSuggestions">${state.index.tags.filter(x => !f.tags.some(y => y.name.toLowerCase() === x.name.toLowerCase())).map(x => `<option value="${escapeHtml(x.name)}">`).join('')}</datalist>
                <div class="swatches" role="radiogroup" aria-label="${escapeHtml(t('folder.form.color'))}">${TAG_COLORS.map((c, i) => `<label class="swatch"><input type="radio" name="tagColor" value="${c}" ${(keepColor ? keepColor === c : i === 0) ? 'checked' : ''} aria-label="${escapeHtml(t('color.' + c))}"><span style="--sw:var(--tag-${c})"></span></label>`).join('')}</div>
                <p class="field-error" id="tagError" role="alert"></p>
              </div>` : (inTrash ? '' : `<p class="field-hint">${escapeHtml(t('tags.maxReached', { max: C.MAX_TAGS }))}</p>`)}
            </div>
          </section>
          <section class="details-section" aria-labelledby="dt-hist"><h3 id="dt-hist">${escapeHtml(t('details.activity'))}</h3>
            <ul class="history">${hist.length ? hist.map(h => `<li><i class="fa-solid ${HISTORY_ICONS[h.action] || 'fa-circle-info'}" aria-hidden="true"></i><div>${escapeHtml(t('history.' + h.action))}${h.detail ? `: ${escapeHtml(h.detail)}` : ''}<small>${escapeHtml(h.by || '—')} · ${Number(h.at) ? escapeHtml(relativeTime(Number(h.at))) : ''}</small></div></li>`).join('')
                : `<li><i class="fa-solid fa-cloud-arrow-up" aria-hidden="true"></i><div>${escapeHtml(t('history.upload'))}<small>${escapeHtml(f.uploadedBy || '—')} · ${escapeHtml(relativeTime(f.dateMs))}</small></div></li>`}</ul>
          </section>`;
        if (keep) {
            const el = document.getElementById(keep.id);
            if (el) { el.value = keep.value; el.focus(); try { el.setSelectionRange(keep.s, keep.s); } catch (_) { /* ignore */ } }
        }
    }
    function addTagFromDetails() {
        const f = Files.byId(state.detailsId);
        if (!f) return;
        const input = $('#tagNameInput'), err = $('#tagError');
        const name = (input.value || '').trim();
        const color = ($('#detailsBody input[name="tagColor"]:checked') || {}).value || 'blue';
        if (!name) { err.textContent = t('tags.enterName'); input.focus(); return; }
        if (name.length > 20) { err.textContent = t('validation.tooLong', { max: 20 }); return; }
        if (f.tags.some(x => x.name.toLowerCase() === name.toLowerCase())) { err.textContent = t('tags.duplicate'); return; }
        if (f.tags.length >= C.MAX_TAGS) { err.textContent = t('tags.maxReached', { max: C.MAX_TAGS }); return; }
        input.value = '';
        Actions.setTags(f, [...f.tags, { name, color }]);
        logActivity(f, 'tag', `+ ${name}`);
    }

    /* =====================================================================
       CONTEXT MENU
       ===================================================================== */
    const ContextMenu = {
        items: [], returnFocus: null,
        open(items, x, y, returnFocus) {
            const el = $('#contextMenu');
            this.items = items;
            this.returnFocus = returnFocus || document.activeElement;
            el.innerHTML = items.map((it, i) => it.sep ? '<div class="menu-sep" role="separator"></div>'
                : `<button type="button" role="menuitem" class="context-menu-item${it.danger ? ' danger' : ''}" data-i="${i}" tabindex="-1" ${it.disabled ? 'aria-disabled="true"' : ''}><i class="fa-solid ${it.icon}" aria-hidden="true"></i><span>${escapeHtml(it.label)}</span>${it.kbd ? `<kbd>${escapeHtml(it.kbd)}</kbd>` : ''}</button>`).join('');
            el.hidden = false;
            const r = el.getBoundingClientRect();
            el.style.left = Math.max(8, Math.min(x, window.innerWidth - r.width - 8)) + 'px';
            el.style.top = Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) + 'px';
            const first = el.querySelector('[role="menuitem"]:not([aria-disabled="true"])');
            if (first) first.focus();
        },
        close(restore = true) {
            const el = $('#contextMenu');
            if (el.hidden) return;
            el.hidden = true;
            if (restore && this.returnFocus && document.contains(this.returnFocus)) this.returnFocus.focus();
        },
        isOpen() { return !$('#contextMenu').hidden; },
        init() {
            const el = $('#contextMenu');
            el.addEventListener('click', e => {
                const b = e.target.closest('[data-i]');
                if (!b || b.getAttribute('aria-disabled') === 'true') return;
                const it = this.items[Number(b.dataset.i)];
                this.close();
                if (it && it.fn) it.fn();
            });
            el.addEventListener('keydown', e => {
                const items = $$('[role="menuitem"]:not([aria-disabled="true"])', el);
                const i = items.indexOf(document.activeElement);
                if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
                else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
                else if (e.key === 'Home') { e.preventDefault(); items[0].focus(); }
                else if (e.key === 'End') { e.preventDefault(); items[items.length - 1].focus(); }
                else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.close(); }
                else if (e.key === 'Tab') { e.preventDefault(); this.close(); }
            });
            document.addEventListener('mousedown', e => { if (!el.contains(e.target)) this.close(false); });
            window.addEventListener('resize', () => this.close(false));
            $('#workspace').addEventListener('scroll', () => this.close(false), { passive: true });
        }
    };
    function fileMenuItems(id) {
        const ids = state.selected.has(id) && state.selected.size > 1 ? Selection.ids() : [id];
        const f = Files.byId(id);
        if (!f) return [];
        const T = window.DMTools;
        if (f.deletedAt) {
            return [
                { label: ids.length > 1 ? `${t('trash.restore')} (${ids.length})` : t('trash.restore'), icon: 'fa-rotate-left', fn: () => Actions.restore(ids) },
                { label: t('file.download'), icon: 'fa-download', fn: () => Actions.download(ids) },
                { sep: true },
                { label: t('trash.purgeTitle'), icon: 'fa-ban', danger: true, kbd: t('kbd.del'), fn: () => Actions.deleteForever(ids) }
            ];
        }
        if (ids.length > 1) {
            return [
                { label: `${t('file.download')} (${ids.length})`, icon: 'fa-download', fn: () => Actions.download(ids) },
                { label: t('tools.zip'), icon: 'fa-file-zipper', fn: () => T.zip(ids) },
                { label: t('fav.title'), icon: 'fa-star', kbd: 'F', fn: () => Actions.toggleFavorite(ids) },
                { label: t('tags.menu'), icon: 'fa-tag', fn: () => Actions.bulkTag(ids) },
                { label: t('file.moveMenu'), icon: 'fa-folder-tree', fn: () => Actions.move(ids) },
                { label: t('tools.copyNames'), icon: 'fa-list', fn: () => T.copyNames(ids) },
                { sep: true },
                { label: `${t('common.delete')} (${ids.length})`, icon: 'fa-trash-can', danger: true, kbd: t('kbd.del'), fn: () => Actions.softDelete(ids) }
            ];
        }
        const canPreview = !!previewKind(f.filename) && !!safeUrl(f.url);
        return [
            { label: t('details.open'), icon: 'fa-circle-info', kbd: t('kbd.enter'), fn: () => Details.open(id) },
            { label: t('preview.title'), icon: 'fa-eye', disabled: !canPreview, fn: () => Actions.preview(id) },
            { label: t('file.download'), icon: 'fa-download', fn: () => Actions.download([id]) },
            { sep: true },
            { label: t('file.renameShort'), icon: 'fa-pen', kbd: 'F2', fn: () => Actions.rename(id) },
            { label: t('file.moveMenu'), icon: 'fa-folder-tree', fn: () => Actions.move([id]) },
            { label: t('tags.menu'), icon: 'fa-tag', fn: () => Details.open(id) },
            { label: t('file.copyLink'), icon: 'fa-link', fn: () => Actions.copyLink(id) },
            { label: t('tools.copyName'), icon: 'fa-copy', fn: () => T.copyNames([id]) },
            { label: t('tools.share'), icon: 'fa-share-nodes', fn: () => T.share([id]) },
            { label: t('tools.qr'), icon: 'fa-qrcode', fn: () => T.qr(id) },
            { label: f.favorite ? t('fav.remove') : t('fav.add'), icon: 'fa-star', kbd: 'F', fn: () => Actions.toggleFavorite([id]) },
            { sep: true },
            { label: t('common.delete'), icon: 'fa-trash-can', danger: true, kbd: t('kbd.del'), fn: () => Actions.softDelete([id]) }
        ];
    }
    function folderMenuItems(key) {
        return [
            { label: t('folder.open'), icon: 'fa-folder-open', fn: () => switchFolder(key) },
            { label: t('folder.newSub'), icon: 'fa-folder-plus', fn: () => Folders.create(key) },
            { label: t('folder.uploadHere'), icon: 'fa-cloud-arrow-up', fn: () => { switchFolder(key); $('#fileInput').click(); } },
            { label: t('folder.editMenu'), icon: 'fa-pen', fn: () => Folders.edit(key) },
            { sep: true },
            { label: t('folder.delete'), icon: 'fa-trash-can', danger: true, disabled: key === 'general', fn: () => Folders.remove(key) }
        ];
    }
    function openCardMenu(card, evt) {
        let x, y;
        if (evt && evt.clientX) { x = evt.clientX; y = evt.clientY; }
        else { const r = card.getBoundingClientRect(); x = r.left + Math.min(40, r.width / 2); y = r.top + Math.min(40, r.height / 2); }
        if (card.dataset.folderOpen) { ContextMenu.open(folderMenuItems(card.dataset.folderOpen), x, y, card); return; }
        const id = card.dataset.id;
        if (!id) return;
        if (!state.selected.has(id)) Selection.single(id);
        ContextMenu.open(fileMenuItems(id), x, y, card);
    }

    /* =====================================================================
       NAVIGATION
       ===================================================================== */
    function switchFolder(key, { silent = false } = {}) {
        if (!state.folders[key] && state.foldersLoaded) { state.pendingFolder = key; return; }
        const changed = key !== state.currentFolder;
        state.currentFolder = key;
        Folders.path(key).slice(0, -1).forEach(k => { state.expanded[k] = true; });
        if (state.search) { state.search = ''; $('#searchInput').value = ''; }
        state.renderLimit = C.RENDER_BATCH;
        state.focusKey = null;
        if (state.tab !== 'files') state.tab = 'files';
        Selection.clear();
        if (changed || !Files.folderRef) { state.folderFiles = []; Files.subscribeFolder(key); }
        Prefs.save();
        closeMobileSidebar();
        scheduleRender();
        if (!silent) announce(t('folder.opened', { name: Folders.name(key) }));
    }
    function setTab(tab) {
        if (!['files', 'recent', 'favorites', 'trash', 'stats'].includes(tab)) return;
        state.tab = tab; state.renderLimit = C.RENDER_BATCH; state.focusKey = null; state.selected = new Set();
        Prefs.save(); closeMobileSidebar(); scheduleRender();
    }
    function setView(view) { state.view = view === 'list' ? 'list' : 'grid'; Prefs.save(); scheduleRender(); announce(view === 'list' ? t('toolbar.list') : t('toolbar.grid')); }
    function setDensity(d) { state.density = d === 'compact' ? 'compact' : 'comfortable'; Prefs.save(); scheduleRender(); syncSettings(); }
    function toggleSidebar() {
        if (isMobile()) {
            const open = !document.body.classList.contains('sidebar-open');
            document.body.classList.toggle('sidebar-open', open);
            $('#sidebarBackdrop').hidden = !open;
            $('#sidebarToggle').setAttribute('aria-expanded', String(open));
            if (open) { const x = $('#folderTree .tree-item[tabindex="0"]'); if (x) x.focus(); }
        } else { state.sidebarOpen = !state.sidebarOpen; Prefs.save(); applyPrefsToDOM(); }
    }
    function closeMobileSidebar() {
        if (!document.body.classList.contains('sidebar-open')) return;
        document.body.classList.remove('sidebar-open');
        $('#sidebarBackdrop').hidden = true;
        $('#sidebarToggle').setAttribute('aria-expanded', 'false');
    }
    function focusSearch() {
        const input = $('#searchInput');
        input.focus(); input.select();
        const box = $('#globalSearch');
        box.classList.add('flash');
        setTimeout(() => box.classList.remove('flash'), 600);
    }
    function clearAllFilters() {
        state.filters = defaultFilters(); state.search = ''; $('#searchInput').value = '';
        Prefs.save(); scheduleRender();
    }

    /* =====================================================================
       ADVANCED FILTERS
       ===================================================================== */
    async function openFilters() {
        const F = state.filters;
        const uploaders = [...new Set(state.allFiles.map(f => f.uploadedBy).filter(Boolean))].sort((a, b) => a.localeCompare(b, window.I18n.locale));
        const tags = state.index.tags;
        const fid = 'af' + uid();
        const body = `
          <div class="field-row">
            <div class="field"><label class="field-label" for="${fid}-df">${escapeHtml(t('filters.from'))}</label><input class="input" type="date" id="${fid}-df" value="${escapeHtml(F.dateFrom)}"></div>
            <div class="field"><label class="field-label" for="${fid}-dt">${escapeHtml(t('filters.to'))}</label><input class="input" type="date" id="${fid}-dt" value="${escapeHtml(F.dateTo)}"></div>
          </div>
          <div class="field-row">
            <div class="field"><label class="field-label" for="${fid}-smin">${escapeHtml(t('filters.sizeMin'))}</label><input class="input" type="number" min="0" step="0.1" id="${fid}-smin" value="${escapeHtml(F.sizeMin)}"></div>
            <div class="field"><label class="field-label" for="${fid}-smax">${escapeHtml(t('filters.sizeMax'))}</label><input class="input" type="number" min="0" step="0.1" id="${fid}-smax" value="${escapeHtml(F.sizeMax)}"></div>
          </div>
          <fieldset class="field"><legend>${escapeHtml(t('filters.fileType'))}</legend><div class="check-list">
            ${Object.entries(CATEGORIES).map(([k, c]) => `<label class="check-pill"><input type="checkbox" name="${fid}-type" value="${k}" ${F.types.includes(k) ? 'checked' : ''}><i class="fa-solid ${c.icon}" style="color:var(--cat-${k})" aria-hidden="true"></i>${escapeHtml(categoryLabel(k))}</label>`).join('')}
          </div></fieldset>
          <fieldset class="field"><legend>${escapeHtml(t('tags.title'))}</legend><div class="check-list">
            ${tags.length ? tags.map(x => `<label class="check-pill"><input type="checkbox" name="${fid}-tag" value="${escapeHtml(x.name.toLowerCase())}" ${F.tags.includes(x.name.toLowerCase()) ? 'checked' : ''}><span class="tag-dot" style="--c:${colorVar(x.color)}" aria-hidden="true"></span>${escapeHtml(x.name)}</label>`).join('') : `<span class="field-hint">${escapeHtml(t('tags.noneYet'))}</span>`}
          </div></fieldset>
          <div class="field"><label class="field-label" for="${fid}-up">${escapeHtml(t('filters.uploader'))}</label>
            <select class="select" id="${fid}-up"><option value="">${escapeHtml(t('filters.anyone'))}</option>${uploaders.map(u => `<option ${u === F.uploader ? 'selected' : ''}>${escapeHtml(u)}</option>`).join('')}</select></div>
          <p class="field-error" id="${fid}-e" role="alert"></p>`;
        const res = await Modal.open({
            title: t('filters.title'), body, size: 'md',
            actions: [
                { label: t('filters.clear'), value: 'clear', variant: 'ghost' },
                { label: t('common.cancel'), value: null },
                {
                    label: t('filters.apply'), variant: 'primary', primary: true, handler: dlg => {
                        const v = id => dlg.querySelector(`#${fid}-${id}`).value;
                        const out = {
                            dateFrom: v('df'), dateTo: v('dt'), sizeMin: v('smin'), sizeMax: v('smax'), uploader: v('up'),
                            types: $$(`input[name="${fid}-type"]:checked`, dlg).map(i => i.value),
                            tags: $$(`input[name="${fid}-tag"]:checked`, dlg).map(i => i.value)
                        };
                        if (out.dateFrom && out.dateTo && out.dateFrom > out.dateTo) { dlg.querySelector(`#${fid}-e`).textContent = t('filters.badDates'); return false; }
                        if (out.sizeMin && out.sizeMax && Number(out.sizeMin) > Number(out.sizeMax)) { dlg.querySelector(`#${fid}-e`).textContent = t('filters.badSizes'); return false; }
                        return out;
                    }
                }
            ]
        });
        if (res === 'clear') state.filters = defaultFilters();
        else if (res && typeof res === 'object') state.filters = { ...defaultFilters(), ...res };
        else return;
        state.renderLimit = C.RENDER_BATCH;
        Prefs.save(); scheduleRender();
    }

    /* =====================================================================
       HELP + ABOUT
       ===================================================================== */
    function openHelp() {
        const rows = [
            ['F1', 'fkeys.F1'], ['F2', 'fkeys.F2'], ['F3', 'fkeys.F3'], ['F4', 'fkeys.F4'], ['F5', 'fkeys.F5'],
            ['F6', 'fkeys.F6'], ['F7', 'fkeys.F7'], ['F8', 'fkeys.F8'], ['F9', 'fkeys.F9'], ['F10', 'fkeys.F10'],
            [`${MOD_LABEL} + ${t('kbd.shift')} + P`, 'help.palette'],
            [`${MOD_LABEL} + K`, 'help.search'], ['U', 'help.upload'], ['N', 'help.newFolder'], ['G / L', 'help.view'],
            ['1 – 5', 'help.tabs'], [`${MOD_LABEL} + A`, 'help.selectAll'], [`${MOD_LABEL} + ${t('kbd.click')}`, 'help.toggleSelect'],
            [`${t('kbd.shift')} + ${t('kbd.click')}`, 'help.range'], [t('kbd.arrows'), 'help.arrows'], [t('kbd.space'), 'help.space'],
            [t('kbd.enter'), 'help.enter'], ['F2', 'help.rename'], ['F', 'help.fav'], [t('kbd.del'), 'help.delete'],
            [`${t('kbd.shift')} + F10`, 'help.menu'], ['Esc', 'help.esc'], ['?', 'help.help']
        ];
        Modal.open({
            title: t('help.title'), size: 'md',
            body: `<table class="shortcut-table"><thead><tr><th scope="col">${escapeHtml(t('help.shortcut'))}</th><th scope="col">${escapeHtml(t('help.action'))}</th></tr></thead><tbody>${rows.map(([k, a]) => `<tr><td><kbd>${escapeHtml(k)}</kbd></td><td>${escapeHtml(t(a))}</td></tr>`).join('')}</tbody></table>`,
            actions: [{ label: t('common.close'), value: null, variant: 'primary', primary: true }]
        });
    }
    function openAbout() {
        Modal.open({
            title: t('about.title'), size: 'sm',
            body: `<div class="about">
                <div class="about-logo" aria-hidden="true"><img src="assets/icon-192.png" alt=""></div>
                <h3>${escapeHtml(C.APP_NAME)}</h3>
                <p class="muted">${escapeHtml(t('about.version', { v: C.APP_VERSION }))}</p>
                <p>${escapeHtml(t('about.text'))}</p>
                <dl class="meta-list">
                  <dt>${escapeHtml(t('about.storage'))}</dt><dd>${escapeHtml(S.provider === 'firebase' ? 'Firebase Storage' : 'Cloudinary')}</dd>
                  <dt>${escapeHtml(t('about.database'))}</dt><dd>Firebase Realtime Database</dd>
                  <dt>${escapeHtml(t('about.language'))}</dt><dd>${escapeHtml(t('lang.native'))}</dd>
                </dl>
                <p class="about-copy">© ${C.COPYRIGHT_YEAR} ${escapeHtml(C.COPYRIGHT_HOLDER)} · ${escapeHtml(t('footer.rights'))}</p>
              </div>`,
            actions: [{ label: t('common.close'), value: null, variant: 'primary', primary: true }]
        });
    }

    /* =====================================================================
       SETTINGS (name, density, card size, theme, language)
       ===================================================================== */
    const Settings = {
        open() { syncSettings(); $('#settingsMenu').hidden = false; $('#settingsBtn').setAttribute('aria-expanded', 'true'); const r = $('#settingsMenu input:checked') || $('#settingsMenu button'); if (r) r.focus(); },
        close(restore = true) { if ($('#settingsMenu').hidden) return; $('#settingsMenu').hidden = true; $('#settingsBtn').setAttribute('aria-expanded', 'false'); if (restore) $('#settingsBtn').focus(); },
        isOpen() { return !$('#settingsMenu').hidden; }
    };
    function syncSettings() {
        [['density', state.density], ['cardSize', state.cardSize], ['theme', state.theme], ['lang', window.I18n.lang]].forEach(([n, v]) => {
            const r = $(`#settingsMenu input[name="${n}"][value="${v}"]`);
            if (r) r.checked = true;
        });
        $('#settingsUserName').textContent = displayName();
    }
    function renderLangSwitch() {
        $$('#langSwitch [data-lang]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.lang === window.I18n.lang)));
    }

    /* =====================================================================
       GLOBAL DRAG & DROP
       ===================================================================== */
    const DragDrop = {
        depth: 0,
        hasFiles(e) { return Array.from((e.dataTransfer && e.dataTransfer.types) || []).includes('Files'); },
        isInternal(e) { return Array.from((e.dataTransfer && e.dataTransfer.types) || []).includes('application/x-dm-ids'); },
        target(el) {
            const x = el && el.closest && el.closest('#folderTree [data-folder], [data-folder-open], [data-crumb]');
            return x ? (x.dataset.folder || x.dataset.folderOpen || x.dataset.crumb) : null;
        },
        highlight(key) {
            $$('.drop-target').forEach(x => x.classList.remove('drop-target'));
            if (key) $$(`#folderTree [data-folder="${CSS.escape(key)}"], [data-folder-open="${CSS.escape(key)}"]`).forEach(x => x.classList.add('drop-target'));
        },
        show() { $('#dropOverlay').hidden = false; },
        hide() { $('#dropOverlay').hidden = true; this.highlight(null); $('#dropzone').classList.remove('drag-over'); },
        init() {
            window.addEventListener('dragenter', e => { if (!this.hasFiles(e)) return; e.preventDefault(); this.depth++; this.show(); });
            window.addEventListener('dragover', e => {
                const internal = this.isInternal(e);
                if (!this.hasFiles(e) && !internal) return;
                e.preventDefault();
                const key = this.target(e.target);
                this.highlight(key);
                if (internal) { e.dataTransfer.dropEffect = key ? 'move' : 'none'; return; }
                e.dataTransfer.dropEffect = 'copy';
                $('#dropOverlayText').textContent = t('drop.overlay', { folder: Folders.name(key || state.currentFolder) });
                $('#dropzone').classList.toggle('drag-over', !!e.target.closest('#dropzone'));
            });
            window.addEventListener('dragleave', e => { if (!this.hasFiles(e)) return; this.depth = Math.max(0, this.depth - 1); if (!this.depth) this.hide(); });
            window.addEventListener('drop', e => {
                const internal = this.isInternal(e);
                if (!this.hasFiles(e) && !internal) return;
                e.preventDefault();
                this.depth = 0;
                const key = this.target(e.target);
                this.hide();
                if (internal) {
                    if (!key) return;
                    try { Actions.move(JSON.parse(e.dataTransfer.getData('application/x-dm-ids')), key); } catch (_) { /* ignore */ }
                    return;
                }
                Upload.enqueue(e.dataTransfer.files, key || state.currentFolder);
            });
            $('#fileGrid').addEventListener('dragstart', e => {
                const card = e.target.closest && e.target.closest('.file-card[data-id]');
                if (!card) return;
                if (!state.selected.has(card.dataset.id)) Selection.single(card.dataset.id);
                e.dataTransfer.setData('application/x-dm-ids', JSON.stringify(Selection.ids()));
                e.dataTransfer.effectAllowed = 'move';
                card.classList.add('dragging');
            });
            $('#fileGrid').addEventListener('dragend', e => {
                const card = e.target.closest && e.target.closest('.file-card');
                if (card) card.classList.remove('dragging');
                this.highlight(null);
            });
        }
    };

    /* =====================================================================
       KEYBOARD
       ===================================================================== */
    function gridColumns(cards) {
        if (state.view === 'list' || cards.length < 2) return 1;
        const top = cards[0].offsetTop;
        let n = 0;
        for (const c of cards) { if (c.offsetTop !== top) break; n++; }
        return Math.max(1, n);
    }
    function focusCard(c) {
        if (!c) return;
        $$('#fileGrid .file-card[tabindex="0"]').forEach(x => { x.tabIndex = -1; });
        c.tabIndex = 0; c.focus(); state.focusKey = cardKey(c);
    }
    function activateCard(card) {
        if (card.dataset.folderOpen) switchFolder(card.dataset.folderOpen);
        else if (card.dataset.id) { Selection.single(card.dataset.id); Details.open(card.dataset.id); }
    }
    function onGridKeydown(e) {
        const card = e.target.closest('.file-card');
        if (!card || e.target !== card) return;
        const cards = $$('#fileGrid .file-card');
        const i = cards.indexOf(card);
        const cols = gridColumns(cards);
        let j = null;
        switch (e.key) {
            case 'ArrowRight': j = i + 1; break;
            case 'ArrowLeft': j = i - 1; break;
            case 'ArrowDown': j = i + cols; break;
            case 'ArrowUp': j = i - cols; break;
            case 'Home': j = 0; break;
            case 'End': j = cards.length - 1; break;
            case 'Enter': e.preventDefault(); activateCard(card); return;
            case ' ': e.preventDefault(); if (card.dataset.id) { if (e.shiftKey) Selection.range(card.dataset.id); else Selection.toggle(card.dataset.id); } return;
            case 'ContextMenu': e.preventDefault(); openCardMenu(card); return;
            case 'F10': if (e.shiftKey) { e.preventDefault(); openCardMenu(card); } return;
            default: return;
        }
        e.preventDefault();
        const next = cards[Math.max(0, Math.min(cards.length - 1, j))];
        focusCard(next);
        if (e.shiftKey && next && next.dataset.id) Selection.range(next.dataset.id);
    }
    function onTreeKeydown(e) {
        const item = e.target.closest('.tree-item');
        if (!item || e.target !== item) return;
        const items = $$('#folderTree .tree-item');
        const i = items.indexOf(item);
        const key = item.dataset.folder;
        const focusItem = el => { if (!el) return; items.forEach(x => { x.tabIndex = -1; }); el.tabIndex = 0; el.focus(); };
        const menu = () => { const r = item.getBoundingClientRect(); ContextMenu.open(folderMenuItems(key), r.left + 40, r.bottom - 8, item); };
        switch (e.key) {
            case 'ArrowDown': e.preventDefault(); focusItem(items[i + 1]); break;
            case 'ArrowUp': e.preventDefault(); focusItem(items[i - 1]); break;
            case 'Home': e.preventDefault(); focusItem(items[0]); break;
            case 'End': e.preventDefault(); focusItem(items[items.length - 1]); break;
            case 'ArrowRight':
                e.preventDefault();
                if (item.hasAttribute('aria-expanded')) {
                    if (item.getAttribute('aria-expanded') === 'false') { state.expanded[key] = true; Prefs.save(); renderTree(); }
                    else focusItem(item.querySelector('[role="group"] > .tree-item'));
                }
                break;
            case 'ArrowLeft':
                e.preventDefault();
                if (item.getAttribute('aria-expanded') === 'true') { state.expanded[key] = false; Prefs.save(); renderTree(); }
                else focusItem(item.parentElement.closest('.tree-item'));
                break;
            case 'Enter': case ' ': e.preventDefault(); switchFolder(key); break;
            case 'F2': e.preventDefault(); Folders.edit(key); break;
            case 'ContextMenu': e.preventDefault(); menu(); break;
            case 'F10': if (e.shiftKey) { e.preventDefault(); menu(); } break;
        }
    }
    function onTabsKeydown(e) {
        const tabs = $$('#tabs [role="tab"]');
        const i = tabs.indexOf(document.activeElement);
        if (i < 0) return;
        let j = null;
        if (e.key === 'ArrowRight') j = (i + 1) % tabs.length;
        else if (e.key === 'ArrowLeft') j = (i - 1 + tabs.length) % tabs.length;
        else if (e.key === 'Home') j = 0;
        else if (e.key === 'End') j = tabs.length - 1;
        if (j === null) return;
        e.preventDefault(); setTab(tabs[j].dataset.tab); tabs[j].focus();
    }
    function selectionOrFocused() {
        if (state.selected.size) return Selection.ids();
        const c = document.activeElement && document.activeElement.closest && document.activeElement.closest('#fileGrid .file-card[data-id]');
        return c ? [c.dataset.id] : [];
    }
    /** Function keys F1–F10 (F11/F12 stay with the browser: full screen / dev tools). */
    const REGIONS = ['#folderTree', '#tabs', '#fileGrid', '#detailsPanel'];
    const FunctionKeys = {
        map: {
            F1: () => window.DMManual ? window.DMManual.open() : openHelp(),
            F2: () => { const ids = selectionOrFocused(); if (ids.length === 1) Actions.rename(ids[0]); else Toast.info(t('fkeys.selectOne')); },
            F3: () => focusSearch(),
            F4: () => { if (state.tab !== 'files') setTab('files'); $('#fileInput').click(); },
            F5: () => { Files.subscribeFolder(state.currentFolder); scheduleRender(); Toast.success(t('fkeys.refreshed')); },
            F6: (e) => FunctionKeys.cycleRegion(e.shiftKey ? -1 : 1),
            F7: () => Folders.create(state.tab === 'files' ? state.currentFolder : null),
            F8: () => { const ids = selectionOrFocused(); if (!ids.length) { Toast.info(t('fkeys.selectSome')); return; } if (state.tab === 'trash') Actions.deleteForever(ids); else Actions.softDelete(ids); },
            F9: () => window.DMNotes && window.DMNotes.open(),
            F10: () => window.DMTools && window.DMTools.palette()
        },
        run(k, e) { const fn = this.map[k]; if (fn) fn(e); },
        cycleRegion(dir) {
            const regions = REGIONS.map(sel => $(sel)).filter(el => el && !el.hidden && el.offsetParent !== null);
            if (!regions.length) return;
            const cur = regions.findIndex(r => r.contains(document.activeElement));
            const next = regions[(cur + dir + regions.length) % regions.length];
            const target = next.querySelector('[tabindex="0"]') || next.querySelector('button, [tabindex="-1"]') || next;
            if (target === next && !next.hasAttribute('tabindex')) next.setAttribute('tabindex', '-1');
            target.focus();
            announce(t('fkeys.region.' + next.id));
        }
    };
    function onGlobalKeydown(e) {
        if (Modal.stack.length) return;
        const mod = e.ctrlKey || e.metaKey;
        const typing = isTypingTarget(e.target);
        const k = e.key;
        if (mod && k.toLowerCase() === 'k') { e.preventDefault(); focusSearch(); return; }
        if (k === 'Escape') {
            if (ContextMenu.isOpen()) { ContextMenu.close(); return; }
            if (Settings.isOpen()) { Settings.close(); return; }
            if (e.target === $('#searchInput')) { if (state.search) { $('#searchInput').value = ''; applySearch(''); } else e.target.blur(); return; }
            if (QueuePanel.isOpen()) { QueuePanel.close(); $('#queueToggle').focus(); return; }
            if (window.DMSyncPanel && window.DMSyncPanel.isOpen()) { window.DMSyncPanel.close(); return; }
            if (Details.isOpen()) { Details.close(); return; }
            if (document.body.classList.contains('sidebar-open')) { closeMobileSidebar(); $('#sidebarToggle').focus(); return; }
            if (state.selected.size) { Selection.clear(); announce(t('selection.cleared')); }
            return;
        }
        if (/^F([1-9]|10)$/.test(k) && !mod && !e.altKey && !(k === 'F10' && e.shiftKey)) { e.preventDefault(); FunctionKeys.run(k, e); return; }
        if (mod && e.shiftKey && k.toLowerCase() === 'p') { e.preventDefault(); window.DMTools && window.DMTools.palette(); return; }
        if (typing) return;
        if (mod && k.toLowerCase() === 'a') { if (state.tab !== 'stats') { e.preventDefault(); Selection.all(); } return; }
        if (mod || e.altKey) return;
        if (k === '?') { e.preventDefault(); openHelp(); return; }
        if (k === '/') { e.preventDefault(); focusSearch(); return; }
        switch (k.toLowerCase()) {
            case 'u': e.preventDefault(); if (state.tab !== 'files') setTab('files'); $('#fileInput').click(); break;
            case 'n': e.preventDefault(); Folders.create(null); break;
            case 'g': setView('grid'); break;
            case 'l': setView('list'); break;
            case 'f': { const ids = selectionOrFocused(); if (ids.length && state.tab !== 'trash') Actions.toggleFavorite(ids); break; }
            case 'delete': {
                const ids = selectionOrFocused();
                if (!ids.length) break;
                e.preventDefault();
                if (state.tab === 'trash') Actions.deleteForever(ids); else Actions.softDelete(ids);
                break;
            }
            case '1': case '2': case '3': case '4': case '5': setTab(['files', 'recent', 'favorites', 'trash', 'stats'][Number(k) - 1]); break;
        }
    }

    /* =====================================================================
       SEARCH (debounced)
       ===================================================================== */
    function applySearch(value) {
        const q = String(value || '').trim();
        if (q === state.search) return;
        state.search = q;
        state.renderLimit = C.RENDER_BATCH;
        if (q && state.tab === 'stats') state.tab = 'files';
        Selection.clear();
        scheduleRender();
        if (q) setTimeout(() => announce(t('search.announce', { count: state.visibleIds.length, q })), 300);
    }
    const debouncedSearch = debounce(applySearch, C.SEARCH_DEBOUNCE);

    /* =====================================================================
       UI EVENT BINDING (delegation)
       ===================================================================== */
    function bindUI() {
        $('#appVersion').textContent = 'v' + C.APP_VERSION;
        $('#footerCopy').textContent = `© ${C.COPYRIGHT_YEAR} ${C.COPYRIGHT_HOLDER}`;
        $('#searchKbd').textContent = `${MOD_LABEL} K`;

        $('#sidebarToggle').addEventListener('click', toggleSidebar);
        $('#sidebarBackdrop').addEventListener('click', closeMobileSidebar);
        $('#searchInput').addEventListener('input', e => { $('#searchClear').hidden = !e.target.value; debouncedSearch(e.target.value); });
        $('#searchInput').addEventListener('keydown', e => { if (e.key === 'Enter') applySearch(e.target.value); });
        $('#searchClear').addEventListener('click', () => { $('#searchInput').value = ''; applySearch(''); $('#searchInput').focus(); });

        // Language switch (topbar) + settings radios
        $('#langSwitch').addEventListener('click', e => { const b = e.target.closest('[data-lang]'); if (b) window.I18n.setLang(b.dataset.lang); });
        $('#settingsBtn').addEventListener('click', e => { e.stopPropagation(); Settings.isOpen() ? Settings.close() : Settings.open(); });
        $('#settingsMenu').addEventListener('change', e => {
            const x = e.target;
            if (x.name === 'density') setDensity(x.value);
            if (x.name === 'cardSize') { state.cardSize = x.value; Prefs.save(); scheduleRender(); }
            if (x.name === 'theme') { state.theme = x.value; Prefs.save(); applyPrefsToDOM(); }
            if (x.name === 'lang') window.I18n.setLang(x.value);
        });
        $('#settingsMenu').addEventListener('keydown', e => { if (e.key === 'Tab') trapFocus(e, $('#settingsMenu')); });
        $('#settingsProfileBtn').addEventListener('click', () => { Settings.close(false); window.DMUser.edit(); });
        $('#settingsHelpBtn').addEventListener('click', () => { Settings.close(false); openHelp(); });
        $('#settingsAboutBtn').addEventListener('click', () => { Settings.close(false); openAbout(); });
        $('#footerAbout').addEventListener('click', openAbout);
        document.addEventListener('mousedown', e => {
            if (Settings.isOpen() && !e.target.closest('#settingsMenu') && !e.target.closest('#settingsBtn')) Settings.close(false);
        });
        if (window.matchMedia) window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => { if (state.theme === 'auto') applyPrefsToDOM(); });
        window.addEventListener('resize', debounce(() => { if (!isMobile()) closeMobileSidebar(); applyPrefsToDOM(); }, 150));

        // Sidebar
        const tree = $('#folderTree');
        tree.addEventListener('click', e => {
            const item = e.target.closest('.tree-item');
            if (!item) return;
            const key = item.dataset.folder;
            if (e.target.closest('[data-folder-menu]')) {
                const r = e.target.closest('[data-folder-menu]').getBoundingClientRect();
                ContextMenu.open(folderMenuItems(key), r.left, r.bottom + 4, item);
                return;
            }
            if (e.target.closest('[data-chevron]')) { state.expanded[key] = !state.expanded[key]; Prefs.save(); renderTree(); return; }
            switchFolder(key);
        });
        tree.addEventListener('contextmenu', e => {
            const item = e.target.closest('.tree-item');
            if (!item) return;
            e.preventDefault();
            ContextMenu.open(folderMenuItems(item.dataset.folder), e.clientX, e.clientY, item);
        });
        tree.addEventListener('keydown', onTreeKeydown);
        $('#newFolderBtn').addEventListener('click', () => Folders.create(null));
        $('#newFolderInlineBtn').addEventListener('click', () => Folders.create(null));
        $('#newSubfolderBtn').addEventListener('click', () => Folders.create(state.currentFolder));
        $('#dupMergeBtn').addEventListener('click', () => Folders.mergeDuplicates());
        $('#quickFilters').addEventListener('click', e => {
            const b = e.target.closest('[data-quick]');
            if (!b) return;
            const q = b.dataset.quick;
            if (q === 'all') { clearAllFilters(); setTab('files'); return; }
            setTab(q === 'recent' ? 'recent' : q === 'favorites' ? 'favorites' : 'trash');
        });
        $('#typeList').addEventListener('click', e => {
            const b = e.target.closest('[data-type]');
            if (!b) return;
            const x = b.dataset.type, F = state.filters;
            F.types = F.types.includes(x) ? F.types.filter(y => y !== x) : [...F.types, x];
            if (state.tab === 'stats') state.tab = 'files';
            state.renderLimit = C.RENDER_BATCH;
            Prefs.save(); scheduleRender(); closeMobileSidebar();
        });
        $('#tagList').addEventListener('click', e => {
            const b = e.target.closest('[data-tag]');
            if (!b) return;
            const x = b.dataset.tag, F = state.filters;
            F.tags = F.tags.includes(x) ? F.tags.filter(y => y !== x) : [...F.tags, x];
            if (state.tab === 'stats') state.tab = 'files';
            Prefs.save(); scheduleRender(); closeMobileSidebar();
        });

        // Tabs + header
        $('#tabs').addEventListener('click', e => { const x = e.target.closest('[role="tab"]'); if (x) setTab(x.dataset.tab); });
        $('#tabs').addEventListener('keydown', onTabsKeydown);
        $('#breadcrumb').addEventListener('click', e => { const b = e.target.closest('[data-crumb]'); if (b) switchFolder(b.dataset.crumb); });
        $('#uploadBtn').addEventListener('click', () => $('#fileInput').click());
        $('#emptyTrashBtn').addEventListener('click', () => Actions.emptyTrash());
        const dz = $('#dropzone');
        dz.addEventListener('click', () => $('#fileInput').click());
        dz.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('#fileInput').click(); } });
        $('#fileInput').addEventListener('change', e => { Upload.enqueue(e.target.files, state.currentFolder); e.target.value = ''; });

        // Toolbar
        $('#viewGridBtn').addEventListener('click', () => setView('grid'));
        $('#viewListBtn').addEventListener('click', () => setView('list'));
        $('#densityBtn').addEventListener('click', () => setDensity(state.density === 'compact' ? 'comfortable' : 'compact'));
        $('#sortSelect').addEventListener('change', e => { state.sort = e.target.value; Prefs.save(); scheduleRender(); });
        $('#filtersBtn').addEventListener('click', openFilters);
        $('#selectAllBtn').addEventListener('click', () => (state.selected.size && state.selected.size === state.visibleIds.length ? Selection.clear() : Selection.all()));
        $('#activeFilters').addEventListener('click', e => {
            const b = e.target.closest('[data-remove-filter]');
            if (!b) return;
            const key = b.dataset.removeFilter, F = state.filters;
            if (key === 'all') state.filters = defaultFilters();
            else if (key.startsWith('type:')) F.types = F.types.filter(x => x !== key.slice(5));
            else if (key.startsWith('tag:')) F.tags = F.tags.filter(x => x !== key.slice(4));
            else if (key === 'date') { F.dateFrom = ''; F.dateTo = ''; }
            else if (key === 'size') { F.sizeMin = ''; F.sizeMax = ''; }
            else if (key === 'uploader') F.uploader = '';
            Prefs.save(); scheduleRender();
        });

        // File grid (event delegation)
        const grid = $('#fileGrid');
        grid.addEventListener('click', e => {
            const actionEl = e.target.closest('[data-action]');
            const card = e.target.closest('.file-card');
            if (actionEl) {
                const a = actionEl.dataset.action;
                const id = card && card.dataset.id;
                const qid = actionEl.dataset.qid;
                e.stopPropagation();
                switch (a) {
                    case 'check': if (e.shiftKey) { e.preventDefault(); Selection.range(id); } else Selection.toggle(id); return;
                    case 'fav': Actions.toggleFavorite([id]); return;
                    case 'preview': Actions.preview(id); return;
                    case 'download': Actions.download([id]); return;
                    case 'more': openCardMenu(card); return;
                    case 'restore': Actions.restore([id]); return;
                    case 'purge': Actions.deleteForever([id]); return;
                    case 'cancel-upload': Upload.cancel(qid); return;
                    case 'retry-upload': Upload.retry(qid); return;
                    case 'remove-upload': Upload.remove(qid); return;
                    case 'load-more': state.renderLimit += C.RENDER_BATCH; scheduleRender(); return;
                    case 'upload': $('#fileInput').click(); return;
                    case 'go-files': setTab('files'); return;
                    case 'clear-all': clearAllFilters(); return;
                }
                return;
            }
            if (!card) return;
            if (card.dataset.folderOpen) { switchFolder(card.dataset.folderOpen); return; }
            if (!card.dataset.id) return;
            const id = card.dataset.id;
            focusCard(card);
            if (e.metaKey || e.ctrlKey) Selection.toggle(id);
            else if (e.shiftKey) Selection.range(id);
            else { Selection.single(id); Details.open(id); }
        });
        grid.addEventListener('dblclick', e => {
            const card = e.target.closest('.file-card[data-id]');
            if (!card || e.target.closest('[data-action]')) return;
            const f = Files.byId(card.dataset.id);
            if (f && !f.deletedAt) previewKind(f.filename) ? Actions.preview(f.id) : Actions.download([f.id]);
        });
        grid.addEventListener('contextmenu', e => {
            const card = e.target.closest('.file-card');
            if (!card || card.dataset.upload) return;
            e.preventDefault();
            openCardMenu(card, e);
        });
        grid.addEventListener('keydown', onGridKeydown);

        // Details panel
        $('#detailsClose').addEventListener('click', () => Details.close());
        $('#detailsBody').addEventListener('click', e => {
            const id = state.detailsId;
            const rm = e.target.closest('[data-remove-tag]');
            if (rm) {
                const f = Files.byId(id);
                if (!f) return;
                const i = Number(rm.dataset.removeTag);
                const removed = f.tags[i];
                Actions.setTags(f, f.tags.filter((_, j) => j !== i));
                if (removed) logActivity(f, 'tag', `− ${removed.name}`);
                return;
            }
            const b = e.target.closest('[data-detail]');
            if (!b) return;
            const T = window.DMTools;
            ({
                preview: () => Actions.preview(id), download: () => Actions.download([id]), rename: () => Actions.rename(id),
                move: () => Actions.move([id]), link: () => Actions.copyLink(id, b), share: () => T.share([id]), qr: () => T.qr(id),
                fav: () => Actions.toggleFavorite([id]), delete: () => Actions.softDelete([id]), restore: () => Actions.restore([id]),
                purge: () => Actions.deleteForever([id]), verify: () => T.verify(id), 'add-tag': addTagFromDetails
            })[b.dataset.detail]();
        });
        $('#detailsBody').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'tagNameInput') { e.preventDefault(); addTagFromDetails(); } });

        // Selection bar
        $('#selectionBar').addEventListener('click', e => {
            const b = e.target.closest('[data-bulk]');
            if (!b) return;
            const ids = Selection.ids();
            const T = window.DMTools;
            ({
                download: () => Actions.download(ids), zip: () => T.zip(ids), favorite: () => Actions.toggleFavorite(ids),
                tag: () => Actions.bulkTag(ids), move: () => Actions.move(ids), delete: () => Actions.softDelete(ids),
                restore: () => Actions.restore(ids), purge: () => Actions.deleteForever(ids)
            })[b.dataset.bulk]();
        });
        $('#selectionClear').addEventListener('click', () => Selection.clear());

        // Status bar + queue
        $('#queueToggle').addEventListener('click', () => QueuePanel.toggle());
        $('#errorsBtn').addEventListener('click', () => QueuePanel.open());
        $('#queueClose').addEventListener('click', () => { QueuePanel.close(); $('#queueToggle').focus(); });
        $('#queueRetryAll').addEventListener('click', () => Upload.retryAll());
        $('#queueClear').addEventListener('click', () => Upload.clearFinished());
        $('#queueList').addEventListener('click', e => {
            const b = e.target.closest('[data-q]');
            if (!b) return;
            ({ cancel: Upload.cancel, retry: Upload.retry, remove: Upload.remove })[b.dataset.q].call(Upload, b.dataset.id);
        });
        $('#helpBtn').addEventListener('click', openHelp);
        $('#paletteBtn').addEventListener('click', () => window.DMTools.palette());
        $('#notesBtn').addEventListener('click', () => window.DMNotes.open());
        $('#syncIndicator').addEventListener('click', () => window.DMSyncPanel.open());
        $('#toolList').addEventListener('click', e => {
            const b = e.target.closest('[data-tool]');
            if (!b) return;
            closeMobileSidebar();
            ({
                palette: () => window.DMTools.palette(), notes: () => window.DMNotes.open(), sync: () => window.DMSyncPanel.open(),
                dups: () => window.DMTools.findDuplicates(), csv: () => window.DMTools.exportCsv(), manual: () => window.DMManual.open()
            })[b.dataset.tool]();
        });

        document.addEventListener('keydown', onGlobalKeydown);
        ContextMenu.init();
        DragDrop.init();
    }

    /* =====================================================================
       BOOT
       ===================================================================== */
    bus.on('files:changed', scheduleRender);
    bus.on('folders:changed', scheduleRender);
    bus.on('queue:changed', () => { renderQueue(); renderStatusBar(); scheduleRender(); });
    bus.on('user:changed', () => { Presence.announce(); syncSettings(); scheduleRender(); });

    window.I18n.onChange(() => {
        renderLangSwitch();
        syncSettings();
        Network.update();
        Presence.render();
        scheduleRender();
    });

    window.DMApp = { database, Files, Folders, Actions, Selection, Upload, Security, Details, switchFolder, scheduleRender, displayName, setTab, toRecord, openHelp, openAbout, focusSearch, getVisibleFiles: () => getVisibleFiles(), state };

    async function init() {
        window.I18n.init();
        Prefs.load();
        bindUI();
        renderLangSwitch();
        applyPrefsToDOM();
        Network.init();
        renderAll();
        await Auth.init();
        if (window.DMUser) window.DMUser.ensure(); // non-blocking: data loads while the welcome dialog is open
        Presence.init();
        Folders.init();
        Files.initAll();
        Files.subscribeFolder(state.currentFolder);
        setInterval(() => Trash.purgeExpired(), 3600 * 1000);
        setInterval(() => { if (state.tab === 'recent' || state.detailsId) scheduleRender(); }, 60 * 1000);
        bus.emit('app:ready');
        // Shortcuts from the installed app (manifest) or links: #upload, #notes, #manual, #sync
        const hash = location.hash.slice(1);
        if (hash === 'notes') window.DMNotes.open();
        else if (hash === 'manual') window.DMManual.open();
        else if (hash === 'sync') window.DMSyncPanel.open();
        else if (hash === 'upload') { $('#dropzone').classList.add('drag-over'); setTimeout(() => $('#dropzone').classList.remove('drag-over'), 1500); }
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => init().catch(e => handleError(e, 'init')));
    else init().catch(e => handleError(e, 'init'));
})();
