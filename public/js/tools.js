/*!
 * Delad Mapp Online · tools.js
 * © 2026 Vinicio Atiencia
 *
 * Power tools (replaces the floating "verktyg" panel of v2):
 * command palette, ZIP download, local QR codes, native share, copy names,
 * CSV export, duplicate finder, batch rename and SHA-256 integrity check.
 */
(function () {
    'use strict';
    const D = window.DM;
    const { $, $$, escapeHtml, formatSize, formatDate, Toast, Modal, handleError, copyText, loadScript, safeUrl, uid, validateName, getExt, state, normalizeName, MOD_LABEL } = D;
    const t = (k, p) => window.I18n.t(k, p);
    const App = () => window.DMApp;
    const CDN = {
        jszip: 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js',
        qrcode: 'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js'
    };
    const filesOf = ids => App().Actions.files(ids);

    async function zip(ids) {
        const files = filesOf(ids);
        if (!files.length) return;
        const tt = Toast.info(t('tools.zipPreparing'), { duration: 0 });
        try {
            await loadScript(CDN.jszip);
            const z = new window.JSZip();
            const used = new Set();
            let i = 0, failed = 0;
            for (const f of files) {
                i++;
                tt.update(t('tools.zipProgress', { i, count: files.length, name: f.filename }));
                try {
                    const blob = await window.DMStorage.fetchBlob(f);
                    let name = f.filename, n = 1;
                    while (used.has(name.toLowerCase())) { const e = getExt(f.filename); name = f.filename.replace(new RegExp(`(\\.${e})?$`), ` (${n++})${e ? '.' + e : ''}`); }
                    used.add(name.toLowerCase());
                    z.file(name, blob);
                } catch (e) { failed++; }
            }
            tt.update(t('tools.zipCompressing'));
            const out = await z.generateAsync({ type: 'blob', compression: 'STORE' });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(out);
            a.download = `delad-mapp_${new Date().toISOString().slice(0, 10)}.zip`;
            document.body.appendChild(a); a.click(); a.remove();
            setTimeout(() => URL.revokeObjectURL(a.href), 5000);
            tt.dismiss();
            if (failed) Toast.warning(t('tools.zipPartial', { count: failed })); else Toast.success(t('tools.zipDone', { count: files.length }));
        } catch (e) { tt.dismiss(); handleError(e, t('tools.zip')); }
    }

    async function qr(id) {
        const f = filesOf([id])[0];
        const url = f && safeUrl(f.url);
        if (!url) return;
        const box = 'qr' + uid();
        Modal.open({
            title: t('tools.qrTitle'), size: 'sm',
            body: `<div class="qr-wrap"><div id="${box}" class="qr-box" aria-label="${escapeHtml(t('tools.qrAria', { name: f.filename }))}" role="img"></div><p class="muted center">${escapeHtml(f.filename)}</p><p class="field-hint center">${escapeHtml(t('tools.qrHint'))}</p></div>`,
            onOpen: async dlg => {
                try {
                    await loadScript(CDN.qrcode);
                    // Generated locally: the link is never sent to a third-party QR service.
                    new window.QRCode(dlg.querySelector('#' + box), { text: url, width: 220, height: 220, correctLevel: window.QRCode.CorrectLevel.M });
                } catch (e) { dlg.querySelector('#' + box).textContent = t('tools.qrFailed'); }
            },
            actions: [
                { label: t('file.copyLink'), icon: 'fa-link', handler: () => { App().Actions.copyLink(id); return false; } },
                { label: t('common.close'), value: null, variant: 'primary', primary: true }
            ]
        });
    }

    async function share(ids) {
        const files = filesOf(ids).filter(f => safeUrl(f.url));
        if (!files.length) return;
        const text = files.map(f => `${f.filename}: ${f.url}`).join('\n');
        if (navigator.share) {
            try { await navigator.share({ title: files.length === 1 ? files[0].filename : t('tools.shareTitle', { count: files.length }), text: files.length === 1 ? files[0].filename : text, url: files.length === 1 ? files[0].url : undefined }); return; }
            catch (e) { if (e.name === 'AbortError') return; }
        }
        if (await copyText(text)) Toast.success(t('tools.shareCopied', { count: files.length }));
    }

    async function copyNames(ids) {
        const names = filesOf(ids).map(f => f.filename);
        if (names.length && await copyText(names.join('\n'))) Toast.success(t('tools.namesCopied', { count: names.length }));
    }

    function exportCsv() {
        const files = App().getVisibleFiles();
        if (!files.length) { Toast.info(t('tools.nothingToExport')); return; }
        const cols = ['filename', 'folder', 'size', 'date', 'uploadedBy', 'tags', 'favorite', 'sha256', 'url'];
        const esc = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
        const rows = files.map(f => [f.filename, App().Folders.name(f._fk), f.size, new Date(f.dateMs).toISOString(), f.uploadedBy, f.tags.map(x => x.name).join('|'), f.favorite ? 1 : 0, f.sha256 || '', f.url].map(esc).join(';'));
        const csv = '﻿' + [cols.map(c => esc(t('csv.' + c))).join(';'), ...rows].join('\r\n');
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
        a.download = `delad-mapp_${new Date().toISOString().slice(0, 10)}.csv`;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        Toast.success(t('tools.csvDone', { count: files.length }));
    }

    async function findDuplicates() {
        const live = state.allFiles.filter(f => !f.deletedAt);
        const groups = new Map();
        live.forEach(f => {
            const key = f.sha256 ? 'h:' + f.sha256 : `n:${normalizeName(f.filename)}|${f.size}`;
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(f);
        });
        const dups = [...groups.values()].filter(g => g.length > 1).map(g => g.sort((a, b) => a.dateMs - b.dateMs));
        if (!dups.length) { Toast.success(t('tools.dupNone')); return; }
        const extra = dups.reduce((s, g) => s + g.length - 1, 0);
        const wasted = dups.reduce((s, g) => s + g.slice(1).reduce((x, f) => x + f.size, 0), 0);
        const body = `<p>${escapeHtml(t('tools.dupFound', { groups: dups.length, count: extra, size: formatSize(wasted) }))}</p>
          <ul class="dup-files">${dups.slice(0, 50).map(g => `<li><strong>${escapeHtml(g[0].filename)}</strong> · ${formatSize(g[0].size)}<ul>${g.map((f, i) => `<li class="${i ? 'dup-extra' : 'dup-keep'}"><i class="fa-solid ${i ? 'fa-copy' : 'fa-check'}" aria-hidden="true"></i> ${escapeHtml(App().Folders.name(f._fk))} · ${escapeHtml(formatDate(f.dateMs))} · ${escapeHtml(f.uploadedBy || '—')}</li>`).join('')}</ul></li>`).join('')}</ul>
          <p class="field-hint">${escapeHtml(t('tools.dupHint'))}</p>`;
        const res = await Modal.open({
            title: t('tools.dupTitle'), body, size: 'md',
            actions: [
                { label: t('common.close'), value: null },
                { label: t('tools.dupTrash', { count: extra }), value: 'trash', variant: 'danger', icon: 'fa-trash-can' }
            ]
        });
        const ids = dups.flatMap(g => g.slice(1).map(f => f.id));
        if (res === 'trash') App().Actions.softDelete(ids);
    }

    async function batchRename(ids) {
        const files = filesOf(ids).filter(f => !f.deletedAt);
        if (files.length < 1) { Toast.info(t('fkeys.selectSome')); return; }
        const fid = 'br' + uid();
        const body = `
          <div class="field"><label class="field-label" for="${fid}-p">${escapeHtml(t('tools.brPattern'))}</label>
            <input class="input mono" id="${fid}-p" value="{name}" autocomplete="off">
            <span class="field-hint">${escapeHtml(t('tools.brTokens'))}</span></div>
          <div class="field-row">
            <div class="field"><label class="field-label" for="${fid}-f">${escapeHtml(t('tools.brFind'))}</label><input class="input" id="${fid}-f" autocomplete="off"></div>
            <div class="field"><label class="field-label" for="${fid}-r">${escapeHtml(t('tools.brReplace'))}</label><input class="input" id="${fid}-r" autocomplete="off"></div>
          </div>
          <div class="field"><label class="field-label" for="${fid}-s">${escapeHtml(t('tools.brStart'))}</label><input class="input" type="number" id="${fid}-s" value="1" min="0"></div>
          <h4 class="mini-title">${escapeHtml(t('tools.brPreview'))}</h4>
          <ol class="br-preview" id="${fid}-out"></ol>
          <p class="field-error" id="${fid}-e" role="alert"></p>`;
        const compute = dlg => {
            const pattern = dlg.querySelector(`#${fid}-p`).value || '{name}';
            const find = dlg.querySelector(`#${fid}-f`).value;
            const repl = dlg.querySelector(`#${fid}-r`).value;
            const start = Number(dlg.querySelector(`#${fid}-s`).value) || 0;
            const width = String(start + files.length).length;
            return files.map((f, i) => {
                const ext = getExt(f.filename);
                let base = ext ? f.filename.slice(0, -(ext.length + 1)) : f.filename;
                if (find) base = base.split(find).join(repl);
                const out = pattern.replace(/\{name\}/g, base).replace(/\{n\}/g, String(start + i).padStart(width, '0'))
                    .replace(/\{date\}/g, new Date(f.dateMs).toISOString().slice(0, 10)).replace(/\{folder\}/g, App().Folders.name(f._fk)).trim();
                return { f, name: out + (ext ? '.' + ext : '') };
            });
        };
        const draw = dlg => {
            dlg.querySelector(`#${fid}-out`).innerHTML = compute(dlg).slice(0, 30).map(x => `<li><span class="muted">${escapeHtml(x.f.filename)}</span> → <strong>${escapeHtml(x.name)}</strong></li>`).join('') + (files.length > 30 ? '<li>…</li>' : '');
        };
        const res = await Modal.open({
            title: t('tools.brTitle', { count: files.length }), body, size: 'md',
            onOpen: dlg => { dlg.querySelectorAll('input').forEach(i => i.addEventListener('input', () => draw(dlg))); draw(dlg); },
            actions: [
                { label: t('common.cancel'), value: null },
                {
                    label: t('tools.brApply'), variant: 'primary', primary: true, handler: dlg => {
                        const list = compute(dlg);
                        const bad = list.find(x => validateName(x.name));
                        if (bad) { dlg.querySelector(`#${fid}-e`).textContent = `${bad.name}: ${validateName(bad.name)}`; return false; }
                        return list;
                    }
                }
            ]
        });
        if (!res) return;
        const updates = {}, undo = {};
        res.forEach(({ f, name }) => {
            if (name === f.filename) return;
            updates[`${App().Files.path(f)}/filename`] = name;
            undo[`${App().Files.path(f)}/filename`] = f.filename;
        });
        if (!Object.keys(updates).length) { Toast.info(t('tags.noChange')); return; }
        try {
            await App().database.ref().update(updates);
            D.undoToast(t('tools.brDone', { count: Object.keys(updates).length }), () => App().database.ref().update(undo));
        } catch (e) { handleError(e, t('tools.batchRename')); }
    }

    async function verify(id) {
        const f = filesOf([id])[0];
        if (!f) return;
        const tt = Toast.info(t('tools.verifying', { name: f.filename }), { duration: 0 });
        try {
            const blob = await window.DMStorage.fetchBlob(f);
            const hash = await App().Security.sha256(blob);
            tt.dismiss();
            if (!hash) { Toast.warning(t('tools.verifyTooBig')); return; }
            if (!f.sha256) { await App().Files.ref(f).update({ sha256: hash }); Toast.success(t('tools.verifyStored')); return; }
            if (hash === f.sha256) Toast.success(t('tools.verifyOk', { name: f.filename }));
            else Toast.error(t('tools.verifyBad', { name: f.filename }));
        } catch (e) { tt.dismiss(); handleError(e, t('tools.verify')); }
    }

    /* ---------------------------------------------------------------
       COMMAND PALETTE (F10 / Ctrl+Shift+P): every action, one place
       --------------------------------------------------------------- */
    function commands() {
        const A = App();
        const sel = A.Selection.ids();
        const has = sel.length > 0;
        const list = [
            { id: 'upload', icon: 'fa-cloud-arrow-up', label: t('action.upload'), kbd: 'F4', run: () => { A.setTab('files'); $('#fileInput').click(); } },
            { id: 'newFolder', icon: 'fa-folder-plus', label: t('folder.new'), kbd: 'F7', run: () => A.Folders.create(null) },
            { id: 'search', icon: 'fa-magnifying-glass', label: t('help.search'), kbd: 'F3', run: () => A.focusSearch() },
            { id: 'notes', icon: 'fa-note-sticky', label: t('notes.title'), kbd: 'F9', run: () => window.DMNotes.open() },
            { id: 'sync', icon: 'fa-desktop', label: t('sync.title'), run: () => window.DMSyncPanel.open() },
            { id: 'manual', icon: 'fa-book', label: t('manual.title'), kbd: 'F1', run: () => window.DMManual.open() },
            { id: 'shortcuts', icon: 'fa-keyboard', label: t('help.title'), kbd: '?', run: () => A.openHelp() },
            { id: 'csv', icon: 'fa-file-csv', label: t('tools.exportCsv'), run: exportCsv },
            { id: 'dups', icon: 'fa-clone', label: t('tools.findDuplicates'), run: findDuplicates },
            { id: 'dupFolders', icon: 'fa-code-merge', label: t('dup.title'), run: () => A.Folders.mergeDuplicates() },
            { id: 'refresh', icon: 'fa-rotate', label: t('fkeys.F5'), kbd: 'F5', run: () => { A.Files.subscribeFolder(state.currentFolder); Toast.success(t('fkeys.refreshed')); } },
            { id: 'tabFiles', icon: 'fa-folder-open', label: t('palette.goTo', { name: t('tab.files') }), kbd: '1', run: () => A.setTab('files') },
            { id: 'tabRecent', icon: 'fa-clock-rotate-left', label: t('palette.goTo', { name: t('tab.recent') }), kbd: '2', run: () => A.setTab('recent') },
            { id: 'tabFav', icon: 'fa-star', label: t('palette.goTo', { name: t('tab.favorites') }), kbd: '3', run: () => A.setTab('favorites') },
            { id: 'tabTrash', icon: 'fa-trash-can', label: t('palette.goTo', { name: t('tab.trash') }), kbd: '4', run: () => A.setTab('trash') },
            { id: 'tabStats', icon: 'fa-chart-simple', label: t('palette.goTo', { name: t('tab.stats') }), kbd: '5', run: () => A.setTab('stats') },
            { id: 'profile', icon: 'fa-user-pen', label: t('user.editProfile'), run: () => window.DMUser.edit() },
            { id: 'about', icon: 'fa-circle-info', label: t('about.title'), run: () => A.openAbout() },
            ...window.DM_CONFIG.LANGS.map(l => ({ id: 'lang' + l, icon: 'fa-language', label: t('palette.language', { name: (window.DM_LOCALES[l] || {})['lang.native'] || l }), run: () => window.I18n.setLang(l) })),
            ...['dark', 'light', 'auto'].map(th => ({ id: 'theme' + th, icon: th === 'light' ? 'fa-sun' : 'fa-moon', label: t('palette.theme', { name: t('settings.theme.' + th) }), run: () => { state.theme = th; D.Prefs.save(); A.scheduleRender(); } }))
        ];
        if (has) {
            list.unshift(
                { id: 'selDownload', icon: 'fa-download', label: t('palette.sel', { action: t('file.download'), count: sel.length }), run: () => A.Actions.download(sel) },
                { id: 'selZip', icon: 'fa-file-zipper', label: t('palette.sel', { action: t('tools.zip'), count: sel.length }), run: () => zip(sel) },
                { id: 'selMove', icon: 'fa-folder-tree', label: t('palette.sel', { action: t('file.move'), count: sel.length }), run: () => A.Actions.move(sel) },
                { id: 'selTag', icon: 'fa-tag', label: t('palette.sel', { action: t('tags.menu'), count: sel.length }), run: () => A.Actions.bulkTag(sel) },
                { id: 'selRename', icon: 'fa-i-cursor', label: t('palette.sel', { action: t('tools.batchRename'), count: sel.length }), run: () => batchRename(sel) },
                { id: 'selShare', icon: 'fa-share-nodes', label: t('palette.sel', { action: t('tools.share'), count: sel.length }), run: () => share(sel) },
                { id: 'selNames', icon: 'fa-list', label: t('palette.sel', { action: t('tools.copyNames'), count: sel.length }), run: () => copyNames(sel) },
                { id: 'selDelete', icon: 'fa-trash-can', label: t('palette.sel', { action: t('common.delete'), count: sel.length }), kbd: 'F8', danger: true, run: () => A.Actions.softDelete(sel) }
            );
        }
        A.Folders.flat().forEach(f => list.push({ id: 'folder:' + f.key, icon: f.icon, label: t('palette.openFolder', { name: f.label }), hint: t('folder.label'), run: () => A.switchFolder(f.key) }));
        return list;
    }
    function palette() {
        if (document.querySelector('.palette')) return;
        const fid = 'cp' + uid();
        let items = commands(), filtered = items, active = 0;
        const body = `<div class="palette-search"><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i><input id="${fid}-q" class="palette-input" role="combobox" aria-expanded="true" aria-controls="${fid}-l" aria-autocomplete="list" placeholder="${escapeHtml(t('palette.placeholder'))}" autocomplete="off"></div><ul id="${fid}-l" class="palette-list" role="listbox"></ul><p class="palette-foot">${escapeHtml(t('palette.foot'))}</p>`;
        Modal.open({
            title: t('palette.title'), body, size: 'md', className: 'palette', actions: [],
            onOpen: dlg => {
                const input = dlg.querySelector(`#${fid}-q`), list = dlg.querySelector(`#${fid}-l`);
                const draw = () => {
                    list.innerHTML = filtered.slice(0, 60).map((c, i) => `<li role="option" id="${fid}-o${i}" class="palette-item${i === active ? ' active' : ''}${c.danger ? ' danger' : ''}" aria-selected="${i === active}" data-i="${i}"><i class="fa-solid ${c.icon}" aria-hidden="true"></i><span>${escapeHtml(c.label)}</span>${c.kbd ? `<kbd>${escapeHtml(c.kbd)}</kbd>` : ''}</li>`).join('') || `<li class="palette-empty">${escapeHtml(t('empty.noResults'))}</li>`;
                    input.setAttribute('aria-activedescendant', filtered.length ? `${fid}-o${active}` : '');
                    const el = list.querySelector('.active'); if (el) el.scrollIntoView({ block: 'nearest' });
                };
                const run = i => { const c = filtered[i]; if (!c) return; D.Modal.closeTop(); setTimeout(() => c.run(), 60); };
                input.addEventListener('input', () => {
                    const q = normalizeName(input.value);
                    filtered = !q ? items : items.filter(c => normalizeName(c.label).includes(q) || q.split(' ').every(w => normalizeName(c.label).includes(w)));
                    active = 0; draw();
                });
                input.addEventListener('keydown', e => {
                    if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(filtered.length - 1, active + 1); draw(); }
                    else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); draw(); }
                    else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); run(active); }
                });
                list.addEventListener('click', e => { const li = e.target.closest('[data-i]'); if (li) run(Number(li.dataset.i)); });
                draw();
                input.focus();
            }
        });
    }

    window.DMTools = { zip, qr, share, copyNames, exportCsv, findDuplicates, batchRename, verify, palette };
})();
