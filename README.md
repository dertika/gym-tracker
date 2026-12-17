# Gym Tracker

PWA zum Tracken des Trainings im Fitnessstudio:

- **QR-Code am Gerät scannen** → das Gerät wird erkannt und die hinterlegten, festen Einstellungen (Sitzhöhe, Rückenlehne, …) werden groß angezeigt.
- **Unbekannter Code** → Gerät einmalig anlegen (Name + beliebige Einstellungen).
- **Training erfassen** als Sätze × Wiederholungen × Gewicht, vorausgefüllt mit dem letzten Training.
- **Verlauf** pro Gerät mit Diagramm (Höchstgewicht, geschätztes 1RM oder Volumen), Rekorden und Fortschritt in %.
- **Statistik** (📊): Trainingstage diesen Monat, Ø pro Woche, Wochen-Serie, Trainingskalender (Heatmap), Trainingstage und Volumen pro Woche, Fortschritt pro Gerät.
- **Splits**: Trainingspläne mit eigener Geräte-Reihenfolge (z. B. Push, Pull, Beine), mit Abhakliste „heute erledigt“ und eigener Watch-Liste. Mehrere Geräte auf einem Platz sind ein Entweder-oder (z. B. Latzug oder Klimmzüge). Splits lassen sich in Trainingspläne gruppieren (z. B. „3er-Split“, „2er-Split“), auch in mehrere gleichzeitig; die Startseite schaltet zwischen den Plänen um.
- **Split-Vorlagen**: 2er-Split (Oberkörper/Unterkörper) und 3er-Split (Push/Pull/Beine) mit Übungsvorschlägen; vorhandene Geräte werden automatisch zugeordnet, fehlende neu angelegt.
- **Kategorien** (z. B. Oberkörper, Beine; mehrere pro Gerät) zum Filtern der Geräteliste und für eigene Watch-Kurzbefehle pro Trainingstag.
- **Freie Gewichte**: Übungen ohne Gerät mit Kurzhanteln (kg pro Hand), Langhantel (Scheiben pro Seite + Stange) oder Körpergewicht (nur Wiederholungen).
- **Unterstützung** (z. B. Assist Chin): Das Gewicht hilft mit, weniger ist besser – Rekorde und Fortschritt zählen umgekehrt.
- **Stufen-Geräte**: Pro Gerät einstellbar, ob die Belastung in kg oder als Stufe (z. B. 1–12 im Zirkel) erfasst wird.
- **Rekord-Hinweis** beim Speichern, wenn ein Training einen persönlichen Rekord bricht.
- **Offline-fähig**, alle Daten nur lokal auf dem Gerät (IndexedDB).
- **Sicherung** als JSON exportieren/importieren (Einstellungen ⚙︎).

## Sicherung in GitHub

Unter ⚙︎ → „Sicherung in GitHub“ lässt sich eine automatische Sicherung einrichten: Nach jeder Änderung lädt die App die komplette Sicherung als `gym-tracker.json` in ein **privates** Repo hoch (jede Sicherung = ein Commit, also mit Versionsverlauf). Auf einem neuen Gerät bietet die App das Wiederherstellen an.

1. Auf GitHub ein neues **privates** Repo anlegen (z. B. `gym-tracker-daten`) – nicht dieses öffentliche App-Repo.
2. Settings → Developer settings → **Fine-grained tokens** → Token nur für dieses Repo mit **Contents: Read and write**.
3. In der App Benutzer, Repo und Token eintragen und „Verbinden & testen“ tippen.

Der Token wird nur lokal auf dem Gerät gespeichert. Öffentliche Repos werden abgelehnt, ein leerer Datenstand wird nie automatisch hochgeladen.

## Apple Watch

Trainings lassen sich ohne iPhone im Studio auf der Apple Watch erfassen: Ein Kurzbefehl speichert jedes Training als Erinnerung in der Liste „Gym Log“, ein zweiter Kurzbefehl auf dem iPhone kopiert sie, und die App übernimmt sie unter „⌚ Watch-Einträge einfügen“. Die Schritt-für-Schritt-Anleitung steht in der App unter ⚙︎ → Apple Watch → Anleitung.

## Veröffentlichen (GitHub Pages)

1. Repo → **Settings → Pages → Build and deployment → Source: „GitHub Actions“**.
2. Jeder Push auf `main` deployt automatisch (`.github/workflows/pages.yml`).
3. URL: `https://dertika.github.io/gym-tracker/`

## Auf dem iPhone installieren

1. URL in **Safari** öffnen.
2. Teilen-Symbol → **„Zum Home-Bildschirm“**.
3. App vom Home-Bildschirm starten und beim ersten Scan den Kamerazugriff erlauben.

> Tipp: Regelmäßig unter ⚙︎ eine Sicherung exportieren (z. B. in iCloud Drive). Wenn Safari-Websitedaten gelöscht werden, sind die Daten sonst weg.

## Technik

Statisches HTML/CSS/JS ohne Build-Schritt. QR-Erkennung mit [jsQR](https://github.com/cozmo/jsQR) (`vendor/`, Apache-2.0). Bei Änderungen an App-Dateien die `CACHE`-Version in `sw.js` erhöhen.
