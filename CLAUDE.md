# Freaking Food Tracker — werkafspraken voor Claude

Android-app (Expo SDK 57, React Native 0.86, React 19.2, TypeScript) om eten te loggen, kcal/macro's/micro's
te volgen en gewicht bij te houden. Eigenaar: Joshua van Gelder (Nederlands; antwoord in het Nederlands).

## Werkwijze met Joshua
- Joshua werkt alleen vanaf zijn telefoon + GitHub. **Nooit bestanden op zijn werklaptop.** Alleen thuis heeft hij
  een Windows-pc, en die alleen als het echt nodig is.
- Hij installeert de APK uit GitHub Releases. Elke push naar `main` = nieuwe build + release `build-N`.
- Kort en concreet rapporteren; na een push de snelle `checks`-job meteen controleren (is binnen ~2 min klaar),
  niet lang wachten. De APK-build staat meestal na ~6 min als release klaar.
- Scanner voor GS1 DataBar (AH vers vlees) werkt niet; **geparkeerd op verzoek van Joshua** — niet aan werken
  tenzij hij erom vraagt. Code intypen werkt wel.

## Bouwen en controleren (sandbox zonder npm)
- `npm install` werkte eerst niet (registry 403); sinds dec 2026 wel. Doe het in een kopie buiten de repo (bijv. `/tmp/ci/app`):
  `npm install --legacy-peer-deps`, `npx expo install --fix -- --legacy-peer-deps`, `npx tsc --noEmit`, `npx expo prebuild
  --platform android --no-install` (rechten in het manifest nakijken) en `npx expo export --platform android`. Gradle kan alleen in CI.
- Logica-tests: `npm test` (node --experimental-strip-types --test). Tests importeren met `.ts`-extensie.
- **Runtime-imports tussen `src/logic/*.ts` bestanden vermijden** (alleen `import type`), anders werken de
  node-tests niet (extensieloze import) — daarom staat bv. `NEVO_MICRO_ORDER` dubbel in nevo.ts (test bewaakt dat).
- Typecheck lokaal: `./scripts/typecheck-local.sh` (stubs in `scripts/typecheck-stubs.d.ts`; TS7031 'pressed' negeren).
- CI: `.github/workflows/android.yml`
  - job `checks`: npm install, `expo install --fix`, autolink-controle, `test:scan` en `tsc` → resultaten als
    annotations (`::warning title=...`), max ~10 per stap.
  - job `build`: `npm test` → `expo prebuild` → Gradle `assembleRelease` (arm64) → release (alleen main).
- CI-status lezen via de API (job-logs zijn geblokkeerd, annotations niet):
  - `curl -s https://api.github.com/repos/JoshuavanGelder/freaking-food-tracker/actions/runs?per_page=1`
  - `.../actions/runs/<id>/jobs`, `.../check-suites/<suite>/check-runs`, `.../check-runs/<id>/annotations`
  - Gradle-fouten staan als annotations met title `gradle`.
- Bekende valkuilen: `.gitignore` gebruikt `/android/` (niet `android/`, anders valt `modules/barcode-photo/android`
  weg); zxing-cpp moet 2.3.0 blijven (nieuwere = Kotlin 2.3, Expo gebruikt 2.1); geen
  `@react-native-community/datetimepicker` (brak de build).
- Commit-trailers: `Co-Authored-By: Claude …` + `Claude-Session: …` zoals de sessie aangeeft.

## Architectuur
- `App.tsx`: fonts, AppProvider, eigen route-stack (geen react-navigation), tabs Vandaag/Gewicht/Vrienden/Doelen.
- `src/nav.tsx`: routes `tabs | add | scan | photo | product | manual | profile | import | cloud | friend | micros | favmeal`. `nav.pickFor` = id van de
  favoriete maaltijd waaraan producten worden toegevoegd (zoeken/scannen/product werken dan als kiezer, `nav.popTo('favmeal')`).
