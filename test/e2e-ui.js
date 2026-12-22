'use strict';
/**
 * Test de l'interface avec un grand campus inventé (66 cours, noms en hébreu, un cours de 999 fichiers) :
 * textes hébreux bien alignés, rien qui dépasse de l'écran du téléphone, « lu » seulement quand on lit, retour en arrière,
 * recherche, liens des annonces, panne de Moodle, session expirée…
 *   WEB_DEV=1 node scripts/build-web.js && node test/e2e-ui.js [début du nom d'un test]
 */
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright');
const mock = require('./mock-moodle-server');
const { createCampus } = require('./campus');

const WEB = path.join(__dirname, '..', 'dist-web');
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript', css: 'text/css', png: 'image/png', webmanifest: 'application/manifest+json' };
const DESKTOP = { viewport: { width: 1280, height: 860 } };
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };

const tests = [];
const test = (name, options, fn) => tests.push({ name, options, fn });

/** Éléments qui sortent de l'écran en largeur (sauf dans une zone qui défile). */
const outside = (page) => page.evaluate(() => {
  const scrolls = (el) => el && (['auto', 'scroll'].includes(getComputedStyle(el).overflowX) && !el.matches('.content') ? true : scrolls(el.parentElement));
  return [...document.querySelectorAll('.topbar *, .content *, .modal *, .palette *')]
    .filter((el) => { const r = el.getBoundingClientRect(); return r.width && (r.right > innerWidth + 1 || r.left < -1) && !scrolls(el.parentElement) && !el.closest('.ellipsis, .clamp, .feed-text'); })
    .map((el) => `${el.tagName}.${el.className}`.slice(0, 80));
});

// ---------------------------------------------------------------------------
test('première synchronisation : la progression est affichée', { slow: 60, ready: false }, async ({ page }) => {
  await page.waitForSelector('.first-sync');
  await page.waitForFunction(() => /\d+ \/ 66/.test(document.querySelector('.first-sync')?.textContent || ''));
  assert.match(await page.textContent('.first-sync'), /^\s*Cours \d+ \/ 66/);
  await page.waitForSelector('.feed-item');
});

for (const lang of ['fr', 'he']) {
  test(`${lang} : noms de cours sans code, textes alignés du même côté`, { lang }, async ({ page }) => {
    const names = await page.locator('.course-nav .nav-item').allTextContents();
    assert.equal(names.length, 66);
    assert.ok(!names.some((n) => /^\s*\d{6}\./.test(n)), 'le code ne doit plus précéder le nom du cours');
    // Bord du texte (et non de la boîte) par rapport au bord de la colonne
    const gaps = await page.evaluate((rtl) => [...document.querySelectorAll('.feed-title, .feed-text')].map((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const pieces = [...range.getClientRects()];
      const line = pieces.filter((r) => Math.abs(r.top - pieces[0].top) < 5); // 1re ligne : un morceau par langue
      const box = el.getBoundingClientRect();
      return Math.abs(rtl ? box.right - Math.max(...line.map((r) => r.right)) : Math.min(...line.map((r) => r.left)) - box.left);
    }), lang === 'he');
    assert.ok(gaps.length > 20);
    assert.ok(Math.max(...gaps) < 3, `texte décalé de ${Math.max(...gaps)} px`);
  });

  test(`${lang} : rien ne dépasse de l'écran du téléphone`, { lang, context: PHONE }, async ({ page }) => {
    const tab = (i) => page.locator('.bottom-nav button').nth(i).click();
    for (const i of [0, 1, 2, 3, 4]) {
      await tab(i);
      await page.waitForTimeout(80);
      assert.deepEqual(await outside(page), [], `écran n° ${i + 1}`);
    }
    await tab(2);
    await page.locator('.course-card').nth(1).click();
    for (const i of [0, 1, 2, 3]) {
      await page.locator('.tab').nth(i).click();
      await page.waitForTimeout(80);
      assert.deepEqual(await outside(page), [], `cours, onglet n° ${i + 1}`);
    }
    await page.locator('.tab').nth(2).click();
    await page.locator('.feed-item').nth(3).click(); // la plus longue annonce
    assert.deepEqual(await outside(page), [], 'annonce');
    await page.locator('.modal button[title]').nth(1).click();
    await page.locator('.topbar .mobile-only').click();
    await page.waitForSelector('.modal .setting');
    assert.deepEqual(await outside(page), [], 'réglages');
  });
}

