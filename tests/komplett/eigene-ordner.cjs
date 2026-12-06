const AUS = process.env.NEOSS_TEST_AUSGABE || require('path').join(__dirname, 'ausgabe'); require('fs').mkdirSync(AUS, { recursive: true });
// Dokumente: eigene Ordner und Unterordner anlegen, umbenennen, löschen, Dokumente verschieben (Demodaten im Browser)
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1600, height: 1000 }, locale: 'de-DE', deviceScaleFactor: 2 });
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  p.on('dialog', (d) => d.accept());
  const ok = (n, c, ist) => console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined ? ' → ' + ist : ''}`);
  const q = (sql) => p.evaluate(async (s) => { const { db } = await import('/src/db/index.ts'); return db.select(s); }, sql);
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  const d = await p.evaluate(async () => {
    const { insert } = await import('/src/db/index.ts');
    const o = await insert('objekte', { verwaltungsart: 'WEG', name: 'WEG Ordnertest', strasse: 'Ordnerweg 1', plz: '50674', ort: 'Köln', objekt_nr: '9011' });
    const dok = await insert('dokumente', { bezug: 'Objekt', bezug_id: o, ordner: '', dateiname: 'Angebot Dach.pdf', pfad: 'Angebot Dach.pdf' });
    return { o, dok };
  });
  await p.goto(`http://localhost:5179/#/objekte/${d.o}/dokumente`); await p.waitForSelector('.ordner-raster', { timeout: 15000 }); await p.waitForTimeout(800);
  const namen = async () => (await p.locator('.ordner-raster .ordner-kachel .ordner-name').allInnerTexts()).join(', ');
  const neuerOrdner = async (name) => {
    await p.locator('button:has-text("Neuer Ordner")').click(); await p.waitForTimeout(200);
    await p.locator('.ordner-fenster input').fill(name); await p.locator('.ordner-fenster button:has-text("Anlegen")').click(); await p.waitForTimeout(600);
  };
  // 1) Neuer Ordner auf oberster Ebene
  await neuerOrdner('07 - Angebote');
  ok('Neuer Ordner erscheint als Kachel', /Angebote/.test(await namen()), await namen());
  const r1 = await q(`SELECT pfad, ausgeblendet FROM dokument_ordner WHERE bezug = 'Objekt' AND bezug_id = ${d.o}`);
  ok('Ordner in der Datenbank', r1.length === 1 && r1[0].pfad === '07 - Angebote' && r1[0].ausgeblendet === 0, JSON.stringify(r1));
  // Doppelter Name wird abgelehnt
  await p.locator('button:has-text("Neuer Ordner")').click(); await p.locator('.ordner-fenster input').fill('07 - Angebote');
  await p.locator('.ordner-fenster button:has-text("Anlegen")').click(); await p.waitForTimeout(300);
  ok('Doppelter Name: Hinweis, Fenster bleibt offen', /gibt es hier schon/.test(await p.locator('.ordner-fenster').innerText()));
  await p.locator('.ordner-fenster button:has-text("Abbrechen")').click(); await p.waitForTimeout(200);
  // 2) Unterordner im neuen Ordner
  await p.locator('.ordner-kachel:has-text("Angebote")').click(); await p.waitForTimeout(400);
  await neuerOrdner('Dach');
  ok('Unterordner „Dach“ in „07 - Angebote“', /Dach/.test(await namen()) && /07 - Angebote/.test(await p.locator('.ordner-pfad').innerText()), await namen());
  await p.locator('.ordner-kachel:has-text("Dach")').click(); await p.waitForTimeout(300);
  await neuerOrdner('2026');
  ok('Dritte Ebene „2026“', /2026/.test(await namen()));
  // 3) Dokument verschieben (über den Knopf)
  await p.locator('.ordner-pfad button').first().click(); await p.waitForTimeout(400);
  await p.locator('.dateiliste tr:has-text("Angebot Dach.pdf") button:has-text("Verschieben")').click(); await p.waitForTimeout(200);
  const opts = await p.locator('.ordner-fenster select option').allInnerTexts();
  ok('Zielauswahl enthält alle Ebenen', opts.some((o) => /Dach/.test(o)) && opts.some((o) => /2026/.test(o)) && opts.some((o) => /Versicherung/.test(o)), opts.length + ' Ziele');
  await p.locator('.ordner-fenster select').selectOption('07 - Angebote/Dach'); await p.locator('.ordner-fenster button:has-text("Verschieben")').click(); await p.waitForTimeout(700);
  let dok = (await q(`SELECT ordner FROM dokumente WHERE id = ${d.dok}`))[0];
  ok('Dokument liegt in „07 - Angebote/Dach“', dok.ordner === '07 - Angebote/Dach', dok.ordner);
  ok('Oberste Ebene ohne das Dokument', !(await p.locator('.dateiliste').count()) || !/Angebot Dach/.test(await p.locator('.dateiliste').innerText()));
  // 4) Dokument per Ziehen in einen anderen Ordner
  await p.locator('.ordner-kachel:has-text("Angebote")').click(); await p.waitForTimeout(300);
  await p.locator('.ordner-kachel:has-text("Dach")').click(); await p.waitForTimeout(300);
  await p.locator('.dateiliste tr:has-text("Angebot Dach.pdf")').dragTo(p.locator('.ordner-kachel:has-text("2026")')); await p.waitForTimeout(700);
  dok = (await q(`SELECT ordner FROM dokumente WHERE id = ${d.dok}`))[0];
  ok('Ziehen auf Ordner „2026“ verschiebt', dok.ordner === '07 - Angebote/Dach/2026', dok.ordner);
  // 5) Umbenennen mit Unterordnern und Dateien
  await p.locator('.ordner-pfad button').first().click(); await p.waitForTimeout(400);
  const kachel = p.locator('.ordner-kachel-rahmen').filter({ has: p.locator('.ordner-name', { hasText: 'Angebote' }) });
  await kachel.hover(); await kachel.locator('button[aria-label="Ordner umbenennen"]').click(); await p.waitForTimeout(200);
  await p.locator('.ordner-fenster input').fill('07 - Angebote und Aufträge'); await p.locator('.ordner-fenster button:has-text("Umbenennen")').click(); await p.waitForTimeout(800);
  ok('Neuer Name als Kachel', /Angebote und Aufträge/.test(await namen()) && !/(^|, )Angebote(,|$)/.test(await namen()), await namen());
  dok = (await q(`SELECT ordner FROM dokumente WHERE id = ${d.dok}`))[0];
  ok('Dokument wandert mit', dok.ordner === '07 - Angebote und Aufträge/Dach/2026', dok.ordner);
  await p.locator('.ordner-kachel:has-text("Angebote und Aufträge")').click(); await p.waitForTimeout(300);
  ok('Unterordner bleiben erhalten', /Dach/.test(await namen()));
  await p.locator('.ordner-pfad button').first().click(); await p.waitForTimeout(300);
  // 6) Ordner der Vorlage umbenennen und löschen
  const vorlage = p.locator('.ordner-kachel-rahmen').filter({ has: p.locator('.ordner-name', { hasText: 'Zählernummer' }) });
  await vorlage.hover(); await vorlage.locator('button[aria-label="Ordner löschen"]').click(); await p.waitForTimeout(600);
  ok('Leerer Ordner der Vorlage lässt sich löschen', !/Zählernummer/.test(await namen()), await namen());
  // Löschen mit Dateien wird verhindert
  const mitDatei = p.locator('.ordner-kachel-rahmen').filter({ has: p.locator('.ordner-name', { hasText: 'Angebote und Aufträge' }) });
  await mitDatei.hover(); await mitDatei.locator('button[aria-label="Ordner löschen"]').click(); await p.waitForTimeout(400);
  ok('Ordner mit Dateien wird nicht gelöscht', /Angebote und Aufträge/.test(await namen()) && /enthält noch 1 Datei/.test(await p.locator('p.info').innerText()));
  await mitDatei.hover(); await p.locator('.card').filter({ has: p.locator('.ordner-raster') }).first().screenshot({ path: AUS + '/eigene-ordner.png' });
  // 7) Liste: Unterordner anlegen
  await p.locator('.ordner-umschalter button:has-text("Liste")').click(); await p.waitForTimeout(300);
  const box = p.locator('.ordner-box').filter({ has: p.locator('.ordner-head span[title="07 - Angebote und Aufträge/Dach"]') });
  await box.locator('button:has-text("+ Ordner")').click(); await p.locator('.ordner-fenster input').fill('Fenster'); await p.locator('.ordner-fenster button:has-text("Anlegen")').click(); await p.waitForTimeout(600);
  ok('Liste: Unterordner angelegt', await p.locator('.ordner-head span[title="07 - Angebote und Aufträge/Dach/Fenster"]').count() === 1);
  await p.locator('.ordner-umschalter button:has-text("Ordner")').click(); await p.waitForTimeout(200);
  // 8) Seite verlassen und wieder öffnen: noch da
  await p.goto(`http://localhost:5179/#/objekte/${d.o}`); await p.waitForTimeout(800);
  await p.goto(`http://localhost:5179/#/objekte/${d.o}/dokumente`); await p.waitForSelector('.ordner-raster', { timeout: 15000 }); await p.waitForTimeout(800);
  ok('Nach erneutem Öffnen: eigene Ordner da, gelöschter weg', /Angebote und Aufträge/.test(await namen()) && !/Zählernummer/.test(await namen()), await namen());
  ok('Keine Fehler in der Konsole', !errs.length, errs.join(' | ').slice(0, 300));
  await b.close();
})().catch((e) => { console.log('FAIL Abbruch: ' + e.message); process.exit(1); });