- `src/store.tsx`: state in AsyncStorage (`fft-state-v1`): profile, goals, log (LogEntry {id,date,meal,food,grams};
  het hele `Food` wordt in de entry gekopieerd), weights, foods, favorites, recent, lastPortion, favMeals, imports.
- `src/logic/calc.ts`: BMR (Mifflin-St Jeor), doel, macroplannen, `Per100` (kcal,e,k,v,fiber,salt,satFat,sugar,micro),
  forGrams/sumNutrition, datum- en gewichtstrend-hulpfuncties.
- `src/logic/off.ts`: Open Food Facts (limiet 15 product-/10 zoekopvragingen per minuut → alleen zoeken op enter),
  barcode-normalisatie (GS1), eenheid g/ml, portie-detectie, kcal-sanity-check, micro's (g → mg/µg).
- `src/logic/nevo.ts` + `src/data/nevo.json` + `src/data/nevo.ts`: NEVO 2025/9.0 (2328 basisproducten) in de app,
  zoeken tijdens typen (synoniemen, samenstellingen, rauw boven bereid). `withNevoData()` vult oude NEVO-entries aan.
  Data opnieuw maken: `python3 scripts/nevo-convert.py NEVO2025_v9.0.csv` (RIVM-zip, niet in de repo).
- `src/logic/micros.ts`: 8 vitamines + 8 mineralen (MICRO_KEYS), normen Gezondheidsraad 2018 per geslacht/leeftijd,
  zout max 6 g (= natrium × 2,5), verzadigd vet max 10 en%, `summarizeMicros` met dekking en top-bronnen.
- `src/logic/measures.ts`: keukenmaten (theelepel 5, dessertlepel 10, eetlepel 15; bij ml ook kopje 125, glas 200, mok 250).
  In `ProductScreen` de modus "Keukenmaat" (aantal × maat). Grootte is een schatting (water); aanpasbaar per product en
  onthouden in `Food.measures` (`withMeasure`), dat meesynchroniseert met de bibliotheek.
- Dagen vooruit en standaard per weekdag (`src/logic/dayplan.ts`, getest; UI in `src/screens/DayPlanCard.tsx`, op Vandaag):
  je mag tot en met overmorgen loggen (`DAYS_AHEAD` = 2; knop "Volgende dag" stopt daar, titels Morgen/Overmorgen, "Gepland"
  i.p.v. "Gegeten"). `AppState.weekdayDefaults` ('0' = zondag … '6') bevat producten per maaltijd; geen standaard voor die
  weekdag → voorstel = dezelfde dag een week eerder (`suggestionFor`). Een voorstel wordt **nooit vanzelf toegepast**: kaart
  `DayOffer` met "Overnemen" (vult alleen lege maaltijden, `acceptDayOffer`) of "Overslaan"; `AppState.defaultsDone` onthoudt
  per datum dat er gekozen is (oude dagen worden opgeruimd). `DayDefaultCard` bewaart/vervangt/wist de standaard van een
  weekdag (met bevestiging in de kaart zelf, geen Alert). Beide velden zitten in de cloud-`library` (sync.ts, per weekdag wint
  lokaal) en in de reservekopie (backup.ts, bestaande weekdagen blijven staan).
- Dagdoel per dag (`src/logic/goalhistory.ts`, getest): een wijziging van doelen of profiel geldt pas vanaf die dag. `Goals.since`
  = startdatum van de huidige instellingen, `Goals.history` = oudere perioden `{from, profile, goals}` (eerste = `BEGIN`
  '0000-01-01'). `setGoals`/`setProfile` lopen via `recordChange` (zelfde dag = periode bijwerken). `useGoal(day)` neemt de
  instellingen én het gewicht (`weightOn`) van die dag; zonder `day` = huidig (Doelen, Gewicht, `targetOf` voor vrienden).
  Met terugwerkende kracht: kaart "Geldt vanaf" op Doelen → `setGoalsFrom(datum)` (`applyFrom`: perioden vanaf die datum
  vervallen). Staat in `goals`, dus gaat vanzelf mee in sync, export en reservekopie. Bestaande dagen van vóór deze versie
  hebben geen geschiedenis: die krijgen het doel dat gold bij de eerste wijziging na de update.
