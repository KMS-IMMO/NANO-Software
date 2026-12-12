// Hausgeld wird nicht automatisch zugeordnet (Wunsch 12.12.2026, nur Demodaten): von Hand gebuchtes Hausgeld (Konto 1010, Einheit)
// bleibt ohne Monat, wie es gebucht wurde. Nur ausdrücklich gewählte Monate werden bezahlt (Buchen-Fenster bzw. Sollstellungen ›
// Abweichungen › „Monat zuordnen“). Kein Verbinden nach Zahldatum beim Öffnen der Seiten, kein „Übernehmen“-Vorschlag in der Bank.
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1500, height: 1000 }, locale: 'de-DE' });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  const ok = (n, c, ist) => console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined && !c ? ' → ' + ist : ''}`);
  await p.goto('http://localhost:5179/#/'); await p.waitForTimeout(3500);
  const r = await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts'); const soll = await import('/src/logic/soll.ts'); const hz = await import('/src/logic/handzahlung.ts');
    const bank = await import('/src/logic/bank.ts');
    const o = await insert('objekte', { verwaltungsart: 'WEG', name: 'WEG Handbuchung', strasse: 'Weg 1', plz: '50667', ort: 'Köln' });
    const e = {}, pers = {};
    for (const n of ['W1', 'W2', 'W3', 'W4']) {
      e[n] = await insert('einheiten', { objekt_id: o, nummer: n, flaeche: 50 });
      pers[n] = await insert('personen', { rolle: 'Eigentümer', nachname: 'Hand' + n, iban: n === 'W1' ? 'DE89370400440532013000' : null });
      await insert('eigentum', { einheit_id: e[n], person_id: pers[n], anteil: 100, zahlweise: n === 'W2' ? 'getrennt' : null });
      if (n !== 'W4') await insert('hausgeld', { einheit_id: e[n], gueltig_ab: '2025-01-01', betrag: 300, davon_ruecklage: 50 });
    }
    await soll.sollStellen('2025-12', { objektId: o });
    const k = (await db.select("SELECT id FROM buchungskonten WHERE nummer = '1010'"))[0].id;
    const buche = async (einheit, datum, betrag, text, monate) => {
      const id = await insert('buchungen', { datum, betrag, buchungskonto_id: k, objekt_id: o, einheit_id: einheit, text, zahlweg: 'bar' });
      const v = await hz.handzahlungAufPosten(id, monate);
      return { id, v, t: hz.handzahlungText(v) };
    };
    const ops = async (einheit) => db.select(`SELECT monat, art, betrag, bezahlt FROM (${soll.OP_SQL}) WHERE einheit_id = $1 ORDER BY monat, art`, [einheit]);
    const rows = async (id) => db.select('SELECT betrag, sollstellung_id, aufteilung, text FROM buchungen WHERE id = $1 OR aufteilung = $1 ORDER BY id', [id]);
    // Ohne gewählten Monat: nichts zugeordnet, Buchung unverändert
    const ohne = await buche(e.W1, '2025-03-05', 300, 'Hausgeld März');
    const rOhne = await rows(ohne.id);
    // Seiten-Automatik (früher beim Öffnen von Sollstellungen): verbindet Hausgeld nicht nach Zahldatum
    const lose = await soll.loseZahlungenVerbinden(o);
    const nachLose = await rows(ohne.id);
    // Gewählte Monate
    const zwei = await buche(e.W1, '2025-01-04', 600, '', ['2025-01', '2025-02']);
    const april = await buche(e.W1, '2025-04-03', 450, 'Hausgeld April', ['2025-04']);
    const getrennt = await buche(e.W2, '2025-01-03', 300, 'Hausgeld + Rücklage', ['2025-01']);
    const keiner = await buche(e.W4, '2025-01-03', 300, 'Hausgeld', ['2025-01']);
    // Bank: Eigentümer mit Hausgeld bekommt keinen „Übernehmen“-Vorschlag
    const bk = await insert('bankkonten', { objekt_id: o, name: 'WEG-Konto Hand' });
    await bank.importieren(bk, [{ datum: '2025-06-02', betrag: 300, verwendungszweck: 'Hausgeld Juni', gegenpartei: 'HandW1', gegen_iban: 'DE89370400440532013000' }]);
    const u = (await db.select('SELECT * FROM bankumsaetze WHERE bankkonto_id = $1', [bk]))[0];
    const vor = await bank.vorschlag(u);
    const ziel = await bank.hausgeldZiel(u, pers.W1);
    const autoN = (await bank.automatischZuordnen()).zugeordnet;
    let abgelehnt = ''; try { await bank.zuordnenVorschlag(u, vor); } catch (x) { abgelehnt = x.message; }
    return { o, e, k, autoN, abgelehnt, ohne, rOhne, lose, nachLose, zwei, april, getrennt, keiner, vor, ziel,
      w1: await ops(e.W1), w2: await ops(e.W2), rZwei: await rows(zwei.id), rApril: await rows(april.id), rKeiner: await rows(keiner.id),
      summe: (await db.select('SELECT ROUND(SUM(betrag), 2) AS s FROM buchungen WHERE objekt_id = $1', [o]))[0].s };
  });
  const m = (l, mon, art = 'Hausgeld') => l.find((x) => x.monat === mon && x.art === art) ?? {};
  ok('Ohne gewählten Monat: nichts zugeordnet, Buchung unverändert (300 €, ohne Posten, Text bleibt)', r.ohne.v === null && r.rOhne.length === 1 && !r.rOhne[0].sollstellung_id && r.rOhne[0].text === 'Hausgeld März' && r.rOhne[0].betrag === 300, JSON.stringify(r.rOhne));
  ok('Seitenaufruf (lose Zahlungen verbinden) ordnet Hausgeld nicht nach Zahldatum zu', r.lose.verbunden === 0 && !r.nachLose[0].sollstellung_id, JSON.stringify(r.lose));
  ok('März bleibt offen, solange kein Monat gewählt ist', m(r.w1, '2025-03').bezahlt === 0, JSON.stringify(m(r.w1, '2025-03')));
  ok('600 € auf gewählte Monate Januar und Februar: beide bezahlt, zwei Teile als eine Aufteilung', m(r.w1, '2025-01').bezahlt === 300 && m(r.w1, '2025-02').bezahlt === 300
    && r.rZwei.length === 2 && r.rZwei.every((x) => x.sollstellung_id && x.aufteilung === r.zwei.id), JSON.stringify(r.rZwei));
  ok('450 € nur auf April gewählt: April bezahlt, 150 € als Guthaben, kein anderer Monat (März/Mai bleiben offen)', m(r.w1, '2025-04').bezahlt === 300 && m(r.w1, '2025-05').bezahlt === 0
    && m(r.w1, '2025-03').bezahlt === 0 && r.rApril.length === 2 && /^Überzahlung/.test(r.rApril[1].text) && r.rApril[1].betrag === 150 && /150,00 € zu viel/.test(r.april.t), r.april.t + ' ' + JSON.stringify(r.rApril));
  ok('Getrennte Zahlweise, Januar gewählt: Hausgeld 250 + Rücklage 50', m(r.w2, '2025-01').bezahlt === 250 && m(r.w2, '2025-01', 'Rücklage').bezahlt === 50, JSON.stringify(r.w2.slice(0, 2)));
  ok('Einheit ohne Hausgeld-Posten: Buchung bleibt wie sie ist, Meldung „keinen offenen“', r.keiner.v?.keinPosten && r.rKeiner.length === 1 && !r.rKeiner[0].sollstellung_id && /keinen offenen Hausgeld/.test(r.keiner.t), r.keiner.t);
  ok('Bank: Zahler erkannt, aber als Hausgeld markiert (kein „Übernehmen“, nicht automatisch)', r.vor?.art === 'person' && !!r.vor.hausgeld && r.vor.hausgeld.einheitId === r.e.W1, JSON.stringify(r.vor));
  ok('Bank: automatische Zuordnung lässt Hausgeld stehen, „Übernehmen“ wird abgelehnt', r.autoN === 0 && /nicht automatisch/.test(r.abgelehnt), r.autoN + ' ' + r.abgelehnt);
  ok('Bank: Auswahl des Eigentümers öffnet das Buchen-Fenster mit 1010 und seiner Einheit', r.ziel?.kontoId === r.k && r.ziel?.einheitId === r.e.W1, JSON.stringify(r.ziel));
  ok('Summe der Buchungen unverändert (Teilen ändert keinen Betrag)', Math.abs(r.summe - 1950) < 0.005, r.summe);

  // Sollstellungen: Hausgeld-Zahlung ohne Monat erscheint unter Abweichungen, Monat von Hand zuordnen
  await p.goto('http://localhost:5179/#/sollstellungen'); await p.waitForTimeout(1500);
  await p.locator('select').first().selectOption({ label: 'WEG Handbuchung' });
  await p.waitForTimeout(800);
  await p.locator('select[aria-label="Jahr"]').nth(0).selectOption('2025'); await p.waitForTimeout(800);
  await p.locator('select[aria-label="Monat"]').nth(0).selectOption('1'); await p.waitForTimeout(800);
  await p.locator('select[aria-label="Jahr"]').nth(1).selectOption('2025'); await p.waitForTimeout(800);
  await p.locator('select[aria-label="Monat"]').nth(1).selectOption('12'); await p.waitForTimeout(2000);
  const t = (await p.locator('main').innerText()).replace(/ /g, ' ');
  ok('Karte „Abweichungen“: Hausgeld März „keinem Monat zugeordnet“, Guthaben, kein Posten', /Abweichungen: Zahlungen ohne Posten/.test(t) && /keinem Monat zugeordnet/.test(t) && /zu viel gezahlt/.test(t) && /kein offener Posten/.test(t), [/Abweichungen: Zahlungen ohne Posten/.test(t), /keinem Monat zugeordnet/.test(t), /zu viel gezahlt/.test(t), /kein offener Posten/.test(t)].join());
  ok('Kein Knopf, der Hausgeld automatisch verteilt', await p.getByRole('button', { name: 'Alle auf offene Posten verteilen' }).count() === 0
    && await p.locator('.abweichungen tr', { hasText: 'Hausgeld März' }).getByRole('button', { name: 'Auf Posten verteilen' }).count() === 0);
  const zeile = p.locator('.abweichungen tr', { hasText: 'Hausgeld März' });
  await zeile.getByRole('button', { name: 'Monat zuordnen' }).click(); await p.waitForTimeout(1200);
  const knoepfe = await p.locator('.abw-monat .monat-knopf').allInnerTexts();
  ok('Monatsauswahl zeigt die offenen Monate (03/2025 dabei, 01/2025 schon bezahlt nicht)', knoepfe.some((x) => /03\/2025/.test(x)) && !knoepfe.some((x) => /01\/2025/.test(x)), knoepfe.join(' | '));
  await p.locator('.abw-monat .monat-knopf', { hasText: '03/2025' }).click();
  await p.getByRole('button', { name: 'Auf gewählte Monate buchen' }).click(); await p.waitForTimeout(2000);
  const t2 = (await p.locator('main').innerText()).replace(/ /g, ' ');
  const w1 = await p.evaluate(async (x) => { const { db } = await import('/src/db/index.ts'); const soll = await import('/src/logic/soll.ts');
    return db.select(`SELECT monat, bezahlt FROM (${soll.OP_SQL}) WHERE einheit_id = $1 AND art = 'Hausgeld' AND monat IN ('2025-03', '2025-05')`, [x.e.W1]); }, r);
  ok('Nach der Wahl: März bezahlt, Mai unverändert offen, Meldung nennt März', w1.find((x) => x.monat === '2025-03')?.bezahlt === 300 && w1.find((x) => x.monat === '2025-05')?.bezahlt === 0
    && /Hausgeld 03\/2025 300,00 €/.test(t2), JSON.stringify(w1) + ' ' + (t2.match(/In den Sollstellungen[^\n]*/) ?? [''])[0]);
  ok('Hausgeld März nicht mehr unter Abweichungen', await p.locator('.abweichungen tr', { hasText: 'Hausgeld März' }).count() === 0);
  ok('Keine Fehler in der Konsole', errs.length === 0, errs.join(' | ').slice(0, 300));
  await b.close();
})().catch((e) => { console.log('FEHL ' + e.message); process.exit(1); });
