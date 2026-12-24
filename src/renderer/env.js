// Where the interface runs: Android app, Chrome extension, web app or desktop application.

export const api = window.moodle;
export const IS_NATIVE = !!api.native; // Android app (Capacitor)
export const IS_EXT = !!api.extension; // Chrome extension
export const IS_DESKTOP = api.platform !== 'web'; // desktop application (Electron)
export const IS_WEB = !IS_DESKTOP && !IS_NATIVE && !IS_EXT; // web app (iPhone…)
export const IS_IOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (/^Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1);
export const IS_STANDALONE = matchMedia('(display-mode: standalone)').matches || !!navigator.standalone; // opened from the home screen
export const CAN_BULK = !IS_WEB; // "Download all": everywhere except in a web page, which can't write to a folder
export const ANDROID_APK_URL = 'https://github.com/david-ceylon/Moodle-extension/releases/download/android/Moodle-Plus.apk';
export const DEFAULT_SITE = 'moodle.jct.ac.il';
export const DAY = 86400;
export const REMINDER_HOURS = [168, 72, 24, 2]; // = REMINDER_HOURS in src/main/notify.js
document.documentElement.dataset.os = api.os || ''; // macOS: the window buttons sit on top of the interface
