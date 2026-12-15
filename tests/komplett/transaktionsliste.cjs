// Transaktionsliste unter „Einnahmen & Ausgaben“: alle Buchungen nach Datum, jedes Feld in der Zeile bearbeitbar, Jahressperre. Nur Demodaten.
const AUS = process.env.NEOSS_TEST_AUSGABE || require('path').join(__dirname, 'ausgabe'); require('fs').mkdirSync(AUS, { recursive: true });
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1600, height: 1000 }, locale: 'de-DE' });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  p.on('dialog', (d) => d.accept());
  const ok = (n, c, ist) => console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined ? ' → ' + ist : ''}`);
  const q = (sql, a = []) => p.evaluate(async ([s, x]) => { const { db } = await import('/src/db/index.ts'); return db.select(s, x); }, [sql, a]);
  const bild = (n) => process.env.BILDER ? p.screenshot({ path: require('path').join(process.env.BILDER, n) }) : null;
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  const d = await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts');
    const o = await insert('objekte', { verwaltungsart: 'WEG', name: 'Transaktion Testhaus', strasse: 'Ring 5', plz: '50667', ort: 'Köln' });
    const e1 = await insert('einheiten', { objekt_id: o, nummer: 'T1', flaeche: 50 });
    await insert('einheiten', { objekt_id: o, nummer: 'T2', flaeche: 70 });
    const k = Object.fromEntries((await db.select(`SELECT nummer, id FROM buchungskonten WHERE nummer IN ('1214', '1215', '1300')`)).map((r) => [r.nummer, r.id]));
    const b3 = await insert('buchungen', { objekt_id: o, datum: '2025-03-10', betrag: -120, buchungskonto_id: k['1215'], text: 'Wasser März' });
    const b1 = await insert('buchungen', { objekt_id: o, datum: '2025-01-05', betrag: -80, buchungskonto_id: k['1214'], text: 'Strom Januar' });
    const b2 = await insert('buchungen', { objekt_id: o, datum: '2025-02-01', betrag: 300, buchungskonto_id: null, text: 'Erstattung', einheit_id: e1 });
    const b4 = await insert('buchungen', { objekt_id: o, datum: '2024-12-20', betrag: -50, buchungskonto_id: k['1214'], text: 'Vorjahr' });
    await insert('abrechnungen', { objekt_id: o, jahr: 2024, art: 'WEG', status: 'Abgeschlossen' }).catch(() => null);
    return { o, e1, b1, b2, b3, b4, k };
  });
  await p.goto(`http://localhost:5179/#/objekte/${d.o}/transaktionen`); await p.waitForTimeout(2000);
  ok('Menüpunkt „Transaktionsliste“ in der Seitenleiste', await p.locator('.oside-punkt.unter:has-text("Transaktionsliste")').count() === 1);
  await p.locator('.tl-filter .jahr-wahl').selectOption('2025'); await p.waitForTimeout(800);
  const ids = async () => (await p.locator('tr.tl-zeile td:first-child').allInnerTexts()).map(Number);
  ok('Chronologisch nach Buchungsdatum (älteste zuerst)', JSON.stringify(await ids()) === JSON.stringify([d.b1, d.b2, d.b3]), JSON.stringify(await ids()));
  await p.locator('button:has-text("Älteste zuerst")').click(); await p.waitForTimeout(300);
  ok('Umkehren: neueste zuerst', JSON.stringify(await ids()) === JSON.stringify([d.b3, d.b2, d.b1]));
  await p.locator('button:has-text("Neueste zuerst")').click(); await p.waitForTimeout(300);
  // Keine Überlappung: Betragsfeld endet vor dem Kontofeld (auch mit großem Betrag)
  const ueber = await p.evaluate(() => [...document.querySelectorAll('tr.tl-zeile')].map((tr) => {
    const b = tr.querySelector('.tl-betrag-zelle .betrag-feld input').getBoundingClientRect(), k = tr.querySelector('select.tl-konto').getBoundingClientRect();
    const td = tr.querySelector('.tl-betrag-zelle').getBoundingClientRect();
    return b.right <= k.left && b.right <= td.right; }));
  ok('Betrag und Konto überlappen nicht', ueber.length > 0 && ueber.every(Boolean), JSON.stringify(ueber));
  // Nur Ausgaben rot mit „−“ (farbiges Betragsfeld); Einnahmen neutral mit „+“ (nicht grün, nicht rot); beim Bearbeiten ohne Vorzeichen
  const farbe = await p.evaluate(() => [...document.querySelectorAll('tr.tl-zeile')].map((tr) => {
    const i = tr.querySelector('.tl-betrag-zelle .betrag-feld input'); const c = getComputedStyle(i);
    return { aus: tr.classList.contains('aus'), wert: i.value, farbe: c.color, grund: c.backgroundColor }; }));
  ok('Ausgabe-Betrag rot mit „−“ auf rotem Feld', farbe.filter((x) => x.aus).length > 0 && farbe.filter((x) => x.aus).every((x) => x.wert.startsWith('−') && x.farbe === 'rgb(192, 57, 43)' && x.grund === 'rgb(253, 236, 234)'), JSON.stringify(farbe));
  ok('Einnahme-Betrag neutral mit „+“ (nicht grün, nicht rot)', farbe.filter((x) => !x.aus).length > 0 && farbe.filter((x) => !x.aus).every((x) => x.wert.startsWith('+') && !['rgb(46, 125, 50)', 'rgb(192, 57, 43)'].includes(x.farbe) && !['rgb(231, 243, 232)', 'rgb(253, 236, 234)'].includes(x.grund)), JSON.stringify(farbe));
  await p.locator('tr.tl-zeile.aus .tl-betrag-zelle .betrag-feld input').first().focus();
  ok('Beim Bearbeiten steht der Betrag ohne Vorzeichen im Feld', /^[0-9]/.test(await p.locator('tr.tl-zeile.aus .tl-betrag-zelle .betrag-feld input').first().inputValue()));
  await p.locator('tr.tl-zeile.aus .tl-betrag-zelle .betrag-feld input').first().blur(); await p.waitForTimeout(300);
  await bild('transaktionsliste-1.png');
  const zeile = (id) => p.locator('tr.tl-zeile', { has: p.locator(`td:first-child:text-is("${id}")`) });
  // Betrag ändern
  await zeile(d.b1).locator('.betrag-feld input').fill('95,50'); await zeile(d.b1).locator('.betrag-feld input').press('Enter'); await p.waitForTimeout(800);
  { const x = (await q('SELECT betrag FROM buchungen WHERE id = $1', [d.b1]))[0].betrag; ok('Betrag gespeichert (−95,50, Vorzeichen bleibt)', x === -95.5, x + ' / Feld ' + await zeile(d.b1).locator('.betrag-feld input').inputValue()); }
  // Konto ändern
  await zeile(d.b1).locator('select.tl-konto').selectOption(String(d.k['1215'])); await p.waitForTimeout(800);
  ok('Konto gespeichert', (await q('SELECT buchungskonto_id k FROM buchungen WHERE id = $1', [d.b1]))[0].k === d.k['1215']);
  // Einheit, Buchungsjahr
  await zeile(d.b1).locator('select.tl-einheit').selectOption(String(d.e1)); await p.waitForTimeout(800);
  await zeile(d.b1).locator('select.tl-jahr').selectOption('2026'); await p.waitForTimeout(800);
  let r = (await q('SELECT einheit_id, jahr FROM buchungen WHERE id = $1', [d.b1]))[0];
  ok('Einheit und Buchungsjahr gespeichert', r.einheit_id === d.e1 && r.jahr === 2026, JSON.stringify(r));
  await zeile(d.b1).locator('select.tl-jahr').selectOption('2025'); await p.waitForTimeout(800);
  ok('Buchungsjahr gleich Datumsjahr wird leer gespeichert', (await q('SELECT jahr FROM buchungen WHERE id = $1', [d.b1]))[0].jahr === null);
  // Texte
  for (const [sel, wert] of [['input.tl-text.breit', 'Strom Januar korrigiert'], ['input.tl-text.schmal', 'RE-77'], ['.tl-notiz input', 'Mit Beirat geklärt'], ['input[list="tl-firmen"]', 'Stadtwerke Test']]) {
    await zeile(d.b1).locator(sel).fill(wert); await zeile(d.b1).locator(sel).press('Enter'); await p.waitForTimeout(800);
  }
  r = (await q('SELECT b.text, b.rechnungsnr, b.notiz, f.name AS firma FROM buchungen b LEFT JOIN firmen f ON f.id = b.firma_id WHERE b.id = $1', [d.b1]))[0];
  ok('Text, Rechnungs-Nr., Notiz und Unternehmen gespeichert', r.text === 'Strom Januar korrigiert' && r.rechnungsnr === 'RE-77' && r.notiz === 'Mit Beirat geklärt' && r.firma === 'Stadtwerke Test', JSON.stringify(r));
  // Art und bar
  await zeile(d.b2).locator('select.tl-art').selectOption('Ausgabe'); await p.waitForTimeout(800);
  ok('Art Einnahme → Ausgabe dreht das Vorzeichen', (await q('SELECT betrag FROM buchungen WHERE id = $1', [d.b2]))[0].betrag === -300);
  await zeile(d.b2).locator('select.tl-zahlweg').selectOption('bar'); await p.waitForTimeout(800);
  ok('Bar / ohne Bank gespeichert', (await q('SELECT zahlweg FROM buchungen WHERE id = $1', [d.b2]))[0].zahlweg === 'bar');
  // Datum ändern: Reihenfolge passt sich an
  const df = zeile(d.b3).locator('td:nth-child(2) input').first();
  await df.fill('15.01.2025'); await df.press('Enter'); await df.blur(); await p.waitForTimeout(1000);
  ok('Datum gespeichert', (await q('SELECT datum FROM buchungen WHERE id = $1', [d.b3]))[0].datum === '2025-01-15');
  ok('Liste danach wieder chronologisch', JSON.stringify(await ids()) === JSON.stringify([d.b1, d.b3, d.b2]), JSON.stringify(await ids()));
  // Suche
  await p.locator('.tl-suche input').fill('Beirat'); await p.waitForTimeout(300);
  ok('Suche findet die Notiz', JSON.stringify(await ids()) === JSON.stringify([d.b1]));
  await p.locator('.tl-suche input').fill(''); await p.waitForTimeout(300);
  await bild('transaktionsliste-2.png');
  // Jahressperre 2024
  await p.locator('.tl-filter .jahr-wahl').selectOption('2024'); await p.waitForTimeout(800);
  const gesperrt = (await q(`SELECT COUNT(*) n FROM abrechnungen WHERE objekt_id = $1 AND jahr = 2024 AND status = 'Abgeschlossen'`, [d.o]))[0].n;
  if (gesperrt) {
    await zeile(d.b4).locator('input.tl-text.breit').fill('geändert'); await zeile(d.b4).locator('input.tl-text.breit').press('Enter'); await p.waitForTimeout(800);
    ok('Abgeschlossenes Jahr: Änderung wird abgelehnt', (await q('SELECT text FROM buchungen WHERE id = $1', [d.b4]))[0].text === 'Vorjahr' && await p.locator('p.error:has-text("abgeschlossen")').count() === 1);
  } else console.log('INFO Abschluss 2024 ließ sich nicht anlegen, Sperre nicht geprüft');
  // Drucken: PDF-Vorschau mit Druckknopf
  await p.locator('.tl-filter .jahr-wahl').selectOption('2025'); await p.waitForTimeout(800);
  await p.locator('.tl-filter button:has-text("Drucken")').click();
  const vs = p.locator('.modal.pdf-vorschau'); await vs.waitFor({ timeout: 20000 });
  await vs.locator('.pdf-seiten img').first().waitFor({ timeout: 20000 });
  ok('Drucken öffnet die PDF-Vorschau der Liste', (await vs.locator('h3').innerText()).includes('Transaktionsliste') && await vs.locator('.pdf-seiten img').count() >= 1);
  ok('Vorschau hat „Drucken“ und „Im PDF-Programm öffnen“', await vs.locator('button:has-text("Drucken")').count() === 1 && await vs.locator('button:has-text("Im PDF-Programm öffnen")').count() === 1);
  await bild('transaktionsliste-druck.png');
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  ok('Vorschau schließt mit Escape', await vs.count() === 0);
  // Löschen
  await p.locator('.tl-filter .jahr-wahl').selectOption('2025'); await p.waitForTimeout(800);
  await zeile(d.b2).locator('button[title="Buchung löschen"]').click(); await p.waitForTimeout(1000);
  ok('Löschen entfernt die Buchung', (await q('SELECT COUNT(*) n FROM buchungen WHERE id = $1', [d.b2]))[0].n === 0 && (await ids()).length === 2);
  ok('Keine Fehler in der Konsole', errs.length === 0, errs.join(' | ').slice(0, 300));
  await b.close();
})().catch((e) => { console.log('FAIL Abbruch: ' + e.message); process.exit(1); });
