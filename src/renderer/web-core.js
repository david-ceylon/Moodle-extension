'use strict';
/**
 * Common core of the web app, the Android app and the Chrome extension (page AND background task):
 *  - key/value storage on IndexedDB (same database everywhere: 'moodle-plus');
 *  - one complete sync: fetch Moodle → detect what is new → save;
 *  - choice of the notifications to show, with those that wait.
 * "Classic" script (not a module): usable by a page and by a service worker (importScripts).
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
            // The browser may close the connection (page asleep for long, iPhone…): it is reopened on the next access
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

    /** Runs `run(store, box)`; `box.value` is read once everything is saved. */
    const tx = async (mode, run) => {
      let t;
      try {
        t = (await open()).transaction('kv', mode);
      } catch {
        dbp = null; // connection lost: try again
        t = (await open()).transaction('kv', mode);
      }
      return new Promise((resolve, reject) => {
        const box = { value: undefined, error: null };
        t.oncomplete = () => resolve(box.value);
        // "abort" also comes without "error" (storage full…): without it, the app would wait forever
        t.onabort = () => reject(box.error || t.error || new Error('Could not save'));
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
       * Reads `keys`, calls `fn(values)` and saves what it returns ({ key: value }, or nothing) in one block:
       * the page and the background task write to the same database, nothing may come between the read and the write.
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
      /** Deletes everything except `keep`, then saves `values`, in one block (sign-in, sign-out, demo). */
      reset: (keep, values) => tx('readwrite', (s) => {
        s.getAllKeys().onsuccess = (e) => {
          for (const k of e.target.result) if (!keep.includes(k)) s.delete(k);
          store(s, values);
        };
      }),
    };
  }

  /** True if `client` still belongs to the saved account (the user may have signed out in the meantime). */
  function sameAccount(client, acc) {
    if (!acc) return false;
    return client.demo ? !!acc.demo : acc.token === client.token;
  }

  /**
   * Syncs once and saves everything.
   * Returns { data, newItems, first, feed }; error `code: 'cancelled'` if the account changed while fetching.
   */
  async function syncOnce({ db, client, now = Math.floor(Date.now() / 1000), onProgress = () => {}, dormantMaxAge = 0 }) {
    const S = globalThis.MoodleSync;
    const prev = (await db.get('data')) || null;
    const snapshot = (await db.get('snapshot')) || null;
    const data = await S.fetchEverything(client, { now, onProgress, prev, snapshot, dormantMaxAge });
    let result = null;
    await db.update(['account', 'data', 'snapshot', 'feed', 'lastSync'], (cur) => {
      if (!sameAccount(client, cur.account)) return null;
      // A sync started AFTER this one (page and background task at the same time) is already saved: it is more recent
      if (cur.data && cur.lastSync > now && cur.lastSync <= Date.now() / 1000) {
        result = { data: cur.data, feed: cur.feed || [], newItems: [], first: false };
        return null;
      }
      result = S.applySync(data, cur, now);
      const saved = { data, snapshot: result.snapshot, feed: result.feed, lastSync: now, expiredNotified: false };
      if (result.otherUser) Object.assign(saved, { sentReminders: undefined, heldNews: undefined });
      return saved;
    });
    if (!result) throw Object.assign(new Error('[cancelled] Account changed during the sync'), { code: 'cancelled' });
    return result;
  }

  /**
   * Notifications to show now: news (`items`, plus those that were waiting) and deadline reminders.
   * To be called at each check, even without news. `seen`: the page is on screen, with these news in it: nothing is kept for later.
   */
  async function announce({ db, items, data, settings, seen = false, now = Math.floor(Date.now() / 1000) }) {
    const N = globalThis.MoodleNotify;
    const common = { settings, data, now, lang: settings.lang };
    let news;
    let due;
    await db.update(['heldNews', 'sentReminders'], (cur) => {
      news = N.planNews({ ...common, items, held: cur.heldNews });
      due = N.planReminders({ ...common, deadlines: data && data.deadlines, sent: cur.sentReminders });
      return { heldNews: seen ? undefined : news.held, sentReminders: due.sent };
    });
    return { notifications: [...news.notifications, ...due.reminders], newItems: news.count, reminders: due.reminders.length };
  }

  globalThis.MoodleWebCore = { openKV, syncOnce, announce };
})();
