# S2 Ground – s2ground.wicki.aero (README-Stand 27.12.2026)

Bodenstations-App für den Sondenstart mit Windsond S2 / Empfänger RR4 (Wicki Partners Ballonteam).
Fünf Phasen: **Aufstieg planen · Sonde vorbereiten · Start-Checks · Aufstieg · Sonde bergen**.
Läuft komplett im Browser (Chrome oder Edge), die Daten gehen über einen Cloudflare Worker live an
s2stueve.wicki.aero (Beobachter, z. B. Command Center) – und zusätzlich als Dateien in einen Dropbox-Ordner.

Es ist **kein Entwicklerwerkzeug nötig**: Alles wird über die GitHub-Website und das Cloudflare-Dashboard
eingerichtet. Jede Änderung, die auf GitHub im Zweig `main` landet, wird automatisch veröffentlicht
(App über GitHub Pages, Worker über GitHub Actions).

---

## 1. Was ist wo?

| Ordner / Datei | Inhalt |
|---|---|
| `index.html`, `css/`, `i18n/`, `img/`, `src/` | Die App selbst (eine Seite) – liegt direkt im Hauptverzeichnis, weil GitHub Pages genau dieses Verzeichnis veröffentlicht. Sprachen in `i18n/de.json` und `en.json` |
| `src/config.js` | **Adresse des Workers (`apiBase`)** – die einzige Stelle, die nach dem Worker-Deploy stimmen muss |
| `src/sim/sim-link.js` | Simulierte Sonde (Rümlang, Aufstieg → Cutdown → Landung) für Übung und Tests |
| `src/protocol/` | Anbindung an RR4/S2 über USB (Web Serial); ohne angeschlossenen RR4 läuft die Simulation |
| `CNAME` | Die Domain für GitHub Pages (`s2ground.wicki.aero`) |
| `worker/` | Cloudflare Worker `s2ground-api`: Anmeldung, Benutzer, Beobachter-Codes, Protokoll, Live-Daten/Chat, WhatsApp-Nachricht |
| `worker/schema.sql` | Datenbankstruktur (D1) – einmalig einspielen, siehe Schritt 5 |
| `.github/workflows/deploy.yml` | Veröffentlicht den Worker, sobald sich etwas unter `worker/` ändert |
| `.github/workflows/tests.yml` | Automatische Tests bei jeder Änderung |
| `tests/` | Automatische Tests |
| `docs/` | Protokollspezifikation, Schnittstellenvertrag, Logo |
| `lab/` | Labor-Seiten, nicht Teil der App, ohne Anmeldung: `rr4-leitungstest.html` (S2 Ground Box, Phase P1a, Abschnitt 8a) |
| `design/` | Die freigegebenen Design-Boards |

**Hosting – gleiches Muster wie ops.wicki.aero:** Die App ist eine statische Seite auf **GitHub Pages**
(aus dem Hauptverzeichnis des Zweigs `main`), der Worker läuft auf **workers.dev**
(`https://s2ground-api.balthasar.workers.dev`). Die App findet den Worker über `src/config.js`;
der Worker lässt nur die in `worker/wrangler.toml` (`APP_ORIGINS`) eingetragenen Adressen zu.

---

## 2. GitHub-Repository (erledigt)

Das Repository `bwicki/s2ground` ist angelegt (öffentlich – es liegen keine Passwörter oder Schlüssel darin;
alle Geheimnisse leben als Secrets auf GitHub bzw. in der Cloudflare-Datenbank) und der Code ist eingespielt.
Änderungen kommen künftig per Push auf `main`; die App wird daraus automatisch veröffentlicht.

---

## 2a. GitHub Pages einschalten (App veröffentlichen)