test('petit téléphone, tablette, petite fenêtre : rien ne dépasse, les noms de fichiers se lisent', {}, async ({ page }) => {
  for (const width of [320, 600, 768, 900, 1024, 1200]) {
    await page.setViewportSize({ width, height: 860 });
    const nav = (i) => page.locator(width < 900 ? '.bottom-nav button' : '.sidebar .nav .nav-item').nth(i).click();
    for (const i of [0, 1, 2, 3, 4]) {
      await nav(i);
      await page.waitForTimeout(60);
      assert.deepEqual(await outside(page), [], `${width} px, écran n° ${i + 1}`);
    }
    await nav(2);
    await page.locator('.course-card:has-text("999 fichiers")').click();
    for (const i of [0, 2, 3, 1]) {
      await page.locator('.tab').nth(i).click();
      await page.waitForTimeout(60);
      assert.deepEqual(await outside(page), [], `${width} px, cours, onglet n° ${i + 1}`);
    }
    for (const list of ['cours', 'tous']) {
      if (list === 'tous') await nav(3);
      await page.waitForSelector('.files-table .fname');
      const bad = await page.evaluate(() => [...document.querySelectorAll('.files-table tbody tr')].filter((tr) => {
        const cell = tr.cells[0].getBoundingClientRect();
        const name = tr.querySelector('.fname');
        const text = document.createRange();
        text.selectNodeContents(name);
        const badge = tr.querySelector('.pill.new');
        const cut = name.scrollHeight > name.clientHeight + 1 || name.offsetWidth + 1 < Math.min(120, text.getBoundingClientRect().width);
        return cut || (badge && badge.getBoundingClientRect().right > cell.right);
      }).map((tr) => tr.textContent.slice(0, 60)));
      assert.deepEqual(bad, [], `${width} px, liste « ${list} »`);
    }
  }
});

test('téléphone : fichiers triés par nom, puis de nouveau par date', { context: PHONE }, async ({ page }) => {
  await page.locator('.bottom-nav button').nth(3).click();
  await page.fill('.toolbar input', 'הימיים');
  const names = () => page.locator('.files-table .fname').allTextContents();
  const byDate = await names();
  await page.click('.files-table button:has-text("Nom")');
  assert.notDeepEqual(await names(), byDate);
  await page.click('.files-table th .narrow-only button:has-text("Modifié")');
  assert.deepEqual(await names(), byDate);
});

test('survol : lu seulement si la souris reste sur la nouveauté', {}, async ({ page }) => {
  const item = page.locator('.feed-item').nth(1);
  await item.scrollIntoViewIfNeeded();
  await item.hover();
  await page.waitForTimeout(500);
  await page.mouse.move(5, 5);
  await page.waitForTimeout(2600);
  assert.match(await item.getAttribute('class'), /unread/, 'la souris n’a fait que passer');
  await item.hover();
  await page.waitForTimeout(2800);
  assert.doesNotMatch(await item.getAttribute('class'), /unread/);
});

test('« Non lues seulement » : ce qu’on lit reste en place', {}, async ({ page }) => {
  await page.locator('.toolbar .switch').click();
  const titles = await page.locator('.feed-title').allTextContents();
  await page.locator('.feed-item').nth(2).locator('button:has-text("Marquer comme lu")').click();
  await page.waitForSelector('.feed-item:not(.unread)');
  assert.deepEqual(await page.locator('.feed-title').allTextContents(), titles);
  await page.click('.chip:has-text("Annonces")');
  await page.click('.chip:has-text("Tout")');
  assert.equal(await page.locator('.feed-item:not(.unread)').count(), 0);
  await page.click('text=Tout marquer comme lu');
  await page.waitForSelector('.empty');
});

test('retour : écran, filtre et position retrouvés', {}, async ({ page }) => {
  await page.click('.chip:has-text("Activités")');
  await page.click('.chip:has-text("Fichiers")');
  const count = await page.locator('.feed-item').count();
  await page.locator('.content').evaluate((el) => { el.scrollTop = 1500; });
  const title = page.locator('.feed-item').nth(5).locator('.feed-title');
  await title.scrollIntoViewIfNeeded();
  const before = await page.locator('.content').evaluate((el) => el.scrollTop);
  await title.click();
  await page.waitForSelector('.course-hero');
  await page.waitForTimeout(900); // défilement vers le dossier concerné
  const box = await page.locator('.module.is-new').first().boundingBox();
  assert.ok(box.y > 0 && box.y < 860, 'le dossier concerné est visible');
  await page.goBack();
  await page.waitForSelector('.feed-item');
  assert.equal(await page.locator('.content').evaluate((el) => el.scrollTop), before);
  assert.equal(await page.locator('.feed-item').count(), count);
  assert.match(await page.locator('.chip.active').textContent(), /Fichiers/);
  // Le bouton « retour » de l'appli fait la même chose ; ouvrir l'écran par le menu repart de zéro
  await page.goForward();
  await page.click('.topbar button[title="Retour"]');
  await page.waitForSelector('.feed-item');
  await page.click('.nav-item:has-text("Mes cours")');
  await page.click('.nav-item:has-text("Nouveautés")');
  assert.match(await page.locator('.chip.active').textContent(), /Tout/);
  assert.equal(await page.locator('.content').evaluate((el) => el.scrollTop), 0);
});

