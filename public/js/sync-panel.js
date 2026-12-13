/*!
 * Delad Mapp Online · sync-panel.js
 * © 2026 Vinicio Atiencia
 *
 * Control panel for the local desktop agent (server/server.js).
 * Replaces BOTH sync.js and sync-manager.js from v2 (they were duplicates).
 * The agent only listens on 127.0.0.1 and requires a per-session token.
 */
(function () {
    'use strict';
    const C = window.DM_CONFIG;
    const D = window.DM;
    const { $, escapeHtml, Toast, Modal, handleError, formatSize, relativeTime, uid } = D;
    const t = (k, p) => window.I18n.t(k, p);
    const TOKEN_KEY = 'dm.agentToken';
    let token = null, es = null, status = null, events = [], dlg = null, pollTimer = null;

    const sameOrigin = () => { try { return new URL(C.AGENT_URL).port === location.port && /^(127\.0\.0\.1|localhost)$/.test(location.hostname); } catch (e) { return false; } };
    const base = () => (sameOrigin() ? '' : C.AGENT_URL);

    async function api(path, opts = {}) {
        const res = await fetch(base() + path, {
            ...opts,
            headers: { 'Content-Type': 'application/json', ...(token ? { 'X-Agent-Token': token } : {}), ...(opts.headers || {}) }
        });
        if (res.status === 401) { const e = new Error('unauthorized'); e.code = 'agent/unauthorized'; throw e; }
        const data = await res.json().catch(() => ({}));
        if (!res.ok) { const e = new Error(data.error || ('HTTP ' + res.status)); e.code = data.code || 'agent/error'; throw e; }
        return data;
    }
    async function connect() {
        try { await api('/api/health'); }
        catch (e) { const err = new Error('unreachable'); err.code = 'agent/unreachable'; throw err; }
        if (!token) {
            if (sameOrigin()) token = (await api('/api/session')).token;
            else { try { token = localStorage.getItem(TOKEN_KEY); } catch (e) { token = null; } }
        }
        if (!token) { const e = new Error('unauthorized'); e.code = 'agent/unauthorized'; throw e; }
        status = await api('/api/status');
        openEvents();
        return status;
    }
    function openEvents() {
        if (es || !window.EventSource) return;
        es = new EventSource(`${base()}/api/events?token=${encodeURIComponent(token)}`);
        es.onmessage = msg => {
            try {
                const ev = JSON.parse(msg.data);
                events.unshift(ev); events = events.slice(0, 80);
                if (ev.pairs) status = { ...status, pairs: ev.pairs };
                if (ev.type === 'error') Toast.error(t('sync.agentError', { msg: ev.message || '' }));
                draw();
                updateIndicator();
            } catch (e) { /* ignore */ }
        };
        es.onerror = () => { es.close(); es = null; setTimeout(() => { if (dlg) refresh(); else connect().then(updateIndicator).catch(() => { status = null; updateIndicator(); }); }, 5000); };
    }
    async function refresh() {
        try { await connect(); } catch (e) { status = null; draw(e); updateIndicator(); return; }
        draw(); updateIndicator();
    }
    function updateIndicator() {
        const b = $('#syncIndicator');
        if (!b) return;
        const active = status && (status.pairs || []).some(p => p.status === 'syncing' || p.status === 'watching');
        b.classList.toggle('on', !!active);
        b.title = active ? t('sync.indicatorOn') : t('sync.indicatorOff');
    }
    const statusText = s => t('sync.state.' + (s || 'idle'));
    const dirText = d => t('sync.dir.' + (d || 'both'));

    function draw(err) {
        if (!dlg || !document.contains(dlg)) return;
        const box = dlg.querySelector('[data-sync-body]');
        if (!status) {
            const code = err && err.code;
            box.innerHTML = `<div class="sync-offline">
                <div class="sync-offline-icon" aria-hidden="true"><i class="fa-solid fa-plug-circle-xmark"></i></div>
                <h3>${escapeHtml(code === 'agent/unauthorized' ? t('sync.needToken') : t('sync.notRunning'))}</h3>
                ${code === 'agent/unauthorized' ? `
                  <p>${escapeHtml(t('sync.tokenHelp'))}</p>
                  <div class="row"><label class="sr-only" for="agentToken">Token</label><input class="input mono" id="agentToken" placeholder="${escapeHtml(t('sync.tokenPlaceholder'))}" autocomplete="off"><button type="button" class="btn btn-primary" data-sync="token">${escapeHtml(t('sync.connect'))}</button></div>`
                : `<p>${escapeHtml(t('sync.howTo'))}</p>
                  <pre class="code-block">npm install\nnpm start</pre>
                  <p class="field-hint">${escapeHtml(t('sync.howToHint', { url: C.AGENT_URL }))}</p>
                  <button type="button" class="btn btn-secondary" data-sync="retry"><i class="fa-solid fa-rotate" aria-hidden="true"></i> ${escapeHtml(t('common.retry'))}</button>`}
              </div>`;
            return;
        }
        const pairs = status.pairs || [];
        const folders = window.DMApp.Folders.flat();
        box.innerHTML = `
          <div class="sync-head"><span class="sync-dot on" aria-hidden="true"></span> ${escapeHtml(t('sync.connected', { host: status.hostname || 'PC', version: status.version || '' }))}</div>
          <section aria-labelledby="syncPairsH"><h3 id="syncPairsH" class="mini-title">${escapeHtml(t('sync.pairs'))}</h3>
            <ul class="sync-pairs">${pairs.length ? pairs.map(p => `
              <li class="sync-pair state-${escapeHtml(p.status)}">
                <div class="sync-pair-main">
                  <div class="sync-path"><i class="fa-solid fa-desktop" aria-hidden="true"></i> <span class="mono">${escapeHtml(p.localPath)}</span></div>
                  <div class="sync-arrow"><i class="fa-solid ${p.direction === 'up' ? 'fa-arrow-right' : p.direction === 'down' ? 'fa-arrow-left' : 'fa-arrows-left-right'}" aria-hidden="true"></i> ${escapeHtml(dirText(p.direction))}</div>
                  <div class="sync-path"><i class="fa-solid fa-cloud" aria-hidden="true"></i> ${escapeHtml(window.DMApp.Folders.name(p.folderKey))}</div>
                </div>
                <div class="sync-pair-meta">
                  <span class="badge badge-info">${escapeHtml(statusText(p.status))}</span>
                  <span>↑ ${p.uploaded || 0}</span><span>↓ ${p.downloaded || 0}</span>
                  ${p.errors ? `<span class="meta-warn">${escapeHtml(t('queue.errors', { count: p.errors }))}</span>` : ''}
                  ${p.lastSync ? `<span>${escapeHtml(relativeTime(p.lastSync))}</span>` : ''}
                </div>
                ${p.progress != null && p.status === 'syncing' ? `<div class="q-bar"><span style="width:${Math.round(p.progress)}%"></span></div>` : ''}
                <div class="sync-pair-actions">
                  ${p.status === 'stopped' ? `<button type="button" class="btn btn-secondary btn-sm" data-sync="start" data-id="${escapeHtml(p.id)}"><i class="fa-solid fa-play" aria-hidden="true"></i> ${escapeHtml(t('sync.start'))}</button>`
                    : `<button type="button" class="btn btn-secondary btn-sm" data-sync="stop" data-id="${escapeHtml(p.id)}"><i class="fa-solid fa-pause" aria-hidden="true"></i> ${escapeHtml(t('sync.stop'))}</button>`}
                  <button type="button" class="btn btn-ghost btn-sm" data-sync="now" data-id="${escapeHtml(p.id)}"><i class="fa-solid fa-rotate" aria-hidden="true"></i> ${escapeHtml(t('sync.now'))}</button>
                  <button type="button" class="icon-btn icon-btn-sm danger" data-sync="remove" data-id="${escapeHtml(p.id)}" aria-label="${escapeHtml(t('sync.remove'))}" title="${escapeHtml(t('sync.remove'))}"><i class="fa-solid fa-link-slash" aria-hidden="true"></i></button>
                </div>
              </li>`).join('') : `<li class="side-empty">${escapeHtml(t('sync.noPairs'))}</li>`}</ul>
          </section>
          <section class="sync-add" aria-labelledby="syncAddH"><h3 id="syncAddH" class="mini-title">${escapeHtml(t('sync.addPair'))}</h3>
            <div class="field"><label class="field-label" for="syncLocal">${escapeHtml(t('sync.localFolder'))}</label>
              <input class="input mono" id="syncLocal" placeholder="${escapeHtml(t('sync.localPlaceholder'))}" autocomplete="off"></div>
            <div class="field-row">
              <div class="field"><label class="field-label" for="syncFolder">${escapeHtml(t('sync.cloudFolder'))}</label>
                <select class="select" id="syncFolder">${folders.map(f => `<option value="${escapeHtml(f.key)}">${'  '.repeat(f.depth)}${escapeHtml(f.label)}</option>`).join('')}</select></div>
              <div class="field"><label class="field-label" for="syncDir">${escapeHtml(t('sync.direction'))}</label>
                <select class="select" id="syncDir">${['both', 'up', 'down'].map(d => `<option value="${d}">${escapeHtml(dirText(d))}</option>`).join('')}</select></div>
            </div>
            <p class="field-hint">${escapeHtml(t('sync.safety'))}</p>
            <button type="button" class="btn btn-primary" data-sync="add"><i class="fa-solid fa-link" aria-hidden="true"></i> ${escapeHtml(t('sync.link'))}</button>
          </section>
          <section aria-labelledby="syncLogH"><h3 id="syncLogH" class="mini-title">${escapeHtml(t('sync.activity'))}</h3>
            <ul class="sync-log">${events.length ? events.slice(0, 30).map(ev => `<li class="ev-${escapeHtml(ev.type || 'info')}"><span class="muted">${escapeHtml(new Date(ev.at || Date.now()).toLocaleTimeString(window.I18n.locale))}</span> ${escapeHtml(t('sync.ev.' + (ev.type || 'info'), { name: ev.name || '', folder: ev.folder ? window.DMApp.Folders.name(ev.folder) : '', message: ev.message || '' }))}</li>`).join('') : `<li class="side-empty">${escapeHtml(t('sync.noActivity'))}</li>`}</ul>
          </section>`;
    }
    async function act(kind, id) {
        try {
            if (kind === 'retry') return refresh();
            if (kind === 'token') {
                token = (dlg.querySelector('#agentToken').value || '').trim();
                try { localStorage.setItem(TOKEN_KEY, token); } catch (e) { /* ignore */ }
                return refresh();
            }
            if (kind === 'add') {
                const localPath = dlg.querySelector('#syncLocal').value.trim();
                if (!localPath) { Toast.warning(t('sync.needPath')); return; }
                await api('/api/pairs', { method: 'POST', body: JSON.stringify({ localPath, folderKey: dlg.querySelector('#syncFolder').value, direction: dlg.querySelector('#syncDir').value }) });
                Toast.success(t('sync.linked'));
            }
            if (kind === 'remove') {
                if (!(await Modal.confirm(t('sync.removeConfirm'), { confirmLabel: t('sync.remove') }))) return;
                await api('/api/pairs/' + encodeURIComponent(id), { method: 'DELETE' });
            }
            if (kind === 'start' || kind === 'stop') await api(`/api/pairs/${encodeURIComponent(id)}/${kind}`, { method: 'POST' });
            if (kind === 'now') await api(`/api/pairs/${encodeURIComponent(id)}/sync`, { method: 'POST' });
            status = await api('/api/status');
            draw(); updateIndicator();
        } catch (e) {
            if (e.code === 'agent/unauthorized') { token = null; try { localStorage.removeItem(TOKEN_KEY); } catch (_) { /* ignore */ } status = null; draw(e); return; }
            handleError(e, t('sync.title'));
        }
    }
    function open() {
        if (dlg && document.contains(dlg)) return;
        Modal.open({
            title: t('sync.title'), size: 'lg', className: 'sync-modal', actions: [],
            body: `<p class="muted">${escapeHtml(t('sync.intro'))}</p><div data-sync-body><p class="side-empty">${escapeHtml(t('common.loading'))}</p></div>`,
            onOpen: d => {
                dlg = d;
                d.addEventListener('click', e => { const b = e.target.closest('[data-sync]'); if (b) act(b.dataset.sync, b.dataset.id); });
                refresh();
                pollTimer = setInterval(() => { if (status && !es) refresh(); }, 15000);
            }
        }).then(() => { dlg = null; clearInterval(pollTimer); });
    }
    window.DMSyncPanel = { open, isOpen: () => !!(dlg && document.contains(dlg)), close: () => D.Modal.closeTop() };
    // Quiet background check so the status-bar indicator is accurate
    D.bus.on('app:ready', () => {
        let saved = null; try { saved = localStorage.getItem(TOKEN_KEY); } catch (e) { /* ignore */ }
        if (sameOrigin() || saved) setTimeout(() => { connect().then(updateIndicator).catch(() => updateIndicator()); }, 1500);
    });
    window.I18n.onChange(() => draw());
})();