1. Im Repo **Settings → Pages**.
2. Unter «Build and deployment»: **Source = Deploy from a branch**, Branch **`main`**, Ordner **`/ (root)`** → **Save**.
3. Unter «Custom domain» steht nach kurzer Zeit `s2ground.wicki.aero` (kommt aus der Datei `CNAME`).
   Falls das Feld leer ist: `s2ground.wicki.aero` eintragen → **Save**. Bei Cloudflare (DNS von `wicki.aero`)
   braucht es einen **CNAME-Eintrag** `s2ground` → `bwicki.github.io` (Proxy-Status «DNS only», grau).
4. Warten, bis der «DNS check» grün ist, dann **Enforce HTTPS** anhaken.
5. Ab jetzt ist jede Änderung an `main` nach 1–2 Minuten unter **https://s2ground.wicki.aero** live
   (Ersatzadresse: `https://bwicki.github.io/s2ground/`).

---

## 3. Cloudflare vorbereiten

Alles im Cloudflare-Dashboard https://dash.cloudflare.com (Konto, in dem `wicki.aero` liegt).

**a) Account-ID**
Links **Workers & Pages** → rechts steht «Account ID» → kopieren (brauchst Du in Schritt 4).

**b) D1-Datenbank**
**Workers & Pages → D1 SQL Database → Create database** → Name `s2ground` → Create.
Auf der Datenbank-Seite die **Database ID** kopieren.
Dann auf GitHub die Datei `worker/wrangler.toml` öffnen (Stift-Symbol «Edit»), die Zeile
`database_id = "REPLACE-WITH-YOUR-D1-DATABASE-ID"` durch die kopierte ID ersetzen → **Commit changes**.

**c) API-Token**
Oben rechts Profil → **My Profile → API Tokens → Create Token** → Vorlage **Edit Cloudflare Workers** →
*Use template*. Unter «Permissions» zusätzlich **Account · D1 · Edit** hinzufügen (+ Add more).
Account Resources: das eigene Konto. → **Continue to summary → Create Token**.
Den Token **sofort kopieren** (wird nur einmal angezeigt).

---

## 4. Die zwei Secrets auf GitHub eintragen

Im Repo: **Settings → Secrets and variables → Actions → New repository secret**

| Name | Wert |
|---|---|
| `CLOUDFLARE_API_TOKEN` | der Token aus 3c |
| `CLOUDFLARE_ACCOUNT_ID` | die Account-ID aus 3a |

Sonst nichts – es liegen keine Passwörter im Repository.

---

## 5. Worker veröffentlichen inkl. Datenbank

1. Im Repo auf **Actions** → links **Deploy worker** → rechts **Run workflow** → Haken bei
   **«Apply worker/schema.sql …»** setzen → **Run workflow**.
2. Nach ca. 1–2 Minuten ist der Lauf grün. Der Worker heisst `s2ground-api` und ist unter
   **https://s2ground-api.balthasar.workers.dev** erreichbar (Kontrolle: Workers & Pages → `s2ground-api`
   → dort steht die Adresse; `/api/health` muss `{"ok":true}` liefern).
3. Stimmt die Adresse nicht mit `src/config.js` überein (anderer Konto-Name als `balthasar`): die Datei
   auf GitHub bearbeiten, `apiBase` anpassen → Commit. GitHub Pages übernimmt es automatisch.
4. Ab jetzt wird der Worker nur noch neu veröffentlicht, wenn sich etwas unter `worker/` ändert.
   Den Haken «migrate» braucht es nur, wenn sich `schema.sql` ändert.

**Datenbank / Migration:** Vor dieser Version war nichts veröffentlicht – `schema.sql` ist deshalb das
frische Schema (Benutzer mit Masteruser-Flag statt Rollen, neue Tabellen `observers` und `observer_logins`).
Eine bestehende Datenbank mit der alten `users.role`-Spalte müsste gelöscht und neu angelegt werden
(D1 → Datenbank → Delete, dann Schritt 3b und 5 wiederholen).

---

## 6. Erste Anmeldung (Masteruser) und Zugänge

https://s2ground.wicki.aero öffnen. Solange noch kein Benutzer existiert, zeigt die Anmeldeseite
**«Ersteinrichtung»**: Anmeldename (z. B. `bwicki`), Name, Passwort (mind. 4 Zeichen) → **Masteruser anlegen & anmelden**.
Danach ist diese Funktion abgeschaltet.

