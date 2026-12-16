// Befunde der Prüfung vom 16.12.2026: Miteigentümer einer Einheit, Rücklage bei später Hausgeldzahlung, gleicher Rücklagenstand in Auswertung
// und Jahresabrechnung, Eigentümerabrechnung nur mit bezahlten Rechnungen, DATEV-Konten, Wirtschaftsplan-Hinweis bei getrennter Rücklage, Datum in Ortszeit.
const AUS = process.env.NEOSS_TEST_AUSGABE || require('path').join(__dirname, 'ausgabe'); require('fs').mkdirSync(AUS, { recursive: true });
const { chromium } = require('playwright');
const URL = process.env.NEOSS_URL || 'http://localhost:5179';
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1600, height: 1000 }, locale: 'de-DE' });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  p.on('dialog', (d) => d.accept());
  let fehler = 0;
  const ok = (n, c, ist) => { if (!c) fehler++; console.log(`${c ? 'OK  ' : 'FAIL'} ${n}${ist !== undefined ? ' → ' + ist : ''}`); };
  const nah = (a, b, t = 0.005) => Math.abs(a - b) <= t;
  await p.goto(`${URL}/#/`); await p.waitForTimeout(3500);

  /* ---------- WEG: Ehepaar je 50 % an W1, W2 allein; Dezember-Hausgeld W2 erst im Januar ---------- */
  const w = await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts');
    const { sollStellen } = await import('/src/logic/soll.ts');
    const bank = await import('/src/logic/bank.ts');
    const R = await import('/src/logic/ruecklage.ts');
    const k = async (nr) => (await db.select('SELECT id FROM buchungskonten WHERE nummer = $1', [nr]))[0].id;
    const o = await insert('objekte', { verwaltungsart: 'WEG', name: 'WEG Prüfung Miteigentum', strasse: 'Ulmenweg 2', plz: '50667', ort: 'Köln', gesamt_mea: 1000, ruecklage_anfang: 0, ruecklage_stichtag: '2024-12-31' });
    const e1 = await insert('einheiten', { objekt_id: o, nummer: 'W1', lfd_nr: 1, flaeche: 50, mea: 500 });
    const e2 = await insert('einheiten', { objekt_id: o, nummer: 'W2', lfd_nr: 2, flaeche: 50, mea: 500 });
    const pe = (v, n) => insert('personen', { rolle: 'Eigentümer', vorname: v, nachname: n, strasse: 'Ulmenweg 2', plz: '50667', ort: 'Köln' });
    const ana = await pe('Ana', 'Ehrlich'), ben = await pe('Ben', 'Ehrlich'), cem = await pe('Cem', 'Solo');
    await insert('eigentum', { einheit_id: e1, person_id: ana, anteil: 50, von: '2010-01-01' });
    await insert('eigentum', { einheit_id: e1, person_id: ben, anteil: 50, von: '2010-01-01' });
    await insert('eigentum', { einheit_id: e2, person_id: cem, anteil: 100, von: '2010-01-01' });
    await insert('hausgeld', { einheit_id: e1, gueltig_ab: '2025-01-01', betrag: 100, davon_ruecklage: 20 });
    await insert('hausgeld', { einheit_id: e2, gueltig_ab: '2025-01-01', betrag: 100, davon_ruecklage: 20 });
    await sollStellen('2026-01', { objektId: o, von: '2025-01' });
    const posten = await db.select('SELECT s.* FROM sollstellungen s JOIN einheiten e ON e.id = s.einheit_id WHERE e.objekt_id = $1 ORDER BY s.monat', [o]);
    for (const s of posten) {
      if (s.monat === '2026-01') continue;
      if (s.monat === '2025-12' && s.einheit_id === e1) continue;   // zahlt Ben über die Bank (unten)
      const d = s.monat === '2025-12' && s.einheit_id === e2 ? '2026-01-05' : s.faellig;
      await insert('buchungen', { datum: d, objekt_id: o, einheit_id: s.einheit_id, sollstellung_id: s.id, betrag: s.betrag, text: `Hausgeld ${s.monat}`, buchungskonto_id: await k('1010') });
    }
    await insert('buchungen', { datum: '2025-03-01', objekt_id: o, buchungskonto_id: await k('1250'), betrag: -1200, text: 'Versicherung' });
    // Ben (zweiter Miteigentümer, ohne eigene Posten) überweist das Dezember-Hausgeld von W1
    const bk = await insert('bankkonten', { objekt_id: o, name: 'Hausgeldkonto', iban: 'DE02370501980000999999', anfangssaldo: 0, saldo_datum: '2024-12-31' });
    const u = await insert('bankumsaetze', { bankkonto_id: bk, datum: '2025-12-03', betrag: 100, verwendungszweck: 'Hausgeld Dezember W1', gegenpartei: 'Ben Ehrlich', gegen_iban: 'DE11', import_hash: 'pr1612-1' });
    await bank.zuordnenPerson((await db.select('SELECT * FROM bankumsaetze WHERE id = $1', [u]))[0], ben);
    const benBuchung = (await db.select(`SELECT b.sollstellung_id, b.text FROM buchungen b WHERE b.bankumsatz_id = $1`, [u]));
    const j25 = await R.ruecklageJahr(o, 2025), j26 = await R.ruecklageJahr(o, 2026);
    const z25 = await R.ruecklageZeitraum(o, '2025-01-01', '2025-12-31');
    // Rücklage mit Entnahme von Hand: Auswertung und Jahresabrechnung müssen gleich sein
    await insert('ruecklage_auszug', { objekt_id: o, jahr: 2025, entnahme: 100 });
    const j25b = await R.ruecklageJahr(o, 2025), z25b = await R.ruecklageZeitraum(o, '2025-01-01', '2025-12-31');
    return { o, benBuchung, j25: { ist: j25.zufuehrungIst, offen: j25.offen, bestand: j25.bestand }, j26: { ist: j26.zufuehrungIst, bestand: j26.bestand },
      z25: z25.bestand, j25b: j25b.bestand, z25b: z25b.bestand };
  });
  ok('Zahlung des zweiten Miteigentümers geht auf den Hausgeld-Posten der Wohnung (keine Überzahlung)', w.benBuchung.length === 1 && !!w.benBuchung[0].sollstellung_id, JSON.stringify(w.benBuchung));
  ok('Rücklage 2025: Zuführung gezahlt 460 (Dezember W2 kam erst 2026), noch offen 20', nah(w.j25.ist, 460) && nah(w.j25.offen, 20), JSON.stringify(w.j25));
  ok('Rücklage 2026: die im Januar nachgezahlten 20 zählen als Zuführung 2026, Bestand 480', nah(w.j26.ist, 20) && nah(w.j26.bestand, 480), JSON.stringify(w.j26));
  ok('Auswertung (GuV) und Jahresabrechnung zeigen denselben Rücklagenstand (auch mit Entnahme von Hand)', nah(w.z25, w.j25.bestand) && nah(w.z25b, w.j25b) && nah(w.j25b, 360), `${w.z25}/${w.j25.bestand} · ${w.z25b}/${w.j25b}`);

  await p.goto(`${URL}/#/weg-abrechnung`); await p.waitForTimeout(1500);
  await p.locator('select').filter({ has: p.locator('option', { hasText: 'WEG Prüfung Miteigentum' }) }).first().selectOption({ label: 'WEG Prüfung Miteigentum' }); await p.waitForTimeout(500);
  await p.locator('label:has-text("Jahr") select').first().selectOption('2025'); await p.waitForTimeout(3000);
  const zahl = (t) => Number(String(t).replace(/[^\d,-]/g, '').replace(',', '.'));
  const zeilen = await p.locator('section:has(h2:has-text("Einzelabrechnungen")) tbody tr').evaluateAll((rs) => rs.map((r) => [...r.querySelectorAll('td')].map((td) => td.innerText.replace(/\s+/g, ' '))));
  const w1 = zeilen.filter((z) => z[0] === 'W1');
  // W1: Kosten 600, Hausgeld 1.200, Rücklage 240, Vorschüsse 960 → Erstattung 360 für beide gemeinsam
  ok('Miteigentümer: eine gemeinsame Einzelabrechnung für W1 (Ana und Ben)', w1.length === 1 && /Ana/.test(w1[0][1]) && /Ben/.test(w1[0][1]), w1.map((z) => z[1]).join(' | '));
  ok('Miteigentümer: Kosten 600, Vorschüsse 960, Erstattung 360', w1.length === 1 && nah(zahl(w1[0][5]), 600) && nah(zahl(w1[0][8]), 960) && /Erstattung/.test(w1[0][9]) && nah(zahl(w1[0][9]), 360), w1[0]?.join(' | '));

  /* ---------- Mietverwaltung: offene Rechnung nicht in der Eigentümerabrechnung ---------- */
  const m = await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts');
    const { kontoentwicklung } = await import('/src/logic/kontoentwicklung.ts');
    const k = async (nr) => (await db.select('SELECT id FROM buchungskonten WHERE nummer = $1', [nr]))[0].id;
    const o = await insert('objekte', { verwaltungsart: 'Mietverwaltung', name: 'MV Prüfung Rechnung', strasse: 'Ahornweg 9', plz: '50670', ort: 'Köln' });
    await insert('rechnungen', { objekt_id: o, datum: '2025-12-20', betrag: 999, buchungskonto_id: await k('1300'), rechnungsnr: 'OFFEN-1' });
    await insert('rechnungen', { objekt_id: o, datum: '2025-11-20', betrag: 100, buchungskonto_id: await k('1300'), rechnungsnr: 'BEZ-1', bezahlt_am: '2025-11-25' });
    const ke = await kontoentwicklung(o, 2025);
    return { o, ueberschuss: ke.ueberschuss };
  });
  ok('Kontoentwicklung der Eigentümerabrechnung: nur die bezahlte Rechnung (100), die offene (999) nicht', nah(m.ueberschuss, -100), m.ueberschuss);
  await p.goto(`${URL}/#/eigentuemer-abrechnung`); await p.waitForTimeout(1500);
  const sel = p.locator('select').filter({ has: p.locator('option', { hasText: 'MV Prüfung Rechnung' }) }).first();
  if (await sel.count()) {
    await sel.selectOption({ label: 'MV Prüfung Rechnung' }); await p.locator('label:has-text("Jahr") select').first().selectOption('2025'); await p.waitForTimeout(2500);
    const t = (await p.locator('main').innerText()).replace(/\s+/g, ' ');
    ok('Eigentümerabrechnung zeigt die offene Rechnung nicht als Kosten', !/999,00/.test(t) && /100,00/.test(t), (t.match(/1300[^€]*€/) ?? [])[0]);
  } else ok('Eigentümerabrechnung: Seite gefunden', false);

  /* ---------- DATEV ---------- */
  const d = await p.evaluate(async (o) => {
    const { db, insert } = await import('/src/db/index.ts');
    const { datevExport } = await import('/src/logic/datev.ts');
    const k = async (nr) => (await db.select('SELECT id FROM buchungskonten WHERE nummer = $1', [nr]))[0].id;
    await insert('buchungen', { datum: '2025-05-01', objekt_id: o, buchungskonto_id: await k('1200'), betrag: -500, text: 'Heizöl' });
    await insert('buchungen', { datum: '2025-06-01', objekt_id: o, buchungskonto_id: await k('1300'), betrag: -80, text: 'Reparatur Tür' });
    let fehler1 = '';
    try { await datevExport(o, '2025-01-01', '2025-12-31', '1'); } catch (e) { fehler1 = e.message; }
    await db.execute(`UPDATE buchungskonten SET datev_konto = '4230' WHERE nummer = '1200'`);
    const x = await datevExport(o, '2025-01-01', '2025-12-31', '1');
    const txt = new TextDecoder('latin1').decode(x.csv);
    return { fehler1, zeile: txt.split('\r\n').find((z) => z.includes('Heiz')) ?? '', ohneDatev: x.ohneDatev, gegenBank: x.ohneUmsatzGegenBank };
  }, m.o);
  ok('DATEV: Heizkosten 1200 gegen Bank 1200 wird nicht stillschweigend exportiert, sondern klar gemeldet', /dieselbe Nummer wie das Gegenkonto/.test(d.fehler1), d.fehler1.slice(0, 90));
  ok('DATEV: eingetragenes DATEV-Konto (4230) wird statt der NEOSS-Nummer ausgegeben', /;4230;1200;/.test(d.zeile), d.zeile);
  ok('DATEV: Hinweis auf Konten ohne DATEV-Konto und Buchungen ohne Kontoumsatz', d.ohneDatev.some((x) => x.startsWith('1300')) && d.gegenBank >= 1, JSON.stringify(d));

  /* ---------- Datum in Ortszeit ---------- */
  const h = await p.evaluate(async () => { const { heuteLokal } = await import('/src/lib/heute.ts'); return [heuteLokal(new Date(2026, 0, 1, 0, 30)), heuteLokal(new Date(2025, 11, 31, 23, 59))]; });
  ok('„Heute“ in Ortszeit (01.01. 00:30 ist schon das neue Jahr)', h[0] === '2026-01-01' && h[1] === '2025-12-31', h.join(' / '));

  ok('Keine Fehler in der Konsole', errs.length === 0, errs.slice(0, 3).join(' | '));
  await b.close();
  process.exit(fehler ? 1 : 0);
})();
