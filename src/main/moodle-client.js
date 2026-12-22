'use strict';
/**
 * Client for Moodle's Web Services API (the same protocol as the official mobile app).
 * All requests go through /webservice/rest/server.php with the token obtained when signing in.
 */

// Real Node / Electron (not a browser, a service worker or Android's small engine)
const IS_NODE = typeof process !== 'undefined' && !!(process.versions && process.versions.node);

class MoodleError extends Error {
  constructor(message, code, fn) {
    super(message);
    this.name = 'MoodleError';
    this.code = code;
    this.fn = fn;
  }
}

/**
 * Temporary failures: network, overloaded server, maintenance… Try again later, and above all
 * do NOT believe that the content is gone (≠ final refusal by Moodle: missing function, access denied).
 */
const TRANSIENT_CODES = ['network', 'timeout', 'http', 'parse', 'sitemaintenance', 'upgraderunning', 'dbconnectionfailed',
  'dmlreadexception', 'dmlwriteexception', 'dmlconnectionexception', 'dmltransactionexception'];

function isTransientError(e) {
  return !!e && (!e.code || TRANSIENT_CODES.includes(e.code));
}

/** The session is no longer valid: the user has to sign in again. */
function isAuthError(e) {
  if (!e) return false;
  if (['invalidtoken', 'servicerequireslogin', 'usernotfullysetup', 'sitepolicynotagreed', 'forcepasswordchangenotice'].includes(e.code)) return true;
  // "accessexception" has two meanings: expired token, or simply "this function isn't allowed on this site".
  // The token is only to blame if even the basic call (always allowed) is refused.
  return e.code === 'accessexception' && (!e.fn || e.fn === 'core_webservice_get_site_info');
}

/** Runs `fn(signal)` with a time limit (none if `ms` is 0 or if the engine has no timers). */
async function withTimeout(ms, fn) {
  if (!ms || typeof setTimeout !== 'function') return fn(undefined);
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  let timer;
  const limit = new Promise((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new MoodleError(`[timeout] No answer after ${Math.round(ms / 1000)} s`, 'timeout'));
      if (ctrl) ctrl.abort();
    }, ms);
  });
  try {
    return await Promise.race([fn(ctrl ? ctrl.signal : undefined), limit]);
  } finally {
    clearTimeout(timer);
  }
}

// Moodle pages: if the user pastes the address of a page, only the address of the site is kept.
const MOODLE_PAGES = /^(.*?)\/(?:my|login|course|mod|user|admin|calendar|grade|message|badges|enrol|report|question|blog|tag|theme|webservice|index\.php|pluginfile\.php)(?:\/.*)?$/i;