test('annonce : liens cliquables, fermeture, sélection de texte', {}, async ({ page, opened, origin }) => {
  await page.locator('.feed-item:has(.feed-title:has-text("Changement de salle"))').first().locator('.feed-title').click();
  await page.click('.modal a:has-text("Plan du bâtiment")');
  await page.click('.modal button:has-text("Ouvrir dans Moodle")');
  const urls = await opened();
  assert.equal(urls[0], 'https://exemple.test/plan');
  assert.ok(urls[1].startsWith(`${origin}/mod/forum/discuss.php?d=`), urls[1]);
  // Sélection de texte qui se termine en dehors de la fenêtre : elle reste ouverte
  const text = await page.locator('.announcement-body p').first().boundingBox();
  await page.mouse.move(text.x + text.width - 5, text.y + 5);
  await page.mouse.down();
  await page.mouse.move(40, 500, { steps: 4 });
  await page.mouse.up();
  assert.equal(await page.locator('.modal').count(), 1);
  await page.mouse.click(40, 500);
  assert.equal(await page.locator('.modal').count(), 0);
  // « Retour » ferme d'abord la fenêtre, puis change d'écran
  await page.click('.nav-item:has-text("Échéances")');
  await page.click('.user-card button');
  await page.goBack();
  await page.waitForSelector('.modal', { state: 'detached' });
  assert.equal(await page.textContent('.topbar h1'), 'Échéances');
  await page.goBack();
  await page.waitForSelector('.feed-item');
});

test('cours : les onglets disent où sont les nouveautés, et les notes regardées comptent comme lues', {}, async ({ page }) => {
  const course = page.locator('.course-nav .nav-item:has-text("תולדות המפות")').first();
  const dots = () => page.locator('.tab').evaluateAll((tabs) => tabs.map((el) => !!el.querySelector('.dot.new')));
  const badge = async () => Number(await course.locator('.badge').textContent());
  await course.click();
  assert.deepEqual(await dots(), [true, true, true, true]);
  const before = await badge();
  await page.click('.tab:has-text("Notes")');
  await page.waitForFunction(() => !document.querySelector('.tab.active .dot'));
  assert.equal(await page.locator('.grade-row .pill.new').count(), 2, 'encore signalées le temps de la visite');
  assert.equal(await badge(), before - 2);
  await page.click('.tab:has-text("Annonces")');
  assert.equal(await page.locator('.grade-row').count(), 0);
  assert.equal(await page.locator('.feed-item').count(), 4);
  assert.equal(await page.locator('.feed-item .pill.new').count(), 3, 'la plus ancienne n’est pas une nouveauté');
  await page.locator('.feed-item:has(.pill.new)').first().click();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.feed-item .pill.new').count(), 2);
  assert.equal(await badge(), before - 3);
  await page.click('.tab:has-text("Notes")');
  assert.equal(await page.locator('.grade-row').count(), 2);
  assert.equal(await page.locator('.grade-row .pill.new').count(), 0);
  await page.reload();
  await page.waitForSelector('.course-hero');
  assert.equal(await badge(), before - 3, 'enregistré');
});

test('annonces plus anciennes et activité notée : un bouton les ouvre dans Moodle', {}, async ({ page, campus, opened, origin }) => {
  const news = campus.discussions[900]; // Moodle n'en donne que 15 à la fois
  while (news.length < 15) news.push({ ...news[0], discussion: 90000 + news.length, subject: `Annonce ${news.length}` });
  await page.click('button[title="Synchroniser maintenant"]');
  await page.waitForSelector('.toast');
  await page.click('.course-nav .nav-item:has-text("בוטניקה ימית")');
  await page.click('.tab:has-text("Annonces")');
  await page.click('button:has-text("Annonces plus anciennes dans Moodle")');
  await page.click('.tab:has-text("Notes")');
  await page.locator('.grade-row:has-text("Quiz de mi-parcours") button').click();
  assert.deepEqual(await opened(), [`${origin}/mod/forum/view.php?f=900`, `${origin}/mod/quiz/view.php?id=${campus.contents[300][2].modules[1].id}`]);
  await page.locator('.course-nav .nav-item').first().click();
  await page.click('.tab:has-text("Annonces")');
  await page.waitForSelector('.feed-item:has-text("לוח מבחנים")');
  assert.equal(await page.locator('button:has-text("Annonces plus anciennes")').count(), 0);
});

