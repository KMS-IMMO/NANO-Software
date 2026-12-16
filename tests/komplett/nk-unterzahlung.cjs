// Unterzahlung eines Mieters nicht doppelt fordern (Wunsch 16.12.2026, nur Demodaten): Die NK-Abrechnung rechnet mit den gezahlten
// Vorauszahlungen, ein nicht gezahlter NK-Rest steckt also schon in der Nachzahlung. Beim Buchen des Ergebnisses wird der offene Rest
// in den Sollstellungen geschlossen („in NK-Abrechnung übernommen“). Abschluss löschen bzw. Abrechnungsjahr löschen öffnet ihn wieder.
const AUS = process.env.NEOSS_TEST_AUSGABE || require('path').join(__dirname, 'ausgabe'); require('fs').mkdirSync(AUS, { recursive: true });
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1500, height: 1000 }, locale: 'de-DE' });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  p.on('dialog', (d) => d.accept());
  const ok = (n, c, ist) => console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined && !c ? ' → ' + ist : ''}`);
  const bild = (n) => process.env.BILDER ? p.screenshot({ path: require('path').join(process.env.BILDER, n), fullPage: true }) : null;
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  const r = await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts'); const soll = await import('/src/logic/soll.ts');
    const k = async (n) => (await db.select('SELECT id FROM buchungskonten WHERE nummer = $1', [n]))[0].id;
    const o = await insert('objekte', { verwaltungsart: 'Miete', name: 'Unterzahlung Testhaus', strasse: 'Gasse 5', plz: '50667', ort: 'Köln' });
    const e = {}, m = {}, v = {};
    for (const n of ['EG', 'OG']) {
      e[n] = await insert('einheiten', { objekt_id: o, nummer: n, flaeche: 60 });
      m[n] = await insert('personen', { rolle: 'Mieter', vorname: 'Anna', nachname: 'Unter' + n });
      v[n] = await insert('mietvertraege', { einheit_id: e[n], mieter_id: m[n], beginn: '2025-01-01', kaltmiete: 740, nk_vorauszahlung: 110, personenzahl: 1, mietart: 'Standard' });
    }
    await soll.sollStellen('2025-12', { objektId: o });
    const op = async (eid, art, monat) => (await db.select(`SELECT * FROM (${soll.OP_SQL}) WHERE einheit_id = $1 AND art = $2 AND monat = $3`, [eid, art, monat]))[0];
    // Alle Monate voll bezahlt, nur EG Januar 800 € statt 850 € (NK 60 €), OG Februar 900 € (NK 160 €)
    for (const n of ['EG', 'OG']) for (let i = 1; i <= 12; i++) {
      const monat = `2025-${String(i).padStart(2, '0')}`;
      const nk = n === 'EG' && i === 1 ? 60 : n === 'OG' && i === 2 ? 160 : 110;
      for (const [art, betrag, konto] of [['Kaltmiete', 740, '1000'], ['NK', nk, '1001']]) {
        const s = await op(e[n], art, monat);
        await insert('buchungen', { datum: `${monat}-03`, betrag, buchungskonto_id: await k(konto), objekt_id: o, einheit_id: e[n], sollstellung_id: s.id, text: `${art} ${monat}: Anna Unter${n}` });
      }
    }
    await insert('buchungen', { datum: '2025-03-01', objekt_id: o, buchungskonto_id: await k('1210'), betrag: -3000, text: 'Rauchwarnmelder Haus' });
    return { o, e, v };
  });
  const posten = (eid, monat = '2025-01', art = 'NK') => p.evaluate(async ([eid, monat, art]) => { const { db } = await import('/src/db/index.ts'); const soll = await import('/src/logic/soll.ts');
    return (await db.select(`SELECT * FROM (${soll.OP_SQL}) WHERE einheit_id = $1 AND art = $2 AND monat = $3`, [eid, art, monat]))[0]; }, [eid, monat, art]);
  const nkSeite = async () => {
    await p.goto('http://localhost:5179/#/nebenkosten'); await p.waitForTimeout(1500);
    const s = p.locator('select').filter({ has: p.locator('option', { hasText: 'Unterzahlung Testhaus' }) }).first(); const v = await s.locator('option', { hasText: 'Unterzahlung Testhaus' }).first().getAttribute('value'); await s.selectOption(v);
    await p.waitForTimeout(500);
    await p.locator('label:has-text("Jahr") select').first().selectOption('2025'); await p.waitForTimeout(2500);
    return (await p.locator('section.card:has(h2:text-is("Ergebnis je Mieter")) tbody tr').allInnerTexts()).map((z) => z.replace(/[\s  ]+/g, ' '));
  };
  let zeilen = await nkSeite();
  const z = (l, n) => l.find((y) => y.startsWith(n + ' ')) ?? '';
  // Kosten 3.000 € nach Einheiten: je 1.500 €. EG gezahlt 1.270 → Nachzahlung 230 (enthält die 50 €), OG gezahlt 1.370 → Nachzahlung 130
  ok('NK-Abrechnung: EG Vorauszahlung 1.270,00, Nachzahlung 230,00, Hinweis „50,00 € nicht gezahlt, im Ergebnis enthalten“',
    /1\.270,00/.test(z(zeilen, 'EG')) && /Nachzahlung 230,00/.test(z(zeilen, 'EG')) && /50,00 € nicht gezahlt, im Ergebnis enthalten/.test(z(zeilen, 'EG')), z(zeilen, 'EG'));
  ok('NK-Abrechnung: OG (Mehrzahlung) ohne Hinweis, Vorauszahlung 1.370,00', /1\.370,00/.test(z(zeilen, 'OG')) && !/nicht gezahlt/.test(z(zeilen, 'OG')), z(zeilen, 'OG'));
  const vorher = await posten(r.e.EG);
  ok('Vor dem Buchen: NK 01 EG offen 50 € (110 Soll, 60 gezahlt)', vorher.betrag === 110 && vorher.bezahlt === 60 && !vorher.abgerechnet, JSON.stringify(vorher));
  await bild('nk-unterzahlung-abrechnung.png');
  // Abrechnung abschließen, dann Ergebnis buchen
  await p.evaluate(async (o) => { const a = await import('/src/logic/abschluss.ts'); await a.abschliessen(o, 2025, 'Nebenkosten', {}); }, r.o);
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(800); await nkSeite();
  await p.getByRole('button', { name: 'Ergebnis als offene Posten buchen' }).first().click(); await p.waitForTimeout(2500);
  const info = (await p.locator('main').innerText()).replace(/[\s  ]+/g, ' ');
  ok('Meldung: 50,00 € nicht gezahlte Vorauszahlungen geschlossen', /50,00 € nicht gezahlte Vorauszahlungen \(1 Posten\)/.test(info), info.slice(0, 300));
  const nach = await posten(r.e.EG), og = await posten(r.e.OG, '2025-02');
  ok('Nach dem Buchen: NK 01 EG bezahlt (Betrag 60, vorher 110, „2025-NK“)', nach.betrag === 60 && nach.betrag_vorher === 110 && nach.abgerechnet === '2025-NK' && nach.bezahlt === 60, JSON.stringify(nach));
  ok('Mehrzahlung OG bleibt unverändert', og.betrag === 110 && og.bezahlt === 160 && !og.abgerechnet, JSON.stringify(og));
  const nkPosten = await posten(r.e.EG, '2025-NK', 'NK-Abrechnung');
  ok('NK-Abrechnung als Posten: EG 230 € (die 50 € nur einmal gefordert)', nkPosten?.betrag === 230, JSON.stringify(nkPosten));
  const offenGesamt = await p.evaluate(async (eid) => { const { db } = await import('/src/db/index.ts'); const soll = await import('/src/logic/soll.ts');
    return (await db.select(`SELECT ROUND(SUM(MAX(0, betrag - bezahlt)), 2) AS x FROM (${soll.OP_SQL}) WHERE einheit_id = $1`, [eid]))[0].x; }, r.e.EG);
  ok('Offen für EG insgesamt: nur noch die 230 € Nachzahlung', offenGesamt === 230, offenGesamt);
  // Zweites Buchen ändert nichts, Miete neu stellen holt den Rest nicht zurück
  const zwei = await p.evaluate(async (x) => { const nk = await import('/src/logic/nkOffen.ts'); const soll = await import('/src/logic/soll.ts');
    const s = await nk.vorauszahlungenSchliessen(x.o, 2025, [x.v.EG, x.v.OG]); await soll.mieteNeuStellen(x.v.EG); return s; }, r);
  const nach2 = await posten(r.e.EG);
  ok('Erneut buchen schließt nichts doppelt, Miete neu stellen lässt den Posten so', zwei.posten === 0 && nach2.betrag === 60 && nach2.abgerechnet === '2025-NK', JSON.stringify([zwei, nach2]));
  zeilen = await nkSeite();
  ok('NK-Abrechnung nach dem Buchen unverändert (230,00, Hinweis bleibt)', /Nachzahlung 230,00/.test(z(zeilen, 'EG')) && /50,00 € nicht gezahlt/.test(z(zeilen, 'EG')), z(zeilen, 'EG'));
  // Sollstellungen: Hinweis statt „zu wenig gezahlt“
  await p.goto('http://localhost:5179/#/sollstellungen'); await p.waitForTimeout(1500);
  await p.locator('select').first().selectOption({ label: 'Unterzahlung Testhaus' }); await p.waitForTimeout(800);
  await p.locator('select[aria-label="Jahr"]').nth(0).selectOption('2025'); await p.waitForTimeout(600);
  await p.locator('select[aria-label="Monat"]').nth(0).selectOption('1'); await p.waitForTimeout(600);
  await p.locator('select[aria-label="Jahr"]').nth(1).selectOption('2025'); await p.waitForTimeout(600);
  await p.locator('select[aria-label="Monat"]').nth(1).selectOption('1'); await p.waitForTimeout(2000);
  await bild('nk-unterzahlung-sollstellungen.png');
  const t = (await p.locator('main').innerText()).replace(/[\s  ]+/g, ' ');
  ok('Sollstellungen: „50,00 € nicht gezahlt, in NK-Abrechnung 2025 übernommen“, kein „zu wenig gezahlt“', /50,00 € nicht gezahlt, in NK-Abrechnung 2025 übernommen/.test(t) && !/zu wenig gezahlt/.test(t), t.slice(0, 400));
  // Abschluss löschen öffnet den Rest wieder
  const auf = await p.evaluate(async (x) => { const a = await import('/src/logic/abschluss.ts'); const { db } = await import('/src/db/index.ts'); const soll = await import('/src/logic/soll.ts');
    await a.abschlussLoeschen(x.o, 2025, 'Nebenkosten', 'Test: Jahr neu buchen');
    return (await db.select(`SELECT * FROM (${soll.OP_SQL}) WHERE einheit_id = $1 AND art = 'NK' AND monat = '2025-01'`, [x.e.EG]))[0]; }, r);
  ok('Abschluss löschen: NK 01 EG wieder 110 € mit 50 € offen', auf.betrag === 110 && !auf.abgerechnet && auf.betrag_vorher == null && auf.bezahlt === 60, JSON.stringify(auf));
  // Abrechnungsjahr (in Bearbeitung) löschen öffnet ebenfalls
  const auf2 = await p.evaluate(async (x) => { const a = await import('/src/logic/abschluss.ts'); const nk = await import('/src/logic/nkOffen.ts'); const { db } = await import('/src/db/index.ts');
    await nk.vorauszahlungenSchliessen(x.o, 2025, [x.v.EG]);
    const zu = (await db.select(`SELECT betrag FROM sollstellungen WHERE einheit_id = $1 AND art = 'NK' AND monat = '2025-01'`, [x.e.EG]))[0].betrag;
    await a.abrechnungsjahrLoeschen(x.o, 2025, 'Nebenkosten');
    return { zu, s: (await db.select(`SELECT betrag, abgerechnet FROM sollstellungen WHERE einheit_id = $1 AND art = 'NK' AND monat = '2025-01'`, [x.e.EG]))[0] }; }, r);
  ok('Abrechnungsjahr löschen: geschlossener Rest wieder offen', auf2.zu === 60 && auf2.s.betrag === 110 && !auf2.s.abgerechnet, JSON.stringify(auf2));
  ok('Keine Fehler in der Konsole', !errs.length, errs.slice(0, 3).join(' | '));
  await b.close();
})().catch((e) => { console.log('FAIL Abbruch: ' + e.message); process.exit(1); });
