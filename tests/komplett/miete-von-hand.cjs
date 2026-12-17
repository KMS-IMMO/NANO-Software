// Mieten wie Hausgeld mit Monat von Hand buchen (Wunsch 17.12.2026, nur Demodaten): Eine Mietzahlung auf 1000 mit Einheit deckt
// den gewählten Monat (Kaltmiete auf 1000, NK auf 1001), ohne Monat bleibt sie ohne Posten. Bank: Mieter erkannt, aber „Miete buchen …“
// statt automatisch. Nach 3 gleichen Handbuchungen „Übernehmen“ auf den Monat des Zahlungsdatums.
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1500, height: 1000 }, locale: 'de-DE' });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  const ok = (n, c, ist) => console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined && !c ? ' → ' + ist : ''}`);
  const bild = (n) => process.env.BILDER ? p.screenshot({ path: require('path').join(process.env.BILDER, n), fullPage: false }) : null;
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  const r = await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts'); const soll = await import('/src/logic/soll.ts'); const hz = await import('/src/logic/handzahlung.ts');
    const bank = await import('/src/logic/bank.ts'); const hm = await import('/src/logic/hausgeldMuster.ts');
    const k = async (n) => (await db.select('SELECT id FROM buchungskonten WHERE nummer = $1', [n]))[0].id;
    const o = await insert('objekte', { verwaltungsart: 'Miete', name: 'Miete von Hand', strasse: 'Weg 7', plz: '50667', ort: 'Köln' });
    const e = await insert('einheiten', { objekt_id: o, nummer: 'DG', flaeche: 60 });
    const m = await insert('personen', { rolle: 'Mieter', vorname: 'Fabian', nachname: 'Handmieter', iban: 'DE02100100100006820555' });
    await insert('mietvertraege', { einheit_id: e, mieter_id: m, beginn: '2025-01-01', kaltmiete: 740, nk_vorauszahlung: 110, personenzahl: 1, mietart: 'Standard' });
    await soll.sollStellen('2025-12', { objektId: o });
    const k1000 = await k('1000');
    const buche = async (datum, betrag, text, monate) => {
      const id = await insert('buchungen', { datum, betrag, buchungskonto_id: k1000, objekt_id: o, einheit_id: e, text, zahlweg: 'bar' });
      const v = await hz.handzahlungAufPosten(id, monate); return { id, v, t: hz.handzahlungText(v) };
    };
    const rows = async (id) => db.select('SELECT b.betrag, b.sollstellung_id, k.nummer, b.text FROM buchungen b JOIN buchungskonten k ON k.id = b.buchungskonto_id WHERE b.id = $1 OR b.aufteilung = $1 ORDER BY b.id', [id]);
    const ohne = await buche('2025-03-02', 850, 'Miete März');
    const rOhne = await rows(ohne.id);
    const lose = await soll.loseZahlungenVerbinden(o);
    const jan = await buche('2025-01-02', 900, 'Miete', ['2025-01']);
    const monate = await hz.offeneMonate(e, '1000');
    const ops = await db.select(`SELECT monat, art, bezahlt FROM (${soll.OP_SQL}) WHERE einheit_id = $1 ORDER BY monat, art`, [e]);
    // Bank: Vorschlag „Miete buchen …“, nichts automatisch
    const bk = await insert('bankkonten', { objekt_id: o, name: 'Mietkonto Hand' });
    const U = (d) => ({ datum: d, betrag: 850, verwendungszweck: 'Miete', gegenpartei: 'Fabian Handmieter', gegen_iban: 'DE02100100100006820555' });
    await bank.importieren(bk, [U('2025-05-02'), U('2025-06-02'), U('2025-07-02'), U('2025-08-02')]);
    const us = await db.select('SELECT * FROM bankumsaetze WHERE bankkonto_id = $1 ORDER BY datum', [bk]);
    const v1 = await bank.vorschlag(us[0]);
    const auto = (await bank.automatischZuordnen()).zugeordnet;
    // 3 × von Hand wie im Buchen-Fenster (1000, Einheit, Monat des Zahldatums)
    for (const u of us.slice(0, 3)) {
      const id = await insert('buchungen', { datum: u.datum, betrag: u.betrag, buchungskonto_id: k1000, objekt_id: o, einheit_id: e, text: 'Miete', bankumsatz_id: u.id });
      await db.execute(`UPDATE bankumsaetze SET status = 'zugeordnet' WHERE id = $1`, [u.id]); await hm.handGebuchtMerken(u.id, e);
      await hz.handzahlungAufPosten(id, [String(u.datum).slice(0, 7)]);
    }
    const v4 = await bank.vorschlag(us[3]);
    await bank.zuordnenVorschlag(us[3], v4);
    const aug = await db.select(`SELECT art, bezahlt FROM (${soll.OP_SQL}) WHERE einheit_id = $1 AND monat = '2025-08'`, [e]);
    const augB = await db.select('SELECT b.betrag, k.nummer FROM buchungen b JOIN buchungskonten k ON k.id = b.buchungskonto_id WHERE b.bankumsatz_id = $1 ORDER BY k.nummer', [us[3].id]);
    return { o, e, bk, k1000, ohne, rOhne, lose, jan, rJan: await rows(jan.id), monate, ops, v1, auto, v4, aug, augB };
  });
  const x = (l, mon, art) => l.find((y) => y.monat === mon && y.art === art) ?? {};
  ok('Ohne Monat: Mietzahlung bleibt ohne Posten (850 €, 1000, Text bleibt)', r.ohne.v === null && r.rOhne.length === 1 && !r.rOhne[0].sollstellung_id && r.rOhne[0].text === 'Miete März', JSON.stringify(r.rOhne));
  ok('Seitenaufruf verbindet Mieten nicht nach Zahldatum', r.lose.verbunden === 0 && x(r.ops, '2025-03', 'Kaltmiete').bezahlt === 0, JSON.stringify(r.lose));
  ok('900 € auf Januar gewählt: Kaltmiete 740 € auf 1000, NK 160 € auf 1001', r.rJan.length === 2 && r.rJan.some((y) => y.nummer === '1000' && y.betrag === 740 && /^Kaltmiete 2025-01/.test(y.text))
    && r.rJan.some((y) => y.nummer === '1001' && y.betrag === 160 && /^NK 2025-01/.test(y.text)) && /50,00 € mehr gezahlt/.test(r.jan.t), JSON.stringify(r.rJan) + ' ' + r.jan.t);
  ok('Sollstellungen: Januar bezahlt (NK 160), Februar offen', x(r.ops, '2025-01', 'Kaltmiete').bezahlt === 740 && x(r.ops, '2025-01', 'NK').bezahlt === 160 && x(r.ops, '2025-02', 'Kaltmiete').bezahlt === 0, JSON.stringify(r.ops.slice(0, 4)));
  ok('Monatsauswahl für 1000: ganze Monatsmiete offen (02/2025 850 €), Januar nicht mehr', r.monate.some((m) => m.monat === '2025-02' && m.offen === 850) && !r.monate.some((m) => m.monat === '2025-01'), JSON.stringify(r.monate.slice(0, 3)));
  ok('Bank: Mieter erkannt, Vorschlag „Miete buchen“ mit 1000 und Einheit', r.v1?.art === 'person' && r.v1.hausgeld?.art === 'Miete' && r.v1.hausgeld.kontoId === r.k1000 && r.v1.hausgeld.einheitId === r.e, JSON.stringify(r.v1));
  ok('Bank: automatische Zuordnung bucht keine Miete', r.auto === 0, r.auto);
  ok('Nach 3 gleichen Handbuchungen: „Übernehmen“ mit 1000 Mieteinnahmen · DG · 08/2025', r.v4?.art === 'hausgeld' && /^1000 .* · DG · 08\/2025$/.test(r.v4.label), JSON.stringify(r.v4));
  ok('„Übernehmen“: August Kaltmiete 740 € (1000) und NK 110 € (1001)', r.aug.find((y) => y.art === 'Kaltmiete')?.bezahlt === 740 && r.aug.find((y) => y.art === 'NK')?.bezahlt === 110
    && r.augB.length === 2 && r.augB[0].nummer === '1000' && r.augB[1].nummer === '1001', JSON.stringify(r.augB));

  // Oberfläche: Bank zeigt „Miete buchen …“, Buchen-Fenster mit Monatswahl
  await p.goto('http://localhost:5179/#/bank'); await p.waitForTimeout(2000);
  await p.evaluate(async (x) => { const { insert } = await import('/src/db/index.ts'); const bank = await import('/src/logic/bank.ts');
    await bank.importieren(x.bk, [{ datum: '2025-09-02', betrag: 900, verwendungszweck: 'Miete September', gegenpartei: 'Fabian Handmieter', gegen_iban: 'DE02100100100006820555' }]); void insert; }, r);
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(800);
  await p.goto('http://localhost:5179/#/bank'); await p.waitForTimeout(2000);
  await p.locator('select').first().selectOption(String(r.bk)); await p.waitForTimeout(2500);
  const zeile = p.locator('tbody tr', { hasText: 'Miete September' }).first();
  await zeile.click().catch(() => null); await p.waitForTimeout(800);
  const knopf = p.getByRole('button', { name: 'Miete buchen …' }).first();
  ok('Bank: Knopf „Miete buchen …“ beim Mieter', await knopf.count() === 1, await knopf.count());
  if (await knopf.count()) {
    await knopf.click(); await p.waitForTimeout(1500);
    const t = (await p.locator('body').innerText()).replace(/[\s\u00a0\u202f]+/g, ' ');
    ok('Buchen-Fenster: „Für welchen Monat?“ mit 09/2025', /Für welchen Monat\?/.test(t) && /09\/2025/.test(t) && /Die Miete wird nur auf die Monate gebucht/.test(t), t.slice(0, 200));
    await p.locator('.monat-knopf', { hasText: '09/2025' }).first().click(); await p.waitForTimeout(500);
    await bild('miete-buchen-monat.png');
  }
  ok('Keine Fehler in der Konsole', errs.length === 0, errs.join(' | ').slice(0, 300));
  await b.close();
})().catch((e) => { console.log('FEHL ' + e.message); process.exit(1); });
