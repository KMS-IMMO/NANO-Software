// Notiz zur Buchung: im Buchen-Fenster erfassen, in Einnahmen & Ausgaben sichtbar und suchbar, beim Bearbeiten änderbar. Nur Demodaten.
const AUS = process.env.NEOSS_TEST_AUSGABE || require('path').join(__dirname, 'ausgabe'); require('fs').mkdirSync(AUS, { recursive: true });
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'de-DE' });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  p.on('dialog', (d) => d.accept());
  const ok = (n, c, ist) => console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined ? ' → ' + ist : ''}`);
  const q = (sql, a = []) => p.evaluate(async ([s, x]) => { const { db } = await import('/src/db/index.ts'); return db.select(s, x); }, [sql, a]);
  const bild = (n) => process.env.BILDER ? p.screenshot({ path: require('path').join(process.env.BILDER, n) }) : null;
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  const o = await p.evaluate(async () => {
    const { insert } = await import('/src/db/index.ts');
    const o = await insert('objekte', { verwaltungsart: 'WEG', name: 'Notiz Testhaus', strasse: 'Am Weg 9', plz: '50667', ort: 'Köln' });
    for (const n of ['W1', 'W2']) await insert('einheiten', { objekt_id: o, nummer: n, flaeche: 60 });
    return o;
  });
  // 1) Buchen-Fenster: Notizfeld da, Buchung mit Notiz speichern
  await p.goto(`http://localhost:5179/#/objekte/${o}/buchungen`); await p.waitForTimeout(1800);
  await p.locator('button:has-text("Buchen")').first().click();
  const f = p.locator('.buchen-fenster'); await f.waitFor(); await p.waitForTimeout(700);
  ok('Notizfeld im Buchen-Fenster', await f.locator('.bf-notiz textarea').count() === 1);
  await f.locator('.bf-kopf .betrag-feld input').fill('250');
  await f.locator('.bf-kopf label:has-text("Buchungstext") input').fill('Reparatur Klingel');
  await f.locator('.bf-suche input').fill('1214'); await p.waitForTimeout(300);
  await f.locator('.bf-notiz textarea').fill('Rechnung folgt, mit Beirat abgestimmt');
  await f.locator('.bf-notiz textarea').scrollIntoViewIfNeeded(); await bild('notiz-1-fenster.png');
  await f.locator('.bf-buchen').click(); await p.waitForTimeout(1200);
  if (await f.count()) console.log('INFO Fehler im Fenster: ' + (await f.locator('.error').allInnerTexts()).join(' '));
  const b1 = await q('SELECT id, notiz, text FROM buchungen WHERE objekt_id = $1', [o]);
  ok('Buchung mit Notiz gespeichert', b1.length === 1 && b1[0].notiz === 'Rechnung folgt, mit Beirat abgestimmt', JSON.stringify(b1));
  // 2) Einnahmen & Ausgaben zeigt die Notiz
  await p.goto(`http://localhost:5179/#/objekte/${o}/buchungen`); await p.waitForTimeout(1800);
  const jahr = p.locator('label:has-text("Jahr") select').first();
  if (await jahr.count()) { await jahr.selectOption(new Date().getFullYear().toString()); await p.waitForTimeout(800); }
  ok('Spalte „Notiz“ in der Tabelle', await p.locator('th:has-text("Notiz")').count() === 1);
  ok('Notiz in der Zeile sichtbar', (await p.locator('td.ea-notiz').allInnerTexts()).some((t) => t.includes('Rechnung folgt')));
  await p.locator('td.ea-notiz').first().scrollIntoViewIfNeeded(); await p.mouse.wheel(0, 150); await p.waitForTimeout(300); await bild('notiz-2-tabelle.png');
  // 3) Bearbeiten: Notiz steht im Formular und lässt sich ändern
  await p.locator('button[title="Buchung bearbeiten"]').first().click(); await p.waitForTimeout(600);
  const m = p.locator('.modal:has-text("Buchung bearbeiten")');
  const feld = m.locator('.bf-notiz textarea');
  ok('Notiz im Bearbeiten-Fenster', await feld.count() === 1 && (await feld.inputValue()) === 'Rechnung folgt, mit Beirat abgestimmt');
  await feld.fill('Rechnung liegt vor'); await feld.scrollIntoViewIfNeeded(); await bild('notiz-3-bearbeiten.png');
  await m.locator('button.primary').first().click(); await p.waitForTimeout(1000);
  ok('Geänderte Notiz gespeichert', (await q('SELECT notiz FROM buchungen WHERE id = $1', [b1[0].id]))[0]?.notiz === 'Rechnung liegt vor');
  ok('Geänderte Notiz in der Tabelle', (await p.locator('td.ea-notiz').allInnerTexts()).some((t) => t.includes('Rechnung liegt vor')));
  ok('Keine Fehler in der Konsole', errs.length === 0, errs.join(' | ').slice(0, 300));
  await b.close();
})().catch((e) => { console.log('FAIL Abbruch: ' + e.message); process.exit(1); });
