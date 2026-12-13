/*!
 * Delad Mapp Online · notes.js
 * © 2026 Vinicio Atiencia
 *
 * Shared notepad synchronised in real time (node: notes/{id}).
 * Compatible with v2 notes { title, content } and extended with
 * { color, pinned, author, createdAt, updatedAt }.
 */
(function () {
    'use strict';
    const D = window.DM;
    const { $, escapeHtml, Toast, Modal, handleError, copyText, relativeTime, uid, TAG_COLORS, colorVar, normalizeName, toMs } = D;
    const t = (k, p) => window.I18n.t(k, p);
    let notes = [], ref = null, handler = null, dlgRef = null, editingId = null, query = '';

    function db() { return window.DMApp.database; }
    function subscribe() {
        if (ref) return;
        ref = db().ref('notes');
        handler = ref.on('value', snap => {
            const v = snap.val() || {};
            notes = Object.keys(v).filter(k => v[k] && typeof v[k] === 'object').map(k => ({
                id: k, title: String(v[k].title || ''), content: String(v[k].content || ''),
                color: v[k].color || 'slate', pinned: !!v[k].pinned, author: v[k].author || '',
                updatedAt: toMs(v[k].updatedAt) || toMs(v[k].createdAt) || 0
            }));
            draw();
            const badge = $('#notesBadge');
            if (badge) { badge.textContent = notes.length; badge.hidden = !notes.length; }
        }, err => handleError(err, t('notes.title'), { silent: true }));
    }
    function sorted() {
        const q = normalizeName(query);
        return notes.filter(n => !q || normalizeName(n.title + ' ' + n.content).includes(q))
            .sort((a, b) => (b.pinned - a.pinned) || (b.updatedAt - a.updatedAt));
    }
    function draw() {
        if (!dlgRef || !document.contains(dlgRef)) return;
        const list = dlgRef.querySelector('[data-notes-list]');
        const items = sorted();
        list.innerHTML = items.length ? items.map(n => `
            <li class="note-item${n.id === editingId ? ' active' : ''}" style="--c:${colorVar(n.color)}">
              <button type="button" class="note-open" data-note="${escapeHtml(n.id)}">
                <span class="note-title">${n.pinned ? '<i class="fa-solid fa-thumbtack" aria-hidden="true"></i> ' : ''}${escapeHtml(n.title || t('notes.untitled'))}</span>
                <span class="note-snippet">${escapeHtml(n.content.slice(0, 90))}</span>
                <span class="note-meta">${escapeHtml(n.author || '—')} · ${escapeHtml(n.updatedAt ? relativeTime(n.updatedAt) : '')}</span>
              </button>
            </li>`).join('') : `<li class="side-empty">${escapeHtml(query ? t('empty.noResults') : t('notes.empty'))}</li>`;
    }
    function editorHtml(n) {
        const fid = 'ne' + uid();
        return `<div class="note-editor" data-editor="${escapeHtml(n ? n.id : '')}">
            <label class="sr-only" for="${fid}-t">${escapeHtml(t('notes.titleLabel'))}</label>
            <input class="input note-title-input" id="${fid}-t" maxlength="120" placeholder="${escapeHtml(t('notes.titlePlaceholder'))}" value="${escapeHtml(n ? n.title : '')}">
            <label class="sr-only" for="${fid}-c">${escapeHtml(t('notes.contentLabel'))}</label>
            <textarea class="input note-content" id="${fid}-c" maxlength="20000" placeholder="${escapeHtml(t('notes.contentPlaceholder'))}">${escapeHtml(n ? n.content : '')}</textarea>
            <div class="note-toolbar">
              <div class="swatches" role="radiogroup" aria-label="${escapeHtml(t('folder.form.color'))}">${TAG_COLORS.map(c => `<label class="swatch"><input type="radio" name="${fid}-col" value="${c}" ${(n ? n.color : 'slate') === c ? 'checked' : ''} aria-label="${escapeHtml(t('color.' + c))}"><span style="--sw:var(--tag-${c})"></span></label>`).join('')}</div>
              <label class="check-pill"><input type="checkbox" data-pin ${n && n.pinned ? 'checked' : ''}> <i class="fa-solid fa-thumbtack" aria-hidden="true"></i> ${escapeHtml(t('notes.pin'))}</label>
              <span class="spacer"></span>
              ${n ? `<button type="button" class="icon-btn icon-btn-sm" data-note-copy aria-label="${escapeHtml(t('notes.copy'))}" title="${escapeHtml(t('notes.copy'))}"><i class="fa-solid fa-copy" aria-hidden="true"></i></button>
                     <button type="button" class="icon-btn icon-btn-sm danger" data-note-delete aria-label="${escapeHtml(t('common.delete'))}" title="${escapeHtml(t('common.delete'))}"><i class="fa-solid fa-trash-can" aria-hidden="true"></i></button>` : ''}
              <button type="button" class="btn btn-primary btn-sm" data-note-save><i class="fa-solid fa-floppy-disk" aria-hidden="true"></i> ${escapeHtml(t('common.save'))}</button>
            </div>
          </div>`;
    }
    function showEditor(id) {
        editingId = id;
        const n = notes.find(x => x.id === id) || null;
        dlgRef.querySelector('[data-notes-editor]').innerHTML = editorHtml(n);
        draw();
        dlgRef.querySelector('.note-title-input').focus();
    }
    async function save() {
        const ed = dlgRef.querySelector('.note-editor');
        const title = ed.querySelector('.note-title-input').value.trim();
        const content = ed.querySelector('.note-content').value;
        if (!title && !content.trim()) { Toast.warning(t('notes.emptyNote')); return; }
        const data = {
            title, content,
            color: (ed.querySelector('input[type=radio]:checked') || {}).value || 'slate',
            pinned: ed.querySelector('[data-pin]').checked,
            author: window.DMApp.displayName(),
            updatedAt: new Date().toISOString()
        };
        try {
            if (editingId) await db().ref('notes/' + editingId).update(data);
            else { data.createdAt = data.updatedAt; const r = db().ref('notes').push(); await r.set(data); editingId = r.key; }
            Toast.success(t('notes.saved'));
            draw();
        } catch (e) { handleError(e, t('notes.title')); }
    }
    async function remove() {
        if (!editingId) return;
        const n = notes.find(x => x.id === editingId);
        if (!(await Modal.confirm(t('notes.deleteConfirm', { name: (n && n.title) || t('notes.untitled') }), { danger: true, confirmLabel: t('common.delete') }))) return;
        const backup = n ? { ...n } : null;
        try {
            await db().ref('notes/' + editingId).remove();
            editingId = null;
            dlgRef.querySelector('[data-notes-editor]').innerHTML = `<p class="side-empty">${escapeHtml(t('notes.pick'))}</p>`;
            if (backup) D.undoToast(t('notes.deleted'), () => { const { id, ...rest } = backup; db().ref('notes/' + id).set({ ...rest, updatedAt: new Date(rest.updatedAt || Date.now()).toISOString() }); });
        } catch (e) { handleError(e, t('notes.title')); }
    }
    function open() {
        subscribe();
        if (dlgRef && document.contains(dlgRef)) return;
        editingId = null; query = '';
        Modal.open({
            title: t('notes.title'), size: 'xl', className: 'notes-modal', actions: [],
            body: `<div class="notes-layout">
                <aside class="notes-side">
                  <div class="notes-side-head">
                    <label class="sr-only" for="notesSearch">${escapeHtml(t('notes.search'))}</label>
                    <input class="input" id="notesSearch" type="search" placeholder="${escapeHtml(t('notes.search'))}">
                    <button type="button" class="btn btn-primary btn-sm" data-note-new><i class="fa-solid fa-plus" aria-hidden="true"></i> ${escapeHtml(t('notes.new'))}</button>
                  </div>
                  <ul class="notes-list" data-notes-list></ul>
                </aside>
                <section class="notes-main" data-notes-editor><p class="side-empty">${escapeHtml(t('notes.pick'))}</p></section>
              </div>`,
            onOpen: dlg => {
                dlgRef = dlg;
                draw();
                dlg.addEventListener('click', e => {
                    if (e.target.closest('[data-note-new]')) showEditor(null);
                    const o = e.target.closest('[data-note]'); if (o) showEditor(o.dataset.note);
                    if (e.target.closest('[data-note-save]')) save();
                    if (e.target.closest('[data-note-delete]')) remove();
                    if (e.target.closest('[data-note-copy]')) {
                        const ed = dlg.querySelector('.note-editor');
                        copyText(`${ed.querySelector('.note-title-input').value}\n\n${ed.querySelector('.note-content').value}`).then(ok => ok && Toast.success(t('notes.copied')));
                    }
                });
                dlg.addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); } });
                dlg.querySelector('#notesSearch').addEventListener('input', e => { query = e.target.value; draw(); });
            }
        }).then(() => { dlgRef = null; });
    }
    window.DMNotes = { open, subscribe };
    D.bus.on('app:ready', subscribe);
})();
