# Kassensturz

Lokale Finanz-App im Stil von Finanzguru – als Web-App fürs iPhone. Umsätze von ING und DKB kommen per CSV-Export rein und werden ausschließlich im Browser-Speicher des Geräts verarbeitet (IndexedDB, optional AES-256-verschlüsselt). Kein Server, kein Tracking, keine Bank-Zugangsdaten.

**Funktionen:** Budgetmonat ab Gehaltstag (Standard: ab dem 26. zählt alles zum Folgemonat, einstellbar), automatische Kategorien, eigene Regeln, Erkennung von Abos und Verträgen inkl. Preiserhöhungen, Budgets mit Monatsprognose, regelbasierte Spartipps, Backup als JSON.

## Auf dem iPhone nutzen

1. Die Pages-Adresse dieses Repos in **Safari** öffnen: `https://maxalwast-del.github.io/Kassensturz/`
2. Teilen → **Zum Home-Bildschirm**.
3. App **vom Home-Bildschirm** starten und erst dort importieren. Safari-Tab und Home-Bildschirm-App haben getrennte Speicher.
4. Regelmäßig unter Einstellungen → Backup sichern (z. B. iCloud Drive).

## CSV aus ING und DKB holen

Der Export geht nicht in den Banking-Apps, nur im Online-Banking im Browser (auch Safari am iPhone; bei Bedarf „Aa“ → „Desktop-Website anfordern“).

- **ING:** Online-Banking → Umsatzanzeige des Girokontos → Filter: Zeitraum möglichst groß → Export als Excel/CSV.
- **DKB:** banking.dkb.de → Konto → Umsatzübersicht → Zeitraum filtern → „Exportieren“ → CSV.

Die Dateien liegen danach in der Dateien-App unter Downloads und lassen sich in Kassensturz importieren. Überlappende Zeiträume sind egal, Dubletten werden erkannt.

## Aufbau

| Pfad | Inhalt |
|---|---|
| `index.html`, `sw.js`, `manifest.webmanifest`, `icon-*.png` | Fertige App, wird von GitHub Pages ausgeliefert |
| `src/core.js` | CSV-Parser, Kategorisierung, Abo-Erkennung, Tipps (ohne DOM, in Node testbar) |
| `src/app.js`, `src/shell.html` | Oberfläche |
| `build.py` | Baut `index.html` aus `src/` (`python3 build.py`, braucht Pillow für die Icons) |
| `test/` | Beispiel-CSVs mit erfundenen Daten + `node test/t.js`, `t2.js`, `t3.js` (Händlerregeln), `t4.js` (Budgetmonat) |

Nach Änderungen in `src/`: `python3 build.py`, dann committen. Bei Änderungen an der App die Cache-Version in `build.py` (`kassensturz-vN`) hochzählen, damit installierte Apps das Update laden.