test('annonces sans texte ou sous forme de tableau', {}, async ({ page }) => {
  await page.locator('.course-nav .nav-item').first().click();
  await page.click('.tab:has-text("Annonces")');
  await page.click('.feed-item:has-text("Enregistrement du cours")');
  await page.waitForSelector('.modal .file');
  await page.keyboard.press('Escape');
  await page.click('.feed-item:has-text("לוח מבחנים")');
  assert.match(await page.textContent('.announcement-body'), /תאריך \| שעה \| חדר/);
});

test('cours : textes et liens que l’enseignant place entre les activités', {}, async ({ page, opened }) => {
  await page.locator('.course-nav .nav-item').first().click();
  const general = page.locator('.section-card').first();
  assert.equal(await general.locator('.module').count(), 3, 'deux activités et un texte (le texte vide est ignoré)');
  assert.match(await general.locator('.module').nth(2).textContent(), /השיעורים מוקלטים\. הקלטות/);
  await general.locator('.module-text a:has-text("הקלטות")').click();
  await general.locator('.section-summary a').click();
  await general.locator('.module-name:has-text("Salle Zoom")').click();
  assert.deepEqual(await opened(), ['https://exemple.test/enregistrements', 'https://exemple.test/syllabus', 'https://zoom.exemple.test/j/123456']);
  await general.locator('.module-text .file').click();
  assert.match((await opened())[3], /\/webservice\/pluginfile\.php\/9001\/mod_label\/intro\/horaires\.png\?token=/);
  assert.equal(await page.locator('.module:has-text("הנחיות כלליות") .file:has-text("plan.png")').count(), 1, 'image d’une description');
  assert.match(await page.locator('.section-card').last().textContent(), /Les marées.*Disponible à partir du 3 mars/, 'section verrouillée');
});

test('devoirs : l’énoncé joint s’ouvre depuis le cours, et un ajout est signalé', {}, async ({ page, campus }) => {
  const sync = async () => {
    await page.click('button[title="Synchroniser maintenant"]');
    await page.waitForSelector('.toast');
    await page.waitForFunction(() => !document.querySelector('.topbar .spin'));
  };
  const homework = campus.contents[300][2].modules[0];
  homework.statement.push({ ...homework.statement[0], filename: 'annexe.pdf', timemodified: Math.floor(Date.now() / 1000) });
  await sync();
  const news = page.locator('.feed-item.unread').first();
  assert.match(await news.innerText(), /Nouveau fichier[\s\S]*מטלה 1[\s\S]*annexe/);
  await news.locator('.feed-title').click();
  const row = page.locator(`#mod-${homework.id}`);
  await row.waitFor();
  assert.match(await row.innerText(), /להגיש קובץ PDF אחד\. קריטריונים/);
  // « נפתח : 12 déc. 22:32 » : le libellé en hébreu ne met pas la date dans le désordre
  assert.deepEqual(await row.evaluate((el) => {
    const walker = document.createTreeWalker(el.querySelector('.module-head .faint'), NodeFilter.SHOW_TEXT);
    const found = [];
    while (walker.nextNode()) {
      const text = walker.currentNode.data;
      for (const word of [/נפתח/, /\d+(?= [a-zé]+)/, /\d\d:\d\d/]) {
        const at = word.exec(text);
        if (!at || found.length === 3) continue;
        const range = document.createRange();
        range.setStart(walker.currentNode, at.index);
        range.setEnd(walker.currentNode, at.index + at[0].length);
        found.push(range.getBoundingClientRect().left);
      }
    }
    return found.length === 3 && found[0] < found[1] && found[1] < found[2];
  }), true);
  assert.deepEqual(await row.locator('.file').evaluateAll((list) => list.map((f) => [f.querySelector('.fname').textContent, !!f.querySelector('.pill.new')])), [['annexe.pdf', true], ['נוסח המטלה — énoncé.pdf', false]]);
});

