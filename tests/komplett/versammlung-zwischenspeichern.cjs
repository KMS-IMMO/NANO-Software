const AUS = process.env.NEOSS_TEST_AUSGABE || require('path').join(__dirname, 'ausgabe'); require('fs').mkdirSync(AUS, { recursive: true });
// Versammlung einberufen: Zwischenspeichern-Knopf, ⌘S/Strg+S und lokaler Entwurf, der ein Neuladen übersteht (Demodaten im Browser)
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1600, height: 1000 }, locale: 'de-DE', deviceScaleFactor: 1 });
  const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  p.on('dialog', (d) => d.accept());
  const ok = (n, c, ist) => console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined ? ' → ' + ist : ''}`);
  const q = (sql) => p.evaluate(async (s) => { const { db } = await import('/src/db/index.ts'); return db.select(s); }, sql);
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  const o = (await q("SELECT id FROM objekte WHERE verwaltungsart = 'WEG' ORDER BY id LIMIT 1"))[0].id;
  const key = `nano-versammlung-entwurf:${o}:neu`;
  await p.evaluate((k) => localStorage.removeItem(k), key);
  const antrag = () => p.locator('.ev-top textarea').first();
  const zumSchritt2 = async () => {
    await p.goto(`http://localhost:5179/#/objekte/${o}/versammlungen/neu`); await p.waitForSelector('.ev-form', { timeout: 15000 }); await p.waitForTimeout(500);
    await p.locator('.ev-form label:has-text("Ort") input').fill('Büro Testweg 1');
    await p.locator('button:has-text("Weiter zur Tagesordnung")').click(); await p.waitForSelector('.ev-top textarea', { timeout: 15000 }); await p.waitForTimeout(500);
  };

  // 1) Ungespeicherter Text übersteht das Neuladen
  await zumSchritt2();
  ok('Knopf „Zwischenspeichern“ sichtbar', await p.locator('.ev-kopf button:has-text("Zwischenspeichern")').isVisible());
  await antrag().fill('Antrag Zwischenspeichern-Test A');
  await p.waitForTimeout(900);
  ok('Hinweis „Nicht gespeicherte Änderungen“', /Nicht gespeicherte Änderungen/.test(await p.locator('.ev-kopf').innerText()));
  ok('Entwurf lokal gesichert', /Zwischenspeichern-Test A/.test(await p.evaluate((k) => localStorage.getItem(k) ?? '', key)));
  await p.reload(); await p.waitForSelector('.ev-top textarea', { timeout: 15000 }); await p.waitForTimeout(800);
  ok('Nach Neuladen: wieder bei der Tagesordnung mit dem Text', (await antrag().inputValue()) === 'Antrag Zwischenspeichern-Test A', await antrag().inputValue());
  ok('Nach Neuladen: Ort bleibt', /Büro Testweg 1/.test(await p.evaluate((k) => localStorage.getItem(k) ?? '', key)));
  ok('Hinweis „Entwurf wiederhergestellt“', /Entwurf vom .* wiederhergestellt/.test(await p.locator('.ev-hinweis').first().innerText()));
  await p.screenshot({ path: require('path').join(AUS, 'versammlung-entwurf-wiederhergestellt.png') });

  // 2) Zwischenspeichern schreibt in die Datenbank und bleibt im Assistenten
  const vorher = (await q(`SELECT COUNT(*) n FROM versammlungen WHERE objekt_id = ${o}`))[0].n;
  await p.locator('.ev-kopf button:has-text("Zwischenspeichern")').click(); await p.waitForTimeout(1200);
  const v = await q(`SELECT id, ort FROM versammlungen WHERE objekt_id = ${o} ORDER BY id DESC LIMIT 1`);
  ok('Versammlung in der Datenbank angelegt', (await q(`SELECT COUNT(*) n FROM versammlungen WHERE objekt_id = ${o}`))[0].n === vorher + 1 && v[0].ort === 'Büro Testweg 1', JSON.stringify(v));
  const tops = await q(`SELECT nr, titel, antrag FROM versammlung_tops WHERE versammlung_id = ${v[0].id} ORDER BY nr`);
  ok('TOP-Text in der Datenbank', tops.some((t) => t.antrag === 'Antrag Zwischenspeichern-Test A'), tops.length + ' TOPs');
  ok('Adresse wechselt auf „bearbeiten“', p.url().endsWith(`/versammlungen/${v[0].id}/bearbeiten`), p.url());
  ok('Weiter bei der Tagesordnung, Text bleibt', (await antrag().inputValue()) === 'Antrag Zwischenspeichern-Test A');
  ok('Anzeige „Zwischengespeichert um …“', /Zwischengespeichert um \d\d:\d\d Uhr/.test(await p.locator('.ev-kopf').innerText()), await p.locator('.ev-speicher').innerText());
  ok('Lokaler Entwurf danach gelöscht', (await p.evaluate((k) => localStorage.getItem(k), key)) === null);
  await p.screenshot({ path: require('path').join(AUS, 'versammlung-zwischengespeichert.png') });

  // 3) Zweites Speichern per Strg+S: keine doppelte Versammlung, keine doppelten TOPs
  await antrag().fill('Antrag Zwischenspeichern-Test B'); await p.waitForTimeout(300);
  await p.keyboard.press('Control+s'); await p.waitForTimeout(1200);
  const tops2 = await q(`SELECT nr, antrag FROM versammlung_tops WHERE versammlung_id = ${v[0].id} ORDER BY nr`);
  ok('Strg+S speichert die Änderung', tops2.some((t) => t.antrag === 'Antrag Zwischenspeichern-Test B') && !tops2.some((t) => t.antrag === 'Antrag Zwischenspeichern-Test A'));
  ok('Keine doppelten TOPs', tops2.length === tops.length, `${tops.length} → ${tops2.length}`);
  ok('Keine zweite Versammlung', (await q(`SELECT COUNT(*) n FROM versammlungen WHERE objekt_id = ${o}`))[0].n === vorher + 1);

  // 4) Weiter zur Einladung nutzt dieselbe Versammlung
  await p.locator('button:has-text("Weiter zur Einladung"), button:has-text("Weiter zum Anschreiben")').first().click(); await p.waitForTimeout(1500);
  ok('Schritt 3 erreicht, weiterhin nur eine Versammlung', /Schritt 3 von 3/.test(await p.locator('.ev-kopf').innerText()) && (await q(`SELECT COUNT(*) n FROM versammlungen WHERE objekt_id = ${o}`))[0].n === vorher + 1);

  // 5) Gespeicherter TOP ausgeschaltet → beim Speichern entfernt
  await p.locator('button:has-text("← Tagesordnung")').click(); await p.waitForTimeout(600);
  const n0 = (await q(`SELECT COUNT(*) n FROM versammlung_tops WHERE versammlung_id = ${v[0].id}`))[0].n;
  await p.locator('.ev-top .ev-sw:not(.off)').last().click(); await p.waitForTimeout(200);
  await p.locator('.ev-kopf button:has-text("Zwischenspeichern")').click(); await p.waitForTimeout(1200);
  const n1 = (await q(`SELECT COUNT(*) n FROM versammlung_tops WHERE versammlung_id = ${v[0].id}`))[0].n;
  ok('Ausgeschalteter TOP verschwindet aus der Tagesordnung', n1 === n0 - 1, `${n0} → ${n1}`);

  // 6) Entwurf verwerfen
  await zumSchritt2();
  const vorlage = await antrag().inputValue();
  await antrag().fill('Wird verworfen'); await p.waitForTimeout(900);
  await p.reload(); await p.waitForSelector('.ev-top textarea', { timeout: 15000 }); await p.waitForTimeout(800);
  await p.locator('.ev-hinweis button:has-text("Verwerfen")').click(); await p.waitForTimeout(800);
  ok('Verwerfen: zurück zu Schritt 1, Entwurf weg', /Schritt 1 von 3/.test(await p.locator('.ev-kopf').innerText()) && (await p.evaluate((k) => localStorage.getItem(k), key)) === null, (await p.locator('.ev-sub').first().innerText()) + ' / ' + await p.evaluate((k) => localStorage.getItem(k), key));
  await p.locator('button:has-text("Weiter zur Tagesordnung")').click(); await p.waitForSelector('.ev-top textarea', { timeout: 15000 }); await p.waitForTimeout(800);
  ok('Verwerfen: Vorlage-Text wieder da', (await antrag().inputValue()) === vorlage, await antrag().inputValue());

  ok('Keine Fehler in der Konsole', errs.length === 0, errs.join(' | ').slice(0, 300));
  await p.evaluate((k) => localStorage.removeItem(k), key);
  await b.close();
})().catch((e) => { console.log('FEHLER ' + e.message); process.exit(1); });
