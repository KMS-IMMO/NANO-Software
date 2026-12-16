// Hausgeldabrechnung: Änderungen an den Eingaben zur Abrechnung mit dem Rückgängig-Pfeil Schritt für Schritt zurücknehmen
// und mit „Wiederherstellen“ wieder einspielen. Buchungen bleiben dabei unverändert.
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
  const d = await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts');
    const o = await insert('objekte', { verwaltungsart: 'WEG', name: 'Rückgängig Testhaus', strasse: 'Ring 9', plz: '50667', ort: 'Köln', gesamt_mea: 1000 });
    const e1 = await insert('einheiten', { objekt_id: o, nummer: 'W1', flaeche: 70, mea: 600 });
    const e2 = await insert('einheiten', { objekt_id: o, nummer: 'W2', flaeche: 30, mea: 400 });
    for (const [e, n] of [[e1, 'Eins'], [e2, 'Zwei']]) { const pid = await insert('personen', { rolle: 'Eigentümer', vorname: 'Eigner', nachname: n }); await insert('eigentum', { einheit_id: e, person_id: pid, anteil: 100, von: '2020-01-01' }); }
    const k = Object.fromEntries((await db.select(`SELECT nummer, id FROM buchungskonten WHERE nummer IN ('1200', '1215')`)).map((r) => [r.nummer, r.id]));
    for (const m of ['03', '06', '09', '12']) await insert('buchungen', { datum: `2025-${m}-01`, objekt_id: o, buchungskonto_id: k['1200'], betrag: -250, text: 'Abschlag Heizung' });
    await insert('buchungen', { datum: '2025-07-01', objekt_id: o, buchungskonto_id: k['1215'], betrag: -400, text: 'Wasser 2025' });
    return { o, heiz: k['1200'], wasser: k['1215'] };
  });
  await p.goto('http://localhost:5179/#/weg-abrechnung'); await p.waitForTimeout(1500);
  await p.locator('select').filter({ has: p.locator('option', { hasText: 'Rückgängig Testhaus' }) }).first().selectOption({ label: 'Rückgängig Testhaus' }); await p.waitForTimeout(500);
  await p.locator('label:has-text("Jahr") select').first().selectOption('2025'); await p.waitForTimeout(1500);
  const zeile = (nr) => p.locator(`.abr-uebersicht tr:has(td:text-is("${nr}"))`).first();
  const leiste = p.locator('.rueckgaengig');
  const zurueck = leiste.locator('button:has-text("Rückgängig")'), vor = leiste.locator('button:has-text("Wiederherstellen")');
  const betraege = async () => (await q('SELECT buchungskonto_id, betrag, ausgeschlossen FROM abrechnung_betraege WHERE objekt_id = $1 AND jahr = 2025', [d.o]));
  const schluessel = async () => (await q('SELECT schluessel FROM objekt_schluessel_jahr WHERE objekt_id = $1 AND jahr = 2025 AND buchungskonto_id = $2', [d.o, d.wasser]))[0]?.schluessel ?? null;
  const buchungen = async () => (await q('SELECT COUNT(*) n, SUM(betrag) s FROM buchungen WHERE objekt_id = $1', [d.o]))[0];
  const vorher = await buchungen();
  ok('Leiste mit Rückgängig sichtbar, am Anfang ausgegraut', await leiste.count() === 1 && await zurueck.isDisabled() && await vor.isDisabled());

  // Schritt 1: Gesamtkosten Heizung auf 1.200 anpassen
  await zeile('1200').locator('button[title="Gesamtkosten für die Abrechnung anpassen"]').click();
  await p.locator('.abr-anpassen .betrag-feld input').fill('1200');
  await p.locator('.abr-anpassen button:has-text("Übernehmen")').click(); await p.waitForTimeout(1500);
  // Schritt 2: Wasser nach Fläche statt MEA
  await zeile('1215').locator('select').selectOption('Fläche'); await p.waitForTimeout(1500);
  // Schritt 3: Heizung ganz aus der Abrechnung nehmen
  await zeile('1200').locator('button[title="Kostenposition aus der Abrechnung nehmen"]').click(); await p.waitForTimeout(1500);
  ok('Drei Änderungen gemacht', (await betraege())[0]?.ausgeschlossen === 1 && await schluessel() === 'Fläche', JSON.stringify([await betraege(), await schluessel()]));
  ok('Rückgängig zeigt 3 Schritte', (await zurueck.innerText()).includes('3') && !(await zurueck.isDisabled()), await zurueck.innerText());
  await leiste.scrollIntoViewIfNeeded(); await bild('rueckgaengig-1-drei-schritte.png');

  // Zurück 1: Heizung wieder in der Abrechnung, mit 1.200 angepasst
  await zurueck.click(); await p.waitForTimeout(1500);
  let bt = await betraege();
  ok('1× zurück: Heizung wieder drin, 1.200 angepasst', bt.length === 1 && bt[0].ausgeschlossen === 0 && Math.abs(bt[0].betrag - 1200) < 0.01 && (await zeile('1200').innerText()).includes('1.200,00'), JSON.stringify(bt));
  ok('Meldung nennt, was zurückgenommen wurde', (await leiste.innerText()).includes('Rückgängig gemacht'), (await leiste.innerText()).replace(/\s+/g, ' '));
  await bild('rueckgaengig-2-ein-schritt-zurueck.png');
  // Zurück 2: Schlüssel Wasser wieder wie vorher
  await zurueck.click(); await p.waitForTimeout(1500);
  ok('2× zurück: Schlüssel Wasser wieder wie vorher', await schluessel() !== 'Fläche', String(await schluessel()));
  // Zurück 3: Anpassung weg
  await zurueck.click(); await p.waitForTimeout(1500);
  ok('3× zurück: keine Anpassung mehr, Heizung 1.000,00', (await betraege()).length === 0 && (await zeile('1200').innerText()).includes('1.000,00'));
  ok('Danach ist Rückgängig ausgegraut', await zurueck.isDisabled());
  // Wiederherstellen: Anpassung wieder da
  await vor.click(); await p.waitForTimeout(1500);
  bt = await betraege();
  ok('Wiederherstellen: 1.200 wieder angepasst', bt.length === 1 && (await zeile('1200').innerText()).includes('1.200,00'), JSON.stringify(bt));
  // Tastatur: ⌘Z / Strg+Z außerhalb eines Eingabefelds
  await p.locator('h1').first().click();
  await p.keyboard.press('ControlOrMeta+z'); await p.waitForTimeout(1500);
  ok('Strg+Z / ⌘Z nimmt den Schritt wieder zurück', (await betraege()).length === 0);
  // Neue Änderung löscht „Wiederherstellen“
  await p.keyboard.press('ControlOrMeta+Shift+z'); await p.waitForTimeout(1500);
  await zeile('1215').locator('select').selectOption('Einheiten'); await p.waitForTimeout(1500);
  ok('Neue Änderung: Wiederherstellen ausgegraut, Rückgängig wieder möglich', await vor.isDisabled() && !(await zurueck.isDisabled()));
  const nachher = await buchungen();
  ok('Eingaben zurücknehmen lässt Buchungen unverändert', nachher.n === vorher.n && Math.abs(nachher.s - vorher.s) < 0.001, JSON.stringify(nachher));

  // Buchungen in der Übersicht: Betrag ändern und löschen, dann Schritt für Schritt zurück
  const wasser = async () => (await q('SELECT id, betrag FROM buchungen WHERE objekt_id = $1 AND buchungskonto_id = $2', [d.o, d.wasser]));
  await zeile('1215').locator('button.aufklapp').click(); await p.waitForTimeout(500);
  await p.locator('.belege-zeile button[title="Betrag ändern"]').first().click();
  await p.locator('.beleg-edit .betrag-feld input, .beleg-edit input.cell').last().fill('500');
  await p.locator('.beleg-edit button[title="Speichern"]').click(); await p.waitForTimeout(1500);
  ok('Buchung Wasser auf 500,00 geändert', (await wasser())[0]?.betrag === -500, JSON.stringify(await wasser()));
  if (!(await p.locator('.belege-zeile').count())) { await zeile('1215').locator('button.aufklapp').click(); await p.waitForTimeout(500); }
  await p.locator('.belege-zeile button[title="Löschen"]').first().click(); await p.waitForTimeout(1500);
  ok('Buchung Wasser gelöscht (Papierkorb)', (await wasser()).length === 0);
  await leiste.scrollIntoViewIfNeeded(); await bild('rueckgaengig-3-buchung-geloescht.png');
  await zurueck.click(); await p.waitForTimeout(1500);
  ok('Zurück: gelöschte Buchung wieder da (500,00)', (await wasser())[0]?.betrag === -500, JSON.stringify(await wasser()));
  await zurueck.click(); await p.waitForTimeout(1500);
  ok('Zurück: Betrag wieder 400,00', (await wasser())[0]?.betrag === -400, JSON.stringify(await wasser()));
  await vor.click(); await p.waitForTimeout(1500);
  ok('Wiederherstellen: wieder 500,00', (await wasser())[0]?.betrag === -500);
  await zurueck.click(); await p.waitForTimeout(1500);

  // Verlauf bleibt: Seite verlassen und wiederkommen
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(1200);
  await p.goto('http://localhost:5179/#/weg-abrechnung'); await p.waitForTimeout(1500);
  await p.locator('select').filter({ has: p.locator('option', { hasText: 'Rückgängig Testhaus' }) }).first().selectOption({ label: 'Rückgängig Testhaus' }); await p.waitForTimeout(500);
  await p.locator('label:has-text("Jahr") select').first().selectOption('2025'); await p.waitForTimeout(1500);
  const n = Number((await zurueck.innerText()).replace(/\D/g, '')) || 0;
  ok('Nach Verlassen der Seite: Schritte noch da (Anpassung, Schlüssel Einheiten)', n === 2, n);
  // Bis zum Anfang zurück
  let klicks = 0;
  while (!(await zurueck.isDisabled()) && klicks < 40) { await zurueck.click(); await p.waitForTimeout(900); klicks++; }
  ok(`Bis zum Anfang zurück (${klicks} Schritte)`, klicks === n, klicks);
  ok('Am Anfang: keine Anpassung, kein eigener Schlüssel für Wasser, Buchungen wie vorher',
    (await betraege()).length === 0 && await schluessel() === null && (await wasser())[0]?.betrag === -400 && (await buchungen()).n === vorher.n,
    JSON.stringify([await betraege(), await schluessel(), await wasser()]));
  ok('Wiederherstellen hat alle zurückgenommenen Schritte (2 + 2 Buchungsschritte)', Number((await vor.innerText()).replace(/\D/g, '')) === n + 2, await vor.innerText());
  await bild('rueckgaengig-4-am-anfang.png');

  // Verlauf gilt je Jahr: anderes Jahr hat keinen Schritt
  await p.locator('label:has-text("Jahr") select').first().selectOption('2024'); await p.waitForTimeout(1500);
  ok('Anderes Jahr: kein Schritt zum Zurücknehmen', await zurueck.isDisabled());
  await p.locator('label:has-text("Jahr") select').first().selectOption('2025'); await p.waitForTimeout(1500);
  ok('Zurück im Jahr 2025: Wiederherstellen noch da', !(await vor.isDisabled()));
  ok('Keine Fehler in der Konsole', errs.length === 0, errs.slice(0, 2).join(' | '));
  await b.close();
})().catch((e) => { console.log('FEHL ' + e.message.split('\n').slice(0, 2).join(' ')); process.exit(1); });