Es gibt nur **zwei Arten von Personen**:

| | Anmeldung | darf |
|---|---|---|
| **Bodenstation (Ground-Benutzer)** | Anmeldename + Passwort in S2 Ground | alles bedienen: Aufstieg, Sonde, Cutdown, Chat, Beobachter entfernen. Mit Schalter **Masteruser** zusätzlich: Benutzer, Beobachter-Codes, App-Einstellungen, Protokoll |
| **Beobachter** | kein Passwort – persönlicher **6-stelliger Zugangscode** (z. B. `7K2M4Q`) in s2stueve → «Follow sonde ascent», dazu wählt er einen **Klarnamen**, der im Chat erscheint | alles sehen, im Chat schreiben und Anweisungen geben («Bitte jetzt auslösen»). Keine Hardware-Aktionen. |

Beides verwaltest Du im Menü ☰ → **Masteruser · Benutzer & App-Einstellungen**:
* **Benutzer**: Anmeldename, Name, Passwort (mind. 4 Zeichen – kurze PINs sind erlaubt; gegen Durchprobieren steht die
  Anmeldesperre von 10 Versuchen je 10 Minuten), Schalter *Masteruser* und *Aktiv*, letzte Anmeldung.
* **Eigenes Passwort ändern** (jeder Bodenstations-Benutzer): Klick auf den eigenen Namen oben rechts (Pille mit
  Schlüssel-Symbol) → aktuelles Passwort, neues Passwort zweimal → Speichern. Andere Geräte werden dabei abgemeldet.
* **Passwort eines Benutzers setzen** (Masteruser): Masteruser · Benutzer → Knopf **Passwort** in der Zeile → neues
  Passwort → Speichern (kein aktuelles Passwort nötig – so wird auch ein vergessenes Passwort ersetzt).
* **Masterpasswort vergessen** und kein zweiter Masteruser vorhanden: Es gibt keine Selbsthilfe in der App. Der Hash lässt sich direkt in der D1-Datenbank
  ersetzen (Cloudflare → D1 → s2ground → Tabelle `users`); ein passender Hash entsteht mit `node --input-type=module -e
  "import {hashPassword} from './worker/src/auth.js'; console.log(await hashPassword('NEU'))"` im Repo.
* **Beobachter · Zugangscodes**: Bezeichnung (z. B. «Command Center»), Mobile-Nummer, WhatsApp-Haken →
  **Code erzeugen**. Der Code erscheint einmal gross im Dialog (Kopieren / «Code per WhatsApp senden») und
  bleibt auch in der Tabelle sichtbar. Codes sind unbegrenzt viele möglich, jederzeit **widerrufbar** (der
  Beobachter fliegt sofort raus) und **reaktivierbar**; **Verlauf** zeigt jede Anmeldung mit Zeit, Klarname, IP und Gerät.
* Während eines Aufstiegs zeigt Phase 2 die verbundenen Beobachter mit Klarnamen; mit **✕** entfernt die
  Bodenstation einen Beobachter (Verbindung getrennt, für diesen Aufstieg gesperrt – der Code bleibt gültig).
