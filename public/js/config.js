/*!
 * Delad Mapp Online · config.js
 * © 2026 Vinicio Atiencia · MIT License
 *
 * Central configuration. This is the ONLY file you need to edit to point the
 * app at another Firebase project or storage provider.
 */
(function () {
    'use strict';

    window.DM_FIREBASE_CONFIG = {
        apiKey: 'AIzaSyANa6zWkGrYQ7O7M6XT2oYbArsZIcs36M8',
        authDomain: 'trip-a9341.firebaseapp.com',
        databaseURL: 'https://trip-a9341-default-rtdb.firebaseio.com',
        projectId: 'trip-a9341',
        storageBucket: 'trip-a9341.firebasestorage.app',
        messagingSenderId: '379336201132',
        appId: '1:379336201132:web:ebeadba357d17635aba009'
    };

    window.DM_CONFIG = {
        APP_NAME: 'Delad Mapp Online',
        APP_VERSION: '3.0.0',
        COPYRIGHT_HOLDER: 'Vinicio Atiencia',
        COPYRIGHT_YEAR: 2026,

        /* ---------------------------------------------------------------
           Storage provider for file binaries:
           - 'cloudinary': works today with the existing unsigned preset.
             Free Cloudinary plans limit "raw" files (DWG, ZIP, RAR…) to
             10 MB per file.
           - 'firebase':  Firebase Storage (resumable uploads, large files).
             Requires the Blaze plan and the rules in /firebase.
           --------------------------------------------------------------- */
        STORAGE_PROVIDER: 'cloudinary',
        CLOUDINARY: {
            CLOUD_NAME: 'dc1zqri3o',
            UPLOAD_PRESET: 'ncc_nordic',
            MAX_RAW_BYTES: 10 * 1024 * 1024
        },

        /* Languages: Swedish is the official/default language. */
        DEFAULT_LANG: 'sv',
        LANGS: ['sv', 'es', 'en'],

        /* Limits & behaviour */
        QUOTA_BYTES: 5 * 1024 ** 3,
        MAX_FILE_BYTES: 2 * 1024 ** 3,
        BLOCKED_EXT: ['exe', 'msi', 'scr', 'com', 'pif', 'cpl', 'vbs'],
        TRASH_DAYS: 30,
        NEW_BADGE_MS: 24 * 3600 * 1000,
        RECENT_LIMIT: 20,
        MAX_TAGS: 3,
        SEARCH_DEBOUNCE: 250,
        UNDO_MS: 5000,
        RENDER_BATCH: 120,
        THUMB_MAX_BYTES: 5 * 1024 * 1024,
        USE_ANONYMOUS_AUTH: true,
        AUTH_TIMEOUT_MS: 5000,
        STORAGE_ROOT: 'shared_files',
        LS_KEY: 'dm.prefs.v3',
        USER_LS_KEY: 'shared_folder_user_data',   // compatible with v2 user-register.js

        /* Keep writing root folders to the old custom_folders node so that
           colleagues still on the old index.html see new folders. */
        LEGACY_FOLDER_SYNC: true,

        /* Local desktop sync agent (server/server.js) */
        AGENT_URL: 'http://127.0.0.1:3001'
    };
})();
