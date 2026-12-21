# Release und Rollout

## 1. Release von core-cms

1. Änderung auf `dev`, Eintrag oben in `src/admin/changelog.ts` (Kundensprache, du-Form; Technik nur in `releaseNotes`).
2. `npm run release -- --dry-run`, Changelog freigeben lassen.
3. `npm run release`. Das Skript setzt Version, Commit, Tag und GitHub-Release. **Nie von Hand taggen.**

Ohne lokalen Rechner: GitHub, Actions, „core-cms Release“, „Run workflow“ auf `dev` ([.github/workflows/release.yml](../.github/workflows/release.yml)). Mit Haken „Nur prüfen“ wie `--dry-run`, ohne Haken der echte Release.

## 2. Rollout in die Kundenprojekte (automatisch als PR)

Jedes Kundenprojekt hat `.github/workflows/core-cms-update.yml` (Vorlage: [vorlagen/core-cms-update.yml](vorlagen/core-cms-update.yml)).
Es ruft den Workflow [`.github/workflows/kundenprojekt-update.yml`](../.github/workflows/kundenprojekt-update.yml) aus diesem Repo auf:

- läuft täglich gegen 6 Uhr und per Knopf (GitHub, Actions, „core-cms Update“, „Run workflow“, optional mit Version),
- vergleicht den neuesten Release mit `package.json`; ist er neuer und gibt es den Branch `core-cms/vX.Y.Z` noch nicht:
  Version heben, `npm install`, neue Dateien aus `sql/` nach `supabase/migrations/` kopieren, `tsc --noEmit`,
- öffnet einen PR nach `dev` mit Release-Notes, SQL-Liste und Prüfliste. Bei Typfehlern wird der PR trotzdem geöffnet und der Lauf rot markiert.
- Vercel baut die Vorschau des Branches wie bei jedem Push. **Gemergt wird nichts automatisch.**

Danach pro Projekt:

1. SQL aus dem PR in der Supabase-Datenbank des Projekts ausführen (Regeln: README, „Datenbank-Änderungen bei Live-Seiten“). Die Datei wird nur kopiert, nicht ausgeführt.
2. Vorschau prüfen, PR nach `dev` mergen.
3. PR `dev` → `live`, nur mit Freigabe.

Einrichtung in einem neuen Kundenrepo:

1. Vorlage als `.github/workflows/core-cms-update.yml` ablegen.
2. GitHub: Settings, Actions, General, „Allow GitHub Actions to create and approve pull requests“ anhaken.
3. Einmal per „Run workflow“ testen.

Hinweis: GitHub pausiert zeitgesteuerte Workflows in Repos, in denen 60 Tage lang nichts passiert ist. Dann in Actions wieder aktivieren oder per Knopf starten.

## Lokal statt per PR

`scripts/update-core-cms.ps1 -Version vX.Y.Z -Projects projekt-a,projekt-b` hebt die Version in Geschwisterordnern von core-cms und prüft mit tsc. Es committet nichts.
