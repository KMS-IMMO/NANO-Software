// Buchungsjahr bis 4 Jahre rückwirkend (Wunsch 17.12.2026: Abrechnung 2024 nachholen): Buchen-Fenster, Transaktionsliste, Objekt-Assistent. Nur Demodaten.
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
  const J = new Date().getFullYear(), soll = [J - 4, J - 3, J - 2, J - 1, J, J + 1].map(String);
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  const o = await p.evaluate(async () => {
    const { insert } = await import('/src/db/index.ts');
    const o = await insert('objekte', { verwaltungsart: 'WEG', name: 'Rückwirkend Testhaus', strasse: 'Am Weg 4', plz: '50667', ort: 'Köln' });
    for (const n of ['W1', 'W2']) await insert('einheiten', { objekt_id: o, nummer: n, flaeche: 60 });
    return o;
  });
  // 1) Buchen-Fenster: sechs Jahre zur Auswahl, Buchung für J-2 speichern
  await p.goto(`http://localhost:5179/#/objekte/${o}/buchungen`); await p.waitForTimeout(1800);
  await p.locator('button:has-text("Buchen")').first().click();
  const f = p.locator('.buchen-fenster'); await f.waitFor(); await p.waitForTimeout(700);
  const jahre = await f.locator('.bf-jahre button').allInnerTexts();
  ok(`Buchen-Fenster zeigt ${soll[0]}–${soll[5]}`, JSON.stringify(jahre.map((t) => t.trim())) === JSON.stringify(soll), jahre.join(','));
  await f.locator('.bf-kopf .betrag-feld input').fill('480');
  await f.locator('.bf-kopf label:has-text("Buchungstext") input').fill('Rechnung nachgeholt');
  await f.locator('.bf-suche input').fill('1214'); await p.waitForTimeout(300);
  await f.locator(`.bf-jahre button:has-text("${J - 2}")`).click(); await p.waitForTimeout(500);
  ok(`Jahr ${J - 2} ist gewählt`, (await f.locator('.bf-jahre button.an').innerText()).trim() === String(J - 2));
  const g = await f.locator('.bf-jahr-gleiter').boundingBox(), k = await f.locator('.bf-jahre button.an').boundingBox();
  ok('Gleiter liegt auf dem gewählten Jahr', g && k && Math.abs(g.x - k.x) < 4, g && k ? `${Math.round(g.x)} / ${Math.round(k.x)}` : 'fehlt');
  ok('Hinweis „zählt für die Abrechnung“', (await f.innerText()).includes(`zählt aber für die Abrechnung ${J - 2}`));
  await f.locator('.bf-jahre').scrollIntoViewIfNeeded(); await bild('rueckwirkend-1-fenster.png');
  await f.locator('.bf-buchen').click(); await p.waitForTimeout(1200);
  const b1 = await q('SELECT id, jahr, datum FROM buchungen WHERE objekt_id = $1', [o]);
  ok(`Buchung mit Buchungsjahr ${J - 2} gespeichert`, b1.length === 1 && Number(b1[0].jahr) === J - 2, JSON.stringify(b1));
  // 2) Transaktionsliste: Auswahl reicht ebenfalls 4 Jahre zurück
  await p.goto(`http://localhost:5179/#/objekte/${o}/transaktionen`); await p.waitForTimeout(1800);
  const sel = p.locator('select.tl-jahr').first();
  if (await sel.count()) {
    const opt = await sel.locator('option').allInnerTexts();
    ok(`Transaktionsliste: Buchungsjahr ${soll[0]}–${soll[5]}`, JSON.stringify(opt) === JSON.stringify(soll), opt.join(','));
    await sel.selectOption(String(J - 4)); await p.waitForTimeout(800);
    ok(`Transaktionsliste speichert ${J - 4}`, Number((await q('SELECT jahr FROM buchungen WHERE id = $1', [b1[0].id]))[0].jahr) === J - 4);
  } else ok('Transaktionsliste zeigt die Buchung', false, p.url());
  // 3) Einnahmen & Ausgaben des Jahres J-4 zeigt die Buchung (Jahresfilter blockiert ältere Jahre nicht)
  const n = await p.evaluate(async ([o, j]) => { const { db } = await import('/src/db/index.ts'); const { BJ } = await import('/src/logic/buchung.ts');
    return (await db.select(`SELECT COUNT(*) AS n FROM buchungen b WHERE b.objekt_id = $1 AND ${BJ('b')} = $2`, [o, j]))[0].n; }, [o, J - 4]);
  ok(`Buchung zählt für ${J - 4}`, Number(n) === 1, n);
  ok('Keine Fehler in der Konsole', errs.length === 0, errs.join(' | ').slice(0, 300));
  await b.close();
})().catch((e) => { console.log('FAIL Abbruch: ' + e.message); process.exit(1); });