test('fichiers : seuls les nouveaux sont marqués, longue liste, tri naturel', {}, async ({ page }) => {
  await page.locator('.course-nav .nav-item:has-text("תולדות המפות")').first().click();
  assert.match(await page.textContent('.course-hero'), /999 fichiers/);
  const folder = page.locator('.module:has-text("חומרי קריאה")');
  assert.equal(await folder.locator('.file').count(), 6);
  await folder.locator('.files-more').click();
  assert.equal(await folder.locator('.file').count(), 8);
  await page.click('.tab:has-text("Fichiers")');
  assert.equal(await page.locator('.files-table tbody tr').count(), 100);
  await page.click('.files-table th:has-text("Nom") button');
  await page.fill('.toolbar input', 'תיקייה 12 annexe');
  const names = await page.locator('.files-table .file-name').allTextContents();
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, 'fr', { numeric: true })));
  await page.fill('.toolbar input', '');
  await page.locator('.content').evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await page.waitForFunction(() => document.querySelectorAll('.files-table tbody tr').length > 100);
});

test('très long cours : position retrouvée au retour', { context: PHONE }, async ({ page }) => {
  await page.locator('.bottom-nav button').nth(2).click();
  await page.locator('.course-card:has-text("999 fichiers")').click();
  await page.locator('.module:has(.module-name:text-is("תיקייה 20")) .files-more').click(); // liste dépliée : elle le reste au retour
  const folder = page.locator('.module:has(.module-name:text-is("תיקייה 60"))');
  await folder.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(150);
  const y = async () => Math.round((await folder.boundingBox()).y);
  const before = await y();
  assert.ok(before > 0 && before < 844);
  await page.locator('.bottom-nav button').nth(4).click();
  await page.waitForSelector('.grade-row');
  await page.goBack();
  await page.waitForSelector('.section-card');
  await page.waitForTimeout(150);
  assert.ok(Math.abs(await y() - before) < 5, `décalage de ${await y() - before} px`);
});

test('recherche : clavier hébreu, flèches, accents', {}, async ({ page, opened }) => {
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ל', code: 'KeyK', ctrlKey: true, bubbles: true })));
  await page.waitForSelector('.palette input:focus');
  await page.keyboard.type('phonetique COMPAREE');
  await page.waitForFunction(() => document.querySelector('.result.sel')?.textContent.includes('Phonétique comparée'));
  await page.keyboard.press('Enter');
  await page.waitForSelector('.course-hero:has-text("Phonétique comparée")');
  await page.keyboard.press('Control+k');
  await page.keyboard.type('fiche de lecture 3');
  await page.waitForSelector('.result-group:has-text("Fichiers")');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowUp');
  const label = await page.textContent('.result.sel');
  await page.keyboard.press('Enter');
  assert.match(decodeURIComponent((await opened())[0]), /Fiche de lecture 3\.docx/, label);
  assert.equal(await page.locator('.palette').count(), 0);
});

test('recherche : sections et textes de l’enseignant', {}, async ({ page }) => {
  const visible = (sel) => page.waitForFunction((q) => { const r = document.querySelector(q)?.getBoundingClientRect(); return r && r.top >= 0 && r.top < innerHeight - 40; }, sel);
  await page.keyboard.press('Control+k');
  await page.keyboard.type('מוקלטים glaciologie');
  await page.waitForSelector('.result-group:has-text("Sections et consignes")');
  await page.locator('.result:has-text("השיעורים מוקלטים")').first().click();
  await page.waitForSelector('.course-hero:has-text("Glaciologie")');
  await visible('.module-text');
  await page.keyboard.press('Control+k');
  await page.keyboard.type('marées glaciologie');
  await page.locator('.result:has-text("Les marées")').first().click();
  await visible('.section-card:last-of-type');
  assert.equal(await page.locator('.toast').count(), 0);
});

test('hors connexion : l’appli s’ouvre, et les autres sites de la même adresse ne sont pas touchés', {}, async ({ page, context }) => {
  await page.evaluate(async () => {
    await (await navigator.serviceWorker.ready).unregister();
    await caches.open('autre-appli');
    await caches.open('moodleplus-ancienne');
  });
  await page.reload();
  const keys = await page.evaluate(async () => {
    const { active } = await navigator.serviceWorker.ready;
    if (active.state !== 'activated') await new Promise((r) => { active.onstatechange = () => { if (active.state === 'activated') r(); }; });
    return caches.keys();
  });
  assert.ok(keys.includes('autre-appli'), 'cache d’un autre site effacé');
  assert.deepEqual(keys.filter((k) => k === 'moodleplus-ancienne'), []);
  await context.setOffline(true);
  await page.reload();
  assert.ok(await page.waitForSelector('.feed-item'));
  await page.locator('.course-nav .nav-item').first().click();
  await page.waitForSelector('.course-hero');
});