* Ausserdem: Standard-Frequenz, Steigrate, Cutdown-Vorgabe (3'000 m AGL), Wolken-Schwelle, Ablageordner, automatische Abmeldung, Schnellantworten.

### 6a. Lufträume (openAIP) – läuft ohne Schlüssel

Die Planung holt die Lufträume aus einer **nächtlich erzeugten Luftraumdatei**: Der Workflow **Airspaces (openAIP
export)** (`.github/workflows/airspaces.yml`) lädt jede Nacht um 03:17 UTC die schlüssellosen Länder-Exporte von
openAIP (`https://s3.openaip.net/openaip-system-exports/<land>_asp.geojson`; CH, DE, AT, FR, IT – Liechtenstein steckt im CH-Export), schneidet sie
mit `tools/build-airspaces.mjs` auf die Region um die Schweiz zu (5.5–11.0° E, 45.3–48.2° N) und legt das Ergebnis als
einzige Datei auf dem Zweig **data** ab (`airspaces-region.json`, jeweils ersetzt – das Repository wächst nicht).
Die App liest sie von `raw.githubusercontent.com` (Adresse in `src/config.js`, `airspacesUrl`) und zeigt in Schritt 1
unter «Luftraum» das Datum des Exports.

**Einmalig nach dem Anlegen des Repos:** Actions → **Airspaces (openAIP export)** → Run workflow (Vorgaben belassen).
Danach läuft es von allein. Region oder Länder lassen sich beim manuellen Start übersteuern (Eingaben `region`,
`countries`) oder dauerhaft im Workflow ändern.

**Warum nicht live von der API?** api.core.openaip.net weist Anfragen aus Cloudflare Workers mit einer HTML-Seite
«403 Forbidden» ab (unabhängig vom Schlüssel, geprüft 28.10.2026 mit frisch erzeugtem Schlüssel) und sendet Browsern
keine CORS-Header. Die Exporte sind der von openAIP für Programme vorgesehene Weg.

**Live-Abruf (optional, nur ausserhalb der Region):** Liegt ein Startort ausserhalb der Datei-Region, versucht die App
den Live-Weg: zuerst über den Worker, dann – Haken **Lufträume direkt aus dem Browser laden** – direkt im Browser.
Beides braucht einen openAIP-Schlüssel (openaip.net → Konto → API Keys) unter Masteruser → App-Einstellungen → Feld
**openAIP API-Schlüssel**, alternativ als GitHub-Secret `OPENAIP_KEY` (wird beim Worker-Deploy als Worker-Secret
gesetzt). Der Knopf **openAIP-Schlüssel testen** zeigt den Stand der Luftraumdatei und das Ergebnis der Live-Wege
samt Originalantwort von openAIP; unter dem Knopf steht der Fingerabdruck des gespeicherten Schlüssels (Länge, erste 4
und letzte 2 Zeichen). Solange openAIP Worker und Browser abweist, melden die Live-Wege 403 bzw. «Failed to fetch» –
das ist dann kein Fehler der App.

Welche Kategorien als Konflikt zählen, steht im Feld **Luftraum-Kategorien** (Vorgabe `P,R,D,CTR,TMA`; möglich
zusätzlich `CTA,TMZ,ATZ,GLD`). Fehlt die Luftraumdatei (Workflow nie gelaufen) und schlägt auch der Live-Weg fehl,
bleibt Schritt 1 gelb mit dem Hinweis, DABS/NOTAM manuell zu prüfen.

### 6b. Zusammenspiel mit s2stueve

Beide Apps bleiben unabhängig (eigener Worker, eigene Daten). Einzige Verbindung: Der Knopf **«Follow sonde ascent»**
in s2stueve fragt Zugangscode und Klarnamen ab (`POST /api/observer/login`), holt die laufenden Aufstiege
(`GET /api/ascents?active=1`) und verbindet sich mit dem Live-Kanal (`/live/<id>`) – Telemetrie und Chat laufen
dann direkt zwischen Bodenstation und s2stueve. Beobachter dürfen im Chat schreiben; Telemetrie oder
Hardware-Befehle aus s2stueve weist der Worker ab. Der Follow-Modus in s2stueve (Code + Klarname)
ist seit Oktober 2026 im Repo `bwicki/s2_stueve` umgesetzt – die Schnittstelle steht in `docs/INTERFACE.md` §4.

### 6c. WhatsApp-Benachrichtigung der Beobachter

Beim Anlegen eines Beobachters kannst Du eine Mobile-Nummer (international, z. B. `+41 79 123 45 67`) eintragen und
den Haken **«per WhatsApp über neue Aufstiege informieren»** setzen. Sobald in Phase 2 die Live-Sitzung entsteht,
baut der Worker für jeden solchen Beobachter die Standardnachricht:

```
Sondenaufstieg geplant (S2 Ground)
Start: 17.10.2026 14:30 LT
Startort: CH-Rümlang · 4727N00834E
Cutdown: 3'000 m AGL
Frequenz: 433.900 MHz
Sonde: 12345
Folgen: https://s2stueve.wicki.aero → Follow sonde ascent · Dein Code: 7K2M4Q
```

* **Stufe 1 (funktioniert sofort, keine Konten nötig):** Phase 2 zeigt die Karte **«Beobachter benachrichtigen
  (WhatsApp)»** mit einem Knopf je Beobachter. Der Knopf öffnet WhatsApp (Desktop/Web/Handy) mit der fertigen
  Nachricht an die Nummer – Du drückst nur noch «Senden». Jeder Klick wird im Protokoll vermerkt.
* **Stufe 2 (vorbereitet, noch nicht freigegeben):** automatischer Versand über die **Meta WhatsApp Cloud API**.
  Dafür braucht es ein **Meta-Business-Konto** mit WhatsApp-Business-Plattform, die **Phone Number ID** der
  Absendernummer und einen **permanenten Zugriffstoken** (System-User-Token). Beides in den App-Einstellungen
  eintragen (werden nur auf dem Server gespeichert, wie der openAIP-Schlüssel). Dann schickt der Worker die
  Nachricht beim Anlegen der Live-Sitzung selbst und die Karte zeigt «automatisch gesendet».
  **Wichtig:** Ausserhalb eines 24-h-Gesprächsfensters (der Beobachter hat Dir nicht in den letzten 24 h
  geschrieben) akzeptiert Meta nur **vorab genehmigte Vorlagen (Templates)**. Freitext wird abgelehnt – dann
  bleibt die Karte bei Stufe 1 («bitte manuell»). Die Vorlage muss im Meta-Business-Manager eingereicht und
  in `worker/src/whatsapp.js` als Template-Nachricht hinterlegt werden; das ist der noch offene Schritt.

### 6d. Schnellstart: «Sonde sofort hier starten»

Für den Fall, dass nichts geplant ist und es schnell gehen muss: **zuerst anmelden** (die Anmeldeseite bietet keine
Abkürzung – jeder Schritt wird einem Benutzer zugeordnet), dann oben in Schritt 1 der blaue Knopf
**Sonde sofort hier starten**. Eine Seite, drei Schritte, keine Phasenleiste:

1. **Verbinden** – RR4 am USB-Kabel und Sonde werden automatisch erkannt (✓ / ✗ mit Anweisung, was zu tun ist).
2. **Einstellen** – Startort = **hier** (GPS des Empfängers, sonst GPS des Geräts, sonst Standard-Startort; als ICAO-Koordinaten und m AMSL).
   Cutdown-Höhe in 500-m-Schritten (**− 500 / + 500**, 500 … 12'000 m AGL, Vorgabe aus den Einstellungen). Wind und
   Lufträume prüft die App automatisch (bei Konflikt: Knopf **Cutdown senken**); DABS/NOTAM bleiben Deine Sache.
3. **Starten** – ein Knopf **SONDE PROGRAMMIEREN & FREIGEBEN**: schreibt Cutdown-Höhe und Funk-Einstellungen auf die Sonde,
   liest zurück, macht den Draht-/LED-Test und wartet, bis GPS, Batterie, Sensoren und Funk grün sind. Dann steht
   **BEREIT – JETZT LOSLASSEN** da; die Freigabe an die Sonde geschieht automatisch.

Nach dem Loslassen erkennt die App den Aufstieg selbst und zeigt eine Live-Seite: grünes Banner, drei Kacheln
(Höhe über Grund, Steigrate, Bis Cutdown) und den roten Knopf **CUTDOWN JETZT** (derselbe geschützte Ablauf wie in der
Vollansicht: Rückfrage, Quittung per Funk, Protokoll). Nach der Landung wird daraus der Bergungsblock (Entfernung, Richtung,
Position, Google Maps, QR-Code) und **Aufstieg abschliessen & archivieren**. «Vollständige Ansicht →» öffnet denselben
Aufstieg in der normalen Ansicht.

Der Schnellstart ist keine Abkürzung am Protokoll vorbei: Er schreibt dieselben drei Dateien (Abschnitt 9), sendet live an
den Worker (s2stueve) und schreibt dieselben Protokolleinträge wie der volle Ablauf (zusätzlich `quickstart` mit Startort,
Cutdown-Höhe und Luftraum-Ergebnis). Beobachter werden **nicht automatisch** benachrichtigt – dafür gibt es unten auf der
Seite den Link «Command Center per WhatsApp benachrichtigen».

---

## 7. Simulation (ohne Sonde üben)

* `https://s2ground.wicki.aero/?sim=1` → simulierte Sonde **und** eingebaute Mini-Datenbank
  (Anmeldung `bwicki` / `demo` als Masteruser, `crew1` / `demo` als Bodenstation; Beobachter-Codes `7K2M4Q`
  «Command Center» und `B8R4TZ` «Crew Bergung»); es wird nichts auf dem Server gespeichert.
* `https://s2ground.wicki.aero/?sim=1&api=1` → simulierte Sonde, aber echte Anmeldung/Live-Daten über den
  Worker – so sieht s2stueve den simulierten Aufstieg.
* Optionen anhängen: `&speed=20` (20× schneller; auch über die Knöpfe im schwarzen Balken), `&fast=1`
  (GPS-Fix nach 3 s statt 25 s), `&lost=1` (Funk geht im Abstieg verloren → Variante «Position geschätzt»),
  `&seed=7` (anderer Zufall).
* Ohne RR4-Unterstützung des Browsers (z. B. Firefox, Safari, ältere Android-Geräte) startet die App ebenfalls in der Simulation.

---

## 7a. Ortsnamen und Startort

Orte heissen in der ganzen App **«LL-Ort»** – zweistelliges Länderkürzel, Bindestrich, Ortsname (z. B. `CH-Baden`,
`AT-Baden`, `DE-Baden-Baden`); so auch in den Dateinamen, der WhatsApp-Nachricht und in s2stueve. Im Dialog
**Startort aus Karte wählen** zeigt die Suche nach einem Ortsnamen zuerst **alle** passenden Orte (mit Kanton/Region)
zur Auswahl – die App wählt nie selbst. Wird das Fadenkreuz verschoben oder der Startort vom RR4-GPS übernommen,
ermittelt die App den Ortsnamen zur Position (OpenStreetMap Nominatim) und zeigt ihn im Feld «Ort». Standard-Startort
ist `CH-Rümlang`.

---

## 8. Browser und Hardware

| | Web Serial (RR4 am USB) | Bemerkung |
|---|---|---|
| Chrome / Edge, Windows-Laptop | **ja** | Empfohlen. Beim ersten «Verbinden» den COM-Port des RR4 wählen. |
| Chrome ab 148, Android-Pad | **ungetestet** | Chrome für Android bietet Web Serial seit Version 148 (Mai 2026), laut Chromium-Entwicklern voraussichtlich erst ab Android 17 und nur auf Geräten, die serielle USB-Anschlüsse freigeben. Mit dem RR4 noch nicht geprüft: Pad per USB-C-Kabel anschliessen und «Verbinden» versuchen; erscheint kein Gerät, bleibt das Pad für Planung, Beobachtung und Bergung (QR-Code, Google Maps). |
| Firefox / Safari | nein | Nur Simulation. |

### 8a. RR4-Leitungstest (S2 Ground Box, Phase P1a)

**https://s2ground.wicki.aero/lab/rr4-leitungstest.html** – eigene Testseite für das Seitenprojekt «S2 Ground Box»
(autarke Funkbrücke am RR4). Sie öffnet den RR4 über Web Serial (Chrome/Edge am Windows-Laptop), setzt die
Steuerleitungen DTR/RTS Zustand für Zustand und zeichnet alles, was ankommt, mit Zeitstempel als Hex und Text auf
(Datei `RR4-Leitungstest_v<Version>_<Datum>_<Zeit>.txt`).

* Sieben Tests, jeder auf eigenem Knopf mit Hinweis vorher: Mitlesen ohne/mit Sonde, Zustand B (DTR an/RTS aus,
  wie Windsond), Zustand C (beide aus), die Abfragen `about`/`mac`, 3 min Dauerlauf (Keep-alive), zuletzt der
  Neustart-Test mit Zustand D (DTR aus/RTS an).
* Schreibt nichts in den Flash und sendet keine Flash- oder Bootloader-Befehle; senden kann sie nur `about` und `mac`.
* Jede Leitungsänderung läuft in Einzelschritten, die den Neustart-Zustand D nur im Neustart-Test berühren
  (Chrome setzt DTR und RTS nacheinander). Vor dem Schliessen geht der Port in den Ruhezustand C.
* Code: `lab/rr4-leitungstest.html`, `lab/rr4-linetest.js` (Seite), `lab/rr4-linetest-core.js` (reine Hilfsfunktionen,
  geprüft in `tests/lab-rr4-linetest.test.js`), `lab/lab.css`. Die App selbst ist davon nicht betroffen.

---

## 9. Dropbox-Ordner (Dateien je Aufstieg)

Die App schreibt pro Aufstieg drei Dateien, benannt `JJJJ-MM-TT_HHMM_<Sondennummer>`:
`.raw_flight_history.csv` (für s2stueve, exakt im Windsond-Format), `.sounding` (Rohprotokoll, replaybar),
`.kml` (Google Earth).

* **Chrome/Edge am Laptop:** Menü ☰ in Phase 2 → **Ordner wählen** → den Dropbox-Ordner
  (z. B. `Dropbox\S2 Ground\Aufstiege`) wählen und den Zugriff erlauben. Die Wahl wird im Browser gemerkt;
  beim nächsten Mal fragt Chrome nur noch kurz «Zugriff erlauben?». Die Dateien werden alle 5 s
  nachgeführt, Dropbox synchronisiert sie von allein. Der KML entsteht beim «Aufstieg abschliessen».
* **Android / andere Browser:** kein Ordnerzugriff möglich → **Dateien herunterladen** (Download-Ordner)
  bzw. beim Abschliessen automatisch als Downloads.
* Unabhängig davon gehen alle Daten live an den Worker; s2stueve kann den ganzen Aufstieg auch nachträglich holen.

---

## 10. Tests (für Entwickler)

```
node --test tests/*.test.js tests/protocol/*.test.js   # Dateiformate, Planung, Koordinaten, Simulation, Protokoll, Worker-Helfer
node tests/smoke.mjs                                   # Playwright: ganzer Ablauf inkl. Schnellstart in der Simulation, Screenshots in tests/shots/
node tests/lab-rr4-smoke.mjs                           # Playwright: RR4-Leitungstest gegen einen simulierten RR4 (Abschnitt 8a)
```
Lokal ausprobieren: irgendein statischer Webserver im Hauptverzeichnis (z. B. `npx serve -l 8080 .`) und
`http://localhost:8080/?sim=1` öffnen – `localhost:8080` steht in der CORS-Liste des Workers.

---

## 11. Bekannte Lücken / TODO

* **Luftraumdaten** kommen live von openAIP (Abschnitt 6a); Untergrenzen «GND» werden mit der Startplatzhöhe angenähert,
  Lufträume sind nicht tagesaktuell aktiviert/deaktiviert – deshalb immer DABS/NOTAM prüfen. Ohne Schlüssel (und in der
  Simulation) werden Beispiel-Lufträume aus `src/data/airspaces.json` gezeigt.
* **openAIP live** (28.10.2026): api.core.openaip.net weist Cloudflare Workers ab (HTML «403 Forbidden») und sendet
  Browsern keine CORS-Header. Deshalb kommen die Lufträume aus dem nächtlichen Export (Abschnitt 6a); die Live-Wege
  bleiben als Reserve für Startorte ausserhalb der Region und greifen von selbst, sobald openAIP sie wieder zulässt.
* **Luftraumdatei** deckt 5.5–11.0° E / 45.3–48.2° N ab (CH, DE, AT, FR, IT) und ist bis zu 24 h alt; Aktivierungen
  (DABS/NOTAM) sind nie enthalten.
* **Trajektorie** ist ein einfaches Modell (Open-Meteo-Windprofil, konstante Steig-/Sinkrate, flaches Gelände am Landepunkt).
* **Protokollmodul** (`src/protocol/`) ist aus der Windsond-Software abgeleitet, aber noch **nicht an echter Hardware geprüft** – die offenen Punkte stehen in `docs/protocol/ssp-windsond-protocol.md`, Abschnitt 8. Erster Test mit RR4 am Laptop: Menü ☰ → Protokoll anzeigen, Rohzeilen mitschneiden.
* **Dropsonde/Abwurf** ist vorbereitet, aber nicht getestet.
* Karten (OpenStreetMap, Esri) und QR-Code-Bibliothek werden von cdnjs/OSM geladen – im Feld braucht es Internet.
* **WhatsApp Stufe 2** (automatischer Versand) wartet auf Meta-Business-Konto und genehmigte Vorlage (Abschnitt 6c).

## 11a. Dropsonde S2H3-D (geplant)

Konzept und offene Fragen in `docs/KONZEPT-Dropsonde.md` (Entwurf v0.1, 22.11.2026): Betriebsart «Dropsonde» mit drei
Schritten (Vorbereiten · Abwurf & Aufzeichnung · Bergen), Abwurf-Erkennung statt Startlogik, Dateien mit `role =
dropsonde`, Anpassung in s2stueve (Profil von oben nach unten). Umsetzung nach Freigabe des Konzepts.

## 12. Versionen

Die Versionsnummer steht oben rechts unter den Knöpfen (`src/version.js`) und in den Aufstiegsdateien.
Labor-Seiten (`lab/`) haben eigene Versionen und verändern die App-Version nicht: **RR4-Leitungstest v1.0** (29.11.2026).

* **0.4** (21.11.2026) – Passwörter ab 4 Zeichen (kurze PINs); Hinweis zum Zurücksetzen des Masterpassworts (Abschnitt 6);
  «Benutzer hinzufügen» auf einer Zeile, unten ausgerichtet; **Passwort ändern** (eigener Name oben rechts) und
  **Passwort setzen** je Benutzer in der Benutzerliste.
* **0.3** (30.10.2026) – Ortsnamen durchgehend «LL-Ort» (z. B. CH-Baden); Startort-Suche zeigt alle gleichnamigen Orte zur
  Auswahl; Ortsname folgt dem Fadenkreuz bzw. der RR4-Position; nach «Warnung ignorieren» keine zweite Rückfrage.
* **0.2** (28.10.2026) – Lufträume aus dem nächtlichen openAIP-Export (ohne Schlüssel, Abschnitt 6a); Schlüsseltest mit
  Fingerabdruck und Live-Diagnose; Schlüssel optional als GitHub-Secret `OPENAIP_KEY`; Kopfzeile: Phasen immer auf einer
  Zeile, Version sichtbar, alle Knöpfe gleich hoch, «Sonde sofort hier starten» blau; Ballon-Bestätigung und
  «Cutdown-Draht testen» ohne ungünstige Umbrüche; Protokollschicht auf Windsond 3.11.8 nachgezogen; Favicon.
* **0.1** (17.10.2026) – Erste Fassung: Phasenablauf, Schnellstart, Beobachter-Codes, Follow-Modus in s2stueve, Worker auf
  Cloudflare, App auf GitHub Pages.
