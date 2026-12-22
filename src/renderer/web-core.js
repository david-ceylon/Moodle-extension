'use strict';
/**
 * Cœur commun de la web-app, de l'appli Android et de l'extension Chrome (page ET tâche de fond) :
 *  - stockage clé/valeur sur IndexedDB (même base partout : 'moodle-plus') ;
 *  - une synchronisation complète : récupération Moodle → détection des nouveautés → enregistrement.
 * Script « classique » (pas un module) : utilisable par une page et par un service worker (importScripts).
 */
(function () {
  function openKV(name = 'moodle-plus') {
    let dbp = null;
    const open = () => {
      if (!dbp) {
        dbp = new Promise((resolve, reject) => {
          const req = indexedDB.open(name, 1);
          req.onupgradeneeded = () => req.result.createObjectStore('kv');
          req.onsuccess = () => {
            const db = req.result;
            // Le navigateur peut fermer la connexion (page longtemps en veille, iPhone…) : on la rouvrira au prochain accès
            db.onclose = () => { dbp = null; };
            db.onversionchange = () => { dbp = null; db.close(); };
            resolve(db);
          };
          req.onerror = () => reject(req.error);
        });
        dbp.catch(() => { dbp = null; });
      }
      return dbp;
    };

    /** Lance `run(magasin, transaction)` ; `result()` est lu une fois tout enregistré. */
    const tx = async (mode, run) => {
      let t;
      try {
        t = (await open()).transaction('kv', mode);
      } catch {
        dbp = null; // connexion perdue : un nouvel essai
        t = (await open()).transaction('kv', mode);
      }
      return new Promise((resolve, reject) => {
        const box = { value: undefined, error: null };
        t.oncomplete = () => resolve(box.value);
        // « abort » arrive aussi sans « error » (stockage plein…) : sans lui, l'appli attendrait pour toujours
        t.onabort = () => reject(box.error || t.error || new Error('Enregistrement impossible'));
        try {
          run(t.objectStore('kv'), box);
        } catch (e) {
          box.error = e;
          t.abort();
        }
      });
    };
    const store = (s, values) => {
      for (const [k, v] of Object.entries(values || {})) {
        if (v === undefined) s.delete(k); else s.put(v, k);
      }
    };

    return {
      get: (k) => tx('readonly', (s, box) => { s.get(k).onsuccess = (e) => { box.value = e.target.result; }; }),
      set: (k, v) => tx('readwrite', (s) => { s.put(v, k); }),
      del: (k) => tx('readwrite', (s) => { s.delete(k); }),
      clear: () => tx('readwrite', (s) => { s.clear(); }),
      /**
       * Lit `keys`, appelle `fn(valeurs)` et enregistre ce qu'elle renvoie ({ clé: valeur }, ou rien) d'un seul bloc :
       * la page et la tâche de fond écrivent dans la même base, rien ne doit s'intercaler entre lecture et écriture.
       */
      update: (keys, fn) => tx('readwrite', (s, box) => {
        const values = {};
        let left = keys.length;
        for (const k of keys) {
          s.get(k).onsuccess = (e) => {
            values[k] = e.target.result;
            if (--left) return;
            try {
              box.value = fn(values);
              store(s, box.value);
            } catch (err) {
              box.error = err;
              s.transaction.abort();
            }
          };
        }
      }),
      /** Efface tout sauf `keep`, puis enregistre `values`, d'un seul bloc (connexion, déconnexion, démo). */
      reset: (keep, values) => tx('readwrite', (s) => {
        s.getAllKeys().onsuccess = (e) => {
          for (const k of e.target.result) if (!keep.includes(k)) s.delete(k);
          store(s, values);
        };
      }),
    };
  }

  /** Vrai si `client` correspond toujours au compte enregistré (l'utilisateur a pu se déconnecter entre-temps). */
  function sameAccount(client, acc) {
    if (!acc) return false;
    return client.demo ? !!acc.demo : acc.token === client.token;
  }

  /**
   * Synchronise une fois et enregistre tout.
   * Renvoie { data, newItems, first, feed } ; erreur `code: 'cancelled'` si le compte a changé pendant la récupération.
   */
  async function syncOnce({ db, client, now = Math.floor(Date.now() / 1000), onProgress = () => {}, dormantMaxAge = 0 }) {
    const S = globalThis.MoodleSync;
    const prev = (await db.get('data')) || null;
    const snapshot = (await db.get('snapshot')) || null;
    const data = await S.fetchEverything(client, { now, onProgress, prev, snapshot, dormantMaxAge });
    let result = null;
    await db.update(['account', 'data', 'snapshot', 'feed', 'lastSync'], (cur) => {
      if (!sameAccount(client, cur.account)) return null;
      // Une synchronisation commencée APRÈS celle-ci (page et tâche de fond en même temps) est déjà enregistrée : elle est plus récente
      if (cur.data && cur.lastSync > now && cur.lastSync <= Date.now() / 1000) {
        result = { data: cur.data, feed: cur.feed || [], newItems: [], first: false };
        return null;
      }
      result = S.applySync(data, cur, now);
      const saved = { data, snapshot: result.snapshot, feed: result.feed, lastSync: now, expiredNotified: false };
      if (result.otherUser) saved.sentReminders = {};
      return saved;
    });
    if (!result) throw Object.assign(new Error('[cancelled] Compte modifié pendant la synchronisation'), { code: 'cancelled' });
    return result;
  }

  globalThis.MoodleWebCore = { openKV, syncOnce };
})();