test('mise à jour de l’appli pendant que le réseau est lent : jamais un mélange d’anciens et de nouveaux fichiers', {}, async ({ context, link }) => {
  const site = { dir: WEB };
  const server = await serveWeb(site);
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto(`http://localhost:${server.address().port}/${link.slice(link.indexOf('#'))}`);
    await page.waitForSelector('.feed-item');
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    // Nouvelle version : app.js utilise une fonction ajoutée dans format.js, et ce fichier met longtemps à arriver
    site.dir = nextVersion();
    site.slow = 'format.js';
    await page.reload();
    await page.waitForSelector('.feed-item').catch(() => {});
    assert.deepEqual(errors, []);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.test), 'nouvelle version');
  } finally {
    server.close();
    if (site.dir !== WEB) fs.rmSync(site.dir, { recursive: true, force: true });
  }
});

test('panne de Moodle : signalée, données gardées, « Réessayer »', {}, async ({ page, server }) => {
  server.down = true;
  await page.click('button[title="Synchroniser maintenant"]');
  await page.waitForSelector('.notice:has-text("Synchronisation impossible")', { timeout: 20000 });
  assert.match(await page.textContent('.notice'), /Moodle rencontre un problème/);
  assert.ok(await page.locator('.feed-item').count() > 20);
  server.down = false;
  await page.click('.notice button');
  await page.waitForSelector('.notice', { state: 'detached' });
});

test('session expirée : hors ligne, puis reconnexion sans rien perdre', {}, async ({ page, server, link }) => {
  await page.locator('.feed-item').first().locator('button:has-text("Marquer comme lu")').click();
  await page.waitForFunction(() => document.querySelectorAll('.feed-item:not(.unread)').length === 1);
  server.expired = true;
  await page.click('button[title="Synchroniser maintenant"]');
  await page.waitForSelector('.login-card:has-text("Jumelage expiré")');
  assert.equal(await page.locator('.toast.error').count(), 0, 'pas de second message par-dessus');
  await page.click('text=Continuer hors ligne');
  await page.waitForSelector('.feed-item');
  await page.click('.notice:has-text("expiré") button');
  server.expired = false;
  await page.fill('.login-card input', link); // lien collé : la connexion part toute seule
  await page.waitForSelector('.feed-item');
  await page.waitForFunction(() => !document.querySelector('.topbar .spin'));
  assert.equal(await page.locator('.feed-item:not(.unread)').count(), 1, 'les éléments lus sont gardés');
  assert.equal(await page.locator('.notice').count(), 0);
});

test('lien de connexion périmé ou d’une autre personne : le compte n’est pas remplacé sans demander', {}, async ({ page, campus, origin, link }) => {
  await page.locator('.feed-item').first().locator('button:has-text("Marquer comme lu")').click();
  await page.waitForSelector('.feed-item:not(.unread)');
  const read = () => page.locator('.feed-item:not(.unread)').count();
  const base = link.split('#')[0];
  /** Ouvre un lien, répond à la question posée, et renvoie cette question. */
  const open = async (url, accept) => {
    const asked = page.waitForEvent('dialog');
    await page.goto('about:blank');
    await Promise.all([page.goto(url), asked.then((d) => (accept ? d.accept() : d.dismiss()))]);
    await page.waitForSelector('.feed-item');
    await page.waitForFunction(() => !document.querySelector('.topbar .spin'));
    return (await asked).message();
  };
  const old = Buffer.from(JSON.stringify({ s: origin, n: 'Campus', t: 'jeton-perime' })).toString('base64url');
  assert.match(await open(`${base}#pair=${old}`, true), /pas valide/);
  assert.equal(await read(), 1);
  assert.equal(await page.locator('.notice').count(), 0, 'l’ancien compte marche toujours');

  const { call } = campus;
  campus.call = async (fn, args) => (fn === 'core_webservice_get_site_info' ? { ...(await call(fn, args)), userid: 88, fullname: 'Malo Perrin' } : call(fn, args));
  assert.match(await open(link, false), /נועה Lefèvre.*Malo Perrin/);
  assert.equal(await read(), 1, 'refusé : rien ne change');
  await open(link, true);
  assert.equal(await read(), 0, 'accepté : on repart de zéro');
  assert.match(await page.textContent('.user-card'), /Malo Perrin/);
});

