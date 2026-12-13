<div align="center">
  <img src="public/assets/icon-192.png" width="96" alt="Delad Mapp Online">

  # Delad Mapp Online

  **Dela filer snabbt mellan användare i realtid** · Comparte archivos en tiempo real · Share files in real time

  ![Version](https://img.shields.io/badge/version-3.0.0-22d3ee) ![Node](https://img.shields.io/badge/node-%E2%89%A518-339933) ![Firebase](https://img.shields.io/badge/Firebase-Realtime%20DB-ffca28) ![Languages](https://img.shields.io/badge/språk-SV%20·%20ES%20·%20EN-8b5cf6) ![License](https://img.shields.io/badge/license-MIT-blue)

  © 2026 **Vinicio Atiencia**
</div>

[🇸🇪 Svenska](#-svenska) · [🇪🇸 Español](#-español) · [🇬🇧 English](#-english)

---

## 🇸🇪 Svenska

### Vad är det?
En webbapp för att **dela filer mellan kollegor**: en person laddar upp från sin dator och den andra laddar ner direkt. Allt synkas i realtid via Firebase. En valfri **synkagent** kopplar en mapp på datorn till en mapp i molnet (upp- och nedladdning automatiskt).

### Funktioner
- Mappar och undermappar, etiketter, favoriter, papperskorg (30 dagar), statistik.
- Uppladdningskö med förlopp per fil, avbryt och försök igen. Dra och släpp var som helst.
- Kommandopalett (**F10**), funktionstangenter **F1–F10**, inbyggd **hjälpmanual** (F1).
- Verktyg: ZIP, QR-kod, dela, gruppnamnbyte, dubblettsökning, CSV-export, SHA-256-verifiering, delade anteckningar.
- Tre språk med `data-i18n`: **svenska (officiellt/standard)**, spanska och engelska.
- Säkerhet: CSP, blockering av förklädda program, SHA-256-fingeravtryck, synkagent endast på 127.0.0.1 med token.
- Automatisk **sammanslagning av dubblettmappar** (t.ex. "Dokument" ≈ "Documentos").

### Kom igång
**Bara webben:** öppna `public/index.html` eller publicera mappen `public/` (t.ex. GitHub Pages – arbetsflödet finns i `.github/workflows/pages.yml`).

**Med synkagenten (rekommenderat på datorn):**
```bash
npm install
npm start          # öppnar http://127.0.0.1:3001
```
Gå till **Synka med datorn**, ange en mapp på datorn, välj molnmapp och riktning.

### Konfiguration
All konfiguration finns i **`public/js/config.js`** (Firebase, lagring, språk, gränser). Agenten läser samma fil.

| Inställning | Standard | Beskrivning |
|---|---|---|
| `STORAGE_PROVIDER` | `cloudinary` | `cloudinary` (fungerar idag, max 10 MB för DWG/ZIP på gratisplanen) eller `firebase` (stora filer, kräver Blaze-planen) |
| `DEFAULT_LANG` | `sv` | Officiellt språk |
| `TRASH_DAYS` | `30` | Dagar i papperskorgen |
| `LEGACY_FOLDER_SYNC` | `true` | Skriver även till `custom_folders` så att gamla klienter ser nya mappar |

### Firebase-checklista
1. **Authentication → Inloggningsmetoder → Anonym**: aktivera.
2. **Realtime Database → Regler**: klistra in `firebase/database.rules.json`.
3. (Endast `firebase`-lagring) Uppgradera till **Blaze**, aktivera **Storage**, klistra in `firebase/storage.rules` och sätt CORS: `gsutil cors set firebase/cors.json gs://trip-a9341.firebasestorage.app`.

---

## 🇪🇸 Español

### ¿Qué es?
Una aplicación web para **compartir archivos entre compañeros**: uno sube desde su PC y el otro descarga al instante. Todo se sincroniza en tiempo real con Firebase. El **agente de sincronización** opcional vincula una carpeta del PC con una carpeta de la nube (sube y descarga solo).

### Instalación rápida
```bash
npm install
npm start          # abre http://127.0.0.1:3001
```
Solo la web: abre `public/index.html` o publica la carpeta `public/`.

### Pasos en Firebase
1. **Authentication → Método de inicio de sesión → Anónimo**: activar.
2. **Realtime Database → Reglas**: pegar `firebase/database.rules.json`.
3. Solo si usas `STORAGE_PROVIDER: 'firebase'`: pasar al plan **Blaze** (Cloud Storage for Firebase ya no funciona en el plan Spark), activar **Storage**, pegar `firebase/storage.rules` y configurar CORS con `firebase/cors.json`.

### Migración desde la versión 2 (automática)
- Las carpetas de `custom_folders` se importan a `folders/` al abrir la app (no se borra nada).
- Los archivos existentes de Cloudinary siguen funcionando sin cambios.
- Si hay carpetas duplicadas (p. ej. "Dokument" creada a mano y la carpeta fija `documentos`), aparece un aviso en la barra lateral para **unirlas** sin perder archivos.
- El nombre registrado (`shared_folder_user_data`) se conserva.
- El servidor antiguo escribía en la raíz de la base de datos (`/{carpeta}`, `_folders`, `_structure`). Esos nodos ya no se usan: revísalos y bórralos desde la consola de Firebase cuando quieras.

### Teclas de función
| Tecla | Acción | Tecla | Acción |
|---|---|---|---|
| F1 | Manual de ayuda | F6 | Saltar entre zonas |
| F2 | Renombrar | F7 | Nueva carpeta |
| F3 | Buscar | F8 | Eliminar selección |
| F4 | Subir archivos | F9 | Notas |
| F5 | Actualizar datos | F10 | Paleta de comandos |

---

## 🇬🇧 English

### Quick start
```bash
npm install
npm start          # opens http://127.0.0.1:3001
```
Web only: open `public/index.html` or publish `public/` (GitHub Pages workflow included).

### Project structure
```
delad-mapp/
├── public/                  ← web app (static, deployable anywhere)
│   ├── index.html           ← markup with data-i18n attributes
│   ├── manifest.webmanifest ← installable app
│   ├── assets/              ← optimised logo/icons
│   ├── css/app.css          ← design system + futuristic layer
│   └── js/
│       ├── config.js        ← ★ the only file to configure
│       ├── i18n.js          ← translation engine (data-i18n)
│       ├── locales/         ← sv.js (official) · es.js · en.js
│       ├── core.js          ← utilities, state, toasts, modals, errors
│       ├── storage.js       ← Cloudinary / Firebase Storage providers
│       ├── app.js           ← folders, files, uploads, trash, UI
│       ├── tools.js         ← palette, ZIP, QR, CSV, duplicates, rename, SHA-256
│       ├── notes.js         ← shared notepad
│       ├── user.js          ← profile ("Uploaded by")
│       ├── manual.js        ← built-in help manual (F1)
│       └── sync-panel.js    ← control panel for the sync agent
├── server/server.js         ← desktop sync agent (Node 18+)
├── firebase/                ← database/storage rules, CORS
├── .github/workflows/       ← GitHub Pages deployment
├── .env.example · LICENSE · CHANGELOG.md · package.json
```

### Sync agent – how it behaves
- **Local → cloud:** new/changed files are uploaded; subfolders become cloud subfolders.
- **Cloud → local:** files uploaded by others are downloaded (checked every 20 s).
- **Local delete → cloud trash** (recoverable). **Cloud delete → nothing deleted locally.**
- **Conflicts** (same name, different content on both sides on first sync) are reported and both copies are kept untouched.
- Security: binds to `127.0.0.1`, rejects foreign `Host` headers, requires a per-installation token, CORS allowlist (`DM_ALLOWED_ORIGINS`). Settings in `.env.example`.

### Data model (Realtime Database)
```
folders/{key}            { name, parent, icon, color, order, system, createdAt }
shared_files/{key}/{id}  { filename, size, url, downloadUrl, type, date, uploadedBy, folder,
                           provider, cloudinaryId?, storagePath?, sha256?, favorite, tags,
                           deletedAt?, history, relativePath?, syncedFrom? }
notes/{id}               { title, content, color, pinned, author, updatedAt }
presence/{id}            { name, lang, since }
custom_folders/{id}      v2 compatibility
```

### Known limits
- Cloudinary free plan: 10 MB per raw file (DWG, ZIP…). Switch `STORAGE_PROVIDER` to `firebase` for large files.
- With Cloudinary unsigned uploads, "delete permanently" removes the record; the binary stays in Cloudinary.
- File links are public to whoever has them.

---
© 2026 Vinicio Atiencia · [MIT License](LICENSE)
