/*!
 * Delad Mapp Online · manual.js
 * © 2026 Vinicio Atiencia
 *
 * Built-in help manual (F1). Content lives in the locale files
 * (keys manual.<section>.title / manual.<section>.body) so it is
 * available in Swedish, Spanish and English.
 */
(function () {
    'use strict';
    const D = window.DM;
    const { escapeHtml, Modal, normalizeName } = D;
    const t = (k, p) => window.I18n.t(k, p);
    const SECTIONS = [
        ['start', 'fa-rocket'], ['upload', 'fa-cloud-arrow-up'], ['download', 'fa-download'], ['folders', 'fa-folder-tree'],
        ['organize', 'fa-tags'], ['trash', 'fa-trash-can'], ['tools', 'fa-toolbox'], ['notes', 'fa-note-sticky'],
        ['sync', 'fa-desktop'], ['keys', 'fa-keyboard'], ['security', 'fa-shield-halved'], ['faq', 'fa-circle-question']
    ];
    function open(section) {
        const C = window.DM_CONFIG;
        const vars = { days: C.TRASH_DAYS, max: D.formatSize(C.CLOUDINARY.MAX_RAW_BYTES), tags: C.MAX_TAGS, mod: D.MOD_LABEL };
        const fill = html => html.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? escapeHtml(String(vars[k])) : m));
        const body = `<div class="manual">
            <nav class="manual-toc" aria-label="${escapeHtml(t('manual.contents'))}">
              <label class="sr-only" for="manualSearch">${escapeHtml(t('manual.search'))}</label>
              <input class="input" id="manualSearch" type="search" placeholder="${escapeHtml(t('manual.search'))}">
              <ol>${SECTIONS.map(([id, ic]) => `<li><a href="#man-${id}" data-man="${id}"><i class="fa-solid ${ic}" aria-hidden="true"></i> ${escapeHtml(t(`manual.${id}.title`))}</a></li>`).join('')}</ol>
            </nav>
            <div class="manual-content" tabindex="0">
              ${SECTIONS.map(([id, ic]) => `<section id="man-${id}" class="manual-section" data-section="${id}"><h3><i class="fa-solid ${ic}" aria-hidden="true"></i> ${escapeHtml(t(`manual.${id}.title`))}</h3>${fill(t(`manual.${id}.body`))}</section>`).join('')}
              <p class="manual-foot">© ${C.COPYRIGHT_YEAR} ${escapeHtml(C.COPYRIGHT_HOLDER)} · ${escapeHtml(C.APP_NAME)} v${escapeHtml(C.APP_VERSION)}</p>
            </div>
          </div>`;
        Modal.open({
            title: t('manual.title'), body, size: 'xl', className: 'manual-modal',
            actions: [{ label: t('help.title'), icon: 'fa-keyboard', handler: () => { D.Modal.closeTop(); setTimeout(() => window.DMApp.openHelp(), 80); return false; } },
                { label: t('common.close'), value: null, variant: 'primary', primary: true }],
            onOpen: dlg => {
                const content = dlg.querySelector('.manual-content');
                dlg.querySelector('.manual-toc').addEventListener('click', e => {
                    const a = e.target.closest('[data-man]'); if (!a) return;
                    e.preventDefault();
                    const sec = dlg.querySelector('#man-' + a.dataset.man);
                    sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    sec.setAttribute('tabindex', '-1'); sec.focus({ preventScroll: true });
                });
                dlg.querySelector('#manualSearch').addEventListener('input', e => {
                    const q = normalizeName(e.target.value);
                    dlg.querySelectorAll('.manual-section').forEach(s => { s.hidden = !!q && !normalizeName(s.textContent).includes(q); });
                    dlg.querySelectorAll('[data-man]').forEach(a => { a.parentElement.hidden = dlg.querySelector('#man-' + a.dataset.man).hidden; });
                });
                if (section) { const s = dlg.querySelector('#man-' + section); if (s) s.scrollIntoView({ block: 'start' }); }
                else content.scrollTop = 0;
            }
        });
    }
    window.DMManual = { open, sections: SECTIONS.map(s => s[0]) };
})();
