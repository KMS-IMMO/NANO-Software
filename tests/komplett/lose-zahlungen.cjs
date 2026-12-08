// Zahlungen aus der Transaktionsliste werden automatisch mit ihren Sollstellungen verbunden (08.12.2026, nur Demodaten).
// Fall Hauptstr. 169: Posten nach dem Buchen gelöscht und neu erzeugt → Zahlungen ohne Posten, Posten 0,00 € bezahlt,
// NK-Abrechnung ohne Vorauszahlung. Danach „Als bezahlt buchen“ geklickt → doppelte Buchungen.
// Jetzt: Öffnen von Sollstellungen / NK-Abrechnung verbindet automatisch, „Als bezahlt buchen“ verbindet statt doppelt zu buchen,
// doppelte Handbuchungen wandern in den Papierkorb, abgeschlossene Jahre bleiben unverändert.
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1500, height: 1000 }, locale: 'de-DE' });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  const ok = (n, c, ist) => console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined && !c ? ' → ' + ist : ''}`);
  const sollOeffnen = async () => {
    await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(800);
    await p.goto('http://localhost:5179/#/sollstellungen'); await p.waitForTimeout(2000);
    await p.locator('select').first().selectOption({ label: 'Miethaus Lose Zahlung' }).catch(() => {});
    await p.waitForTimeout(1800);
    return (await p.locator('main').innerText()).replace(/ /g, ' ');
  };
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  const ids = await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts'); const soll = await import('/src/logic/soll.ts'); const bank = await import('/src/logic/bank.ts');
    const o = await insert('objekte', { verwaltungsart: 'Mietverwaltung', name: 'Miethaus Lose Zahlung' });
    const dg = await insert('einheiten', { objekt_id: o, nummer: 'DG', flaeche: 60 });
    const m = await insert('personen', { rolle: 'Mieter', nachname: 'Knevelino', iban: 'DE02500105170137075030' });
    const v = await insert('mietvertraege', { einheit_id: dg, mieter_id: m, beginn: '2025-01-01', kaltmiete: 740, nk_vorauszahlung: 160 });
    await soll.sollStellen('2025-04', { objektId: o });
    const bk = await insert('bankkonten', { objekt_id: o, name: 'Mietkonto Lose' });
    await bank.importieren(bk, [
      { datum: '2025-01-02', betrag: 900, verwendungszweck: 'Miete Januar', gegenpartei: 'Knevelino', gegen_iban: 'DE02500105170137075030' },
      { datum: '2025-02-03', betrag: 900, verwendungszweck: 'Miete Februar', gegenpartei: 'Knevelino', gegen_iban: 'DE02500105170137075030' }]);
    for (const u of await db.select('SELECT * FROM bankumsaetze WHERE bankkonto_id = $1 ORDER BY datum', [bk])) await bank.zuordnenPerson(u, m);
    const verbunden0 = (await db.select('SELECT COUNT(*) AS n FROM buchungen WHERE objekt_id = $1 AND sollstellung_id IS NOT NULL', [o]))[0].n;
    // Von Hand in Einnahmen & Ausgaben gebuchte Märzmiete (ohne Posten, Text ohne Monat)
    const k1000 = (await db.select("SELECT id FROM buchungskonten WHERE nummer = '1000'"))[0].id;
    const maerz = await insert('buchungen', { datum: '2025-03-04', betrag: 740, buchungskonto_id: k1000, objekt_id: o, einheit_id: dg, text: 'Miete März Knevelino', zahlweg: 'bar' });
    // Posten löschen (Zahlungen werden gelöst), Vorauszahlung im Vertrag ändern, neu erzeugen
    await soll.postenLoeschen((await db.select('SELECT id FROM sollstellungen WHERE einheit_id = $1', [dg])).map((x) => x.id));
    await db.execute('UPDATE mietvertraege SET nk_vorauszahlung = 110 WHERE id = $1', [v]);
    await soll.sollStellen('2025-04', { objektId: o });
    // Früher: „Als bezahlt buchen“ auf die Januar-Kaltmiete, obwohl die Zahlung schon gebucht war → doppelte Handbuchung
    const sJan = (await db.select("SELECT id FROM sollstellungen WHERE einheit_id = $1 AND monat = '2025-01' AND art = 'Kaltmiete'", [dg]))[0].id;
    const doppelt = await insert('buchungen', { datum: '2025-01-03', betrag: 740, buchungskonto_id: k1000, objekt_id: o, einheit_id: dg, sollstellung_id: sJan, text: 'Zahlung Kaltmiete 2025-01 (manuell)', jahr: 2025 });
    const nk = await import('/src/logic/nebenkosten.ts');
    const vz = (await nk.nkBerechnen(o, 2025)).erg.reduce((a, r) => a + r.vz, 0);
    return { o, dg, v, maerz, doppelt, verbunden0, vz, lose: (await soll.loseZahlungen(o)).length };
  });
  ok('Ausgangslage: 4 Bankbuchungen waren verbunden', ids.verbunden0 === 4, ids.verbunden0);
  ok('Nach Löschen und neu Erzeugen: 5 lose Zahlungen, Vorauszahlung 0,00 €', ids.lose === 5 && ids.vz === 0, JSON.stringify(ids));

  const t = await sollOeffnen();
  ok('Sollstellungen öffnen verbindet automatisch: 5 Zahlungen verbunden, 1 doppelte Handbuchung in den Papierkorb', /5 gebuchte Zahlungen wurden mit ihren Posten verbunden/.test(t) && /1 doppelte Handbuchung/.test(t), (t.match(/[^\n]*verbunden[^\n]*/) ?? [t.slice(0, 300)])[0]);
  ok('Kein Knopf nötig', await p.getByRole('button', { name: 'Mit Posten verbinden' }).count() === 0);
  const r = await p.evaluate(async (x) => {
    const { db } = await import('/src/db/index.ts'); const soll = await import('/src/logic/soll.ts'); const nk = await import('/src/logic/nebenkosten.ts');
    const ops = await db.select(`SELECT monat, art, betrag, bezahlt FROM (${soll.OP_SQL}) WHERE einheit_id = $1 ORDER BY monat, art`, [x.dg]);
    const doppeltDa = (await db.select('SELECT COUNT(*) AS n FROM buchungen WHERE id = $1', [x.doppelt]))[0].n;
    const imPapierkorb = (await db.select("SELECT COUNT(*) AS n FROM papierkorb WHERE art LIKE 'Buchung (doppelt%'"))[0].n;
    const summe = (await db.select('SELECT SUM(betrag) AS s FROM buchungen WHERE objekt_id = $1', [x.o]))[0].s;
    return { ops, doppeltDa, imPapierkorb, summe, vz: (await nk.nkBerechnen(x.o, 2025)).erg.reduce((a, r) => a + r.vz, 0) };
  }, ids);
  const mon = (m) => r.ops.filter((x) => x.monat === m);
  ok('Januar und Februar bezahlt, Januar-Kaltmiete nicht doppelt (740,00 €)', mon('2025-01').every((x) => x.bezahlt >= x.betrag) && mon('2025-02').every((x) => x.bezahlt >= x.betrag)
    && mon('2025-01').find((x) => x.art === 'Kaltmiete').bezahlt === 740, JSON.stringify(r.ops));
  ok('Von Hand gebuchte Märzmiete (Konto 1000, Datum März) zählt bei der März-Kaltmiete', mon('2025-03').find((x) => x.art === 'Kaltmiete').bezahlt === 740, JSON.stringify(mon('2025-03')));
  ok('Doppelte Handbuchung weg (im Papierkorb), Summe der Buchungen wieder 2.540,00 €', r.doppeltDa === 0 && r.imPapierkorb >= 1 && Math.abs(r.summe - 2540) < 0.005, JSON.stringify(r));
  ok('Nebenkostenabrechnung: Vorauszahlung 320,00 €', Math.abs(r.vz - 320) < 0.005, r.vz);

  // „Als bezahlt buchen“ bei schon gebuchter Zahlung: verbinden statt zweite Buchung
  const r2 = await p.evaluate(async (x) => {
    const { db, insert } = await import('/src/db/index.ts'); const soll = await import('/src/logic/soll.ts');
    const k1001 = (await db.select("SELECT id FROM buchungskonten WHERE nummer = '1001'"))[0].id;
    // Zahlung NK April steht in der Transaktionsliste, aber mit Datum im Mai (nicht automatisch zuzuordnen)
    await insert('buchungen', { datum: '2025-04-28', betrag: 110, buchungskonto_id: k1001, objekt_id: x.o, einheit_id: x.dg, text: 'NK April', zahlweg: 'bar' });
    const op = (await db.select(`SELECT * FROM (${soll.OP_SQL}) WHERE einheit_id = $1 AND monat = '2025-04' AND art = 'NK'`, [x.dg]))[0];
    const vorher = (await db.select('SELECT COUNT(*) AS n FROM buchungen WHERE objekt_id = $1', [x.o]))[0].n;
    await soll.zahlungBuchen(op, '2025-04-30');
    const nachher = (await db.select('SELECT COUNT(*) AS n FROM buchungen WHERE objekt_id = $1', [x.o]))[0].n;
    const bez = (await db.select(`SELECT bezahlt FROM (${soll.OP_SQL}) WHERE id = $1`, [op.id]))[0].bezahlt;
    // Ohne vorhandene Zahlung: wie bisher eine Handbuchung
    const opK = (await db.select(`SELECT * FROM (${soll.OP_SQL}) WHERE einheit_id = $1 AND monat = '2025-04' AND art = 'Kaltmiete'`, [x.dg]))[0];
    await soll.zahlungBuchen(opK, '2025-04-30');
    const neu = (await db.select('SELECT COUNT(*) AS n FROM buchungen WHERE objekt_id = $1', [x.o]))[0].n;
    return { vorher, nachher, bez, neu };
  }, ids);
  ok('„Als bezahlt buchen“ verbindet die vorhandene Zahlung (keine neue Buchung)', r2.nachher === r2.vorher && r2.bez === 110, JSON.stringify(r2));
  ok('Ohne vorhandene Zahlung entsteht wie bisher eine Buchung', r2.neu === r2.nachher + 1, JSON.stringify(r2));

  // Abgeschlossenes Jahr bleibt unverändert
  const r3 = await p.evaluate(async (x) => {
    const { db, insert } = await import('/src/db/index.ts'); const soll = await import('/src/logic/soll.ts');
    await soll.postenLoeschen((await db.select('SELECT id FROM sollstellungen WHERE einheit_id = $1', [x.dg])).map((y) => y.id));
    await soll.sollStellen('2025-04', { objektId: x.o });
    await insert('abrechnungen', { objekt_id: x.o, art: 'Nebenkostenabrechnung', jahr: 2025, status: 'Abgeschlossen' });
    const v = await soll.loseZahlungenVerbinden(x.o);
    await db.execute('DELETE FROM abrechnungen WHERE objekt_id = $1', [x.o]);
    return v;
  }, ids);
  ok('Abgeschlossenes Jahr: nichts verbunden', r3.verbunden === 0 && r3.gesperrt > 0, JSON.stringify(r3));

  // Nebenkostenabrechnung verbindet beim Öffnen ebenfalls
  await p.goto(`http://localhost:5179/#/objekte/${ids.o}/nebenkosten`); await p.waitForTimeout(3500);
  const vz3 = await p.evaluate(async (x) => { const nk = await import('/src/logic/nebenkosten.ts'); return (await nk.nkBerechnen(x.o, 2025)).erg.reduce((a, r) => a + r.vz, 0); }, ids);
  ok('Nebenkostenabrechnung öffnen: Vorauszahlungen wieder verbunden (430,00 €)', Math.abs(vz3 - 430) < 0.005, vz3);
  ok('Keine Fehler in der Konsole', !errs.length, errs.slice(0, 3).join(' | '));
  await b.close();
})().catch((e) => { console.log('FAIL Abbruch: ' + e.message); process.exit(1); });
