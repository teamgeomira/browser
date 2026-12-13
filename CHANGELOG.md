# Changelog · Delad Mapp Online
© 2026 Vinicio Atiencia

## 3.0.0 — 2026-12-13

### Reorganisation
- New structure: `public/` (web app), `server/` (sync agent), `firebase/` (rules), docs at the root.
- `sync.js` and `sync-manager.js` (duplicates of each other) replaced by a single `sync-panel.js`.
- Helpers duplicated in five files (`escapeHtml`, `formatSize`, `showToast`, `getFileIcon`…) unified in `core.js`.
- `user-register.js` no longer monkey-patches `uploadFiles`/`database.push` (new `user.js`).
- Favicon optimised from 1.4 MB to a set of icons of a few KB; installable web manifest.
- Configuration centralised in `public/js/config.js`, also read by the agent.

### Critical fixes
- **Sync agent wrote to the database root** (`/{folder}`, `_folders`, `_structure`) instead of `shared_files/` → synced files never appeared in the app. Now writes to `shared_files/` and `folders/`.
- **Agent security:** open CORS + no authentication allowed any website to make the PC upload local folders. Now: 127.0.0.1 only, Host check, token, CORS allowlist.
- **Duplicate folders:** system folders had Spanish keys shown in Swedish, so "Dokument" could be created twice. Duplicate detection in all three languages + safe merge.
- Folder listener leak when switching folders (`off()` was called on the new folder).
- Upload reported success even when it failed; random "Användare 123" uploader per file.

### New
- Three languages with `data-i18n`: Swedish (official/default), Spanish, English — 608 keys each, plural forms, localised dates/numbers.
- Futuristic design: glass surfaces, neon gradient, animated aurora background, dark/light/system themes, compact mode.
- Function keys F1–F10, command palette, full keyboard navigation, built-in help manual (F1) in 3 languages.
- Tools: ZIP download, local QR codes, native share, batch rename, duplicate file finder, CSV export, SHA-256 verify.
- Hierarchical folders persisted in `folders/`, tags, favorites, trash with undo and 30-day purge, statistics.
- Upload queue per file with cancel/retry; global drag & drop; drop on a sidebar folder.
- Two-way desktop sync: local→cloud, cloud→local, local delete → cloud trash, conflict reporting.
- Security: Content-Security-Policy, disguised-executable and double-extension blocking, SHA-256 fingerprints.
- Storage providers: Cloudinary (current) and Firebase Storage (switch in `config.js`).
- Shared notes extended with colours, pinning, search and undo.
