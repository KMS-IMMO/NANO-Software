// Heizkosten (Konto 1200) als Gesamtsumme ohne 70/30-Aufteilung, Mahngebühren als Ertrag der WEG, Warnung ohne Eigentümer in der Eigentümerabrechnung.
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1500, height: 1000 }, locale: 'de-DE' });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  let fehler = 0; const ok = (n, c, ist) => { if (!c) fehler++; console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${!c && ist !== undefined ? ' → ' + ist : ''}`); };
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  const r = await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts'); const nk = await import('/src/logic/nebenkosten.ts'); const v = await import('/src/logic/verteilung.ts');
    const k = async (n) => (await db.select('SELECT id FROM buchungskonten WHERE nummer = $1', [n]))[0].id;
    // Mietverwaltung: Heizkosten 1.000 € nach Verbrauch 30/10, Fläche 60/40
    const o = await insert('objekte', { verwaltungsart: 'Mietverwaltung', name: 'Heizhaus 70-30', gesamt_flaeche: 100 });
    const e1 = await insert('einheiten', { objekt_id: o, nummer: 'A', flaeche: 60 }), e2 = await insert('einheiten', { objekt_id: o, nummer: 'B', flaeche: 40 });
    for (const [e, n] of [[e1, 'Anna'], [e2, 'Bert']]) { const m = await insert('personen', { rolle: 'Mieter', vorname: n, nachname: 'Heiz' }); await insert('mietvertraege', { einheit_id: e, mieter_id: m, beginn: '2024-01-01', kaltmiete: 500, nk_vorauszahlung: 0 }); }
    await insert('buchungen', { datum: '2025-03-01', objekt_id: o, buchungskonto_id: await k('1200'), betrag: -1000, text: 'Heizöl', jahr: 2025 });
    await db.execute(`INSERT INTO objekt_schluessel_jahr (objekt_id, jahr, buchungskonto_id, schluessel) VALUES ($1, 2025, $2, 'Verbrauch')`, [o, await k('1200')]);
    await insert('verbrauch', { einheit_id: e1, jahr: 2025, buchungskonto_id: await k('1200'), menge: 30 }); await insert('verbrauch', { einheit_id: e2, jahr: 2025, buchungskonto_id: await k('1200'), menge: 10 });
    const nkE = await nk.nkBerechnen(o, 2025);
    const s70 = nkE.erg.map((x) => x.summe);
    const heizZeilen = nkE.erg[0].zeilen.filter((z) => z.pos.nummer === '1200').length;
    await db.execute('UPDATE objekte SET heiz_verbrauch_anteil = 50 WHERE id = $1', [o]);
    const s50 = (await nk.nkBerechnen(o, 2025)).erg.map((x) => x.summe);
    // WEG: Mahngebühr 30 € als Ertrag nach MEA 600/400
    const w = await insert('objekte', { verwaltungsart: 'WEG', name: 'Mahnhaus WEG', gesamt_mea: 1000 });
    await insert('einheiten', { objekt_id: w, nummer: '1', flaeche: 50, mea: 600 }); await insert('einheiten', { objekt_id: w, nummer: '2', flaeche: 50, mea: 400 });
    await insert('buchungen', { datum: '2025-05-01', objekt_id: w, buchungskonto_id: await k('1011'), betrag: 30, text: 'Mahngebühr', jahr: 2025 });
    const pw = (await v.kostenErmitteln(w, 2025, false)).find((x) => x.nummer === '1011');
    const om = await insert('objekte', { verwaltungsart: 'Mietverwaltung', name: 'Ohne Eigentümer 9' });
    await insert('buchungen', { datum: '2025-05-01', objekt_id: o, buchungskonto_id: await k('1011'), betrag: 5, text: 'Mahngebühr MV', jahr: 2025 });
    const pm = (await v.kostenErmitteln(o, 2025, false)).find((x) => x.nummer === '1011');
    return { s70, s50, heizZeilen, pw: pw ? { betrag: pw.betrag, schluessel: pw.schluessel } : null, pm: !!pm, om };
  });
  ok('Heizkosten komplett nach Verbrauch 30/10: 750 € und 250 €, Summe 1.000 €', r.s70[0] === 750 && r.s70[1] === 250, JSON.stringify(r.s70));
  ok('Heizkosten: eine Zeile, keine Aufteilung nach Fläche', r.heizZeilen === 1, String(r.heizZeilen));
  ok('Alte 50/70-Einstellung ändert nichts mehr', r.s50[0] === 750 && r.s50[1] === 250, JSON.stringify(r.s50));
  ok('WEG: Mahngebühren 1011 als Ertrag (−30 €) in der Abrechnung', r.pw && r.pw.betrag === -30, JSON.stringify(r.pw));
  ok('Mietverwaltung: Mahngebühren bleiben Einnahme, nicht doppelt als Kosten', !r.pm);
  await p.goto(`http://localhost:5179/#/objekte/${r.om}/eigentuemerabrechnung`); await p.waitForTimeout(3000);
  const t = await p.locator('main').innerText();
  ok('Eigentümerabrechnung ohne Eigentümer: Warnung sichtbar', /kein Eigentümer eingetragen/.test(t));
  ok('Keine Fehler in der Konsole', !errs.length, errs.join(' | ').slice(0, 300));
  await b.close(); process.exit(fehler ? 1 : 0);
})().catch((e) => { console.log('FAIL Abbruch: ' + e.message); process.exit(1); });
