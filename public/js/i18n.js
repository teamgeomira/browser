/*!
 * Delad Mapp Online · i18n.js
 * © 2026 Vinicio Atiencia
 *
 * Lightweight translation engine based on data attributes:
 *   data-i18n="key"              → textContent
 *   data-i18n-html="key"         → innerHTML (only for trusted locale strings)
 *   data-i18n-placeholder="key"  → placeholder
 *   data-i18n-title="key"        → title
 *   data-i18n-aria-label="key"   → aria-label
 * In JavaScript: I18n.t('key', { name: 'x', count: 3 })
 * A value may be an object { one, other } for plural forms.
 */
(function () {
    'use strict';
    const C = window.DM_CONFIG;
    const LOCALES = window.DM_LOCALES || {};
    const LOCALE_TAGS = { sv: 'sv-SE', es: 'es-ES', en: 'en-GB' };
    const listeners = [];
    let lang = C.DEFAULT_LANG;

    function detect() {
        try {
            const saved = localStorage.getItem('dm.lang');
            if (saved && C.LANGS.includes(saved)) return saved;
        } catch (e) { /* ignore */ }
        return C.DEFAULT_LANG; // Swedish is the official language: no browser auto-detection
    }

    function lookup(l, key) {
        const dict = LOCALES[l] || {};
        return Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : undefined;
    }

    function t(key, params) {
        let v = lookup(lang, key);
        if (v === undefined) v = lookup(C.DEFAULT_LANG, key);
        if (v === undefined) v = lookup('en', key);
        if (v === undefined) { console.warn('[i18n] missing key:', key); return key; }
        if (v && typeof v === 'object') {
            const n = params && typeof params.count === 'number' ? params.count : 0;
            const rule = new Intl.PluralRules(LOCALE_TAGS[lang]).select(n);
            v = v[rule] !== undefined ? v[rule] : (v.other !== undefined ? v.other : v.one);
        }
        if (params) {
            v = String(v).replace(/\{(\w+)\}/g, (m, k) => (params[k] !== undefined && params[k] !== null ? params[k] : m));
        }
        return v;
    }

    function apply(root) {
        root = root || document;
        root.querySelectorAll('[data-i18n]').forEach(el => { el.textContent = t(el.dataset.i18n); });
        root.querySelectorAll('[data-i18n-html]').forEach(el => { el.innerHTML = t(el.dataset.i18nHtml); });
        root.querySelectorAll('[data-i18n-placeholder]').forEach(el => { el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder)); });
        root.querySelectorAll('[data-i18n-title]').forEach(el => { el.setAttribute('title', t(el.dataset.i18nTitle)); });
        root.querySelectorAll('[data-i18n-aria-label]').forEach(el => { el.setAttribute('aria-label', t(el.dataset.i18nAriaLabel)); });
    }

    function setLang(l) {
        if (!C.LANGS.includes(l)) l = C.DEFAULT_LANG;
        lang = l;
        try { localStorage.setItem('dm.lang', l); } catch (e) { /* ignore */ }
        document.documentElement.lang = l;
        document.title = t('app.documentTitle');
        apply(document);
        listeners.forEach(fn => { try { fn(l); } catch (e) { console.error(e); } });
    }

    window.I18n = {
        t,
        apply,
        setLang,
        init() { setLang(detect()); },
        get lang() { return lang; },
        get locale() { return LOCALE_TAGS[lang]; },
        onChange(fn) { listeners.push(fn); },
        languages: () => C.LANGS.map(code => ({ code, name: lookup(code, 'lang.native') || code }))
    };
    window.t = t;
})();