- Slepen tussen maaltijden (op Vandaag): in een uitgeklapte maaltijd heeft elk product links een greep (`src/screens/DragEntry.tsx`,
  `PanResponder` + `Animated`, geen extra pakketten). Greep vasthouden en slepen: de rij volgt de vinger, de maaltijd eronder licht op
  (`drag` in TodayScreen); loslaten verplaatst het product (`actions.moveEntry`, zelfde dag en hoeveelheid; meal zit in `entryHash`,
  dus de sync pakt het vanzelf op). Zones = `measureInWindow` van de maaltijdkaarten bij begin van het slepen, `zoneAt` in
  `src/logic/dragdrop.ts` (getest). Geen auto-scroll tijdens slepen. Nog niet op een echte telefoon bekeken.
- `src/logic/mine.ts`: zoeken in recent/favorieten/eigen producten (komt in AddScreen na de NEVO-treffers).
- `src/logic/exporter.ts`: export als JSON (`fft-export` v1) voor "deze week" (afgelopen 7 dagen incl. vandaag) en "alles";
  opslaan in een gekozen map (`Directory.pickDirectoryAsync`, SAF) of delen via expo-sharing (`src/screens/ExportSection.tsx`,
  op Doelen → Gegevens). "Alles" bevat in `backup` de volledige app-state.
- `src/logic/backup.ts`: reservekopie uit een "Alles"-export terugzetten (`parseBackup`, `mergeBackup`): samenvoegen,
  bestaande gegevens winnen, dubbelen (zelfde id / datum / inhoud) komen er niet bij. In `ImportScreen` (bestand kiezen
  met `File.pickFileAsync` of plakken); ook bereikbaar vanaf de onboarding ("Ik heb een reservekopie").
- `src/logic/importer.ts`: `fft-import` v1 JSON (Foodvisor-overzet), ids `import:<slug>`, dagtotalen `summary:<datum>`.
- Cloud (Supabase, zonder supabase-js; gewone fetch naar `/auth/v1` en `/rest/v1`):
  - `src/cloudConfig.ts`: URL + publishable key (leeg = cloud uit, app werkt lokaal). Nooit de secret key in de app.
  - `supabase/schema.sql`: tabellen `profiles` (profiel/doelen/prefs/naam, `share` + `invite_code` voor fase 3), `libraries`
    (producten/favorieten/favoriete maaltijden als één jsonb), `entries`, `weights`; RLS = alleen eigen rijen;
    trigger zet `synced_at` (pull-cursor).
  - `src/logic/sync.ts` (pure, getest): snapshot met hashes van de laatst gesynchroniseerde versie; wat afwijkt = lokale
    wijziging → push; anders mag de server bijwerken. Eerste sync: profiel van de server, bibliotheek samengevoegd.
  - `src/cloud.ts`: inloggen met Google via `expo-web-browser` `openAuthSessionAsync` naar `/auth/v1/authorize`
    (impliciete flow, sessie in het #-deel van `freakingfoodtracker://login`; scheme in app.config.js; die url staat bij
    Supabase → URL Configuration; Google OAuth-client = type Web application met redirect `<project>/auth/v1/callback`).
    E-mailcodes werken niet: de ingebouwde Supabase-mail stuurt alleen naar teamleden. Sessie verversen, `syncNow`
    (pull → push, één tegelijk, veiligheidsstop bij massaal verwijderen). Opslag `fft-cloud-v1`.
  - Supabase-project: `uhvxbppakfeaqzchyjbb` (eu-west-1). Publishable key alleen als `apikey`-header.
  - Vrienden (fase 3): tabel `friendships` (twee rijen per vriendschap) + security-definer-functies `add_friend(code)`,
    `remove_friend`, `friends()`, `friend_days`, `friend_entries`, `friend_weights` die alleen teruggeven wat de ander deelt
    (`profiles.share`: totals, log, weight, goals; ontbreekt = aan) en `friend_favorites` (sleutel `favorites`; ontbreekt = **uit**). `profiles.target` = dagdoel, door `syncNow` verstuurd
    (`targetOf`). App: `src/cloud.ts` (rpc-aanroepen), `src/logic/friends.ts` (samenvatting, code), `FriendsScreen`
    (code delen/invullen, lijst, wat je deelt) en `FriendScreen` (route `friend`; onderaan `FavoritesCard`: favoriete producten
    en maaltijden van de vriend; "Toevoegen" opent de popup `MealSheet` (ontbijt/lunch/diner/snacks, vandaag of gisteren), of bewaren als eigen favoriet;
    `parseFriendFavorites` in `friends.ts` controleert wat uit de cloud komt).
  - Database-wijzigingen via de Supabase-koppeling worden bij Joshua geannuleerd: geef hem de SQL om in de SQL Editor te
    plakken; lezen/controleren via de koppeling werkt wel.
  - `App.tsx` `useAutoSync`: na laden, bij openen/sluiten van de app en 8 s na een wijziging. Scherm `CloudScreen`
    (route `cloud`, ook vanaf de onboarding).