/** Cleans the address typed by the user: "moodle.univ.edu/my/" → "https://moodle.univ.edu" */
function normalizeSiteUrl(input) {
  let url = String(input || '').trim().replace(/^[<"'\s]+|[>"'\s]+$/g, '');
  if (!url) throw new Error('[badUrl] Empty Moodle address');
  const typedScheme = /^https?:\/\//i.test(url);
  if (!typedScheme) url = 'https://' + url.replace(/^\/+/, '');
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new Error('[badUrl] Invalid Moodle address');
  }
  // "jct" or "my moodle": not an address
  if (!typedScheme && !u.hostname.includes('.') && u.hostname !== 'localhost') throw new Error('[badUrl] Invalid Moodle address');
  const page = MOODLE_PAGES.exec(u.pathname);
  const p = (page ? page[1] : u.pathname).replace(/\/+$/, '');
  return `${u.protocol}//${u.host}${p}`;
}

/** Turns {a:[1,2], b:{c:3}} into a[0]=1&a[1]=2&b[c]=3 (format expected by Moodle). */
function flattenParams(obj, prefix = '', out = new URLSearchParams()) {
  for (const [key, value] of Object.entries(obj || {})) {
    const name = prefix ? `${prefix}[${key}]` : key;
    if (value === undefined || value === null) continue;
    if (typeof value === 'object') {
      flattenParams(value, name, out);
    } else if (typeof value === 'boolean') {
      out.append(name, value ? '1' : '0');
    } else {
      out.append(name, String(value));
    }
  }
  return out;
}

/** Public configuration of the site (name, type of login, SSO launch URL…). No need to be signed in. */
async function getPublicConfig(siteUrl, fetchImpl = (...a) => fetch(...a), timeout = 25000) {
  let res;
  let text;
  try {
    [res, text] = await withTimeout(timeout, async (signal) => {
      const r = await fetchImpl(`${siteUrl}/lib/ajax/service-nologin.php?info=tool_mobile_get_public_config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify([{ index: 0, methodname: 'tool_mobile_get_public_config', args: {} }]),
        ...(signal ? { signal } : {}),
      });
      return [r, await r.text()];
    });
  } catch (e) {
    throw Object.assign(new Error(`[unreachable] ${e.message}`), { code: 'network' });
  }
  if (res.status === 404) throw new Error('[notMoodle] No Moodle at this address');
  if (!res.ok) throw new Error(`[unreachable] The site answered ${res.status}`);
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error('[notMoodle] No Moodle at this address');
  }
  const first = Array.isArray(json) ? json[0] : json;
  if (!first || first.error || !first.data) {
    throw new Error('[siteNoMobile] ' + (first?.exception?.message || 'This site does not seem to allow the Moodle mobile app.'));
  }
  const cfg = first.data;
  if (cfg.maintenanceenabled) throw new Error('[maintenance] This Moodle is under maintenance');
  if (cfg.enablemobilewebservice !== undefined && !Number(cfg.enablemobilewebservice)) throw new Error('[wsDisabled] Web services are disabled');
  return cfg;
}

/**
 * Finds the Moodle matching the typed address and returns its sign-in information.
 * Also tries the https version of an http address, and the root of the site if the address holds an unknown path.
 */
async function findSite(input, fetchImpl) {
  const typed = normalizeSiteUrl(input);
  const u = new URL(typed);
  const local = /^(localhost|127\.|10\.|192\.168\.|\[)/.test(u.hostname);
  const bases = u.protocol === 'http:' && !local ? [typed.replace(/^http:/i, 'https:'), typed] : [typed];
  let firstError = null;
  for (const base of bases) {
    const root = new URL(base).origin;
    for (const siteUrl of base === root ? [base] : [base, root]) {
      try {
        const cfg = await getPublicConfig(siteUrl, fetchImpl);
        return {
          siteUrl: String(cfg.httpswwwroot || cfg.wwwroot || siteUrl).replace(/\/+$/, ''),
          siteName: String(cfg.sitename || u.hostname),
          logo: cfg.logourl || cfg.compactlogourl || null,
          typeOfLogin: cfg.typeoflogin,
          launchUrl: cfg.launchurl || null,
        };
      } catch (e) {
        // A real Moodle answered (maintenance, mobile app forbidden…): no point in looking elsewhere
        if (/^\[(maintenance|wsDisabled)\]/.test(e.message)) throw e;
        firstError = firstError || e;
        if (e.code === 'network') break; // server unreachable: the root of the same server will be too
      }
    }
  }
  throw firstError;
}

/**
 * Removes the token from the address of a Moodle file (it is never saved: it is added when the file is opened).
 * Other addresses stay as they are: the "token=" of a video-call link is needed to open it.
 */
function stripToken(url) {
  if (typeof url !== 'string' || !url.includes('/pluginfile.php') || !/[?&]token=/.test(url)) return url;
  return url.replace(/([?&])token=[^&#]*&?/, '$1').replace(/[?&](?=#|$)/, '');
}

// ---------------------------------------------------------------------------
// File names ("Save as", "Download all")
// ---------------------------------------------------------------------------

/** Splits "course.final.pdf" into ['course.final', '.pdf']. */
function splitExt(name) {
  const m = /^(.+)(\.[a-z0-9]{1,8})$/i.exec(name);
  return m ? [m[1], m[2]] : [name, ''];
}

/** Shortens a text to `max` bytes (disks limit a name to 255 bytes, and a Hebrew letter takes 2). */
function cutBytes(text, max) {
  let size = 0;
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0);
    size += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (size > max) break;
    out += ch;
  }
  return out;
}

/** Name accepted by Windows, macOS, Linux and Chrome. The extension is kept even if the name is too long. */
function safeName(name, fallback = 'file') {
  let s = String(name || '')
    .replace(/[\u0000-\u001f\u007f\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '') // invisible characters
    .replace(/[\\/:*?"<>|~]+/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+|[\s.]+$/g, '');
  if (!s) s = fallback;
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s)) s = '_' + s; // names reserved by Windows
  const [base, ext] = splitExt(s);
  return cutBytes(base, 200).trimEnd() + ext;
}

/**
 * Relative paths to store several files in one folder: subfolders are kept (`folder`),
 * and two files with the same name never overwrite each other ("a.pdf", "a (2).pdf").
 */
function planFiles(files) {
  const used = new Set();
  return files.map((f) => {
    const dirs = String(f.folder || '').split('/').filter((d) => d.trim() && !/^\.+$/.test(d.trim())).map((d) => safeName(d, 'folder'));
    const [base, ext] = splitExt(safeName(f.name));
    let path;
    let n = 1;
    do {
      path = [...dirs, n === 1 ? base + ext : `${base} (${n})${ext}`].join('/');
      n++;
    } while (used.has(path.toLowerCase()));
    used.add(path.toLowerCase());
    return { ...f, path };
  });
}

class MoodleClient {
  constructor(siteUrl, token, fetchImpl = (...a) => fetch(...a)) {
    this.siteUrl = siteUrl.replace(/\/+$/, '');
    this.token = token;
    this.fetch = fetchImpl;
    this.timeout = 45000; // ms per request (0: no limit)
  }

  async call(wsfunction, args = {}) {
    const body = flattenParams(args);
    body.append('wstoken', this.token);
    body.append('wsfunction', wsfunction);
    body.append('moodlewsrestformat', 'json');
    let res;
    let text;
    try {
      [res, text] = await withTimeout(this.timeout, async (signal) => {
        const r = await this.fetch(`${this.siteUrl}/webservice/rest/server.php`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            ...(IS_NODE ? { 'User-Agent': 'Mozilla/5.0 MoodleMobile Moodle+' } : {}),
            ...(this.extraHeaders || {}),
          },
          body: body.toString(),
          ...(signal ? { signal } : {}),
        });
        return [r, r.ok ? await r.text() : ''];
      });
    } catch (e) {
      if (e && e.code === 'timeout') throw new MoodleError(e.message, 'timeout', wsfunction);
      throw new MoodleError(`[unreachable] ${(e && e.message) || e}`, 'network', wsfunction);
    }
    if (!res.ok) throw new MoodleError(`[serverError] HTTP ${res.status} (${wsfunction})`, 'http', wsfunction);
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new MoodleError(`[serverError] Unreadable answer (${wsfunction})`, 'parse', wsfunction);
    }
    if (json && typeof json === 'object' && !Array.isArray(json) && json.exception) {
      const code = json.errorcode || 'exception';
      const maintenance = code === 'sitemaintenance' || code === 'upgraderunning';
      throw new MoodleError((maintenance ? '[maintenance] ' : '') + (json.message || code), code, wsfunction);
    }
    return json;
  }

  /** "Tolerant" call: returns `fallback` if the function doesn't exist on this Moodle, is refused or fails. */
  async tryCall(wsfunction, args, fallback = null) {
    try {
      return await this.call(wsfunction, args);
    } catch (e) {
      if (isAuthError(e)) throw e;
      return fallback;
    }
  }

  /** True if the address is a protected file of THIS Moodle (the token is needed to read it). */
  isSiteFile(url) {
    if (typeof url !== 'string' || !url.includes('/pluginfile.php')) return false;
    try {
      return new URL(url).host === new URL(this.siteUrl).host;
    } catch {
      return false;
    }
  }

  /**
   * Directly usable address of a Moodle file: goes through webservice/pluginfile.php, with the token.
   * The token is never added to the address of another site.
   * `download`: true → Moodle forces the download; false → the file is shown in the browser.
   */
  fileUrl(url, { download } = {}) {
    if (!this.isSiteFile(url)) return url;
    const u = new URL(url.includes('/webservice/pluginfile.php') ? url : url.replace('/pluginfile.php', '/webservice/pluginfile.php'));
    if (download === true) u.searchParams.set('forcedownload', '1');
    if (download === false) u.searchParams.delete('forcedownload');
    u.searchParams.set('token', this.token);
    return u.toString();
  }
}

const MoodleClientLib = {
  MoodleClient, MoodleError, normalizeSiteUrl, flattenParams, getPublicConfig, findSite, stripToken, isAuthError, isTransientError, safeName, planFiles,
};
// Usable by Node/Electron (require) and by the phone web app (global variable).
if (typeof module !== 'undefined' && module.exports) module.exports = MoodleClientLib;
else globalThis.MoodleClientLib = MoodleClientLib;
