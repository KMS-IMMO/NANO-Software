// Mietzahlungen, die ihren Posten verloren haben (08.12.2026, nur Demodaten): Posten gelöscht und neu „Aus Stammdaten erzeugt“.
// Die Zahlungen stehen in der Transaktionsliste, die Posten aber auf 0,00 € bezahlt / „mahnen“, und die Nebenkostenabrechnung
// zeigt 0,00 € Vorauszahlung. „Mit Posten verbinden“ (Sollstellungen und Nebenkostenabrechnung) und „Aus Stammdaten erzeugen“
// verbinden sie wieder anhand von Einheit, Art und Monat im Buchungstext.
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1500, height: 1000 }, locale: 'de-DE' });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  const ok = (n, c, ist) => console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined && !c ? ' → ' + ist : ''}`);
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  const ids = await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts'); const soll = await import('/src/logic/soll.ts'); const bank = await import('/src/logic/bank.ts');
    const o = await insert('objekte', { verwaltungsart: 'Mietverwaltung', name: 'Miethaus Lose Zahlung' });
    const dg = await insert('einheiten', { objekt_id: o, nummer: 'DG', flaeche: 60 });
    const m = await insert('personen', { rolle: 'Mieter', nachname: 'Knevelino', iban: 'DE02500105170137075030' });
    const v = await insert('mietvertraege', { einheit_id: dg, mieter_id: m, beginn: '2025-01-01', kaltmiete: 740, nk_vorauszahlung: 160 });
    await soll.sollStellen('2025-03', { objektId: o });
    const bk = await insert('bankkonten', { objekt_id: o, name: 'Mietkonto Lose' });
    await bank.importieren(bk, [
      { datum: '2025-01-02', betrag: 900, verwendungszweck: 'Miete Januar', gegenpartei: 'Knevelino', gegen_iban: 'DE02500105170137075030' },
      { datum: '2025-02-03', betrag: 900, verwendungszweck: 'Miete Februar', gegenpartei: 'Knevelino', gegen_iban: 'DE02500105170137075030' }]);
    for (const u of await db.select('SELECT * FROM bankumsaetze WHERE bankkonto_id = $1 ORDER BY datum', [bk])) await bank.zuordnenPerson(u, m);
    const verbunden0 = (await db.select('SELECT COUNT(*) AS n FROM buchungen WHERE objekt_id = $1 AND sollstellung_id IS NOT NULL', [o]))[0].n;
    // Posten löschen (Zahlungen werden gelöst), Vorauszahlung im Vertrag ändern, neu erzeugen
    const alle = (await db.select('SELECT s.id FROM sollstellungen s WHERE s.einheit_id = $1', [dg])).map((x) => x.id);
    await soll.postenLoeschen(alle);
    await db.execute('UPDATE mietvertraege SET nk_vorauszahlung = 110 WHERE id = $1', [v]);
    await soll.sollStellen('2025-03', { objektId: o });
    const nk = await import('/src/logic/nebenkosten.ts');
    const vz = (await nk.nkBerechnen(o, 2025)).erg.reduce((a, r) => a + r.vz, 0);
    return { o, dg, v, verbunden0, vz, lose: (await soll.loseZahlungen(o)).length };
  });
  ok('Ausgangslage: 4 Buchungen waren verbunden', ids.verbunden0 === 4, ids.verbunden0);
  ok('Nach Löschen und neu Erzeugen: 4 lose Zahlungen, Vorauszahlung 0,00 €', ids.lose === 4 && ids.vz === 0, JSON.stringify(ids));

  await p.goto('http://localhost:5179/#/sollstellungen'); await p.waitForTimeout(2500);
  await p.locator('select').first().selectOption({ label: 'Miethaus Lose Zahlung' }).catch(() => {});
  await p.locator('label', { hasText: 'Zeitraum von' }).locator('select').nth(1).selectOption('2025').catch(() => {});
  await p.locator('label', { hasText: 'bis' }).locator('select').nth(1).selectOption('2025').catch(() => {});
  await p.waitForTimeout(1500);
  ok('Sollstellungen: Hinweis „4 gebuchte Zahlungen … hängen an keinem Posten“', await p.locator('.lose-zahlungen', { hasText: '4 gebuchte Zahlungen' }).count() === 1,
    (await p.locator('main').innerText()).slice(0, 400));
  await p.locator('.lose-zahlungen').getByRole('button', { name: 'Mit Posten verbinden' }).click(); await p.waitForTimeout(1500);
  const t = (await p.locator('main').innerText()).replace(/ /g, ' ');
  ok('Meldung: 4 Zahlungen verbunden, Hinweis weg', /4 Zahlungen mit ihren Posten verbunden/.test(t) && await p.locator('.lose-zahlungen').count() === 0, t.slice(0, 400));
  const r = await p.evaluate(async (x) => {
    const { db } = await import('/src/db/index.ts'); const soll = await import('/src/logic/soll.ts'); const nk = await import('/src/logic/nebenkosten.ts');
    const ops = await db.select(`SELECT monat, art, betrag, bezahlt FROM (${soll.OP_SQL}) WHERE einheit_id = $1 ORDER BY monat, art`, [x.dg]);
    return { ops, vz: (await nk.nkBerechnen(x.o, 2025)).erg.reduce((a, r) => a + r.vz, 0) };
  }, ids);
  const jan = r.ops.filter((x) => x.monat === '2025-01'), feb = r.ops.filter((x) => x.monat === '2025-02');
  ok('Januar und Februar wieder bezahlt (Kaltmiete 740, NK gezahlt 160)', jan.every((x) => x.bezahlt >= x.betrag) && feb.every((x) => x.bezahlt >= x.betrag), JSON.stringify(r.ops));
  ok('Nebenkostenabrechnung: Vorauszahlung 320,00 €', Math.abs(r.vz - 320) < 0.005, r.vz);

  // „Aus Stammdaten erzeugen“ verbindet gleich mit
  await p.evaluate(async (x) => {
    const { db } = await import('/src/db/index.ts'); const soll = await import('/src/logic/soll.ts');
    await soll.postenLoeschen((await db.select('SELECT id FROM sollstellungen WHERE einheit_id = $1', [x.dg])).map((y) => y.id));
  }, ids);
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(800); await p.goto('http://localhost:5179/#/sollstellungen'); await p.waitForTimeout(2000);
  await p.locator('select').first().selectOption({ label: 'Miethaus Lose Zahlung' }).catch(() => {});
  await p.locator('label', { hasText: 'Zeitraum von' }).locator('select').nth(1).selectOption('2025').catch(() => {});
  await p.locator('label', { hasText: 'bis' }).locator('select').nth(1).selectOption('2025').catch(() => {});
  await p.waitForTimeout(1200);
  await p.getByRole('button', { name: 'Aus Stammdaten erzeugen' }).click(); await p.waitForTimeout(1800);
  const t2 = (await p.locator('main').innerText()).replace(/ /g, ' ');
  ok('Aus Stammdaten erzeugen: 4 vorhandene Zahlungen verbunden', /4 vorhandene Zahlungen wurden mit ihren Posten verbunden/.test(t2), (t2.match(/Posten aus den Stammdaten[^\n]*/) ?? [t2.slice(0, 300)])[0]);
  const vz2 = await p.evaluate(async (x) => { const nk = await import('/src/logic/nebenkosten.ts'); return (await nk.nkBerechnen(x.o, 2025)).erg.reduce((a, r) => a + r.vz, 0); }, ids);
  ok('Vorauszahlung wieder 320,00 €', Math.abs(vz2 - 320) < 0.005, vz2);

  // Abgeschlossenes Jahr bleibt unverändert
  const r3 = await p.evaluate(async (x) => {
    const { db, insert } = await import('/src/db/index.ts'); const soll = await import('/src/logic/soll.ts');
    await soll.postenLoeschen((await db.select('SELECT id FROM sollstellungen WHERE einheit_id = $1', [x.dg])).map((y) => y.id));
    await soll.sollStellen('2025-03', { objektId: x.o });
    await insert('abrechnungen', { objekt_id: x.o, art: 'Nebenkostenabrechnung', jahr: 2025, status: 'Abgeschlossen' });
    const v = await soll.loseZahlungenVerbinden(x.o);
    await db.execute('DELETE FROM abrechnungen WHERE objekt_id = $1', [x.o]);
    return v;
  }, ids);
  ok('Abgeschlossenes Jahr: nichts verbunden, 4 gesperrt', r3.verbunden === 0 && r3.gesperrt === 4, JSON.stringify(r3));
  ok('Keine Fehler in der Konsole', !errs.length, errs.slice(0, 3).join(' | '));
  await b.close();
})().catch((e) => { console.log('FAIL Abbruch: ' + e.message); process.exit(1); });
