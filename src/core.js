// Kernlogik: CSV-Parsing (ING/DKB/generisch), Kategorisierung, Abo-Erkennung, Auswertungen, Tipps.
// Reine Funktionen ohne DOM, damit sie in Node getestet werden können.
const Core = (() => {
  'use strict';

  // ---------- Hilfen ----------
  const norm = s => String(s || '').toUpperCase()
    .replace(/Ä/g, 'AE').replace(/Ö/g, 'OE').replace(/Ü/g, 'UE').replace(/ß/g, 'SS')
    .replace(/\s+/g, ' ').trim();
  const hnorm = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').replace(/^﻿/, '').trim();
  const round2 = n => Math.round(n * 100) / 100;

  function hash(str) { // FNV-1a, 2x32 Bit -> 16 Hex
    let h1 = 0x811c9dc5, h2 = 0x01000193 ^ 0x5bd1e995;
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
      h2 = Math.imul(h2 ^ c, 2246822519) >>> 0;
    }
    return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
  }

  function decodeBytes(bytes) {
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch (e) { text = new TextDecoder('windows-1252').decode(bytes); }
    return text.replace(/^﻿/, '');
  }

  function detectDelimiter(text) {
    const sample = text.split(/\r?\n/).slice(0, 30).join('\n');
    const count = ch => (sample.match(new RegExp('\\' + ch, 'g')) || []).length;
    const c = { ';': count(';'), ',': count(','), '\t': count('\t') };
    return Object.keys(c).sort((a, b) => c[b] - c[a])[0];
  }

  function parseCSV(text, delim) {
    const rows = []; let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
        else cell += ch;
      } else if (ch === '"') q = true;
      else if (ch === delim) { row.push(cell); cell = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); rows.push(row); row = []; cell = '';
      } else cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows.map(r => r.map(c => c.trim()));
  }

  function parseAmount(s) {
    if (s == null) return NaN;
    let t = String(s).replace(/[€\s ]|EUR/gi, '');
    let neg = false;
    if (/^-/.test(t) || /-$/.test(t)) neg = true;
    t = t.replace(/^[+-]|[+-]$/g, '');
    if (t.includes(',') && t.includes('.')) {
      if (t.lastIndexOf(',') > t.lastIndexOf('.')) t = t.replace(/\./g, '').replace(',', '.');
      else t = t.replace(/,/g, '');
    } else if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
    else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
    const n = parseFloat(t);
    return isNaN(n) ? NaN : (neg ? -n : n);
  }

  function parseDate(s) {
    s = String(s || '').trim();
    let m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{2,4})$/);
    if (m) {
      let y = +m[3]; if (y < 100) y += 2000;
      return `${y}-${String(m[2]).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
    }
    m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    return null;
  }

  // Datumsrechnung ohne Zeitzonenprobleme (UTC-Mittag)
  const toDay = iso => Math.round(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 864e5);
  const fromDay = d => new Date(d * 864e5).toISOString().slice(0, 10);
  const addDays = (iso, n) => fromDay(toDay(iso) + n);
  const daysInMonth = ym => new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).getUTCDate();
  const monthAdd = (ym, n) => { let y = +ym.slice(0, 4), m = +ym.slice(5, 7) - 1 + n; y += Math.floor(m / 12); m = ((m % 12) + 12) % 12; return `${y}-${String(m + 1).padStart(2, '0')}`; };

  // ---------- Spaltenerkennung ----------
  const FIELDS = {
    date: { exact: ['buchung', 'buchungsdatum', 'buchungstag', 'belegdatum', 'datum', 'booking date', 'date'], starts: ['buchungsdat'] },
    valuta: { exact: ['valuta', 'wertstellung', 'wertstellungsdatum', 'value date'], starts: ['wertstell'] },
    amount: { exact: ['betrag', 'betrag (€)', 'betrag (eur)', 'betrag in eur', 'umsatz', 'amount'], starts: ['betrag'] },
    payer: { exact: ['zahlungspflichtige*r', 'zahlungspflichtiger', 'zahlungspflichtige'], starts: ['zahlungspflicht'] },
    payee: { exact: ['zahlungsempfänger*in', 'zahlungsempfänger', 'zahlungsempfaenger*in', 'empfänger'], starts: ['zahlungsempf'] },
    counterparty: { exact: ['auftraggeber/empfänger', 'auftraggeber / empfänger', 'auftraggeber / begünstigter', 'auftraggeber/begünstigter', 'name', 'gegenpartei', 'empfänger/auftraggeber', 'beschreibung', 'payee'], starts: ['auftraggeber'] },
    purpose: { exact: ['verwendungszweck', 'buchungsdetails', 'purpose', 'reference'], starts: ['verwendungszw'] },
    type: { exact: ['buchungstext', 'umsatztyp', 'umsatzart', 'transaktionstyp'], starts: [] },
    iban: { exact: ['iban', 'kontonummer', 'kontonummer/iban', 'iban / kontonummer', 'gegenkonto'], starts: [] },
    creditor: { exact: ['gläubiger-id', 'glaeubiger-id', 'gläubiger id', 'gläubiger-identifikation'], starts: ['gläubiger'] },
    mandate: { exact: ['mandatsreferenz'], starts: ['mandat'] },
    status: { exact: ['status'], starts: [] },
  };

  function mapColumns(header) {
    const h = header.map(hnorm), map = {}, used = new Set();
    for (const pass of ['exact', 'starts']) {
      for (const [f, def] of Object.entries(FIELDS)) {
        if (map[f] != null) continue;
        for (let i = 0; i < h.length; i++) {
          if (used.has(i) || !h[i]) continue;
          const ok = pass === 'exact' ? def.exact.includes(h[i]) : def.starts.some(s => h[i].startsWith(s));
          if (ok) { map[f] = i; used.add(i); break; }
        }
      }
    }
    return map;
  }

  function findHeaderRow(rows) {
    for (let i = 0; i < Math.min(rows.length, 40); i++) {
      const m = mapColumns(rows[i]);
      if (m.date != null && m.amount != null) return i;
    }
    return -1;
  }

  function readPreamble(pre, header) {
    const meta = { bank: null, accountName: null, iban: null, balance: null, balanceDate: null, holder: null };
    const flat = pre.map(r => r.join(' ')).join(' | ');
    const ib = flat.replace(/ /g, '').match(/DE\d{20}/);
    if (ib) meta.iban = ib[0];
    for (const r of pre) {
      const k = hnorm(r[0]);
      if (k === 'bank' && r[1]) meta.bank = r[1];
      if (k === 'kontoname' && r[1]) meta.accountName = r[1];
      if (k === 'kunde' && r[1]) meta.holder = r[1];
      if (k === 'saldo' && r[1]) meta.balance = parseAmount(r[1]);
      if (k.startsWith('kontostand vom') && r[1]) {
        if (parseDate(r[1]) && r[2]) { meta.balance = parseAmount(r[2]); meta.balanceDate = parseDate(r[1]); continue; }
        meta.balance = parseAmount(r[1]);
        const d = k.match(/(\d{1,2}\.\d{1,2}\.\d{2,4})/); if (d) meta.balanceDate = parseDate(d[1]);
      }
      if (k.startsWith('zeitraum') && r[1]) { const d = r[1].match(/(\d{1,2}\.\d{1,2}\.\d{2,4})\s*$/); if (d) meta.balanceDate = meta.balanceDate || parseDate(d[1]); }
      if (!meta.accountName && r[1] && /^DE\d{20}$/.test(r[1].replace(/ /g, '')) && r[0] && !/iban/i.test(r[0])) meta.accountName = r[0];
    }
    const hs = header.map(hnorm);
    if (!meta.bank) {
      if (/\bING\b/.test(flat) || hs.includes('auftraggeber/empfänger')) meta.bank = 'ING';
      else if (/DKB/i.test(flat) || hs.some(x => x.startsWith('zahlungsempf')) || /kontostand vom/i.test(flat)) meta.bank = 'DKB';
    }
    return meta;
  }

  // Liest eine Bank-CSV. mapping optional (für manuelle Zuordnung).
  function parseBankCSV(text, filename = '', manual = null) {
    const delim = detectDelimiter(text);
    const rows = parseCSV(text, delim).filter(r => r.some(c => c !== ''));
    let hi = manual ? manual.headerRow : findHeaderRow(rows);
    if (hi < 0) {
      // Kandidat: erste Zeile mit >= 4 Spalten
      const guess = rows.findIndex(r => r.length >= 4);
      return { ok: false, reason: 'Spalten für Datum und Betrag nicht erkannt.', rows, headerRow: guess < 0 ? 0 : guess, header: rows[guess] || [] };
    }
    const header = rows[hi];
    const map = manual ? manual.map : mapColumns(header);
    const meta = readPreamble(rows.slice(0, hi), header);
    if (!meta.bank && /ing/i.test(filename)) meta.bank = 'ING';
    if (!meta.bank && /dkb/i.test(filename)) meta.bank = 'DKB';
    if (!meta.iban) { const f = filename.replace(/ /g, '').match(/DE\d{20}/); if (f) meta.iban = f[0]; }

    const out = []; let pending = 0, bad = 0;
    for (const r of rows.slice(hi + 1)) {
      const g = k => (map[k] != null ? (r[map[k]] || '') : '');
      const date = parseDate(g('date')) || parseDate(g('valuta'));
      const amount = parseAmount(g('amount'));
      if (!date || isNaN(amount)) { bad++; continue; }
      if (/vorgemerkt|pending/i.test(g('status'))) { pending++; continue; }
      let cp = g('counterparty');
      if (map.payer != null || map.payee != null) {
        cp = amount < 0 ? (g('payee') || g('payer')) : (g('payer') || g('payee'));
        if (!cp) cp = g('counterparty');
      }
      out.push({
        date, valuta: parseDate(g('valuta')) || date, amount: round2(amount),
        counterparty: cp.replace(/\s+/g, ' ').trim(), purpose: g('purpose').replace(/\s+/g, ' ').trim(),
        type: g('type'), iban: g('iban').replace(/ /g, ''), creditorId: g('creditor'), mandate: g('mandate'),
      });
    }
    return { ok: true, ...meta, header, map, headerRow: hi, transactions: out, pending, bad, delim };
  }

  // IDs: stabil bei erneutem Import überlappender Zeiträume
  function assignIds(accountId, list) {
    const seen = {};
    for (const t of list) {
      const base = hash([accountId, t.date, t.amount.toFixed(2), norm(t.counterparty), norm(t.purpose)].join('|'));
      seen[base] = (seen[base] || 0) + 1;
      t.id = base + '-' + seen[base];
      t.accountId = accountId;
    }
    return list;
  }

  // ---------- Kategorien ----------
  const CATEGORIES = [
    { id: 'wohnen', name: 'Miete & Wohnen', kind: 'out', color: '#7a4b2a' },
    { id: 'energie', name: 'Energie & Nebenkosten', kind: 'out', color: '#c98a00' },
    { id: 'telekom', name: 'Handy & Internet', kind: 'out', color: '#2f6fb3' },
    { id: 'versicherung', name: 'Versicherungen', kind: 'out', color: '#4b5d73' },
    { id: 'lebensmittel', name: 'Lebensmittel', kind: 'out', color: '#3c8d3a' },
    { id: 'restaurant', name: 'Essen gehen & Lieferdienste', kind: 'out', color: '#d4572a' },
    { id: 'mobilitaet', name: 'Mobilität', kind: 'out', color: '#1f8a8a' },
    { id: 'abos', name: 'Abos & Software', kind: 'out', color: '#8e3fb5' },
    { id: 'shopping', name: 'Shopping', kind: 'out', color: '#c23b6b' },
    { id: 'haushalt', name: 'Haushalt, Garten & Tier', kind: 'out', color: '#6d8f3a' },
    { id: 'drogerie', name: 'Drogerie & Gesundheit', kind: 'out', color: '#5a9bd4' },
    { id: 'freizeit', name: 'Freizeit & Sport', kind: 'out', color: '#e08a3c' },
    { id: 'reisen', name: 'Reisen', kind: 'out', color: '#16799c' },
    { id: 'bildung', name: 'Bildung', kind: 'out', color: '#6b6bd6' },
    { id: 'abgaben', name: 'Steuern & Abgaben', kind: 'out', color: '#666666' },
    { id: 'gebuehren', name: 'Bankgebühren & Zinsen', kind: 'out', color: '#ff4a1c' },
    { id: 'bargeld', name: 'Bargeld', kind: 'out', color: '#8a8a5a' },
    { id: 'sparen', name: 'Sparen & Investieren', kind: 'out', color: '#0b6e4f' },
    { id: 'spenden', name: 'Spenden & Geschenke', kind: 'out', color: '#b0735a' },
    { id: 'sonstiges', name: 'Sonstiges', kind: 'out', color: '#9a9a9a' },
    { id: 'gehalt', name: 'Gehalt', kind: 'in', color: '#0b7a4b' },
    { id: 'erstattung', name: 'Erstattungen', kind: 'in', color: '#3aa17e' },
    { id: 'einnahmen', name: 'Sonstige Einnahmen', kind: 'in', color: '#5fb89a' },
    { id: 'umbuchung', name: 'Umbuchung (eigene Konten)', kind: 'transfer', color: '#b5b5b5' },
  ];

  // sign: 1 = nur Eingänge, -1 = nur Ausgänge. Reihenfolge = Priorität.
  const R = (c, re, sign = 0) => ({ c, re, sign });
  const RULES = [
    R('umbuchung', /UMBUCHUNG|UEBERTRAG AUF|EIGENE KONTEN|EXTRA-KONTO|EXTRAKONTO|TAGESGELDKONTO/),
    R('gehalt', /GEHALT|\bLOHN\b|BEZUEGE|ENTGELTABRECHNUNG|VERGUETUNG|AUSBILDUNGSVERGUETUNG|STUDIENVERGUETUNG/, 1),
    R('erstattung', /ERSTATTUNG|RUECKZAHLUNG|RUECKUEBERWEISUNG|REFUND|STORNO|RUECKBUCHUNG|RETOURE/, 1),
    R('gebuehren', /KONTOFUEHRUNG|ENTGELT|GEBUEHR|AUSLANDSEINSATZ|SOLLZINS|UEBERZIEHUNG|DISPOZINS|KARTENPREIS|JAHRESPREIS/, -1),
    R('telekom', /TELEKOM|VODAFONE|\bO2\b|TELEFONICA|1&1|1UND1|CONGSTAR|FREENET|DRILLISCH|ALDI ?TALK|FRAENK|NETCOLOGNE|PYUR|GLASFASER|BLAU\.DE|WINSIM|SIMYO|KLARMOBIL/),
    R('mobilitaet', /ENBW MOBILITY|IONITY|SUPERCHARGER|\bSHELL\b|\bARAL\b|\bESSO\b|\bJET\b|TOTALENERGIES|\bAVIA\b|\bAGIP\b|TANKSTELLE|DB VERTRIEB|DEUTSCHE BAHN|DB FERNVERKEHR|BAHN\.DE|\bRNV\b|\bVRN\b|DEUTSCHLANDTICKET|D-TICKET|FLIXBUS|FLIXTRAIN|\bUBER\b(?! ?\*?EATS)|\bBOLT\b|FREENOW|FREE NOW|SHARE NOW|\bMILES\b|\bTIER\b|\bLIME\b|\bVOI\b|EASYPARK|PAYBYPHONE|PARKHAUS|PARKEN|APCOA|CONTIPARK|\bADAC\b|A\.T\.U|WERKSTATT|KFZ-WERK|AUTOHAUS/),
    R('abgaben', /FINANZAMT|BUNDESKASSE|BEITRAGSSERVICE|RUNDFUNK|ARD ZDF|STADTKASSE|BUSSGELD|KFZ-STEUER|GEMEINDEKASSE/),
    R('energie', /STADTWERKE|\bSTROM|ERDGAS|\bENBW\b|\bE\.?ON\b|VATTENFALL|\bMVV\b|TIBBER|OCTOPUS|OSTROM|LICHTBLICK|NATURSTROM|ENERGIE|NEBENKOSTEN|HEIZKOSTEN|WASSERVERSORG|TECHEM|ISTA\b|MINOL/),
    R('wohnen', /MIETE|HAUSVERWALTUNG|WOHNUNGSBAU|VONOVIA|LEG WOHNEN|WOHNUNGSGESELLSCHAFT|GBG\b|IMMOBILIEN|WEG-/),
    R('versicherung', /VERSICHERUNG|ALLIANZ|\bHUK\b|HUK-COBURG|\bAXA\b|\bERGO\b|\bDEVK\b|GENERALI|R\+V|HANSEMERKUR|DEBEKA|\bWGV\b|COSMOS ?DIREKT|GETSAFE|BARMENIA|SIGNAL IDUNA|HAFTPFLICHT|ZURICH|GOTHAER|WUERTTEMBERGISCHE|LVM\b|PROVINZIAL|ARAG\b|ROLAND RECHTS/),
    R('abos', /NETFLIX|SPOTIFY|DISNEY|PRIME VIDEO|AMAZON PRIME|PRIMEVIDEO|AMZN PRIME|APPLE\.COM\/BILL|APPLE SERVICES|ITUNES|ICLOUD|YOUTUBE|GOOGLE ?\*?PLAY|GOOGLE ONE|GOOGLE \*GOOGLE|\bDAZN\b|SKY DEUTSCHLAND|\bWOW\b|AUDIBLE|OPENAI|CHATGPT|ANTHROPIC|CLAUDE\.AI|MICROSOFT|MSBILL|ADOBE|NOTION|DROPBOX|PATREON|TWITCH|PLAYSTATION|SONY INTERACTIVE|XBOX|NINTENDO|\bJOYN\b|RTL\+|RTL PLUS|PARAMOUNT|CRUNCHYROLL|DEEZER|TIDAL|LINKEDIN|DUOLINGO|CANVA|MIDJOURNEY|GITHUB|PERPLEXITY|READLY|BLINKIST|KINDLE UNLIMITED|STORYTEL|NORDVPN|EXPRESSVPN|PROTON|1PASSWORD|BITWARDEN/),
    R('restaurant', /LIEFERANDO|\bWOLT\b|UBER ?\*?EATS|TOO GOOD TO GO|MCDONALD|MC DONALD|BURGER|\bKFC\b|SUBWAY|STARBUCKS|VAPIANO|DOMINO|PIZZ|RESTAURANT|RISTORANTE|TRATTORIA|OSTERIA|TAVERN|TAVERNA|BRASSERIE|BISTRO|\bDINER\b|STEAKHOUSE|GRILL|RAMEN|\bPHO\b|\bTHAI\b|SUSHI|DOENER|KEBAB|KEBAP|FALAFEL|IMBISS|SNACK|KANTINE|MENSA|CANTEEN|\bCAFE|CAFFE|KAFFEE|COFFEE|ESPRESSO|ROESTEREI|EISCAFE|EISDIELE|GELATO|BAECKER|BACKSTUBE|BACKHAUS|BACKSHOP|BACKWERK|BACKFACTORY|KONDITOREI|PATISSERIE|\bKAMPS\b|DITSCH|LE CROBAG|\bBROT|\bBAR\b|\bPUB\b|KNEIPE|GASTHAUS|GASTHOF|WIRTSHAUS|BRAUEREI|BRAUHAUS|BIERGARTEN|WEINSTUBE|GASTRO|KUECHE|DEAN ?& ?DAVID|NORDSEE|FIVE GUYS|PETER PANE|BLOCK HOUSE|COFFEE FELLOWS|BALZAC|TIM HORTONS|HANS IM GLUECK|L'OSTERIA|POKE|BOWL|NOODLE|WOK|TACO|BURRITO|DELI\b/),
    R('lebensmittel', /\bREWE\b|\bEDEKA\b|\bALDI\b|\bLIDL\b|KAUFLAND|\bNETTO\b|\bPENNY\b|\bNORMA\b|\bTEGUT\b|\bGLOBUS\b|MARKTKAUF|ALNATURA|DENNS|BIOMARKT|BIO COMPANY|VOLLCORNER|\bFLINK\b|PICNIC|KNUSPR|\bGETIR\b|FLASCHENPOST|SUPERMARKT|\bHIT\b|E CENTER|E-CENTER|NAH ?(UND|&) ?GUT|ASIA ?MARKT|ASIA SHOP|ORIENT|METZGER|FLEISCHEREI|FISCHHANDEL|WOCHENMARKT|HOFLADEN|OBST|GEMUESE|GETRAENKE|TRINKGUT|KIOSK|SPAETI|LEBENSMITTEL/),
    R('drogerie', /DM-DROGERIE|DM DROGERIE|\bDM\b|DM FIL|ROSSMANN|MUELLER HANDELS|MUELLER DROGERIE|BUDNI|APOTHEKE|DOCMORRIS|SHOP APOTHEKE|\bARZT|PRAXIS|ZAHNARZT|OPTIK|FIELMANN|APOLLO OPTIK|PHYSIO|KLINIK|LABOR/),
    R('reisen', /BOOKING\.COM|BOOKING\b|AIRBNB|AGODA|HOSTELWORLD|EXPEDIA|OPODO|CHECK24 REISE|TRIVAGO|\bHRS\b|GETYOURGUIDE|VIATOR|LUFTHANSA|EUROWINGS|RYANAIR|EASYJET|CONDOR|WIZZ|AIR FRANCE|\bKLM\b|TURKISH AIRLINES|PEGASUS|VUELING|\bHOTEL|HOSTEL|PENSION|RESORT|FERIENWOHNUNG|FEWO|CAMPING|MARRIOTT|HILTON|\bIBIS\b|MOTEL ONE|PREMIER INN|B&B HOTEL|MEININGER|ACCOR|\bNH\b|HYATT|RADISSON|\bTUI\b|FLUGHAFEN|AIRPORT|DUTY FREE|ROAMING/),
    R('freizeit', /\bFITX\b|MCFIT|FITNESS|URBAN SPORTS|CLEVER FIT|JOHN REED|EASYFIT|\bGYM\b|KINO|CINEMA|CINEMAXX|CINESTAR|\bUCI\b|EVENTIM|TICKETMASTER|RESERVIX|TICKET|STEAMGAMES|STEAM PURCHASE|BOULDER|KLETTER|SCHWIMMBAD|HALLENBAD|FREIBAD|THERME|SAUNA|BOWLING|MINIGOLF|ESCAPE|LASERTAG|TRAMPOLIN|FREIZEITPARK|EUROPA-PARK|EUROPAPARK|HOLIDAY PARK|MUSEUM|\bZOO\b|THEATER|KONZERT|FESTIVAL|CLUB\b|VEREIN|SPORTVEREIN|GOLF|TENNIS|PADEL|SKI|BADMINTON/),
    R('bildung', /\bDHBW\b|UNIVERSITAET|HOCHSCHULE|STUDIERENDENWERK|SEMESTERBEITRAG|UDEMY|COURSERA|LINKEDIN LEARNING|SPRACHSCHULE|VOLKSHOCHSCHULE|\bVHS\b|BUCHHANDLUNG|THALIA/),
    R('sparen', /TRADE REPUBLIC|SCALABLE|WERTPAPIER|SPARPLAN|DIREKT-DEPOT|DEPOTUEBERTRAG|\bETF\b|COMDIRECT|CONSORSBANK|FLATEX|JUSTTRADE|BAUSPAR|BITPANDA|COINBASE|KRAKEN/),
    R('haushalt', /\bIKEA\b|HORNBACH|\bOBI\b|BAUHAUS|\bTOOM\b|HAGEBAU|GLOBUS BAUMARKT|BAUMARKT|JYSK|DAENISCHES BETTENLAGER|XXXLUTZ|\bPOCO\b|\bROLLER\b|MOEMAX|HOME24|WESTWING|BUTLERS|\bDEPOT\b|BLUME|FLORIST|FLEUROP|GAERTNEREI|GARTENCENTER|DEHNER|PFLANZ|BAUMSCHULE|ZOOPLUS|FRESSNAPF|FRESSNAPF|ZOOFACHHANDEL|HAUSHALT|EISENWAREN|SCHLUESSELDIENST|REINIGUNG|WAESCHEREI/),
    R('shopping', /AMAZON|AMZN|ZALANDO|\bOTTO\b|H&M|H & M|\bZARA\b|PRIMARK|MEDIAMARKT|MEDIA MARKT|SATURN|\bEBAY\b|\bETSY\b|VINTED|KLEINANZEIGEN|ABOUT YOU|DECATHLON|TK MAXX|C&A|DOUGLAS|APPLE STORE|\bNIKE\b|ADIDAS|SHEIN|\bTEMU\b|ALIEXPRESS|CYBERPORT|NOTEBOOKSBILLIGER|CONRAD|EURONICS|\bEXPERT\b|GRAVIS|GALERIA|TCHIBO|KLARNA|SNIPES|FOOT ?LOCKER|SPORTSCHECK|ENGELHORN|BREUNINGER|RITUALS|PANDORA|\bNKD\b|TAKKO|DEICHMANN|PEEK|UNIQLO|\bCOS\b|MANGO|BERSHKA|PULL ?& ?BEAR|ESPRIT|S\.OLIVER|TOM TAILOR|URBAN OUTFITTERS|JACK ?& ?JONES|\bONLY\b|HUGENDUBEL|SMYTHS|TOYS|\bKIK\b|WOOLWORTH|TEDI|\bACTION\b|PEPCO|NANU|FLYING TIGER|SOSTRENE/),
    R('bargeld', /GELDAUTOMAT|BARGELD|\bATM\b|\bGAA\b|AUSZAHLUNG/, -1),
    R('spenden', /SPENDE|UNICEF|AERZTE OHNE GRENZEN|WWF|GREENPEACE|CARITAS|DIAKONIE|BETTERPLACE|GOFUNDME|DRK\b|ROTES KREUZ/, -1),
  ];

  const STREAMING = /NETFLIX|SPOTIFY|DISNEY|PRIME|DAZN|SKY|\bWOW\b|JOYN|RTL|PARAMOUNT|CRUNCHYROLL|DEEZER|TIDAL|YOUTUBE|APPLE/;

  function merchantKey(t) {
    let n = norm(t.counterparty);
    // PayPal/Klarna: echten Händler aus dem Verwendungszweck ziehen
    if (/PAYPAL|KLARNA/.test(n)) {
      const p = norm(t.purpose);
      const m = p.match(/EINKAUF BEI ([A-Z0-9&.\- ]{2,40})/) || p.match(/^[\d.\s/]*([A-Z][A-Z0-9&.\- ]{2,30})/);
      if (m) n = m[1];
    }
    n = n.replace(/^(VISA|MASTERCARD|MC|DEBITK\.?\s*\d*|KARTENZAHLUNG|LASTSCHRIFT|SUMUP|SQ|ZETTLE_?|IZ|CRV|NYX|POS)\s*\*?\s*/, '').replace(/^(VISA|SUMUP|SQ|ZETTLE_?|IZ)\s*\*?\s*/, '');
    n = n.replace(/\b(SAGT DANKE|GMBH|AG|SE|KG|OHG|CO|EU|DEUTSCHLAND|GERMANY|INC|LTD|S\.A\.R\.L|SARL|B\.V|BV)\b\.?/g, ' ')
      .replace(/\b\d{3,}\b/g, ' ').replace(/[^A-Z0-9&+ ]/g, ' ').replace(/\s+/g, ' ').trim();
    return n.split(' ').slice(0, 3).join(' ') || norm(t.purpose).slice(0, 20) || 'UNBEKANNT';
  }

  // state: { rules:[{match,cat}], ownIbans:Set, holders:[] }
  function autoCategory(t, ctx = {}) {
    if (t.iban && ctx.ownIbans && ctx.ownIbans.has(t.iban)) return 'umbuchung';
    const mk = merchantKey(t);
    if (ctx.rules) for (const r of ctx.rules) if (r.match && mk.includes(r.match) && (!r.sign || r.sign === Math.sign(t.amount))) return r.cat;
    if (ctx.holders && ctx.holders.length) {
      const cp = norm(t.counterparty);
      if (ctx.holders.some(h => h && cp === h)) return 'umbuchung';
    }
    const text = norm(t.counterparty + ' ' + t.purpose + ' ' + t.type);
    for (const r of RULES) {
      if (r.sign === 1 && t.amount <= 0) continue;
      if (r.sign === -1 && t.amount >= 0) continue;
      if (r.re.test(text)) {
        const cat = CATEGORIES.find(c => c.id === r.c);
        // Eingang, der zu einer Ausgaben-Kategorie passt (Rückzahlung, Anteil an Miete, Retoure):
        // wird mit dieser Ausgabe verrechnet statt als Einnahme gezählt.
        return r.c;
      }
    }
    return t.amount > 0 ? 'einnahmen' : 'sonstiges';
  }

  // ---------- Auswertungen ----------
  function kindOf(catId, cats) { const c = cats.find(x => x.id === catId); return c ? c.kind : 'out'; }

  // ---------- Budgetmonat (Gehaltszyklus) ----------
  // START = 1: Kalendermonat. START = 26: Umsätze ab dem 26. zählen zum Folgemonat.
  // Gehalt zählt schon bis zu 7 Tage vor dem Stichtag zum Folgemonat (Wochenende/Feiertage, Dezember).
  let START = 1;
  const pad2 = n => String(n).padStart(2, '0');
  const setMonthStart = n => { START = Math.min(28, Math.max(1, (n | 0) || 1)); };
  function budgetMonth(iso, isSalary) {
    const ym = iso.slice(0, 7); if (START <= 1) return ym;
    const thr = isSalary ? Math.max(2, START - 7) : START;
    return +iso.slice(8, 10) >= thr ? monthAdd(ym, 1) : ym;
  }
  const bmOf = t => budgetMonth(t.date, t.cat === 'gehalt' && t.amount > 0);
  function period(ym) {
    if (START <= 1) return { start: ym + '-01', end: ym + '-' + pad2(daysInMonth(ym)) };
    return { start: `${monthAdd(ym, -1)}-${pad2(START)}`, end: `${ym}-${pad2(START - 1)}` };
  }

  // Ausgaben-Kategorie: Abgang erhöht, Eingang verringert die Ausgabe (Verrechnung, z. B. Anteil an Miete).
  // Einnahmen-Kategorie: zählt nur, wenn counts !== false; offset = wird von den Ausgaben abgezogen.
  function monthStats(txs, ym, cats) {
    let income = 0, expense = 0; const byCat = {}, byIn = {}, cm = {};
    for (const c of cats) cm[c.id] = c;
    for (const t of txs) {
      if (t.ignored || bmOf(t) !== ym) continue;
      const c = cm[t.cat] || { kind: 'out' };
      if (c.kind === 'transfer' || c.counts === false) continue;
      if (c.kind === 'out' || c.offset) { expense -= t.amount; if (c.kind === 'out') byCat[t.cat] = (byCat[t.cat] || 0) - t.amount; continue; }
      income += t.amount; byIn[t.cat] = (byIn[t.cat] || 0) + t.amount;
    }
    return { income: round2(income), expense: round2(expense), net: round2(income - expense), byCat, byIn };
  }

  function monthsRange(txs) {
    if (!txs.length) return [];
    let min = bmOf(txs[0]), max = min;
    for (const t of txs) { const b = bmOf(t); if (b < min) min = b; if (b > max) max = b; }
    const out = []; let m = min;
    while (m <= max) { out.push(m); m = monthAdd(m, 1); }
    return out;
  }

  function latestDate(txs) { let m = ''; for (const t of txs) if (t.date > m) m = t.date; return m; }

  // Monat gilt als vollständig, wenn die Daten bis mind. Tag 25 bzw. über das Monatsende reichen
  function completeMonths(txs) {
    const last = latestDate(txs); if (!last) return [];
    return monthsRange(txs).filter(m => toDay(last) >= toDay(period(m).end) - 2);
  }

  // ---------- Wiederkehrende Zahlungen ----------
  const PERIODS = [
    { id: 'woche', label: 'wöchentlich', days: 7, tol: 2 },
    { id: 'monat', label: 'monatlich', days: 30.44, tol: 5 },
    { id: 'quartal', label: 'vierteljährlich', days: 91.3, tol: 10 },
    { id: 'halbjahr', label: 'halbjährlich', days: 182.6, tol: 15 },
    { id: 'jahr', label: 'jährlich', days: 365.25, tol: 20 },
  ];

  const CONTRACT_CATS = new Set(['wohnen', 'energie', 'telekom', 'versicherung', 'abos', 'freizeit', 'abgaben', 'sparen', 'gehalt', 'bildung', 'mobilitaet', 'gebuehren', 'spenden', 'einnahmen']);
  function median(a) { const s = [...a].sort((x, y) => x - y), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0; }

  function detectRecurring(txs, cats, refDate) {
    refDate = refDate || latestDate(txs);
    const groups = {};
    for (const t of txs) {
      if (t.ignored || kindOf(t.cat, cats) === 'transfer') continue;
      if (t.cat === 'bargeld') continue;
      const sign = t.amount < 0 ? 'out' : 'in';
      const key = sign + '|' + (t.creditorId ? 'C:' + t.creditorId + (t.mandate ? '/' + t.mandate : '') : 'M:' + merchantKey(t));
      (groups[key] = groups[key] || []).push(t);
    }
    const res = [];
    for (const [gkey, list] of Object.entries(groups)) {
      if (list.length < 2) continue;
      // nach Betrag clustern (Preiserhöhungen bis 25 % bleiben im Cluster)
      const byAmt = [...list].sort((a, b) => Math.abs(a.amount) - Math.abs(b.amount));
      const clusters = [];
      for (const t of byAmt) {
        const c = clusters[clusters.length - 1];
        if (c && Math.abs(t.amount) <= Math.abs(c[0].amount) * 1.25 + 0.5) c.push(t); else clusters.push([t]);
      }
      clusters.forEach((cl, ci) => {
        if (cl.length < 2) return;
        cl.sort((a, b) => a.date.localeCompare(b.date));
        // mehrere Buchungen am selben Tag zusammenfassen
        const days = [...new Set(cl.map(t => toDay(t.date)))];
        if (days.length < 2) return;
        const iv = []; for (let i = 1; i < days.length; i++) iv.push(days[i] - days[i - 1]);
        const med = median(iv);
        const p = PERIODS.find(p => Math.abs(med - p.days) <= p.tol);
        if (!p) return;
        const fit = iv.filter(d => Math.abs(d - p.days) <= p.tol * 1.6).length / iv.length;
        const amts = cl.map(t => Math.abs(t.amount));
        const mean = amts.reduce((a, b) => a + b, 0) / amts.length;
        const sd = Math.sqrt(amts.reduce((a, b) => a + (b - mean) ** 2, 0) / amts.length);
        const contract = cl.some(t => t.creditorId);
        const cv = sd / mean;
        const catGuess = cl[cl.length - 1].cat;
        // Händler mit wechselnden Einkäufen nur bei (fast) identischem Betrag als Vertrag werten
        const limit = contract ? 0.35 : CONTRACT_CATS.has(catGuess) ? 0.15 : 0.02;
        if (cv > limit) return;
        const trusted = contract || CONTRACT_CATS.has(catGuess);
        const minCount = (p.id === 'jahr' || p.id === 'halbjahr') && trusted ? 2 : 3;
        if (days.length < minCount || fit < 0.7) return;
        if (p.id === 'woche' && !contract && mean < 15) return; // wöchentl. Kleinkram = kein Vertrag
        const last = cl[cl.length - 1], prev = cl[cl.length - 2];
        const lastAmt = Math.abs(last.amount), prevAmt = Math.abs(prev.amount);
        const gap = toDay(refDate) - toDay(last.date);
        const catCount = {}; cl.forEach(t => catCount[t.cat] = (catCount[t.cat] || 0) + 1);
        const cat = Object.keys(catCount).sort((a, b) => catCount[b] - catCount[a])[0];
        let priceChange = null;
        if (Math.abs(lastAmt - prevAmt) > Math.max(0.05, prevAmt * 0.01)) {
          // Erhöhung nur melden, wenn die Mehrheit davor beim alten Preis lag
          priceChange = { from: round2(prevAmt), to: round2(lastAmt), date: last.date };
        }
        res.push({
          key: gkey + '#' + ci, name: last.counterparty || merchantKey(last), merchant: merchantKey(last),
          income: last.amount > 0, cat, period: p.id, periodLabel: p.label, periodDays: p.days,
          count: cl.length, lastDate: last.date, firstDate: cl[0].date, lastAmount: round2(lastAmt),
          avgAmount: round2(mean), monthly: round2(lastAmt * 30.44 / p.days),
          nextDate: addDays(last.date, Math.round(p.days)), active: gap <= p.days * 1.5 + 5,
          priceChange, txIds: cl.map(t => t.id),
        });
      });
    }
    return res.sort((a, b) => b.monthly - a.monthly);
  }

  // ---------- Tipps ----------
  const eur = n => (Math.round(n * 100) / 100).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
  const eur0 = n => Math.round(n).toLocaleString('de-DE') + ' €';
  const dmy = iso => iso ? iso.slice(8, 10) + '.' + iso.slice(5, 7) + '.' + iso.slice(0, 4) : '';

  function buildTips({ txs, cats, budgets, recurring, today }) {
    const tips = [], last = latestDate(txs);
    if (!last) return tips;
    today = today || last;
    const catName = id => (cats.find(c => c.id === id) || { name: id }).name;
    const full = completeMonths(txs);
    const last3 = full.slice(-3);
    const curYm = budgetMonth(last, false), curP = period(curYm);

    // 1. Fixkosten & Abos
    const activeOut = recurring.filter(r => r.active && !r.income);
    const fix = activeOut.reduce((a, r) => a + r.monthly, 0);
    const avgIncome = last3.length ? last3.reduce((a, m) => a + monthStats(txs, m, cats).income, 0) / last3.length : 0;
    if (activeOut.length) {
      tips.push({ id: 'fix', level: 'info', title: `${eur0(fix)} Fixkosten pro Monat`,
        text: `${activeOut.length} wiederkehrende Zahlungen erkannt` + (avgIncome > 0 ? `, das sind ${Math.round(fix / avgIncome * 100)} % deines Ø Einkommens der letzten ${last3.length} vollen Monate.` : '.') + ` Hochgerechnet ${eur0(fix * 12)} pro Jahr.`, amount: fix, link: 'vertraege' });
    }
    const abos = activeOut.filter(r => r.cat === 'abos');
    if (abos.length) {
      const s = abos.reduce((a, r) => a + r.monthly, 0);
      tips.push({ id: 'abos', level: abos.length >= 4 ? 'warn' : 'info', title: `${abos.length} Abos kosten ${eur(s)} im Monat`,
        text: `Pro Jahr ${eur0(s * 12)}: ` + abos.slice(0, 6).map(r => `${r.name} (${eur(r.monthly)})`).join(', ') + '. Geh die Liste durch: Welches hast du in den letzten 30 Tagen wirklich genutzt?', amount: s * 12, link: 'vertraege' });
    }
    const streams = abos.filter(r => STREAMING.test(r.merchant));
    if (streams.length >= 2) {
      const s = streams.reduce((a, r) => a + r.monthly, 0);
      tips.push({ id: 'stream', level: 'warn', title: `${streams.length} Streaming-Dienste gleichzeitig`,
        text: `${streams.map(r => r.name).join(', ')} kosten zusammen ${eur(s)}/Monat. Wer abwechselnd nur einen Dienst bucht und monatlich wechselt, zahlt nur einen davon.`, amount: s });
    }
    // 2. Preiserhöhungen (letzte 6 Monate)
    for (const r of recurring) {
      if (!r.active || r.income || !r.priceChange || r.priceChange.to <= r.priceChange.from) continue;
      if (toDay(last) - toDay(r.priceChange.date) > 183) continue;
      const diff = (r.priceChange.to - r.priceChange.from) * 12 * 30.44 / r.periodDays;
      tips.push({ id: 'price-' + r.key, level: 'warn', title: `Preiserhöhung: ${r.name}`,
        text: `Seit ${dmy(r.priceChange.date)}: ${eur(r.priceChange.from)} → ${eur(r.priceChange.to)} (${r.periodLabel}). Mehrkosten ${eur(diff)} pro Jahr. Preiserhöhungen begründen oft ein Sonderkündigungsrecht. Prüf deinen Vertrag.`, amount: diff });
    }
    // 3. Bald fällige Jahres-/Quartalszahlungen
    for (const r of recurring) {
      if (!r.active || r.income || !['jahr', 'halbjahr', 'quartal'].includes(r.period)) continue;
      const d = toDay(r.nextDate) - toDay(today);
      if (d >= -3 && d <= 45) tips.push({ id: 'due-' + r.key, level: 'info', title: `Bald fällig: ${r.name}`,
        text: `Voraussichtlich am ${dmy(r.nextDate)} ca. ${eur(r.lastAmount)} (${r.periodLabel}). Falls du kündigen willst, jetzt die Kündigungsfrist prüfen.`, amount: r.lastAmount });
    }
    // 4. Budgets (aktueller Monat)
    const cur = monthStats(txs, curYm, cats);
    const dayRef = toDay(last) - toDay(curP.start) + 1, dim = toDay(curP.end) - toDay(curP.start) + 1;
    for (const [cid, b] of Object.entries(budgets || {})) {
      if (!b) continue;
      const spent = cur.byCat[cid] || 0, proj = spent / Math.max(dayRef, 1) * dim;
      if (spent > b) tips.push({ id: 'bud-' + cid, level: 'warn', title: `Budget überschritten: ${catName(cid)}`, text: `${eur(spent)} von ${eur(b)} ausgegeben (+${eur(spent - b)}), Stand ${dmy(last)}.`, amount: spent - b, link: 'budgets' });
      else if (dayRef < dim - 2 && proj > b * 1.1 && spent > b * 0.4) tips.push({ id: 'budp-' + cid, level: 'warn', title: `${catName(cid)}: Budget wird knapp`, text: `Bisher ${eur(spent)} von ${eur(b)}. Bei gleichem Tempo landest du bei ca. ${eur0(proj)} zum Monatsende.`, amount: proj - b, link: 'budgets' });
    }
    // 5. Ausreißer: letzter voller Monat vs. Ø der 3 davor
    if (full.length >= 4) {
      const m = full[full.length - 1], prev = full.slice(-4, -1);
      const cs = monthStats(txs, m, cats);
      const avg = {}; prev.forEach(p => { const s = monthStats(txs, p, cats); for (const [c, v] of Object.entries(s.byCat)) avg[c] = (avg[c] || 0) + v / prev.length; });
      for (const [c, v] of Object.entries(cs.byCat)) {
        const a = avg[c] || 0;
        if (v - a > 40 && v > a * 1.3 && !['sparen'].includes(c)) tips.push({ id: 'out-' + c, level: 'info', title: `${catName(c)} ungewöhnlich hoch`,
          text: `${monthName(m)}: ${eur(v)}, sonst Ø ${eur(a)} (${monthName(prev[0])}–${monthName(prev[2])}). Das sind ${eur(v - a)} mehr.`, amount: v - a });
      }
    }
    // 6. Gebühren & Zinsen (12 Monate)
    const from12 = addDays(last, -365);
    const fees = txs.filter(t => !t.ignored && t.cat === 'gebuehren' && t.date > from12);
    if (fees.length) {
      const s = -fees.reduce((a, t) => a + t.amount, 0);
      tips.push({ id: 'fees', level: 'warn', title: `${eur(s)} Bankgebühren & Zinsen in 12 Monaten`,
        text: `${fees.length} Buchungen, z. B. ${[...new Set(fees.map(t => t.purpose || t.type || t.counterparty))].slice(0, 3).join('; ')}. Das ist Geld, für das du keine Gegenleistung bekommst. Prüf Kontomodell, Dispo und Auslandseinsatz.`, amount: s });
    }
    // 7. Mögliche Doppelbuchungen (60 Tage)
    const from60 = addDays(last, -60);
    const recent = txs.filter(t => !t.ignored && t.amount < -5 && t.date > from60 && kindOf(t.cat, cats) === 'out').sort((a, b) => a.date.localeCompare(b.date));
    const dups = [];
    for (let i = 0; i < recent.length; i++) for (let j = i + 1; j < recent.length; j++) {
      const a = recent[i], b = recent[j];
      if (toDay(b.date) - toDay(a.date) > 2) break;
      if (a.amount === b.amount && merchantKey(a) === merchantKey(b) && a.accountId === b.accountId && !['lebensmittel', 'restaurant', 'mobilitaet'].includes(a.cat)) dups.push([a, b]);
    }
    for (const [a, b] of dups.slice(0, 3)) tips.push({ id: 'dup-' + a.id, level: 'warn', title: `Doppelt abgebucht? ${merchantKey(a)}`,
      text: `${eur(-a.amount)} am ${dmy(a.date)} und am ${dmy(b.date)}. Wenn das nur ein Kauf war: beim Händler reklamieren oder per Lastschrift-Rückgabe zurückholen (bei SEPA-Lastschriften 8 Wochen).`, amount: -a.amount, txIds: [a.id, b.id] });
    // 8. Kleinbeträge (30 Tage)
    const from30 = addDays(last, -30);
    const small = txs.filter(t => !t.ignored && t.amount < 0 && t.amount > -15 && t.date > from30 && kindOf(t.cat, cats) === 'out');
    if (small.length >= 12) {
      const s = -small.reduce((a, t) => a + t.amount, 0);
      const top = {}; small.forEach(t => top[t.cat] = (top[t.cat] || 0) - t.amount);
      const tc = Object.keys(top).sort((a, b) => top[b] - top[a])[0];
      tips.push({ id: 'small', level: 'info', title: `${small.length} Kleinkäufe unter 15 € in 30 Tagen`,
        text: `Zusammen ${eur(s)}, meist ${catName(tc)} (${eur(top[tc])}). Einzeln unauffällig, zusammen ${eur0(s * 12)} im Jahr.`, amount: s });
    }
    // 9. Sparquote
    if (last3.length) {
      const st = last3.map(m => monthStats(txs, m, cats));
      const inc = st.reduce((a, s) => a + s.income, 0), exp = st.reduce((a, s) => a + s.expense, 0);
      const saved = st.reduce((a, s) => a + (s.byCat.sparen || 0), 0);
      if (inc > 0) {
        const q = (inc - exp + saved) / inc;
        tips.push({ id: 'rate', level: q < 0.1 ? 'warn' : 'good', title: `Sparquote ${Math.round(q * 100)} %`,
          text: `In den letzten ${last3.length} vollen Monaten: ${eur0(inc)} rein, ${eur0(exp - saved)} ausgegeben, ${eur0(inc - exp + saved)} übrig oder angelegt (inkl. ${eur0(saved)} Sparen & Investieren).` + (q < 0.1 ? ' Unter 10 % bleibt wenig Puffer für Unerwartetes.' : ''), amount: inc - exp + saved });
      }
    }
    // 10. Größte variable Ausgaben
    if (last3.length) {
      const fixCats = new Set(['wohnen', 'energie', 'telekom', 'versicherung', 'abgaben', 'sparen', 'abos']);
      const agg = {}; last3.forEach(m => { for (const [c, v] of Object.entries(monthStats(txs, m, cats).byCat)) if (!fixCats.has(c)) agg[c] = (agg[c] || 0) + v / last3.length; });
      const top = Object.entries(agg).sort((a, b) => b[1] - a[1]).slice(0, 3);
      if (top.length) tips.push({ id: 'var', level: 'info', title: 'Größte variable Ausgaben',
        text: top.map(([c, v]) => `${catName(c)}: Ø ${eur0(v)}/Monat`).join(' · ') + '. Hier lässt sich am schnellsten etwas ändern, ohne Verträge zu kündigen.', link: 'budgets' });
    }
    const order = { warn: 0, info: 1, good: 2 };
    return tips.sort((a, b) => order[a.level] - order[b.level] || (b.amount || 0) - (a.amount || 0));
  }

  const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
  const monthName = (ym, short) => { const n = MONTHS[+ym.slice(5, 7) - 1]; return short ? n.slice(0, 3) : n + ' ' + ym.slice(0, 4); };

  // ---------- Demo-Daten ----------
  function demoData(endIso) {
    let seed = 42; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
    const end = toDay(endIso), start = end - 800;
    const ing = [], dkb = [];
    const push = (arr, day, amount, cp, purpose, extra = {}) => { if (day >= start && day <= end) arr.push({ date: fromDay(day), valuta: fromDay(day), amount: round2(amount), counterparty: cp, purpose, type: amount < 0 ? 'Lastschrift' : 'Gutschrift', iban: '', creditorId: '', mandate: '', ...extra }); };
    for (let m = -13; m <= 0; m++) {
      const ym = monthAdd(endIso.slice(0, 7), m), d0 = toDay(ym + '-01'), dim = daysInMonth(ym);
      push(ing, d0 + 26 + (m % 2), 2840 + (m === -1 ? 900 : 0), 'Muster Consulting GmbH', 'Gehalt ' + ym, { type: 'Gehalt/Rente' });
      push(ing, d0 + 1, -920, 'Hausverwaltung Quadrate', 'Miete inkl. NK ' + ym, { type: 'Dauerauftrag' });
      push(ing, d0 + 2, -400, 'Max Muster', 'Sparen Extra-Konto', { type: 'Umbuchung' });
      push(ing, d0 + 3, -150, 'Trade Republic Bank GmbH', 'Sparplan ETF', { creditorId: 'DE00TRB0000000001', mandate: 'TR-1' });
      push(ing, d0 + 4, -68, 'MVV Energie AG', 'Abschlag Strom', { creditorId: 'DE00MVV0000000002', mandate: 'MVV-7' });
      push(ing, d0 + 5, -39.99, 'Vodafone GmbH', 'Kabel Internet', { creditorId: 'DE00VOD0000000003', mandate: 'VF-1' });
      push(ing, d0 + 6, -14.99, 'Telefonica Germany', 'O2 Mobilfunk', { creditorId: 'DE00O2X0000000004', mandate: 'O2-9' });
      push(dkb, d0 + 7, m >= -3 ? -15.99 : -13.99, 'NETFLIX INTERNATIONAL B.V.', 'Netflix Abo', { creditorId: 'NL00NFX0000000005', mandate: 'NF-1' });
      push(dkb, d0 + 9, -10.99, 'Spotify AB', 'Spotify Premium', { creditorId: 'SE00SPO0000000006', mandate: 'SP-1' });
      push(dkb, d0 + 11, -8.99, 'Disney Plus', 'Disney+ Monatsabo');
      push(dkb, d0 + 12, -22.00, 'OpenAI', 'ChatGPT Plus subscription');
      push(dkb, d0 + 14, -29.90, 'FitX Deutschland GmbH', 'Mitgliedsbeitrag', { creditorId: 'DE00FIT0000000007', mandate: 'FX-3' });
      push(ing, d0 + 15, -18.36, 'Rundfunk ARD, ZDF, DRadio', 'Rundfunkbeitrag', { creditorId: 'DE00ZZZ0000000008' });
      push(dkb, d0 + 10, -58, 'rnv GmbH', 'Deutschlandticket');
      for (let w = 0; w < 5; w++) {
        push(dkb, d0 + w * 7 + 2, -(35 + rnd() * 45), ['REWE Markt GmbH', 'EDEKA Mannheim', 'ALDI SUED', 'LIDL sagt Danke'][w % 4], 'Kartenzahlung', { type: 'Kartenzahlung' });
        if (rnd() > 0.4) push(dkb, d0 + w * 7 + 5, -(12 + rnd() * 30), rnd() > 0.5 ? 'Lieferando.de' : 'Vapiano Mannheim', 'Kartenzahlung');
        if (rnd() > 0.5) push(dkb, d0 + w * 7 + 3, -(3 + rnd() * 6), 'Backwerk Mannheim', 'Kartenzahlung');
        if (rnd() > 0.6) push(dkb, d0 + w * 7 + 4, -(4 + rnd() * 5), 'Starbucks', 'Kartenzahlung');
      }
      push(dkb, d0 + 18, -(20 + rnd() * 120), 'AMAZON EU S.A R.L.', 'Amazon.de Bestellung');
      if (rnd() > 0.5) push(dkb, d0 + 20, -(40 + rnd() * 80), 'Zalando SE', 'Zalando Bestellung');
      push(dkb, d0 + 16, -(10 + rnd() * 25), 'dm-drogerie markt', 'Kartenzahlung');
      if (rnd() > 0.6) push(dkb, d0 + 21, -(45 + rnd() * 20), 'ARAL Station', 'Tankstelle');
      if (rnd() > 0.7) push(dkb, d0 + 22, -100, 'Geldautomat DKB', 'Bargeldauszahlung', { type: 'Bargeld' });
      push(ing, d0 + dim - 1, -4.9, 'ING', 'Entgelt Kontoführung', { type: 'Entgelt' });
      if (m === -11 || m === -5) push(dkb, d0 + 13, -(m === -5 ? 1890 : 640), m === -5 ? 'Lufthansa' : 'Booking.com', 'Reise');
    }
    push(ing, end - 330, -89.40, 'HUK-COBURG', 'Haftpflicht + Hausrat Jahresbeitrag', { creditorId: 'DE00HUK0000000009', mandate: 'HUK-1' });
    push(ing, end - 330 + 365, -89.40, 'HUK-COBURG', 'Haftpflicht + Hausrat Jahresbeitrag', { creditorId: 'DE00HUK0000000009', mandate: 'HUK-1' });
    push(ing, end - 330 - 365, -84.00, 'HUK-COBURG', 'Haftpflicht + Hausrat Jahresbeitrag', { creditorId: 'DE00HUK0000000009', mandate: 'HUK-1' });
    push(dkb, end - 340, -69, 'Amazon Prime', 'Prime Jahresmitgliedschaft');
    push(dkb, end - 340 - 365, -69, 'Amazon Prime', 'Prime Jahresmitgliedschaft');
    push(dkb, end - 8, -49.99, 'MediaMarkt Online', 'Bestellung 4711');
    push(dkb, end - 7, -49.99, 'MediaMarkt Online', 'Bestellung 4711');
    push(dkb, end - 25, -1.75, 'DKB', 'Auslandseinsatzentgelt', { type: 'Entgelt' });
    return [
      { acc: { bank: 'ING', accountName: 'Girokonto', iban: 'DE00500105170000000001' }, txs: ing },
      { acc: { bank: 'DKB', accountName: 'Girokonto', iban: 'DE00120300000000000002' }, txs: dkb },
    ];
  }

  return {
    norm, hash, decodeBytes, detectDelimiter, parseCSV, parseAmount, parseDate, mapColumns, parseBankCSV, assignIds,
    CATEGORIES, RULES, merchantKey, autoCategory, monthStats, monthsRange, latestDate, completeMonths,
    detectRecurring, buildTips, setMonthStart, budgetMonth, bmOf, period, monthName, monthAdd, daysInMonth, addDays, toDay, eur, eur0, dmy, demoData, round2, FIELDS,
  };
})();
if (typeof module !== 'undefined') module.exports = Core;
