'use strict';
/** Mise en forme et traductions de l'interface (src/renderer/format.js et i18n.js), sans navigateur. */
process.env.TZ = 'Asia/Jerusalem';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const SRC = path.join(__dirname, '..', 'src', 'renderer');
// Ce sont des modules ES, alors que le reste du projet est en CommonJS : on les charge depuis un dossier qui le précise
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moodleplus-format-'));
fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
for (const f of ['format.js', 'i18n.js']) fs.copyFileSync(path.join(SRC, f), path.join(dir, f));
const load = async () => ({ ...(await import(pathToFileURL(path.join(dir, 'i18n.js')))), ...(await import(pathToFileURL(path.join(dir, 'format.js')))) });
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const LANGS = ['fr', 'en', 'he'];
const at = (text) => Math.floor(new Date(text).getTime() / 1000); // heure de Jérusalem
/** Espaces insécables et marques de direction : invisibles, et différents selon la version du navigateur. */
const plain = (s) => s.replace(/[\u00a0\u202f]/g, ' ').replace(/[\u200e\u200f]/g, '');

test('traductions : mêmes clés et mêmes paramètres partout, aucune clé manquante ni oubliée', async () => {
  const { DICTS } = await load();
  const keys = Object.keys(DICTS.fr);
  for (const l of ['en', 'he']) assert.deepStrictEqual(Object.keys(DICTS[l]).sort(), [...keys].sort(), l);
  for (const k of keys) {
    for (const l of LANGS) {
      const v = DICTS[l][k];
      if (typeof v === 'function') {
        for (const n of [0, 1, 2, 25]) assert.doesNotMatch(v(n, 3, 5), /undefined|NaN|\[object/, `${l} ${k}`);
      } else assert.ok(Array.isArray(v) || v.trim(), `${l} ${k} est vide`);
      assert.strictEqual(typeof v, typeof DICTS.fr[k], `${l} ${k}`);
    }
  }
  // Clés écrites dans le code : 'a.b' (clé entière) ou 'a.b.' + variable (début de clé)
  const code = ['app.js', 'format.js'].map((f) => fs.readFileSync(path.join(SRC, f), 'utf8')).join('\n');
  const used = new Set([...code.matchAll(/'([a-z]\w*(?:\.\w+)*)'/gi)].map((m) => m[1]));
  const starts = [...code.matchAll(/'((?:[a-z]\w*\.)+)' \+/gi)].map((m) => m[1]);
  assert.deepStrictEqual([...code.matchAll(/\bt\('([\w.]+)'(?! \+)/g)].map((m) => m[1]).filter((k) => !(k in DICTS.fr)), []);
  assert.deepStrictEqual(starts.filter((s) => !keys.some((k) => k.startsWith(s))), []);
  assert.deepStrictEqual(keys.filter((k) => !used.has(k) && !starts.some((s) => k.startsWith(s))), [], 'traductions inutilisées');
});

test('nombres : pluriels, tailles, pourcentages', async () => {
  const { t, setLang, fmtSize, fmtPercent } = await load();
  const all = (fn) => LANGS.map((l) => { setLang(l); return plain(fn()); });
  assert.deepStrictEqual(all(() => t('courses.files', 0)), ['0 fichier', '0 files', '0 קבצים']);
  assert.deepStrictEqual(all(() => t('courses.files', 1)), ['1 fichier', '1 file', 'קובץ אחד']);
  assert.deepStrictEqual(all(() => t('courses.files', 2)), ['2 fichiers', '2 files', '2 קבצים']);
  assert.deepStrictEqual(all(() => t('courses.newBadge', 1)), ['1 nouv.', '1 new', 'חדש']);
  assert.deepStrictEqual(all(() => fmtSize(1536)), ['2 Ko', '2 KB', '2 KB']);
  assert.deepStrictEqual(all(() => fmtSize(2621440)), ['2,5 Mo', '2.5 MB', '2.5 MB']);
  assert.deepStrictEqual(all(() => fmtSize(0)), ['', '', '']);
  assert.deepStrictEqual(all(() => fmtPercent(39)), ['39 %', '39%', '39%']);
  setLang('xx'); // langue inconnue : français
  assert.strictEqual(t('common.close'), 'Fermer');
  assert.strictEqual(t('clé.inconnue'), 'clé.inconnue');
});

test('dates : hier, demain, changement d’heure, année', async () => {
  const { t, setLang, dayDiff, dayLabel, fmtRelative, at: dateAt } = await load();
  setLang('fr');
  const now = at('2026-03-26T23:30:00'); // les horloges avancent dans la nuit : le 27 mars ne dure que 23 h
  assert.strictEqual(dayDiff(at('2026-03-27T00:05:00'), now), 1);
  assert.strictEqual(dayDiff(at('2026-03-28T00:05:00'), now), 2);
  assert.strictEqual(dayLabel(at('2026-03-27T23:59:00'), now), 'Demain');
  assert.strictEqual(plain(dateAt(at('2026-03-25T09:05:00'), now)), 'Hier à 09:05');
  assert.strictEqual(dayLabel(at('2026-05-11T09:00:00'), now), 'lundi 11 mai');
  assert.strictEqual(dayLabel(at('2025-12-31T09:00:00'), now), 'mercredi 31 décembre 2025');
  const rel = (date) => plain(fmtRelative(at(date), now));
  assert.strictEqual(rel('2026-03-26T23:29:30'), 'à l’instant');
  assert.strictEqual(rel('2026-03-26T23:20:00'), 'il y a 10 minutes');
  assert.strictEqual(rel('2026-03-26T08:00:00'), 'il y a 15 heures');
  assert.strictEqual(rel('2026-03-25T23:00:00'), 'hier');
  assert.strictEqual(rel('2026-03-22T10:00:00'), 'il y a 4 jours');
  assert.strictEqual(rel('2026-03-01T10:00:00'), '1 mars 2026');
  assert.strictEqual(fmtRelative(0, now), '');
  // Juste après minuit, une nouveauté de 23 h date d'« il y a 2 heures », pas d'« hier »
  assert.strictEqual(plain(fmtRelative(at('2026-03-26T23:00:00'), at('2026-03-27T01:00:00'))), 'il y a 2 heures');
  setLang('he');
  assert.strictEqual(plain(fmtRelative(at('2026-03-26T21:20:00'), now)), 'לפני שעתיים');
  // Dans une phrase : « Noté il y a 3 jours », mais « Noté le 2 janv. 2026 »
  const graded = (lang, date) => { setLang(lang); return plain(t('grades.graded', fmtRelative(at(date), now))); };
  assert.strictEqual(graded('fr', '2026-01-02T10:00:00'), 'Noté le 2 janv. 2026');
  assert.strictEqual(graded('fr', '2026-03-22T10:00:00'), 'Noté il y a 4 jours');
  assert.strictEqual(graded('en', '2026-01-02T10:00:00'), 'Graded on 2 Jan 2026');
  assert.strictEqual(graded('en', '2026-03-22T10:00:00'), 'Graded 4 days ago');
  assert.match(graded('he', '2026-01-02T10:00:00'), /^נבדק ב-2 /);
  assert.match(graded('he', '2026-03-22T10:00:00'), /^נבדק לפני /);
});

test('temps restant avant une échéance', async () => {
  const { setLang, countdown } = await load();
  const now = at('2026-01-10T12:00:00');
  const left = (seconds) => { const c = countdown(now + seconds, now); return [plain(c.text), c.cls]; };
  setLang('fr');
  assert.deepStrictEqual(left(20), ['Dans 1 min', 'urg-high']);
  assert.deepStrictEqual(left(3 * 3600 + 300), ['Dans 3 h 05', 'urg-high']);
  assert.deepStrictEqual(left(2 * 86400), ['Dans 2 j', 'urg-mid']);
  assert.deepStrictEqual(left(5 * 86400 + 7200), ['Dans 5 j 2 h', 'urg-low']);
  assert.deepStrictEqual(left(-90000), ['En retard de 1 j 1 h', 'urg-high']);
  setLang('he');
  assert.deepStrictEqual(left(2 * 86400 + 3600)[0], 'בעוד יומיים ו-1 שע׳');
});

test('cours : nom, étiquette, code, dernière activité', async () => {
  const { courseName, courseTag, courseCode, courseActivity } = await load();
  const long = { fullname: '123456.7.8901 - Algèbre', shortname: '123456.7.8901 - Algèbre - Semestre A', title: 'Algèbre', tag: 'Algèbre' };
  assert.deepStrictEqual([courseName(long), courseTag(long), courseCode(long)], ['Algèbre', 'Algèbre', '123456.7.8901']);
  const old = { fullname: 'Physique', shortname: 'PHY1' }; // données enregistrées par une ancienne version
  assert.deepStrictEqual([courseName(old), courseTag(old), courseCode(old)], ['Physique', 'PHY1', 'PHY1']);
  assert.deepStrictEqual([courseName(null), courseTag(undefined), courseCode({ fullname: 'Physique', shortname: 'Physique' })], ['', '', '']);
  const c = { lastaccess: 10, startdate: 5, sections: [{ modules: [{ lastModified: 50 }, { lastModified: 900 }] }], announcements: [{ time: 70 }], grades: [{ time: 60 }] };
  assert.strictEqual(courseActivity(c, 100), 70, 'une date future ne compte pas');
});

test('sens d’écriture et recherche : hébreu, accents, guillemets', async () => {
  const { textDir, normalize, compareText, setLang, initials } = await load();
  assert.strictEqual(textDir('Zoom : ההרצאה של היום תתחיל באיחור'), 'rtl');
  assert.strictEqual(textDir('Le cours « מבוא » est déplacé à lundi'), 'ltr');
  assert.strictEqual(textDir('קישור https://exemple.test/une/adresse/tres/longue'), 'rtl', 'une adresse web ne décide pas du sens');
  assert.strictEqual(textDir('12/2 — 09:00'), null);
  assert.strictEqual(normalize('  Éthique  du Cœur '), 'ethique du coeur');
  assert.strictEqual(normalize('בְּרֵאשִׁית'), 'בראשית');
  assert.strictEqual(normalize('ד״ר כהן־לוי ז׳'), 'ד"ר כהן-לוי ז\'');
  setLang('fr');
  assert.deepStrictEqual(['TD 10', 'td 2', 'Été', 'examen'].sort(compareText), ['Été', 'examen', 'td 2', 'TD 10']);
  assert.deepStrictEqual([initials('נועה Lefèvre'), initials(''), initials('Zoé')], ['נL', '?', 'Z']);
});

test('liens d’un texte : à leur place, sans confondre les mots', async () => {
  const { linkify, richText, prettyUrl, fileNameOf } = await load();
  const url = 'https://exemple.test/a';
  assert.deepStrictEqual(linkify('Voici le plan (ici).', [{ url, text: 'ici' }]), { parts: ['Voici le plan (', { url, text: 'ici' }, ').'], rest: [] });
  assert.deepStrictEqual(linkify('Rien', [{ url, text: 'Plan' }]), { parts: ['Rien'], rest: [{ url, text: 'Plan' }] });
  assert.deepStrictEqual(linkify('Lire (voir https://exemple.test/x_(1)). Merci').parts, ['Lire (voir ', { url: 'https://exemple.test/x_(1)', text: 'https://exemple.test/x_(1)' }, '). Merci']);
  // Deux liens au même texte : chacun à sa place
  const twice = linkify('ici et ici', [{ url: url + 1, text: 'ici' }, { url: url + 2, text: 'ici' }]);
  assert.deepStrictEqual(twice.parts, [{ url: url + 1, text: 'ici' }, ' et ', { url: url + 2, text: 'ici' }]);
  const { paragraphs } = richText('שלום לכולם\n\nBonjour à tous\n\n12:30', []);
  assert.deepStrictEqual(paragraphs.map((p) => p.dir), ['rtl', 'ltr', 'ltr']);
  assert.strictEqual(prettyUrl('https://www.exemple.test/%D7%90?x=1'), 'exemple.test/א?x=1');
  assert.strictEqual(prettyUrl('mailto:a@exemple.test'), 'a@exemple.test');
  assert.strictEqual(fileNameOf('https://m.test/pluginfile.php/1/a/Pourquoi%20%3F%20%231.pdf?forcedownload=1'), 'Pourquoi ? #1.pdf');
  assert.strictEqual(prettyUrl('pas une adresse'), 'pas une adresse');
});
