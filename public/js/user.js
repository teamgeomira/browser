/*!
 * Delad Mapp Online · user.js
 * © 2026 Vinicio Atiencia
 *
 * User profile ("Uploaded by"). Replaces user-register.js without
 * monkey-patching uploadFiles or database.push. Reads the same
 * localStorage key as v2, so registered users are kept.
 */
(function () {
    'use strict';
    const C = window.DM_CONFIG;
    const D = window.DM;
    const { escapeHtml, Modal, Toast, uid, validateName } = D;
    const t = (k, p) => window.I18n.t(k, p);
    let current = null;      // { firstName, lastName, fullName, registeredAt, lastUsed }
    let remember = true;

    function read() {
        try { const v = JSON.parse(localStorage.getItem(C.USER_LS_KEY) || 'null'); return v && v.fullName ? v : null; }
        catch (e) { return null; }
    }
    function write(u) {
        try { if (remember) localStorage.setItem(C.USER_LS_KEY, JSON.stringify(u)); else localStorage.removeItem(C.USER_LS_KEY); }
        catch (e) { /* private mode */ }
    }
    function cleanName(s) { return String(s || '').replace(/[<>{}\[\]\\/]/g, '').replace(/\s+/g, ' ').trim().slice(0, 30); }

    async function form({ firstRun }) {
        const fid = 'u' + uid();
        const u = current || {};
        const res = await Modal.open({
            title: firstRun ? t('user.welcomeTitle') : t('user.editProfile'),
            size: 'sm', dismissible: !firstRun,
            body: `${firstRun ? `<p class="welcome-lead">${escapeHtml(t('user.welcomeText'))}</p>` : ''}
              <div class="field-row">
                <div class="field"><label class="field-label" for="${fid}-f">${escapeHtml(t('user.firstName'))}</label><input class="input" id="${fid}-f" maxlength="30" autocomplete="given-name" value="${escapeHtml(u.firstName || '')}"></div>
                <div class="field"><label class="field-label" for="${fid}-l">${escapeHtml(t('user.lastName'))}</label><input class="input" id="${fid}-l" maxlength="30" autocomplete="family-name" value="${escapeHtml(u.lastName || '')}"></div>
              </div>
              <fieldset class="field"><legend>${escapeHtml(t('settings.language'))}</legend><div class="segmented">
                ${C.LANGS.map(l => `<label><input type="radio" name="${fid}-lang" value="${l}" ${l === window.I18n.lang ? 'checked' : ''}><span>${escapeHtml((window.DM_LOCALES[l] || {})['lang.native'] || l)}</span></label>`).join('')}
              </div></fieldset>
              <label class="check-pill"><input type="checkbox" id="${fid}-r" ${remember ? 'checked' : ''}> ${escapeHtml(t('user.remember'))}</label>
              <p class="field-hint">${escapeHtml(t('user.privacy'))}</p>
              <p class="field-error" id="${fid}-e" role="alert"></p>`,
            onOpen: dlg => dlg.querySelectorAll(`input[name="${fid}-lang"]`).forEach(r => r.addEventListener('change', () => window.I18n.setLang(r.value))),
            actions: [
                ...(firstRun ? [{ label: t('user.continueGuest'), value: 'guest', variant: 'ghost' }] : [{ label: t('common.cancel'), value: null }]),
                ...(!firstRun && current ? [{ label: t('user.signOut'), value: 'logout', variant: 'ghost', icon: 'fa-right-from-bracket' }] : []),
                {
                    label: firstRun ? t('user.start') : t('common.save'), variant: 'primary', primary: true, icon: firstRun ? 'fa-arrow-right' : 'fa-floppy-disk',
                    handler: dlg => {
                        const first = cleanName(dlg.querySelector(`#${fid}-f`).value), last = cleanName(dlg.querySelector(`#${fid}-l`).value);
                        const err = !first ? t('user.needFirst') : (!last ? t('user.needLast') : (validateName(first) || validateName(last)));
                        if (err) { dlg.querySelector(`#${fid}-e`).textContent = err; return false; }
                        remember = dlg.querySelector(`#${fid}-r`).checked;
                        return { first, last };
                    }
                }
            ]
        });
        if (res === 'guest') {
            current = { firstName: t('user.guest'), lastName: String(1000 + Math.floor(Math.random() * 9000)), registeredAt: new Date().toISOString(), guest: true };
            current.fullName = `${current.firstName} ${current.lastName}`;
            remember = false;
        } else if (res === 'logout') {
            current = null;
            try { localStorage.removeItem(C.USER_LS_KEY); } catch (e) { /* ignore */ }
            Toast.info(t('user.signedOut'));
            D.bus.emit('user:changed');
            return form({ firstRun: true });
        } else if (res && res.first) {
            current = { firstName: res.first, lastName: res.last, fullName: `${res.first} ${res.last}`, registeredAt: (current && current.registeredAt) || new Date().toISOString(), lastUsed: new Date().toISOString() };
            write(current);
            Toast.success(firstRun ? t('user.welcome', { name: res.first }) : t('user.saved'));
        } else return;
        render();
        D.bus.emit('user:changed');
    }
    function render() {
        const el = document.getElementById('userChip');
        if (!el) return;
        const name = current ? current.fullName : t('user.guest');
        el.querySelector('[data-user-initials]').textContent = D.initials(name);
        el.querySelector('[data-user-initials]').style.background = D.colorVar(D.colorFromString(name));
        el.querySelector('[data-user-name]').textContent = name;
    }

    window.DMUser = {
        fullName: () => (current ? current.fullName : ''),
        current: () => current,
        async ensure() {
            current = read();
            if (current) { current.lastUsed = new Date().toISOString(); write(current); render(); return; }
            await form({ firstRun: true });
        },
        edit: () => form({ firstRun: false }),
        render
    };
    window.getUploaderName = () => (current ? current.fullName : t('user.guest')); // v2 compatibility
    window.I18n.onChange(render);
    document.addEventListener('click', e => { if (e.target.closest('#userChip')) window.DMUser.edit(); });
})();
