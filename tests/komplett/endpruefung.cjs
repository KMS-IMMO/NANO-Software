// Endprüfung vor den Jahresabrechnungen: ein eigenes Prüfhaus mit von Hand gerechneten Sollwerten (nicht aus NEOSS übernommen).
// WEG: Hausgeld-Sollstellungen aus den Stammdaten, Eigentümerwechsel zum 01.07., Rücklage getrennt überwiesen, direkt zugeordnete Kosten,
// Entnahme aus der Rücklage, Erträge, Zinsen, offene Rechnung, Rückstände. Mietverwaltung: Nebenkosten nach Fläche, Personen und Einheiten
// mit Mieterwechsel und Leerstand. Dazu: Personen-Schlüssel bei zwei Eigentümern einer Einheit, Gesamt-MEA nicht eingetragen.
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

  /* ---------- WEG Prüfhaus ---------- */
  const w = await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts');
    const { sollStellen } = await import('/src/logic/soll.ts');
    const k = async (nr) => (await db.select('SELECT id FROM buchungskonten WHERE nummer = $1', [nr]))[0].id;
    // Gesamt-MEA absichtlich leer: dann gilt die Summe der Einheiten (1.000)
    const o = await insert('objekte', { verwaltungsart: 'WEG', name: 'WEG Prüfhaus Lindenallee', strasse: 'Lindenallee 7', plz: '50668', ort: 'Köln', ruecklage_anfang: 10000, ruecklage_stichtag: '2024-12-31' });
    const person = (vn, nn) => insert('personen', { rolle: 'Eigentümer', anrede: 'Frau', vorname: vn, nachname: nn, strasse: 'Lindenallee 7', plz: '50668', ort: 'Köln' });
    const e1 = await insert('einheiten', { objekt_id: o, nummer: 'W1', lfd_nr: 1, flaeche: 60, mea: 300 });
    const e2 = await insert('einheiten', { objekt_id: o, nummer: 'W2', lfd_nr: 2, flaeche: 90, mea: 450 });
    const e3 = await insert('einheiten', { objekt_id: o, nummer: 'W3', lfd_nr: 3, flaeche: 50, mea: 250 });
    const anna = await person('Anna', 'Albers'), bernd = await person('Bernd', 'Brandt'), carla = await person('Carla', 'Conrad'), dora = await person('Dora', 'Dietz');
    await insert('eigentum', { einheit_id: e1, person_id: anna, anteil: 100, von: '2015-01-01' });
    await insert('eigentum', { einheit_id: e2, person_id: bernd, anteil: 100, von: '2015-01-01', bis: '2025-06-30' });
    await insert('eigentum', { einheit_id: e2, person_id: carla, anteil: 100, von: '2025-07-01' });
    await insert('eigentum', { einheit_id: e3, person_id: dora, anteil: 100, von: '2015-01-01', zahlweise: 'getrennt' });
    await insert('hausgeld', { einheit_id: e1, gueltig_ab: '2025-01-01', betrag: 300, davon_ruecklage: 60 });
    await insert('hausgeld', { einheit_id: e2, gueltig_ab: '2025-01-01', betrag: 450, davon_ruecklage: 90 });
    await insert('hausgeld', { einheit_id: e3, gueltig_ab: '2025-01-01', betrag: 250, davon_ruecklage: 50 });
    const neu = await sollStellen('2025-12', { objektId: o, von: '2025-01' });
    // Zahlungen: alle Posten bezahlt, außer Carla Dezember (Hausgeld) und Dora Dezember (nur der Rücklage-Posten)
    const posten = await db.select(`SELECT s.* FROM sollstellungen s JOIN einheiten e ON e.id = s.einheit_id WHERE e.objekt_id = $1 ORDER BY s.monat`, [o]);
    for (const s of posten) {
      if (s.monat === '2025-12' && (s.person_id === carla || (s.person_id === dora && s.art === 'Rücklage'))) continue;
      await insert('buchungen', { datum: s.faellig, objekt_id: o, einheit_id: s.einheit_id, sollstellung_id: s.id, betrag: s.betrag, text: s.art, buchungskonto_id: await k('1010') });
    }
    const bu = (d, nr, betrag, text, einheit) => k(nr).then((id) => insert('buchungen', { datum: d, objekt_id: o, buchungskonto_id: id, betrag, text, einheit_id: einheit ?? null }));
    await bu('2025-02-01', '1250', -1200, 'Gebäudeversicherung');
    await bu('2025-03-15', '1243', -2400, 'Treppenhausreinigung');
    await bu('2025-04-01', '1400', -3000, 'Verwalterhonorar');
    await bu('2025-05-10', '1300', -1000, 'Reparatur Fenster W1', e1);
    await bu('2025-08-01', '1300', -2000, 'Dachrinne (aus der Rücklage)');
    await bu('2025-08-01', '1261', 2000, 'Entnahme Rücklage Dachrinne');
    await bu('2025-09-30', '1030', 500, 'Miete Funkanlage');
    await bu('2025-12-31', '1262', 20, 'Zinsen Rücklagenkonto');
    // Rücklage ist ein eigener Bereich: Entnahme und Endbestand laut Kontoauszug von Hand, Zinsen errechnet NEOSS als Rest
    await insert('ruecklage_auszug', { objekt_id: o, jahr: 2025, entnahme: 2000, ende: 10280, ende_datum: '2025-12-31' });
    await insert('rechnungen', { objekt_id: o, datum: '2025-12-15', betrag: 400, buchungskonto_id: await k('1245'), rechnungsnr: 'R-77' });
    return { o, neu, n: posten.length, e1, e2, e3 };
  });
  ok('WEG: Sollstellungen aus den Stammdaten (W1 12, W2 6+6, W3 getrennt 24 = 48)', w.neu === 48 && w.n === 48, `${w.neu}/${w.n}`);

  await p.goto(`${URL}/#/weg-abrechnung`); await p.waitForTimeout(1500);
  await p.locator('select').filter({ has: p.locator('option', { hasText: 'WEG Prüfhaus Lindenallee' }) }).first().selectOption({ label: 'WEG Prüfhaus Lindenallee' }); await p.waitForTimeout(500);
  await p.locator('label:has-text("Jahr") select').first().selectOption('2025'); await p.waitForTimeout(3000);
  const zahl = (t) => Number(String(t).replace(/[^\d,-]/g, '').replace(',', '.'));
  await p.locator('section:has(h2:has-text("Einzelabrechnungen")) button:has-text("Alle Spalten zeigen")').first().click(); await p.waitForTimeout(300);
  const zeilen = await p.locator('section:has(h2:has-text("Einzelabrechnungen")) tbody tr').evaluateAll((rs) => rs.map((r) => [...r.querySelectorAll('td')].map((td) => td.innerText.replace(/[  ]/g, ' '))));
  const zeile = (name) => zeilen.find((z) => z[1].includes(name));
  // Sollwerte von Hand: Kosten 7.100 € nach MEA (W1 300, W2 450, W3 250 von 1.000), Reparatur W1 1.000 € direkt
  // W1: −150 + 720 + 360 − 600 + (1.000 + 600) + 900 = 2.830; W3: −125 + 600 + 300 − 500 + 500 + 750 = 1.525; W2: 2.745 (181/365 Bernd, 184/365 Carla)
  const soll = {
    Albers: { kosten: 2830, hg: 3600, rl: 720, vs: 2880, spitze: -50, rueck: 0 },
    Dietz: { kosten: 1525, hg: 3000, rl: 600, vs: 2400, spitze: -875, rueck: 50 },
    Brandt: { kosten: 2745 * 181 / 365, hg: 2700, rl: 540, vs: 2160, spitze: 2745 * 181 / 365 - 2160, rueck: 0 },
    Conrad: { kosten: 2745 * 184 / 365, hg: 2700, rl: 540, vs: 2160, spitze: 2745 * 184 / 365 - 2160, rueck: 450 },
  };
  let summe = 0;
  for (const [n, s] of Object.entries(soll)) {
    const z = zeile(n);
    if (!z) { ok(`WEG ${n}: Zeile vorhanden`, false); continue; }
    const ist = { kosten: zahl(z[5]), hg: zahl(z[6]), rl: -zahl(z[7]), vs: zahl(z[8]), spitze: (z[9].includes('Erstattung') ? -1 : 1) * zahl(z[9]), rueck: zahl(z[10]) };
    summe += ist.kosten;
    const t = n === 'Brandt' || n === 'Conrad' ? 0.02 : 0.005;
    ok(`WEG ${n}: Kostenanteil ${s.kosten.toFixed(2)}`, nah(ist.kosten, s.kosten, t), ist.kosten);
    ok(`WEG ${n}: Hausgeld-Soll ${s.hg}, Rücklage ${s.rl}, Vorschüsse ${s.vs}`, nah(ist.hg, s.hg) && nah(ist.rl, s.rl) && nah(ist.vs, s.vs), `${ist.hg} / ${ist.rl} / ${ist.vs}`);
    ok(`WEG ${n}: Abrechnungsspitze ${s.spitze.toFixed(2)}`, nah(ist.spitze, s.spitze, t + 0.005), ist.spitze);
    ok(`WEG ${n}: Rückstand ${s.rueck}`, nah(ist.rueck, s.rueck), ist.rueck);
  }
  ok('WEG: Summe der Kostenanteile = Kosten gesamt 7.100,00', nah(summe, 7100, 0.005), summe.toFixed(2));
  const vb = (await p.locator('section:has(h2:has-text("Vermögensbericht"))').first().innerText()).replace(/[  ]/g, ' ');
  // Rücklage: Ist 10.000 + 2.260 gezahlt (Dora Dez. 50 und Carla Dez. 90 fehlen) − 2.000 Entnahme = 10.260; Endbestand laut Auszug 10.280 → Zinsen 20
  // Soll 10.280 + 140 noch nicht gezahlt = 10.420
  const rlFeld = async (l) => p.locator(`input[aria-label="${l}"]`).first().inputValue();
  const rlTd = async (l) => (await p.locator(`td[aria-label="${l}"]`).first().innerText()).replace(/[\u00a0\u202f]/g, ' ');
  ok('Rücklage: Endbestand 10.280,00 laut Auszug, Soll 10.420,00', (await rlFeld('Rücklage Endbestand laut Kontoauszug 31.12.2025')) === '10.280,00'
    && (await rlFeld('Vermögensbericht Rücklage Soll')) === '10.420,00', await rlFeld('Vermögensbericht Rücklage Soll'));
  const rlZ = [await rlTd('Rücklage Zuführungen 2025'), await rlFeld('Rücklage Entnahmen 2025'), await rlTd('Rücklage Zinserträge 2025')];
  ok('Rücklage: Zuführung gezahlt 2.260,00 (Soll 2.400), Entnahme 2.000,00, Zinsen 20,00 als Rest', rlZ[0] === '2.260,00 €' && /Soll 2\.400,00/.test(vb) && rlZ[1] === '2.000,00' && rlZ[2] === '20,00 €', rlZ.join(' / '));
  ok('Rücklage: tatsächlich eingezahlt 10.280,00 (getrennte Rücklage im Dezember nicht gezahlt)', (await rlFeld('Vermögensbericht Rücklage Ist')) === '10.280,00', await rlFeld('Vermögensbericht Rücklage Ist'));
  ok('Rücklage: noch nicht gezahlt 140,00', (await rlFeld('Vermögensbericht Rücklage noch nicht gezahlt')) === '140,00', await rlFeld('Vermögensbericht Rücklage noch nicht gezahlt'));
  ok('Vermögensbericht: offene Forderungen 500,00 (Carla 450, Dora 50)', (await rlFeld('Vermögensbericht offene Forderungen')) === '500,00', await rlFeld('Vermögensbericht offene Forderungen'));
  ok('Vermögensbericht: offene Rechnung 400,00 (nicht in der Abrechnung)', /Offene Rechnungen zum 31\.12\.2025/.test(vb) && (await rlFeld('Vermögensbericht offene Rechnungen')) === '400,00', await rlFeld('Vermögensbericht offene Rechnungen'));
  const kpi = (await p.locator('.kpis').first().innerText()).replace(/[  ]/g, ' ');
  ok('Ausgaben 2025: 7.100,00 (offene Rechnung zählt nicht)', /7\.100,00 €/.test(kpi), kpi.split('\n').slice(0, 3).join(' '));

  // PDF: Gesamtabrechnung und Einzelabrechnungen
  await p.evaluate(async () => { const m = await import('/src/lib/pdf.ts'); if (m.Brief.prototype.__h) return; const orig = m.Brief.prototype.bytes; m.Brief.prototype.__h = 1;
    m.Brief.prototype.bytes = function () { const x = orig.call(this); window.__pdf = Array.from(x); return x; }; window.__pdf = null; });
  await p.locator('button:has-text("PDF-Vorschau"), button:has-text("PDF ansehen")').first().click();
  for (let j = 0; j < 60 && !(await p.evaluate(() => !!window.__pdf)); j++) await p.waitForTimeout(500);
  const bytes = await p.evaluate(() => window.__pdf);
  ok('WEG: PDF erzeugt', !!bytes);
  if (bytes) {
    const datei = require('path').join(AUS, 'endpruefung-weg.pdf'); require('fs').writeFileSync(datei, Buffer.from(bytes));
    let txt = '';
    try { txt = require('child_process').execFileSync('pdftotext', ['-layout', datei, '-'], { encoding: 'utf8' }); } catch { txt = ''; }
    if (txt) {
      ok('PDF: Rücklage-Anteil W1 mit 300 / 1.000 MEA (Gesamt-MEA leer → Summe der Einheiten)', /Ihr Anteil \(300 \/ 1\.000 MEA\)/.test(txt), (txt.match(/Ihr Anteil \([^)]*\)/) ?? [])[0]);
      ok('PDF: Rücklage-Anteil W1: Anfang 3.000,00, Ende 3.084,00 (30 % von 10.000 / 10.280 laut Auszug)', /3\.000,00 €/.test(txt) && /3\.084,00 €/.test(txt));
      ok('PDF: Gesamtabrechnung mit Summenzeile der Einheiten (Kostenanteile 7.100,00)', /Summe\s+3\.600,00 €\s+3\.500,00 €\s+7\.100,00 €/.test(txt));
      ok('PDF: Erstattung W1 50,00 und W3 875,00', /Erstattung \(Abrechnungsspitze\)\s+50,00 €/.test(txt) && /Erstattung \(Abrechnungsspitze\)\s+875,00 €/.test(txt));
      ok('PDF: Reparatur W1 mit direktem Anteil 1.000,00 in eigener Zeile', /direkt Ihrer(\s+Einheit)?\s+1\.000,00 €\s+direkt\s+1\.000,00 €/.test(txt));
      ok('PDF: Schlüssel mit Anteil der Einheit („300 / 1.000 MEA“ statt nur „MEA“)', /300 \/ 1\.000 MEA\s+[\d.,]+ €/.test(txt) && /250 \/ 1\.000 MEA/.test(txt), (txt.match(/\d+ \/ 1\.000 MEA[^\n]*/) ?? [])[0]);
      ok('PDF: kein „NaN“, „undefined“ oder „Infinity“', !/NaN|undefined|Infinity/.test(txt));
    } else console.log('OK   PDF-Text nicht prüfbar (pdftotext fehlt)');
  }

  const nkWeg = await p.evaluate(async (o) => { const { nkBerechnen } = await import('/src/logic/nebenkosten.ts'); return (await nkBerechnen(o, 2025)).positionen.map((x) => x.nummer); }, w.o);
  ok('WEG vermietet: Nebenkosten des Mieters ohne die offene Rechnung (1245), wie in der Hausgeldabrechnung', !nkWeg.includes('1245') && nkWeg.includes('1250'), nkWeg.join(','));

  /* ---------- Verteilung: Personen bei zwei Eigentümern einer Einheit ---------- */
  const pers = await p.evaluate(async () => {
    const { verteilen } = await import('/src/logic/verteilung.ts');
    const einheiten = [{ id: 1, nummer: 'A', mea: 500 }, { id: 2, nummer: 'B', mea: 500 }];
    const n = (key, eid, personen, anteil) => ({ key, art: 'Eigentümer', einheit_id: eid, person_id: 1, name: key, von: '2025-01-01', bis: '2025-12-31', tage: 365, personen, anteil });
    const nutzer = [n('A1', 1, 2, 50), n('A2', 1, 2, 50), n('B', 2, 2, 100)];
    const r = verteilen(2025, einheiten, nutzer, [{ konto_id: 1, nummer: '1222', name: 'Müll', gruppe: '', umlagefaehig: true, hdl: false, hwl: false, betrag: 1000, schluessel: 'Personen' }], { verbrauch: {}, messdienst: {} });
    return Object.fromEntries(r.map((x) => [x.nutzer.key, x.summe]));
  });
  ok('Personen-Schlüssel: Einheit mit zwei Eigentümern (je 50 %) zählt ihre Personen nur einmal (A 500 = 250 + 250, B 500)', nah(pers.A1, 250) && nah(pers.A2, 250) && nah(pers.B, 500), JSON.stringify(pers));

  /* ---------- Mietverwaltung: Nebenkostenabrechnung ---------- */
  const nk = await p.evaluate(async () => {
    const { db, insert } = await import('/src/db/index.ts');
    const { sollStellen } = await import('/src/logic/soll.ts');
    const { nkBerechnen } = await import('/src/logic/nebenkosten.ts');
    const k = async (nr) => (await db.select('SELECT id FROM buchungskonten WHERE nummer = $1', [nr]))[0].id;
    const o = await insert('objekte', { verwaltungsart: 'Mietverwaltung', name: 'Prüfhaus Mietverwaltung', strasse: 'Ahornweg 3', plz: '50670', ort: 'Köln' });
    const e1 = await insert('einheiten', { objekt_id: o, nummer: 'E1', flaeche: 70 });
    const e2 = await insert('einheiten', { objekt_id: o, nummer: 'E2', flaeche: 30 });
    const max = await insert('personen', { rolle: 'Mieter', vorname: 'Max', nachname: 'Mahler' });
    const lisa = await insert('personen', { rolle: 'Mieter', vorname: 'Lisa', nachname: 'Lang' });
    await insert('mietvertraege', { einheit_id: e1, mieter_id: max, beginn: '2020-01-01', kaltmiete: 700, nk_vorauszahlung: 150, hk_vorauszahlung: 0, personenzahl: 2 });
    await insert('mietvertraege', { einheit_id: e2, mieter_id: lisa, beginn: '2025-04-01', kaltmiete: 400, nk_vorauszahlung: 80, hk_vorauszahlung: 0, personenzahl: 1 });
    await sollStellen('2025-12', { objektId: o, von: '2025-01' });
    const posten = await db.select(`SELECT s.* FROM sollstellungen s JOIN einheiten e ON e.id = s.einheit_id WHERE e.objekt_id = $1`, [o]);
    for (const s of posten) await insert('buchungen', { datum: s.faellig, objekt_id: o, einheit_id: s.einheit_id, sollstellung_id: s.id, betrag: s.betrag, text: s.art, buchungskonto_id: await k(s.art === 'NK' ? '1001' : '1000') });
    const bu = async (nr, betrag) => insert('buchungen', { datum: '2025-06-30', objekt_id: o, buchungskonto_id: await k(nr), betrag, text: nr });
    await bu('1250', -1000); await bu('1222', -730); await bu('1214', -365); await bu('1400', -600);
    const { erg } = await nkBerechnen(o, 2025);
    return erg.map((r) => ({ name: r.nutzer.name, art: r.nutzer.art, tage: r.nutzer.tage, summe: r.summe, vz: r.vz, saldo: r.saldo, z: Object.fromEntries(r.zeilen.map((z) => [z.pos.nummer, z.betrag])) }));
  });
  const m = nk.find((x) => x.name.includes('Mahler')), l = nk.find((x) => x.name.includes('Lang')), leer = nk.find((x) => x.art === 'Leerstand');
  // Max: Fläche 700 + Personen 730 × 730/1.005 = 530,25 + Einheiten 182,50 = 1.412,75; VZ 1.800 → Guthaben 387,25
  // Lisa (275 Tage): 300 × 275/365 = 226,03 + 730 × 275/1.005 = 199,75 + 182,50 × 275/365 = 137,50 = 563,28; VZ 9 × 80 = 720 → Guthaben 156,72
  ok('NK Mahler: 1250 700,00 · 1222 530,25 · 1214 182,50 · Verwalter nicht umgelegt', m && nah(m.z['1250'], 700) && nah(m.z['1222'], 530.25) && nah(m.z['1214'], 182.5) && m.z['1400'] === undefined, JSON.stringify(m?.z));
  ok('NK Mahler: Kosten 1.412,75, Vorauszahlung 1.800,00, Guthaben 387,25', m && nah(m.summe, 1412.75) && nah(m.vz, 1800) && nah(m.saldo, -387.25), m && `${m.summe} / ${m.vz} / ${m.saldo}`);
  ok('NK Lang: 275 Tage, Kosten 563,28, Vorauszahlung 720,00, Guthaben 156,72', l && l.tage === 275 && nah(l.summe, 563.28) && nah(l.vz, 720) && nah(l.saldo, -156.72), l && `${l.tage} / ${l.summe} / ${l.vz} / ${l.saldo}`);
  ok('NK Leerstand E2 (90 Tage): 73,97 + 0 + 45,00 = 118,97 trägt der Eigentümer', leer && leer.tage === 90 && nah(leer.summe, 118.97), leer && `${leer.tage} / ${leer.summe}`);
  ok('NK: alle umlagefähigen Kosten verteilt (2.095,00)', nah(nk.reduce((a, x) => a + x.summe, 0), 2095), nk.reduce((a, x) => a + x.summe, 0).toFixed(2));

  ok('Keine Fehler in der Konsole', errs.length === 0, errs.slice(0, 3).join(' | '));
  await b.close();
  process.exit(fehler ? 1 : 0);
})();
