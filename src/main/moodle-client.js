'use strict';
/**
 * Client pour l'API Web Services de Moodle (le même protocole que l'application mobile officielle).
 * Toutes les requêtes passent par /webservice/rest/server.php avec le jeton obtenu à la connexion.
 */

// Vrai Node / Electron (et pas un navigateur, un service worker ou le petit moteur d'Android)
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
 * Pannes passagères : réseau, serveur surchargé, maintenance… Il faut réessayer plus tard et surtout
 * NE PAS croire que le contenu a disparu (≠ refus définitif de Moodle : fonction absente, accès interdit).
 */
const TRANSIENT_CODES = ['network', 'timeout', 'http', 'parse', 'sitemaintenance', 'upgraderunning', 'dbconnectionfailed',
  'dmlreadexception', 'dmlwriteexception', 'dmlconnectionexception', 'dmltransactionexception'];

function isTransientError(e) {
  return !!e && (!e.code || TRANSIENT_CODES.includes(e.code));
}

/** La session n'est plus valable : il faut se reconnecter. */
function isAuthError(e) {
  if (!e) return false;
  if (['invalidtoken', 'servicerequireslogin', 'usernotfullysetup', 'sitepolicynotagreed', 'forcepasswordchangenotice'].includes(e.code)) return true;
  // « accessexception » a deux sens : jeton expiré, ou simplement « cette fonction n'est pas autorisée sur ce site ».
  // Le jeton est en cause seulement si même l'appel de base (toujours autorisé) est refusé.
  return e.code === 'accessexception' && (!e.fn || e.fn === 'core_webservice_get_site_info');
}

/** Exécute `fn(signal)` avec une limite de temps (sans limite si `ms` vaut 0 ou si le moteur n'a pas de minuterie). */
async function withTimeout(ms, fn) {
  if (!ms || typeof setTimeout !== 'function') return fn(undefined);
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  let timer;
  const limit = new Promise((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new MoodleError(`[timeout] Pas de réponse après ${Math.round(ms / 1000)} s`, 'timeout'));
      if (ctrl) ctrl.abort();
    }, ms);
  });
  try {
    return await Promise.race([fn(ctrl ? ctrl.signal : undefined), limit]);
  } finally {
    clearTimeout(timer);
  }
}

// Pages de Moodle : si l'utilisateur colle l'adresse d'une page, on ne garde que l'adresse du site.
const MOODLE_PAGES = /^(.*?)\/(?:my|login|course|mod|user|admin|calendar|grade|message|badges|enrol|report|question|blog|tag|theme|webservice|index\.php|pluginfile\.php)(?:\/.*)?$/i;

/** Nettoie l'adresse tapée par l'utilisateur : "moodle.univ.fr/my/" → "https://moodle.univ.fr" */
function normalizeSiteUrl(input) {
  let url = String(input || '').trim().replace(/^[<"'\s]+|[>"'\s]+$/g, '');
  if (!url) throw new Error('[badUrl] Adresse Moodle vide');
  const typedScheme = /^https?:\/\//i.test(url);
  if (!typedScheme) url = 'https://' + url.replace(/^\/+/, '');
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new Error('[badUrl] Adresse Moodle invalide');
  }
  // « jct » ou « mon moodle » : ce n'est pas une adresse
  if (!typedScheme && !u.hostname.includes('.') && u.hostname !== 'localhost') throw new Error('[badUrl] Adresse Moodle invalide');
  const page = MOODLE_PAGES.exec(u.pathname);
  const p = (page ? page[1] : u.pathname).replace(/\/+$/, '');
  return `${u.protocol}//${u.host}${p}`;
}

/** Transforme {a:[1,2], b:{c:3}} en a[0]=1&a[1]=2&b[c]=3 (format attendu par Moodle). */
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

/** Configuration publique du site (nom, type de connexion, URL de lancement SSO…). Pas besoin d'être connecté. */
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
  if (res.status === 404) throw new Error('[notMoodle] Aucun Moodle à cette adresse');
  if (!res.ok) throw new Error(`[unreachable] Le site a répondu ${res.status}`);
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error('[notMoodle] Aucun Moodle à cette adresse');
  }
  const first = Array.isArray(json) ? json[0] : json;
  if (!first || first.error || !first.data) {
    throw new Error('[siteNoMobile] ' + (first?.exception?.message || 'Ce site ne semble pas autoriser l\'application mobile Moodle.'));
  }
  const cfg = first.data;
  if (cfg.maintenanceenabled) throw new Error('[maintenance] Ce Moodle est en maintenance');
  if (cfg.enablemobilewebservice !== undefined && !Number(cfg.enablemobilewebservice)) throw new Error('[wsDisabled] Services web désactivés');
  return cfg;
}