- Update-melding: `src/update.ts` (hook + opslag `fft-update-v1`) kijkt bij openen/terugkomen (hooguit elke 3 uur) naar
  `releases/latest` op GitHub (alleen als de repo openbaar is; anders stil), vergelijkt het buildnummer (`extra.build` in
  app.config.js = `GITHUB_RUN_NUMBER`, tag `build-N`) en toont `UpdateBanner` op Vandaag en `UpdateSection` op Doelen.
  Pure logica in `src/logic/update.ts`. De releasetekst begint met de commit-titel (workflow maakt `release-notes.md`).
- AI-herkenning, foto of tekst (route `photo` met optioneel `text`, `src/screens/PhotoScreen.tsx` "Herkennen met AI"; knop
  "Foto" naast "Scan barcode" in AddScreen, en in de zoekresultaten "Laat de AI dit invullen" — bovenaan als de zoekopdracht
  op een beschrijving lijkt: cijfer, komma, "en"/"met" of 3+ woorden; dan start het scherm meteen). Beschrijving zonder foto
  ("2 kiwi's en een banaan") gaat als `hint` zonder `image` naar de functie (TEXT_PROMPT: stuks → gram met vaste gewichten,
  veld `portie`); met foto is de tekst een hint (PHOTO_PROMPT). Daglimiet telt foto's en tekst samen.
  Foto maken (1 foto) of uit de galerij (`expo-image-picker`, tot `MAX_PHOTOS` = 8 tegelijk), elke foto verkleinen tot 1024 px (`expo-image-manipulator`), alle foto's samen in één aanvraag (AI noemt max. 12 onderdelen bij 1 foto, 40 bij meer; `MAX_ITEMS` in photofood.ts = 40) (`images: string[]`, telt 1× voor de daglimiet; de functie neemt ook nog het oude `image`) naar de Edge
  Function `supabase/functions/food-photo` (`recognizeFood` in `src/cloud.ts`, alleen ingelogd). Die telt via rpc
  `use_photo()` (tabel `photo_usage`, ook de logincontrole) en vraagt Google Gemini (gratis laag AI Studio; secret
  `GEMINI_API_KEY`, optioneel `GEMINI_MODELS`, `PHOTO_DAILY_LIMIT` standaard 25) om onderdelen met NEVO-achtige zoekterm
  en grammen (vast JSON-schema). `src/logic/photofood.ts` (pure, getest): `parsePhotoResult`, `matchItem` (eigen product
  met dezelfde naam > NEVO met `fitScore`: bereid/rauw, geen poeder/light > AI-schatting `ai:<slug>`, source 'eigen').
  Controlescherm "Dit zie ik": grammen aanpassen, ander product, iets toevoegen, olie/boter bij `verborgen_vet`,
  toevoegen aan een maaltijd (`addFavMealTo`) en eventueel als favoriete maaltijd. Foto wordt niet bewaard.
  Functie uitrollen: Supabase-koppeling `deploy_edge_function` (verify_jwt false) werkt wel; kopie staat in de repo.
  gemini-3.5-flash geeft soms 503 (druk); de functie valt dan terug op het volgende model (zie logs `function_logs`).
  Google blijft soms ook gewoon stil (dec 2026: 504 na 150 s, want zonder grens kwam het volgende model nooit aan de beurt).
  `race.ts` (`firstGood`, getest): na 20 s stilte (25 s bij 3+ foto's) start het volgende model ernaast, eerste bruikbare antwoord
  wint, uiterlijk 90 s. Bij uitrollen dus **drie** bestanden meesturen: index.ts, lookup.ts, race.ts. Logs tonen model + duur.
  Mislukt het (of wordt er niets herkend), dan toont PhotoScreen de foto met "Opnieuw met deze foto" (zelfde foto, huidige tekst als
  hint; niet bij `canRetryPhoto` = false: daglimiet op of uitgelogd) en bij een net gemaakte foto "Foto bewaren op je telefoon"
  (`src/savePhoto.ts`, `expo-media-library` `Asset.create`, map Pictures; vanaf Android 11 zonder toestemming). De leesrechten op foto's
  staan bewust uit via `blockedPermissions` in app.config.js; de galerij-kiezer heeft ze niet nodig.
  Etiket of screenshot met voedingswaarden (bijv. bezorgapp): de AI neemt de getallen over (`etiket: true`, `per_portie`,
  extra `vezels`/`verzadigd_vet`/`suikers`/`zout`). `labelItem` in photofood.ts: per 100 g zo overnemen; per portie mét gewicht
  omrekenen; per portie zónder gewicht (of > 900 kcal/100 g) → `servingOnly`. `labelFood` maakt product `label:<naam>-<kcal>`
  (bron "Van etiket", gaat vóór NEVO); naam aanpasbaar in het controlescherm (`renameLabel`).
  Merkproducten en gerechten van een keten (Big Mac, McKroket, Snickers): de AI vult `merk`, `aantal`, `portie_gram` (stuksgewicht)
  en de officiële NL-waarden zoals hij ze kent in; `tidyItems` (lookup.ts) zet gram = aantal × stuksgewicht en gooit
  onmogelijke extra's weg. **Vezels, verzadigd vet, suikers en zout zijn verplicht in het schema bij élk onderdeel** (wens van
  Joshua: een schatting moet ze altijd hebben; ook bij een etiket schat de AI wat er niet op staat) en `parsePhotoResult` neemt ze
  bij elk onderdeel mee (dus ook `aiFood`); bij een NEVO-koppeling gelden de NEVO-waarden. **Google Search is sinds dec 2026 niet meer gratis**: Gemini 2.5
  geeft 404 ("no longer available to new users") en Gemini 3 heeft Search alleen in de betaalde laag (5000/maand gratis, daarna
  $14/1000). Daarom zoekt `lookupBrands` alleen op met secret `GEMINI_SEARCH_KEY` (sleutel van een apart Google-project mét
  betaling) of `WEB_LOOKUP=on` (dan met `GEMINI_API_KEY`); modellen `gemini-3.5-flash-lite`, `gemini-3.5-flash` (of
  `GEMINI_SEARCH_MODELS`); zonder `responseSchema`, JSON uit de tekst. Pure hulpfuncties + tests in
  `supabase/functions/food-photo/lookup.ts` (in `npm test`; bij uitrollen alle drie de bestanden meesturen). Waarden worden gecontroleerd
  (kcal ≈ 4E+4K+9V). Gevonden → `opgezocht`, `bron`, `portie_gram`, gram = aantal × stuksgewicht. App: `brandFood` → product
  `merk:<merk-naam>` (bron "Merkproduct", gaat vóór NEVO; eigen product met dezelfde naam wint, behalve een onaangepaste eerdere
  AI-schatting `isStaleAiFood` (`merk:` of `ai:` met notitie "Schatting door de AI…"; telt niet mee in `mine`); bewerken in ManualScreen haalt de notitie weg); met `portie_gram` blijven de grammen
  precies. Niet opgezocht → waarden van de AI zelf (oranje "schatting AI"), nooit NEVO "Hamburger rauw". `WEB_LOOKUP=off` zet het uit.
