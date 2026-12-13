/*!
 * Delad Mapp Online · core.js
 * © 2026 Vinicio Atiencia
 *
 * Shared foundation used by every module: utilities, file types, global state,
 * event bus, preferences, error handling, toasts and accessible modals.
 * Replaces the copies of escapeHtml/formatSize/showToast/getFileIcon that were
 * duplicated in index.html, tools.js, notas.js, recent.js and user-register.js.
 */
(function () {
    'use strict';
    const C = window.DM_CONFIG;
    const t = (k, p) => window.I18n.t(k, p);

    /* =====================================================================
       UTILITIES
       ===================================================================== */
    const $ = (sel, root = document) => root.querySelector(sel);
    const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
    const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
    const MOD_LABEL = IS_MAC ? '⌘' : 'Ctrl';
    const DAY_MS = 864e5;

    function escapeHtml(str) {
        return String(str ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }
    function escapeRegex(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
    function highlight(text, q) {
        text = String(text ?? '');
        if (!q) return escapeHtml(text);
        const re = new RegExp(escapeRegex(q), 'ig');
        let out = '', last = 0, m;
        while ((m = re.exec(text))) {
            out += escapeHtml(text.slice(last, m.index)) + '<mark>' + escapeHtml(m[0]) + '</mark>';
            last = m.index + m[0].length;
            if (!m[0].length) re.lastIndex++;
        }
        return out + escapeHtml(text.slice(last));
    }
    function formatSize(bytes) {
        bytes = Number(bytes) || 0;
        if (bytes <= 0) return '0 B';
        const k = 1024, sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
        const i = Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
        return new Intl.NumberFormat(window.I18n.locale, { maximumFractionDigits: i ? 1 : 0 }).format(bytes / Math.pow(k, i)) + ' ' + sizes[i];
    }
    function formatNumber(n) { return new Intl.NumberFormat(window.I18n.locale).format(n); }
    function toMs(d) {
        if (typeof d === 'number') return d;
        const v = Date.parse(d);
        return isNaN(v) ? 0 : v;
    }
    function relativeTime(ts) {
        const rtf = new Intl.RelativeTimeFormat(window.I18n.locale, { numeric: 'auto' });
        const diff = (toMs(ts) - Date.now()) / 1000;
        const abs = Math.abs(diff);
        const units = [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]];
        for (const [u, s] of units) if (abs >= s) return rtf.format(Math.round(diff / s), u);
        return t('time.justNow');
    }
    function formatDate(d) {
        const ms = toMs(d);
        if (!ms) return '—';
        return new Date(ms).toLocaleString(window.I18n.locale, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    }
    function debounce(fn, ms) { let h; return (...a) => { clearTimeout(h); h = setTimeout(() => fn(...a), ms); }; }
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    function getExt(name) {
        const n = String(name || '');
        const i = n.lastIndexOf('.');
        return i > 0 && i < n.length - 1 ? n.slice(i + 1).toLowerCase() : '';
    }
    function sanitizeFilename(name) {
        const clean = String(name).normalize('NFC')
            .replace(/[\\/:*?"<>|#\[\]\u0000-\u001f]/g, '_')
            .replace(/\s+/g, '_').replace(/_+/g, '_').slice(0, 180);
        return clean || 'file';
    }
    function validateName(v, { max = 200 } = {}) {
        if (!v) return t('validation.empty');
        if (v.length > max) return t('validation.tooLong', { max });
        if (/[\\/:*?"<>|\u0000-\u001f]/.test(v)) return t('validation.badChars');
        if (/^\.+$/.test(v)) return t('validation.invalid');
        return null;
    }
    /** Normalises a name for duplicate detection: "  Bílder " → "bilder" */
    function normalizeName(s) {
        return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[\s_\-]+/g, ' ').trim();
    }
    function slugify(s) {
        return String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
            .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32) || 'folder';
    }
    function safeUrl(u) { return /^https:\/\//i.test(String(u || '')) ? String(u) : ''; }
    function uid() { return Math.random().toString(36).slice(2, 10); }
    function initials(name) {
        const p = String(name || '?').trim().split(/\s+/);
        return ((p[0] || '?')[0] + (p[1] ? p[1][0] : '')).toUpperCase();
    }
    const TAG_COLORS = ['blue', 'violet', 'green', 'amber', 'red', 'cyan', 'pink', 'slate'];
    function colorFromString(s) {
        let h = 0;
        for (const ch of String(s)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
        return TAG_COLORS[h % (TAG_COLORS.length - 1)];
    }
    function colorVar(c) {
        if (TAG_COLORS.includes(c)) return `var(--tag-${c})`;
        if (/^#[0-9a-f]{3,8}$/i.test(String(c || ''))) return c;
        return 'var(--tag-slate)';
    }
    function isTypingTarget(el) {
        return el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
    }
    function announce(msg) {
        const el = $('#srAnnouncer');
        if (!el) return;
        el.textContent = '';
        setTimeout(() => { el.textContent = msg; }, 30);
    }
    function loadScript(src) {
        return new Promise((resolve, reject) => {
            if (document.querySelector(`script[src="${src}"]`)) { resolve(); return; }
            const s = document.createElement('script');
            s.src = src; s.async = true;
            s.onload = resolve; s.onerror = () => reject(new Error('script ' + src));
            document.head.appendChild(s);
        });
    }
    async function copyText(text) {
        try { await navigator.clipboard.writeText(text); return true; }
        catch (e) {
            const ta = document.createElement('textarea');
            ta.value = text; ta.setAttribute('readonly', '');
            ta.style.position = 'fixed'; ta.style.opacity = '0';
            document.body.appendChild(ta); ta.select();
            let ok = false;
            try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
            ta.remove();
            return ok;
        }
    }

    /* =====================================================================
       FILE TYPES (single source of truth)
       ===================================================================== */
    const CATEGORIES = {
        docs: { icon: 'fa-file-lines', fileIcon: 'fa-file-lines', ext: ['pdf', 'doc', 'docx', 'dot', 'dotx', 'odt', 'rtf', 'txt', 'md', 'xls', 'xlsx', 'xlsm', 'ods', 'csv', 'ppt', 'pptx', 'ppsx', 'odp', 'pages', 'numbers', 'key', 'epub', 'log'] },
        images: { icon: 'fa-image', fileIcon: 'fa-file-image', ext: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'tif', 'tiff', 'ico', 'heic', 'heif', 'raw', 'cr2', 'psd', 'ai', 'eps', 'avif'] },
        videos: { icon: 'fa-film', fileIcon: 'fa-file-video', ext: ['mp4', 'webm', 'mov', 'avi', 'mkv', 'flv', 'wmv', 'm4v', '3gp'] },
        audio: { icon: 'fa-music', fileIcon: 'fa-file-audio', ext: ['mp3', 'wav', 'ogg', 'flac', 'aac', 'm4a', 'wma', 'opus'] },
        archives: { icon: 'fa-file-zipper', fileIcon: 'fa-file-zipper', ext: ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'tgz'] },
        cad: { icon: 'fa-compass-drafting', fileIcon: 'fa-compass-drafting', ext: ['dwg', 'dxf', 'dwf', 'dwfx', 'dgn', 'rvt', 'rfa', 'rte', 'ifc', 'nwd', 'nwc', 'skp', '3ds', '3dm', 'obj', 'stl', 'fbx', 'step', 'stp', 'iges', 'igs', 'plt', 'ctb', 'geo', 'trm', 'bup', 'ln3', 'gsi', 'job', 'las', 'laz', 'xyz', 'kof', 'sos'] },
        code: { icon: 'fa-code', fileIcon: 'fa-file-code', ext: ['html', 'htm', 'css', 'js', 'jsx', 'ts', 'tsx', 'json', 'xml', 'yaml', 'yml', 'php', 'py', 'java', 'c', 'cpp', 'h', 'cs', 'go', 'rb', 'rs', 'sql', 'sh', 'bat', 'ps1', 'ttf', 'otf', 'woff', 'woff2', 'eot'] },
        other: { icon: 'fa-file', fileIcon: 'fa-file', ext: [] }
    };
    const EXT_TO_CAT = {};
    Object.entries(CATEGORIES).forEach(([cat, c]) => c.ext.forEach(e => { EXT_TO_CAT[e] = cat; }));
    const EXT_ICON = {
        pdf: 'fa-file-pdf', doc: 'fa-file-word', docx: 'fa-file-word', dot: 'fa-file-word', dotx: 'fa-file-word', odt: 'fa-file-word',
        xls: 'fa-file-excel', xlsx: 'fa-file-excel', xlsm: 'fa-file-excel', ods: 'fa-file-excel', csv: 'fa-file-csv',
        ppt: 'fa-file-powerpoint', pptx: 'fa-file-powerpoint', ppsx: 'fa-file-powerpoint', odp: 'fa-file-powerpoint',
        dwg: 'fa-draw-polygon', dxf: 'fa-draw-polygon', rvt: 'fa-cubes', rfa: 'fa-cubes', ifc: 'fa-cubes',
        skp: 'fa-cube', '3ds': 'fa-cube', obj: 'fa-cube', stl: 'fa-cube', fbx: 'fa-cube',
        las: 'fa-braille', laz: 'fa-braille', xyz: 'fa-braille', gsi: 'fa-location-crosshairs', geo: 'fa-location-crosshairs',
        ttf: 'fa-font', otf: 'fa-font', woff: 'fa-font', woff2: 'fa-font', eot: 'fa-font'
    };
    const EXT_COLOR = { pdf: 'var(--ft-pdf)', doc: 'var(--ft-word)', docx: 'var(--ft-word)', odt: 'var(--ft-word)', xls: 'var(--ft-excel)', xlsx: 'var(--ft-excel)', xlsm: 'var(--ft-excel)', csv: 'var(--ft-excel)', ods: 'var(--ft-excel)', ppt: 'var(--ft-ppt)', pptx: 'var(--ft-ppt)', ppsx: 'var(--ft-ppt)', odp: 'var(--ft-ppt)' };
    const PREVIEW = {
        image: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'ico', 'avif'],
        video: ['mp4', 'webm', 'mov', 'm4v'],
        audio: ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'opus'],
        pdf: ['pdf'],
        text: ['txt', 'md', 'csv', 'json', 'xml', 'log', 'yaml', 'yml', 'kof', 'xyz', 'gsi']
    };
    function categoryOf(name) { return EXT_TO_CAT[getExt(name)] || 'other'; }
    function categoryLabel(cat) { return t('cat.' + cat); }
    function fileIcon(name) { return EXT_ICON[getExt(name)] || CATEGORIES[categoryOf(name)].fileIcon; }
    function fileColor(name) { return EXT_COLOR[getExt(name)] || `var(--cat-${categoryOf(name)})`; }
    function previewKind(name) {
        const e = getExt(name);
        for (const k of Object.keys(PREVIEW)) if (PREVIEW[k].includes(e)) return k;
        return null;
    }

    /* =====================================================================
       GLOBAL STATE + EVENT BUS
       ===================================================================== */
    const defaultFilters = () => ({ types: [], tags: [], dateFrom: '', dateTo: '', sizeMin: '', sizeMax: '', uploader: '' });
    const state = {
        user: { uid: null, name: '', firstName: '', lastName: '' },
        folders: {},
        foldersLoaded: false,
        legacyFolders: {},          // custom_folders/ (v2)
        allFiles: [],
        folderFiles: [],
        filesLoaded: false,
        currentFolder: 'general',
        tab: 'files',
        view: 'grid',
        density: 'comfortable',
        cardSize: 'm',
        theme: 'dark',
        sort: 'date-desc',
        search: '',
        filters: defaultFilters(),
        selected: new Set(),
        lastSelectedId: null,
        visibleIds: [],
        expanded: {},
        sidebarOpen: true,
        detailsId: null,
        focusKey: null,
        queue: [],
        online: navigator.onLine,
        dbConnected: false,
        renderLimit: C.RENDER_BATCH,
        pendingFolder: null,
        index: null
    };
    const bus = {
        handlers: {},
        on(evt, fn) { (this.handlers[evt] = this.handlers[evt] || []).push(fn); },
        emit(evt, data) {
            (this.handlers[evt] || []).forEach(fn => { try { fn(data); } catch (err) { console.error('[bus]', evt, err); } });
        }
    };

    /* =====================================================================
       PREFERENCES (localStorage)
       ===================================================================== */
    const PREF_KEYS = ['currentFolder', 'tab', 'view', 'density', 'cardSize', 'theme', 'sort', 'expanded', 'sidebarOpen'];
    const Prefs = {
        load() {
            try {
                const raw = localStorage.getItem(C.LS_KEY);
                if (!raw) return;
                const p = JSON.parse(raw);
                PREF_KEYS.forEach(k => { if (p[k] !== undefined && p[k] !== null) state[k] = p[k]; });
                state.filters = { ...defaultFilters(), ...(p.filters || {}) };
                if (!Array.isArray(state.filters.types)) state.filters.types = [];
                if (!Array.isArray(state.filters.tags)) state.filters.tags = [];
                if (!['files', 'recent', 'favorites', 'trash', 'stats'].includes(state.tab)) state.tab = 'files';
            } catch (e) { console.warn('prefs', e); }
        },
        save: debounce(() => {
            try {
                const out = { filters: state.filters };
                PREF_KEYS.forEach(k => { out[k] = state[k]; });
                localStorage.setItem(C.LS_KEY, JSON.stringify(out));
            } catch (e) { /* private mode */ }
        }, 200)
    };

    /* =====================================================================
       ERROR HANDLING
       ===================================================================== */
    const KNOWN_ERRORS = ['storage/unauthorized', 'storage/unauthenticated', 'storage/canceled', 'storage/quota-exceeded',
        'storage/retry-limit-exceeded', 'storage/object-not-found', 'storage/bucket-not-found', 'storage/project-not-found',
        'storage/invalid-checksum', 'storage/server-file-wrong-size', 'storage/unknown', 'PERMISSION_DENIED',
        'auth/operation-not-allowed', 'network', 'clipboard', 'app/no-url', 'cloudinary/too-large', 'cloudinary/error',
        'download/failed', 'agent/unreachable', 'agent/unauthorized'];
    const CRITICAL_CODES = new Set(['storage/unauthorized', 'storage/unauthenticated', 'storage/bucket-not-found', 'storage/project-not-found', 'PERMISSION_DENIED']);
    const RETRYABLE_CODES = new Set(['storage/retry-limit-exceeded', 'storage/unknown', 'network', 'storage/server-file-wrong-size', 'storage/invalid-checksum']);

    function errorCode(error) {
        let code = (error && (error.code || error.name)) || 'unknown';
        const msg = String((error && error.message) || '');
        if (/permission[_ ]denied/i.test(code) || /permission[_ ]denied/i.test(msg)) code = 'PERMISSION_DENIED';
        if (!navigator.onLine && code !== 'storage/canceled' && !String(code).startsWith('storage/retry')) code = 'network';
        return code;
    }
    function errorMessage(error) {
        const code = errorCode(error);
        if (KNOWN_ERRORS.includes(code)) return t('error.' + code.replace(/\//g, '_'));
        return (error && error.message) || t('error.unexpected');
    }
    /**
     * Single entry point for errors. Returns the translated message.
     * @param {*} error
     * @param {string} context  already translated context
     * @param {{level?: 'toast'|'modal', silent?: boolean}} opts
     */
    function handleError(error, context = '', opts = {}) {
        const code = errorCode(error);
        const base = errorMessage(error);
        const full = context ? `${context}: ${base}` : base;
        console.error('[handleError]', context, code, error);
        if (opts.silent) return full;
        const level = opts.level || (CRITICAL_CODES.has(code) ? 'modal' : 'toast');
        if (level === 'modal' && !handleError.shown.has(code)) {
            handleError.shown.add(code);
            Modal.alert(t('error.configTitle'), `${full}\n\n${t('error.configHint')}`);
        } else {
            Toast.error(full);
        }
        return full;
    }
    handleError.shown = new Set();
    window.addEventListener('unhandledrejection', e => handleError(e.reason, 'unhandled', { silent: true }));

    /* =====================================================================
       TOASTS (stackable, with "Undo")
       ===================================================================== */
    const Toast = {
        MAX: 5,
        show(message, { type = 'info', duration = 4000, action = null } = {}) {
            const stack = $('#toastStack');
            const el = document.createElement('div');
            el.className = `toast toast-${type}`;
            if (type === 'error') el.setAttribute('role', 'alert');
            const icons = { info: 'fa-circle-info', success: 'fa-circle-check', warning: 'fa-triangle-exclamation', error: 'fa-circle-exclamation' };
            el.innerHTML = `<i class="fa-solid ${icons[type] || icons.info}" aria-hidden="true"></i><span class="toast-msg"></span>${action ? '<button type="button" class="toast-action"></button>' : ''}<button type="button" class="icon-btn icon-btn-xs" aria-label="${escapeHtml(t('common.closeNotification'))}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>`;
            el.querySelector('.toast-msg').textContent = message;
            let timer = null, done = false;
            const dismiss = () => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                el.classList.remove('show');
                setTimeout(() => el.remove(), 260);
            };
            const arm = () => { if (duration) timer = setTimeout(dismiss, duration); };
            if (action) {
                const btn = el.querySelector('.toast-action');
                btn.textContent = action.label;
                btn.addEventListener('click', () => { dismiss(); try { action.fn(); } catch (e) { handleError(e, action.label); } });
            }
            el.querySelector('.icon-btn').addEventListener('click', dismiss);
            el.addEventListener('mouseenter', () => clearTimeout(timer));
            el.addEventListener('mouseleave', arm);
            el.addEventListener('focusin', () => clearTimeout(timer));
            stack.appendChild(el);
            while (stack.children.length > this.MAX) stack.firstElementChild.remove();
            requestAnimationFrame(() => el.classList.add('show'));
            arm();
            return { el, dismiss, update(msg) { el.querySelector('.toast-msg').textContent = msg; } };
        },
        info(m, o) { return this.show(m, { ...o, type: 'info' }); },
        success(m, o) { return this.show(m, { ...o, type: 'success' }); },
        warning(m, o) { return this.show(m, { duration: 6000, ...o, type: 'warning' }); },
        error(m, o) { return this.show(m, { duration: 7000, ...o, type: 'error' }); }
    };
    function undoToast(message, undoFn) {
        return Toast.show(message, { type: 'success', duration: C.UNDO_MS, action: { label: t('common.undo'), fn: undoFn } });
    }

    /* =====================================================================
       ACCESSIBLE MODALS
       ===================================================================== */
    function trapFocus(e, container) {
        const f = $$('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), iframe, video[controls], audio[controls], [tabindex]:not([tabindex="-1"])', container)
            .filter(el => el.offsetParent !== null || el === document.activeElement);
        if (!f.length) return;
        const first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    const Modal = {
        stack: [],
        open({ title, body = '', actions, size = 'md', className = '', onOpen, dismissible = true } = {}) {
            if (!actions) actions = [{ label: t('common.close'), value: null }];
            return new Promise(resolve => {
                const prevFocus = document.activeElement;
                const id = 'm' + uid();
                const backdrop = document.createElement('div');
                backdrop.className = 'modal-backdrop';
                const dlg = document.createElement('div');
                dlg.className = `modal modal-${size} ${className}`;
                dlg.setAttribute('role', 'dialog');
                dlg.setAttribute('aria-modal', 'true');
                dlg.setAttribute('aria-labelledby', id + '-t');
                dlg.innerHTML = `<header class="modal-header"><h2 class="modal-title" id="${id}-t"></h2>${dismissible ? `<button type="button" class="icon-btn icon-btn-sm" data-modal-close aria-label="${escapeHtml(t('common.closeDialog'))}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>` : ''}</header><div class="modal-body"></div>${actions.length ? '<footer class="modal-footer"></footer>' : ''}`;
                dlg.querySelector('.modal-title').textContent = title;
                const bodyEl = dlg.querySelector('.modal-body');
                if (typeof body === 'string') bodyEl.innerHTML = body; else if (body) bodyEl.appendChild(body);
                const footer = dlg.querySelector('.modal-footer');
                const entry = { dlg, closed: false };
                const close = value => {
                    if (entry.closed) return;
                    entry.closed = true;
                    Modal.stack = Modal.stack.filter(x => x !== entry);
                    backdrop.classList.remove('show');
                    setTimeout(() => backdrop.remove(), 160);
                    if (prevFocus && typeof prevFocus.focus === 'function' && document.contains(prevFocus)) prevFocus.focus();
                    resolve(value);
                };
                entry.close = close;
                actions.forEach(a => {
                    const b = document.createElement('button');
                    b.type = 'button';
                    b.className = `btn btn-${a.variant || 'secondary'}`;
                    b.innerHTML = (a.icon ? `<i class="fa-solid ${a.icon}" aria-hidden="true"></i> ` : '') + escapeHtml(a.label);
                    if (a.primary) b.dataset.primary = '1';
                    if (a.autofocus) b.dataset.autofocus = '1';
                    b.addEventListener('click', async () => {
                        if (a.handler) {
                            const r = await a.handler(dlg);
                            if (r === false) return;
                            close(r === undefined ? a.value : r);
                        } else close(a.value);
                    });
                    footer.appendChild(b);
                });
                backdrop.appendChild(dlg);
                $('#modalRoot').appendChild(backdrop);
                this.stack.push(entry);
                if (dismissible) {
                    backdrop.addEventListener('mousedown', e => { if (e.target === backdrop) close(null); });
                    dlg.querySelector('[data-modal-close]').addEventListener('click', () => close(null));
                }
                dlg.addEventListener('keydown', e => {
                    if (e.key === 'Escape' && dismissible) { e.preventDefault(); e.stopPropagation(); close(null); return; }
                    if (e.key === 'Tab') trapFocus(e, dlg);
                    if (e.key === 'Enter' && e.target.tagName === 'INPUT' && !['checkbox', 'radio'].includes(e.target.type)) {
                        const p = footer && footer.querySelector('[data-primary]');
                        if (p) { e.preventDefault(); p.click(); }
                    }
                    e.stopPropagation();
                });
                requestAnimationFrame(() => {
                    backdrop.classList.add('show');
                    const f = dlg.querySelector('[data-autofocus]') || dlg.querySelector('[autofocus]') ||
                        dlg.querySelector('.modal-body input:not([type=radio]):not([type=checkbox]), .modal-body textarea, .modal-body select, .modal-body input:checked') ||
                        (footer && footer.querySelector('[data-primary]')) || dlg.querySelector('[data-modal-close]');
                    if (f) f.focus();
                    if (onOpen) onOpen(dlg);
                });
            });
        },
        confirm(message, { title, confirmLabel, danger = false, detail = '' } = {}) {
            return this.open({
                title: title || t('common.areYouSure'), size: 'sm',
                body: `<p>${escapeHtml(message)}</p>${detail ? `<p class="modal-detail">${escapeHtml(detail)}</p>` : ''}`,
                actions: [
                    { label: t('common.cancel'), value: false, autofocus: danger },
                    { label: confirmLabel || t('common.confirm'), value: true, variant: danger ? 'danger' : 'primary', primary: true }
                ]
            }).then(v => v === true);
        },
        prompt({ title, label, value = '', placeholder = '', confirmLabel, validate, selectBase = false, maxLength = 200 }) {
            const fid = 'f' + uid();
            const body = `<div class="field"><label class="field-label" for="${fid}">${escapeHtml(label)}</label><input class="input" id="${fid}" type="text" maxlength="${maxLength}" value="${escapeHtml(value)}" placeholder="${escapeHtml(placeholder)}" aria-describedby="${fid}-e"><p class="field-error" id="${fid}-e" role="alert"></p></div>`;
            return this.open({
                title, body, size: 'sm',
                actions: [
                    { label: t('common.cancel'), value: null },
                    {
                        label: confirmLabel || t('common.save'), variant: 'primary', primary: true,
                        handler: dlg => {
                            const input = dlg.querySelector('input');
                            const v = input.value.trim();
                            const err = validate ? validate(v) : (v ? null : t('validation.required'));
                            if (err) {
                                dlg.querySelector('.field-error').textContent = err;
                                input.setAttribute('aria-invalid', 'true');
                                input.focus();
                                return false;
                            }
                            return v;
                        }
                    }
                ],
                onOpen: dlg => {
                    const input = dlg.querySelector('input');
                    if (selectBase) {
                        const i = value.lastIndexOf('.');
                        input.setSelectionRange(0, i > 0 ? i : value.length);
                    } else input.select();
                }
            });
        },
        alert(title, message) {
            return this.open({
                title, size: 'sm',
                body: String(message).split('\n\n').map(p => `<p>${escapeHtml(p)}</p>`).join(''),
                actions: [{ label: t('common.ok'), value: true, variant: 'primary', primary: true }]
            });
        },
        closeTop() { const top = this.stack[this.stack.length - 1]; if (top) top.close(null); }
    };

    window.DM = {
        $, $$, IS_MAC, MOD_LABEL, DAY_MS, escapeHtml, highlight, formatSize, formatNumber, toMs, relativeTime, formatDate,
        debounce, sleep, getExt, sanitizeFilename, validateName, normalizeName, slugify, safeUrl, uid, initials,
        TAG_COLORS, colorFromString, colorVar, isTypingTarget, announce, loadScript, copyText,
        CATEGORIES, categoryOf, categoryLabel, fileIcon, fileColor, previewKind,
        state, bus, Prefs, defaultFilters,
        errorCode, errorMessage, handleError, RETRYABLE_CODES, CRITICAL_CODES,
        Toast, undoToast, Modal, trapFocus
    };
})();