/**
 * Trouve le Moodle correspondant à l'adresse tapée et renvoie ses informations de connexion.
 * Essaie aussi la version https d'une adresse http, et la racine du site si l'adresse contient un chemin inconnu.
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
        // Un vrai Moodle a répondu (maintenance, appli mobile interdite…) : inutile de chercher ailleurs
        if (/^\[(maintenance|wsDisabled)\]/.test(e.message)) throw e;
        firstError = firstError || e;
        if (e.code === 'network') break; // serveur injoignable : la racine du même serveur le sera aussi
      }
    }
  }
  throw firstError;
}

/**
 * Retire le jeton d'une adresse de fichier Moodle (on ne l'enregistre jamais : il est ajouté au moment d'ouvrir le fichier).
 * Les autres adresses restent telles quelles : le « token= » d'un lien de visioconférence est nécessaire pour l'ouvrir.
 */
function stripToken(url) {
  if (typeof url !== 'string' || !url.includes('/pluginfile.php') || !/[?&]token=/.test(url)) return url;
  return url.replace(/([?&])token=[^&#]*&?/, '$1').replace(/[?&](?=#|$)/, '');
}

// ---------------------------------------------------------------------------
// Noms de fichiers (« Enregistrer sous », « Tout télécharger »)
// ---------------------------------------------------------------------------

/** Sépare « cours.final.pdf » en ['cours.final', '.pdf']. */
function splitExt(name) {
  const m = /^(.+)(\.[a-z0-9]{1,8})$/i.exec(name);
  return m ? [m[1], m[2]] : [name, ''];
}

/** Raccourcit un texte à `max` octets (les disques limitent un nom à 255 octets, et une lettre hébraïque en prend 2). */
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

/** Nom accepté par Windows, macOS, Linux et Chrome. L'extension est conservée même si le nom est trop long. */
function safeName(name, fallback = 'fichier') {
  let s = String(name || '')
    .replace(/[\u0000-\u001f\u007f\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '') // caractères invisibles
    .replace(/[\\/:*?"<>|~]+/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+|[\s.]+$/g, '');
  if (!s) s = fallback;
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s)) s = '_' + s; // noms réservés par Windows
  const [base, ext] = splitExt(s);
  return cutBytes(base, 200).trimEnd() + ext;
}

/**
 * Chemins relatifs pour ranger plusieurs fichiers dans un même dossier : sous-dossiers conservés (`folder`),
 * et deux fichiers du même nom ne s'écrasent jamais (« a.pdf », « a (2).pdf »).
 */
function planFiles(files) {
  const used = new Set();
  return files.map((f) => {
    const dirs = String(f.folder || '').split('/').filter((d) => d.trim() && !/^\.+$/.test(d.trim())).map((d) => safeName(d, 'dossier'));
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
    this.timeout = 45000; // ms par requête (0 : pas de limite)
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
      throw new MoodleError(`[serverError] Réponse illisible (${wsfunction})`, 'parse', wsfunction);
    }
    if (json && typeof json === 'object' && !Array.isArray(json) && json.exception) {
      const code = json.errorcode || 'exception';
      const maintenance = code === 'sitemaintenance' || code === 'upgraderunning';
      throw new MoodleError((maintenance ? '[maintenance] ' : '') + (json.message || code), code, wsfunction);
    }
    return json;
  }

  /** Appel « tolérant » : renvoie `fallback` si la fonction n'existe pas sur ce Moodle, est refusée ou échoue. */
  async tryCall(wsfunction, args, fallback = null) {
    try {
      return await this.call(wsfunction, args);
    } catch (e) {
      if (isAuthError(e)) throw e;
      return fallback;
    }
  }

  /** Vrai si l'adresse est un fichier protégé de CE Moodle (il faut le jeton pour le lire). */
  isSiteFile(url) {
    if (typeof url !== 'string' || !url.includes('/pluginfile.php')) return false;
    try {
      return new URL(url).host === new URL(this.siteUrl).host;
    } catch {
      return false;
    }
  }

  /**
   * Adresse directement utilisable d'un fichier Moodle : passe par webservice/pluginfile.php, avec le jeton.
   * Le jeton n'est jamais ajouté à l'adresse d'un autre site.
   * `download` : true → Moodle force le téléchargement ; false → le fichier s'affiche dans le navigateur.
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
// Utilisable par Node/Electron (require) et par la web-app du téléphone (variable globale).
if (typeof module !== 'undefined' && module.exports) module.exports = MoodleClientLib;
else globalThis.MoodleClientLib = MoodleClientLib;