- `Food.servingOnly` (alleen in porties): waarden per portie, `servingG` = rekengewicht 100. `amountText` toont alleen "1× portie",
  ProductScreen alleen porties (geen gram/keukenmaat), ManualScreen bewerkt waarden per portie, `cleanFood` (vrienden) staat dan
  tot 20000 kcal toe. Import (`fft-import`) kent ook `satFat`, `sugar`, `salt` en `servingOnly`.
- Eigen barcode-koppelingen (`src/logic/barcodes.ts`, getest): `AppState.barcodes` = barcode → product-id; **één barcode hoort bij
  één product, één product kan meerdere barcodes hebben** (bijv. spinazie van drie merken → NEVO "Spinazie rauw"). `''` = bewust
  losgekoppeld (tombstone, zodat samenvoegen met cloud/reservekopie het niet terugzet). `resolveBarcode`: eerst de koppeling, dan
  de oude manier (`eigen:<code>` / `off:<code>`), dan Open Food Facts. Acties `linkBarcode(code, food)` (bewaart het product als
  het nog niet in `foods` staat) en `unlinkBarcode`; `saveFood(food, replacesId)` verhuist de koppelingen mee (`moveLinks`).
  Zit in de cloud-`library` (veld weggelaten als het leeg is, zodat de hash niet verandert; per barcode wint lokaal; een oudere
  app-versie zonder het veld wist niets) en in de reservekopie. Schermen: ScanScreen (onbekend → "Koppel aan een product" =
  route `add` met `linkCode` (zoeken als kiezer), "Etiket (AI)" = route `photo` met `barcode`, "Zelf invoeren" = `manual` met
  `barcode`; gevonden → "Klopt niet? Ander product koppelen"; route `scan` met `linkTo` = alleen lezen en na bevestiging koppelen),
  ProductScreen-kaart "Barcodes" (lijst, loskoppelen, "Barcode koppelen"), PhotoScreen (kies welke regel de barcode krijgt,
  "Alleen koppelen, niet toevoegen"). Route `product` heeft `linkedCode` voor de melding "Barcode … is gekoppeld".
- `modules/barcode-photo`: lokale Expo-module met zxing-cpp voor de fotoscan.
- Schermen in `src/screens/`, UI-bouwstenen in `src/ui.tsx`, kleuren/fonts in `src/theme.ts` (accent #15803D).

## Voorwaarden databronnen
- NEVO (RIVM): waarden **ongewijzigd** laten, bron + versie tonen ("Gebaseerd op gegevens van NEVO-online versie
  2025/9.0, RIVM, Bilthoven"), nooit geld vragen. Berekeningen (porties, totalen) mogen.
- Open Food Facts: ODbL, bron vermelden.

## Stand en roadmap
Zie de projectdocumenten in Claude ("Food Tracker App"): `claude/plan-food-tracker.md` en
`claude/overdracht-food-tracker.md`.