test('deux synchronisations en même temps : la plus ancienne n’écrase pas la plus récente', {}, async ({ page, campus }) => {
  await page.evaluate(async () => {
    const db = window.MoodleWebCore.openKV();
    const acc = await db.get('account');
    const t = Math.floor(Date.now() / 1000);
    window.syncAt = (now, wait = () => {}) => {
      const client = new window.MoodleClientLib.MoodleClient(acc.siteUrl, acc.token);
      const { call } = client;
      client.call = async (fn, args) => { const r = await call.call(client, fn, args); if (fn.startsWith('message_popup')) await wait(); return r; };
      return window.MoodleWebCore.syncOnce({ db, client, now });
    };
    // La première a déjà lu les cours, mais traîne avant de finir
    await new Promise((ready) => { window.slowSync = window.syncAt(t - 5, () => { ready(); return new Promise((r) => { window.release = r; }); }); });
    window.fastSync = () => window.syncAt(t);
  });
  campus.publishSomething();
  const seen = await page.evaluate(async () => {
    const fast = await window.fastSync();
    window.release();
    const slow = await window.slowSync;
    const has = (data) => JSON.stringify(data.courses).includes('Nouvelle fiche');
    return { fast: fast.newItems.length, slow: slow.newItems.length, saved: has(await window.MoodleWebCore.openKV().get('data')), returned: has(slow.data) };
  });
  assert.deepEqual(seen, { fast: 1, slow: 0, saved: true, returned: true });
});

test('un écran qui plante ne bloque pas le reste', { corrupt: true }, async ({ page }) => {
  await page.click('.nav-item:has-text("Notes")');
  await page.waitForSelector('.empty:has-text("Un problème est survenu")');
  await page.click('.nav-item:has-text("Échéances")');
  await page.waitForSelector('.deadline-row');
}, { quiet: true });

test('téléphone : choisir les cours suivis', { context: PHONE }, async ({ page }) => {
  const unread = () => page.evaluate(() => Number(document.querySelector('.stat-value').textContent));
  const before = await unread();
  // Le cours qui a le plus de nouveautés n'est plus suivi
  const target = await page.evaluate(async () => {
    const { feed } = await window.moodle.getState();
    const n = {};
    for (const i of feed) if (!i.read && i.courseId) n[i.courseId] = (n[i.courseId] || 0) + 1;
    const [id, count] = Object.entries(n).sort((a, b) => b[1] - a[1])[0];
    return { id: Number(id), count };
  });
  await page.locator('.bottom-nav button').nth(2).click();
  await page.click('.toolbar button:has-text("Choisir les cours suivis")');
  await page.waitForSelector('.modal .follow-list');
  assert.match(await page.textContent('.modal'), /66 sur 66 suivis/);
  assert.deepEqual(await outside(page), [], 'liste des cours');
  const name = await page.evaluate((id) => window.moodle.getState().then((s) => s.data.courses.find((c) => c.id === id).fullname), target.id);
  await page.fill('.modal input', name.slice(0, 12));
  assert.equal(await page.locator('.modal .follow-list .notify-option').count(), 1, 'filtre');
  await page.locator(`.modal .follow-list .notify-option:has([title="${name}"]) .switch`).click();
  await page.waitForFunction(() => /65 sur 66 suivis/.test(document.querySelector('.modal').textContent));
  await page.click('.modal button[title="Fermer"]');
  assert.equal(await page.locator('.course-card.off').count(), 1);
  assert.match(await page.locator('.course-card').last().textContent(), /Non suivi/, 'à la fin de la liste');
  await page.locator('.bottom-nav button').nth(0).click();
  assert.equal(await unread(), before - target.count, 'ses nouveautés ne comptent plus');
  // Gardé après réouverture, et la tâche Android le reçoit avec les réglages
  await page.reload();
  await page.waitForSelector('.stat-value');
  assert.equal(await unread(), before - target.count);
  const s = await page.evaluate(() => window.moodle.getState().then((st) => st.settings));
  assert.deepEqual(s.unfollowed, [target.id]);
  // Depuis la page du cours : « Suivre »
  await page.locator('.bottom-nav button').nth(2).click();
  await page.locator('.course-card.off').click();
  assert.deepEqual(await outside(page), [], 'page du cours');
  await page.click('.follow-btn:has-text("Suivre")');
  await page.waitForSelector('.follow-btn.on:has-text("Suivi")');
  await page.locator('.bottom-nav button').nth(0).click();
  assert.equal(await unread(), before);
});

test('déconnexion : confirmée, et rien ne reste', {}, async ({ page }) => {
  await page.click('.nav-item:has-text("Échéances")');
  await page.locator('.course-nav .nav-item').first().click();
  page.once('dialog', (d) => d.dismiss());
  await page.click('.user-card button');
  await page.click('.modal button:has-text("Se déconnecter")');
  assert.equal(await page.locator('.modal').count(), 1, 'refusée : on reste connecté');
  page.once('dialog', (d) => d.accept());
  await page.click('.modal button:has-text("Se déconnecter")');
  await page.waitForSelector('.login-card');
  await page.reload();
  await page.waitForSelector('.login-card');
  await page.click('.login-card button:has-text("démonstration")');
  await page.waitForSelector('.feed-item');
  assert.equal(await page.textContent('.topbar h1'), 'Nouveautés');
});

