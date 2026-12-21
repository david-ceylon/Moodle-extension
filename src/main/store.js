'use strict';
/**
 * Petit stockage persistant en JSON dans le dossier de données de l'application.
 * Le jeton Moodle est chiffré avec le trousseau du système (safeStorage) quand c'est possible,
 * et le fichier n'est lisible que par l'utilisateur.
 */
const fs = require('fs');
const path = require('path');

class Store {
  constructor(dir, { encrypt, decrypt } = {}) {
    this.dir = dir;
    this.file = path.join(dir, 'moodle-plus.json');
    this.encrypt = encrypt;
    this.decrypt = decrypt;
    this.data = {};
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) this.data = saved;
    } catch (e) {
      // Fichier abîmé : on repart de zéro, mais on en garde une copie
      if (e.code !== 'ENOENT') try { fs.copyFileSync(this.file, this.file + '.abime'); } catch { /* illisible */ }
    }
  }

  get(key, fallback) {
    return key in this.data ? this.data[key] : fallback;
  }

  set(key, value) {
    this.assign({ [key]: value });
  }

  /** Enregistre plusieurs valeurs d'un seul coup (jamais à moitié, même si l'ordinateur s'éteint). */
  assign(values) {
    Object.assign(this.data, values);
    this._save();
  }

  delete(...keys) {
    for (const k of keys) delete this.data[k];
    this._save();
  }

  setSecret(key, value) {
    if (this.encrypt) {
      try {
        this.set(key, { enc: true, v: this.encrypt(value) });
        return;
      } catch { /* on retombe sur le stockage simple */ }
    }
    this.set(key, { enc: false, v: value });
  }

  getSecret(key) {
    const raw = this.get(key);
    if (!raw) return null;
    if (raw.enc) {
      try { return this.decrypt(raw.v); } catch { return null; }
    }
    return raw.v;
  }

  _save() {
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = this.file + '.tmp';
    const fd = fs.openSync(tmp, 'w', 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(this.data));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, this.file);
  }
}

module.exports = { Store };
