/*!
 * Delad Mapp Online · storage.js
 * © 2026 Vinicio Atiencia
 *
 * Storage providers behind one interface, so the rest of the app does not care
 * whether binaries live in Cloudinary (current) or Firebase Storage (future).
 *   Storage.upload({ file, folder, onProgress }) → { promise, cancel }
 *   Storage.remove(record)   Storage.rename(record, newName)
 *   Storage.download(record) keeps the original file name
 *   Storage.maxBytesFor(file)
 */
(function () {
    'use strict';
    const C = window.DM_CONFIG;
    const { getExt, sanitizeFilename, previewKind, categoryOf, safeUrl, formatSize, Toast } = window.DM;
    const t = (k, p) => window.I18n.t(k, p);

    function dispositionFor(name, inline) {
        const ascii = String(name).replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
        return `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
    }

    /* ---------------------------------------------------------------
       Cloudinary (unsigned preset). Uses XHR for real progress + abort.
       --------------------------------------------------------------- */
    const CloudinaryProvider = {
        id: 'cloudinary',
        maxBytesFor(file) {
            const cat = categoryOf(file.name);
            if (cat === 'videos') return 100 * 1024 * 1024;
            return C.CLOUDINARY.MAX_RAW_BYTES;
        },
        upload({ file, onProgress }) {
            const xhr = new XMLHttpRequest();
            const promise = new Promise((resolve, reject) => {
                const fd = new FormData();
                fd.append('file', file);
                fd.append('upload_preset', C.CLOUDINARY.UPLOAD_PRESET);
                // The preset uses disallow_public_id + asset_folder, so no folder/public_id is sent.
                xhr.open('POST', `https://api.cloudinary.com/v1_1/${C.CLOUDINARY.CLOUD_NAME}/auto/upload`);
                xhr.upload.onprogress = e => { if (e.lengthComputable) onProgress(e.loaded, e.total); };
                xhr.onload = () => {
                    let data = {};
                    try { data = JSON.parse(xhr.responseText || '{}'); } catch (_) { /* ignore */ }
                    if (xhr.status >= 200 && xhr.status < 300 && data.secure_url) {
                        resolve({ provider: 'cloudinary', url: data.secure_url, downloadUrl: data.secure_url, cloudinaryId: data.public_id, resourceType: data.resource_type });
                    } else {
                        const msg = (data.error && data.error.message) || `HTTP ${xhr.status}`;
                        const err = new Error(msg);
                        err.code = /too large|file size/i.test(msg) ? 'cloudinary/too-large' : 'cloudinary/error';
                        reject(err);
                    }
                };
                xhr.onerror = () => { const e = new Error('network'); e.code = 'network'; reject(e); };
                xhr.onabort = () => { const e = new Error('canceled'); e.code = 'storage/canceled'; reject(e); };
                xhr.send(fd);
            });
            return { promise, cancel: () => xhr.abort() };
        },
        // Unsigned presets cannot delete; the record is removed from the DB only.
        remove() { return Promise.resolve({ binaryKept: true }); },
        rename() { return Promise.resolve(); }
    };

    /* ---------------------------------------------------------------
       Firebase Storage (resumable). Requires Blaze + rules.
       --------------------------------------------------------------- */
    const FirebaseProvider = {
        id: 'firebase',
        maxBytesFor() { return C.MAX_FILE_BYTES; },
        upload({ file, folder, onProgress }) {
            const path = `${C.STORAGE_ROOT}/${folder}/${Date.now()}_${sanitizeFilename(file.name)}`;
            const metadata = {
                contentType: file.type || 'application/octet-stream',
                contentDisposition: dispositionFor(file.name, !!previewKind(file.name)),
                customMetadata: { originalName: file.name, folder }
            };
            let task;
            const promise = new Promise((resolve, reject) => {
                try { task = firebase.storage().ref(path).put(file, metadata); } catch (e) { reject(e); return; }
                task.on('state_changed',
                    snap => onProgress(snap.bytesTransferred, snap.totalBytes),
                    err => reject(err),
                    async () => {
                        try {
                            const url = await task.snapshot.ref.getDownloadURL();
                            resolve({ provider: 'firebase', url, downloadUrl: url, storagePath: path, contentType: metadata.contentType });
                        } catch (e) { reject(e); }
                    });
            });
            return { promise, cancel: () => task && task.cancel() };
        },
        async remove(rec) {
            if (!rec.storagePath) return { binaryKept: true };
            try { await firebase.storage().ref(rec.storagePath).delete(); }
            catch (e) { if (e.code !== 'storage/object-not-found') throw e; }
            return { binaryKept: false };
        },
        rename(rec, name) {
            if (!rec.storagePath) return Promise.resolve();
            return firebase.storage().ref(rec.storagePath).updateMetadata({ contentDisposition: dispositionFor(name, !!previewKind(name)) }).catch(() => { });
        }
    };

    const PROVIDERS = { cloudinary: CloudinaryProvider, firebase: FirebaseProvider };
    const active = () => PROVIDERS[C.STORAGE_PROVIDER] || CloudinaryProvider;
    const forRecord = rec => PROVIDERS[rec.provider] || (rec.storagePath ? FirebaseProvider : CloudinaryProvider);

    /** Download with the original name and progress; falls back to a plain link. */
    async function download(rec, { silent = false } = {}) {
        const url = safeUrl(rec.downloadUrl || rec.url);
        if (!url) { const e = new Error('no url'); e.code = 'app/no-url'; throw e; }
        let toast = null;
        try {
            const res = await fetch(url, { mode: 'cors' });
            if (!res.ok || !res.body) throw new Error('HTTP ' + res.status);
            const total = Number(res.headers.get('content-length')) || rec.size || 0;
            const reader = res.body.getReader();
            const chunks = [];
            let loaded = 0, lastPct = -1;
            if (!silent) toast = Toast.info(t('download.preparing', { name: rec.filename }), { duration: 0 });
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                chunks.push(value);
                loaded += value.length;
                const pct = total ? Math.floor((loaded / total) * 100) : 0;
                if (toast && pct !== lastPct && pct % 5 === 0) { lastPct = pct; toast.update(t('download.progress', { name: rec.filename, pct, size: formatSize(total) })); }
            }
            const blob = new Blob(chunks, { type: res.headers.get('content-type') || 'application/octet-stream' });
            const blobUrl = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = blobUrl; a.download = rec.filename || 'file';
            document.body.appendChild(a); a.click(); a.remove();
            setTimeout(() => URL.revokeObjectURL(blobUrl), 4000);
            if (toast) toast.dismiss();
            return blob;
        } catch (e) {
            if (toast) toast.dismiss();
            // CORS or network problem: open the file directly (name comes from the server)
            const a = document.createElement('a');
            a.href = url; a.download = rec.filename; a.target = '_blank'; a.rel = 'noopener';
            document.body.appendChild(a); a.click(); a.remove();
            return null;
        }
    }
    async function fetchBlob(rec) {
        const res = await fetch(safeUrl(rec.downloadUrl || rec.url), { mode: 'cors' });
        if (!res.ok) { const e = new Error('HTTP ' + res.status); e.code = 'download/failed'; throw e; }
        return res.blob();
    }

    window.DMStorage = {
        get provider() { return active().id; },
        maxBytesFor: file => active().maxBytesFor(file),
        upload: opts => active().upload(opts),
        remove: rec => forRecord(rec).remove(rec),
        rename: (rec, name) => forRecord(rec).rename(rec, name),
        download,
        fetchBlob,
        dispositionFor,
        isFirebase: () => active().id === 'firebase',
        extOf: getExt
    };
})();