// ---------------------------------------------------------------------------

/** Sert le dossier `site.dir` ; le fichier `site.slow` met 6 secondes à arriver. */
function serveWeb(site = { dir: WEB }) {
  const server = http.createServer(async (req, res) => {
    const file = path.join(site.dir, path.normalize(decodeURIComponent(req.url.split(/[?#]/)[0])).replace(/\/$/, '/index.html'));
    if (!file.startsWith(site.dir) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
    if (site.slow === path.basename(file)) await new Promise((r) => { setTimeout(r, 6000); });
    res.writeHead(200, { 'content-type': TYPES[path.extname(file).slice(1)] || 'application/octet-stream' });
    return res.end(fs.readFileSync(file));
  });
  return new Promise((r) => { server.listen(0, '127.0.0.1', () => r(server)); });
}

/** Copie de la web-app, comme si une version suivante venait d'être publiée. */
function nextVersion() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moodleplus-web-'));
  fs.cpSync(WEB, dir, { recursive: true });
  const id = /'([a-z0-9]{8,})'/.exec(fs.readFileSync(path.join(dir, 'sw.js'), 'utf8'))[1];
  const edit = (f, change = (s) => s) => {
    const file = path.join(dir, f);
    fs.writeFileSync(file, change(fs.readFileSync(file, 'utf8').replaceAll(id, `${id}b`)));
  };
  edit('sw.js');
  edit('index.html');
  edit('format.js', (s) => `${s}\nexport const suivante = 'nouvelle version';\n`);
  edit('app.js', (s) => `${s.replace("} from './format.js", "suivante } from './format.js")}\ndocument.documentElement.dataset.test = suivante;\n`);
  return dir;
}

/** Un test : son propre faux Moodle et son propre navigateur vierge. */
async function run(browser, base, { options, fn }) {
  const campus = createCampus();
  const server = await mock.start(0, campus);
  server.slow = options.slow || 0;
  const origin = `http://127.0.0.1:${server.address().port}`;
  const link = `${base}#pair=${Buffer.from(JSON.stringify({ s: origin, n: 'Campus', t: server.TOKEN })).toString('base64url')}`;
  const context = await browser.newContext({ locale: 'fr-FR', timezoneId: 'Asia/Jerusalem', ...DESKTOP, ...options.context });
  const errors = [];
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(({ corrupt }) => {
      window.openedUrls = [];
      window.open = (url) => { window.openedUrls.push(url); return null; };
      if (!corrupt) return;
      // Donnée inattendue : un cours sans liste de notes
      let bridge;
      Object.defineProperty(window, 'moodle', {
        get: () => bridge,
        set: (v) => { bridge = v; const { on } = v; v.on = (ch, cb) => on(ch, ch === 'state' ? (s) => { if (s.data) delete s.data.courses[7].grades; cb(s); } : cb); },
      });
    }, { corrupt: options.corrupt });
    await page.goto(link);
    if (options.ready !== false) {
      await page.waitForSelector('.feed-item');
      await page.waitForFunction(() => !document.querySelector('.topbar .spin'));
      if (options.lang && options.lang !== 'fr') {
        await page.evaluate((lang) => window.moodle.setSettings({ lang }), options.lang);
        await page.reload();
        await page.waitForSelector(`html[lang=${options.lang}] .feed-item`);
      }
    }
    await fn({ page, context, server, campus, origin, link, opened: () => page.evaluate(() => window.openedUrls) });
    if (!options.corrupt) assert.deepEqual(errors, [], 'erreurs dans la page');
  } finally {
    await context.close();
    server.close();
  }
}

(async () => {
  const wanted = tests.filter((t) => t.name.startsWith(process.argv[2] || ''));
  const web = await serveWeb();
  const browser = await chromium.launch();
  const base = `http://localhost:${web.address().port}/`;
  let failed = 0;
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < wanted.length) {
      const t = wanted[next++];
      try {
        await run(browser, base, t);
        console.log('✅', t.name);
      } catch (e) {
        failed++;
        console.error('❌', t.name, '\n  ', String(e.stack || e).split('\n').slice(0, 12).join('\n   '));
      }
    }
  }));
  await browser.close();
  web.close();
  console.log(failed ? `${failed} échec(s) sur ${wanted.length}` : `${wanted.length} tests réussis`);
  process.exitCode = failed ? 1 : 0;
})();
