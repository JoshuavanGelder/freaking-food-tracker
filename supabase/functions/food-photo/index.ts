// Edge Function "food-photo": herkent eten op een foto of in een beschrijving ("2 kiwi's en een banaan")
// met Google Gemini (gratis laag van Google AI Studio).
//
// De app stuurt { images?: <base64-JPEG>[] (max. 8, van dezelfde maaltijd), image?: <één base64-JPEG, oudere apps>, hint?: string } met de sessie van de gebruiker (Authorization: Bearer ...)
// en de publishable key (apikey). Zonder foto is `hint` de beschrijving. De functie:
//   1. telt de aanvraag in de database via rpc use_photo() — dat werkt alleen met een geldige login, dus dit is ook
//      de logincontrole — en weigert boven de daglimiet (foto's en beschrijvingen samen);
//   2. vraagt Gemini om een lijst onderdelen met (geschatte) grammen (vast JSON-schema);
//   3. geeft die lijst terug. De foto wordt nergens bewaard.
// Bij een foto van een etiket of een screenshot met voedingswaarden neemt de AI de getallen over (etiket: true,
// per 100 g of per portie) in plaats van te schatten.
// Merkproducten en gerechten van een keten (Big Mac, McKroket, Snickers …) markeert de AI met `merk`, met de officiële
// waarden zoals de AI ze kent en het stuksgewicht (`portie_gram`); `tidyItems` maakt de hoeveelheid aantal × stuksgewicht.
// Vezels, verzadigd vet, suikers en zout zijn verplicht bij elk onderdeel (schatting als het niet bekend is).
// Alleen met GEMINI_SEARCH_KEY (of WEB_LOOKUP=on) zoekt een tweede stap merkproducten op met Google Search (Gemini 3,
// betaalde laag) en zet de gevonden waarden erin (`opgezocht: true`, `bron`). Lukt dat niet, dan blijft de eerste stap staan.
// Telt niet extra voor de daglimiet. Pure hulpfuncties in lookup.ts (getest met node).
//
// Instellingen (Supabase → Edge Functions → Secrets):
//   GEMINI_API_KEY      verplicht, sleutel uit Google AI Studio (nooit in de app of de repo)
//   GEMINI_MODELS       optioneel, modellen in volgorde van voorkeur, komma-gescheiden
//   PHOTO_DAILY_LIMIT   optioneel, AI-aanvragen (foto + tekst) per gebruiker per dag (standaard 25)
//   GEMINI_SEARCH_KEY   optioneel, sleutel van een Google-project mét betaling, alleen voor het opzoeken van merkproducten
//   GEMINI_SEARCH_MODELS optioneel, modellen voor het opzoeken van merkproducten (met Google Search)
//   WEB_LOOKUP          optioneel, "off" zet het opzoeken uit, "on" zoekt op met GEMINI_API_KEY (dat project moet betaling hebben)
//
// Uitrollen zonder JWT-controle door de gateway (verify_jwt = false): de functie controleert de login zelf via use_photo().

import { lookupPrompt, mergeLookup, parseLookup, sourcesOf, textOf, tidyItems, toLookup } from './lookup.ts';
import { firstGood, type Outcome } from './race.ts';

const DEFAULT_MODELS = ['gemini-3.5-flash', 'gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-flash-latest'];
// Blijft een model zo lang stil, dan start het volgende ernaast (zie race.ts). Meer foto's = langer antwoord, dus meer geduld.
const STAGGER_MS = 20_000;
const STAGGER_MANY_MS = 25_000;
const DEADLINE_MS = 90_000; // Supabase stopt de hele functie 150 s na het opstarten, ook als een tweede aanvraag later begon (546)
// Google Search: de gratis 2.5-modellen zijn sinds december 2026 weg voor nieuwe gebruikers (404), en Gemini 3 heeft Google
// Search alleen in de betaalde laag (5000 zoekopdrachten per maand gratis, daarna betaald). Daarom zoekt de functie alleen op
// als er een sleutel van een project mét betaling is ingesteld (GEMINI_SEARCH_KEY), of met WEB_LOOKUP=on (dan GEMINI_API_KEY).
const SEARCH_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.5-flash'];
const MAX_IMAGE_CHARS = 6_000_000; // ~4,5 MB als JPEG per foto; de app stuurt ~150 kB
const MAX_IMAGES = 8;
const MAX_TOTAL_CHARS = 16_000_000;

const FIELDS = `Per onderdeel:
- naam: korte Nederlandse naam zoals een Nederlander het noemt, enkelvoud, zonder aantal, bijv. "Kipfilet", "Witte rijst", "Kiwi", "Pindasaus".
- zoekterm: 1 tot 4 woorden in de stijl van het Nederlandse voedingsstoffenbestand NEVO: eerst het basisproduct, dan de soort,
  dan de bereiding. Zet "gekookt", "gebakken" of "bereid" erbij als het klaargemaakt is; "light" of "zero" alleen als je dat ziet.
  Voorbeelden: "rijst witte gekookt", "kipfilet bereid", "broccoli gekookt", "aardappelen gekookt", "pasta witte gekookt",
  "saus sate kant-en-klaar", "tarwebrood volkoren", "melk halfvolle", "koffie bereid", "thee bereid", "frites bereid",
  "zalm bereid", "ei gekookt", "kaas 48+ belegen", "appel", "frisdrank cola".
- GRAM_REGEL
- portie: hoe de hoeveelheid in gewone woorden heet, bijv. "2 stuks", "1 bord", "1 glas", "2 sneetjes", "1 eetlepel", of een lege tekst.
- eenheid: "g" of "ml".
- zekerheid: "hoog", "midden" of "laag" over de hoeveelheid.
- kcal, eiwit, koolhydraten, vet: jouw schatting per 100 g (of 100 ml), alleen als reserve. Bij een etiket: de getallen van het etiket
  (zie hieronder). Bij een merkproduct: de officiële waarden van de Nederlandse versie van dat product zoals jij ze kent (van de
  website of menukaart van het merk in Nederland, niet die van de VS), omgerekend naar per 100 g.
- merk: alleen bij een merkproduct of een gerecht van een keten of restaurant waarvan de voedingswaarde afwijkt van een gewoon
  basisproduct: de naam van het merk of de keten, bijv. "McDonald's", "Burger King", "KFC", "Domino's", "New York Pizza", "Subway",
  "FEBO", "Mars", "Snickers", "Coca-Cola", "Red Bull", "Alpro". naam is dan de productnaam zoals het merk hem noemt ("Big Mac",
  "McKroket", "Whopper", "Snickers", "Coca-Cola Zero", "Single Big Tasty", "Chicken McNuggets"). Een Big Mac is dus niet "Hamburger". Laat merk leeg bij basisproducten
  (melk, kipfilet, rijst, brood, fruit, groente, kaas, eieren), ook als er een merk op de verpakking staat, en bij zelfgemaakt eten.
- aantal: aantal stuks of porties als het telbaar is (bijv. 2 bij twee Big Macs, 1 bij één reep, 1 bij één doosje van 6 nuggets), anders 0.
- portie_gram: alleen bij een merkproduct: het gewicht van één stuk of portie in gram (dranken in ml) volgens het merk, bijv. 1 Big Mac
  of 1 doosje van 6 Chicken McNuggets. Bij een merkproduct is gram dan aantal × portie_gram. Weet je het niet, laat het weg.
- etiket: true als je de voedingswaarden van dit onderdeel overneemt van een etiket, voedingswaardetabel of screenshot; anders false.
- vezels, verzadigd_vet, suikers, zout: ALTIJD invullen bij elk onderdeel, nooit weglaten, in dezelfde eenheid als kcal (per 100 g of
  100 ml; bij een etiket met per_portie: per portie). Bij een etiket: de getallen van het etiket, en wat er niet op staat schat je zelf.
  Bij een merkproduct: de officiële waarden zoals jij ze kent. Anders: jouw schatting, net als kcal. Zout in gram (niet natrium).
  "Waarvan verzadigd" is verzadigd_vet.
- per_portie: alleen bij een etiket (zie hieronder); anders weglaten.

Verder:
- titel: korte naam voor de hele maaltijd, bijv. "Rijst met kip en broccoli" of "Kiwi's en banaan".
- verborgen_vet: true als er waarschijnlijk olie, boter of vet is gebruikt dat niet genoemd of te zien is (bakken, roerbakken, dressing).
- opmerking: hooguit één korte zin in het Nederlands met iets wat de gebruiker moet nakijken, of een lege tekst.`;

const PHOTO_PROMPT = `Je bent de voedingsassistent van een Nederlandse calorie-app. Bekijk de foto van een maaltijd, snack of drankje.
Noem elk los eetbaar onderdeel dat je ziet (maximaal 12; bij meerdere foto's maximaal 40, geef dan álle onderdelen en laat geen kleine dingen weg). Voeg niets toe wat je niet ziet, behalve wat de hint van de gebruiker noemt.
Krijg je meerdere foto's, dan horen ze bij één maaltijd of één eetmoment. Zie je op verschillende foto's duidelijk dezelfde schotel (andere hoek, close-up), tel die dan één keer. Zijn het verschillende borden, gerechten of drankjes, neem dan alles samen op in één lijst.

${FIELDS.replace('GRAM_REGEL', 'gram: geschatte hoeveelheid die op de foto te zien is, in gram (dranken in ml). Gebruik bord (meestal 26 cm), bestek, glas of hand als maat.')}
Is er geen eten of drinken te zien, geef dan een lege lijst en zeg dat in opmerking.
Hoeveelheden of producten in de hint van de gebruiker gaan altijd voor op wat je zelf schat.
Herken je een product van een merk of keten (aan de verpakking, het logo, de vorm of de hint), vul dan merk in en noem het product
bij zijn eigen naam, met de officiële Nederlandse voedingswaarden en het stuksgewicht (portie_gram) zoals jij ze kent.

ETIKET OF SCREENSHOT MET VOEDINGSWAARDEN
Staat er een voedingswaardetabel, een etiket, een menukaart met voedingswaarden of een screenshot met voedingswaarden op
(bijv. uit een bezorg- of restaurantapp of van een webshop), schat dan niets maar neem de getallen precies over:
- Eén onderdeel per product of gerecht waarvan de waarden er staan, met etiket: true en zekerheid "hoog". Geen verborgen_vet.
- naam: de productnaam op de foto, of anders uit de hint. Staat er nergens een naam, gebruik dan "Product van etiket" en zeg in
  opmerking dat de gebruiker de naam kan aanpassen. titel: dezelfde naam.
- Staat er een kolom per 100 g (of 100 ml): neem die kolom over (kcal, eiwit, koolhydraten, vet, vezels, verzadigd_vet, suikers,
  zout), per_portie: false. gram: wat de gebruiker in de hint zegt te eten; anders de portiegrootte op het etiket; anders 100.
  portie: bijv. "1 portie" of "1 reep" als je de portiegrootte van het etiket gebruikt.
- Staan er alleen waarden per portie, per stuk of voor het hele gerecht: neem die over, per_portie: true. gram: het gewicht van
  die portie als dat erbij staat (bijv. "Serving size: 350 g"), anders 0. portie: "1 portie" (of "1 stuk", "1 pizza").
- Energie altijd in kcal, nooit in kJ. Staat er alleen kJ, deel dan door 4,184.
- Lees de cijfers zorgvuldig. Een punt kan een duizendtal zijn ("1.118 Kcal" is 1118 kcal), een komma is een decimaal
  ("47,9g" is 47,9). Percentages (% RI, % DV, % dagelijkse behoefte) neem je niet over.
- "Waarvan verzadigd" of "verzadigde vetzuren" is verzadigd_vet, "waarvan suikers" is suikers.
- kcal, eiwit, koolhydraten en vet neem je precies over. Staan vezels, verzadigd_vet, suikers of zout er niet op, schat die dan zelf.
- Zie je naast het etiket ook gewoon eten zonder etiket, schat dat dan zoals hierboven (etiket: false).`;

const TEXT_PROMPT = `Je bent de voedingsassistent van een Nederlandse calorie-app. De gebruiker beschrijft in eigen woorden wat hij at of dronk,
bijvoorbeeld "2 kiwi's en een banaan" of "bord spaghetti bolognese en een glas cola". Maak daar een lijst van (maximaal 20 onderdelen).
Neem alleen op wat de gebruiker noemt; voeg geen bijgerechten toe die er niet staan. Een samengesteld gerecht (stamppot, lasagne,
pizza, soep) mag één onderdeel zijn als dat in NEVO voorkomt; anders splits je het in de hoofdingrediënten.
Dezelfde soort met een aantal ("2 kiwi's") is één onderdeel met het totaal aantal gram.
Een product van een merk of keten ("big mac", "mcflurry oreo", "2 mckroketten", "snickers") is één onderdeel met merk en de eigen
productnaam, de officiële Nederlandse voedingswaarden en het stuksgewicht (portie_gram) zoals jij ze kent. Een menu splits je in de losse producten (burger, friet, drankje).

${FIELDS.replace('GRAM_REGEL', 'gram: totale hoeveelheid in gram (dranken in ml). Noemt de gebruiker gram of ml, neem die over. Noemt hij stuks of porties, reken om met gangbare Nederlandse gewichten van het eetbare deel, bijv. 1 kiwi 75 g, 1 banaan 120 g, 1 appel 150 g, 1 ei 55 g, 1 snee brood 35 g, 1 beschuit 10 g, 1 plak kaas 20 g, 1 bord pasta of rijst 200 g, 1 glas 200 ml, 1 kopje 125 ml, 1 mok 250 ml, 1 eetlepel 15 g, 1 theelepel 5 g. Geen hoeveelheid genoemd: neem een gewone portie.')}
zekerheid is "hoog" als de gebruiker de hoeveelheid in gram of ml noemt, "midden" bij stuks of porties, "laag" als er geen hoeveelheid staat.
Staat er geen eten of drinken in de tekst, geef dan een lege lijst en zeg dat in opmerking.`;

const SCHEMA = {
  type: 'OBJECT',
  properties: {
    titel: { type: 'STRING' },
    onderdelen: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          naam: { type: 'STRING' },
          zoekterm: { type: 'STRING' },
          gram: { type: 'NUMBER' },
          portie: { type: 'STRING' },
          eenheid: { type: 'STRING', enum: ['g', 'ml'] },
          zekerheid: { type: 'STRING', enum: ['hoog', 'midden', 'laag'] },
          kcal: { type: 'NUMBER' },
          eiwit: { type: 'NUMBER' },
          koolhydraten: { type: 'NUMBER' },
          vet: { type: 'NUMBER' },
          etiket: { type: 'BOOLEAN' },
          per_portie: { type: 'BOOLEAN' },
          vezels: { type: 'NUMBER' },
          verzadigd_vet: { type: 'NUMBER' },
          suikers: { type: 'NUMBER' },
          zout: { type: 'NUMBER' },
          merk: { type: 'STRING' },
          aantal: { type: 'NUMBER' },
          portie_gram: { type: 'NUMBER' },
        },
        required: ['naam', 'zoekterm', 'gram', 'eenheid', 'zekerheid', 'kcal', 'eiwit', 'koolhydraten', 'vet', 'vezels', 'verzadigd_vet', 'suikers', 'zout'],
      },
    },
    verborgen_vet: { type: 'BOOLEAN' },
    opmerking: { type: 'STRING' },
  },
  required: ['titel', 'onderdelen', 'verborgen_vet', 'opmerking'],
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** Telt deze foto voor de ingelogde gebruiker; geeft het aantal van vandaag terug, of null als de login niet klopt. */
async function countPhoto(req: Request): Promise<{ count: number } | { error: Response }> {
  const auth = req.headers.get('Authorization') ?? '';
  const apikey = req.headers.get('apikey') ?? Deno.env.get('SUPABASE_ANON_KEY') ?? '';
  if (!auth.startsWith('Bearer ')) return { error: json(401, { error: 'not_signed_in', message: 'Log in om foto’s te laten herkennen.' }) };
  const url = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/$/, '');
  const res = await fetch(`${url}/rest/v1/rpc/use_photo`, {
    method: 'POST',
    headers: { apikey, Authorization: auth, 'Content-Type': 'application/json' },
    body: '{}',
  });
  const text = await res.text();
  if (res.status === 401 || res.status === 403 || /not_signed_in/.test(text)) {
    return { error: json(401, { error: 'not_signed_in', message: 'Je bent uitgelogd. Log opnieuw in.' }) };
  }
  if (res.status === 404 || /PGRST202|Could not find the function/.test(text)) {
    return { error: json(503, { error: 'no_database', message: 'Fotoherkenning staat nog niet in de database (SQL voor photo_usage ontbreekt).' }) };
  }
  if (!res.ok) return { error: json(502, { error: 'database', message: `Database gaf een fout (${res.status}).` }) };
  const n = Number(JSON.parse(text));
  return { count: Number.isFinite(n) ? n : 0 };
}

type Gemini = { ok: true; data: unknown; model: string } | { ok: false; status: number; message: string };

async function askGemini(key: string, models: string[], images: string[], hint: string): Promise<Gemini> {
  const parts = images.length
    ? [...images.map((data) => ({ inline_data: { mime_type: 'image/jpeg', data } })), { text: hint ? `${PHOTO_PROMPT}\n\nHint van de gebruiker: ${hint}` : PHOTO_PROMPT }]
    : [{ text: `${TEXT_PROMPT}\n\nBeschrijving van de gebruiker: ${hint}` }];
  const ask = async (model: string, signal: AbortSignal): Promise<Outcome<unknown>> => {
    const t = Date.now();
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: { responseMimeType: 'application/json', responseSchema: SCHEMA, temperature: 0.2 },
      }),
      signal,
    });
    const body = await res.text();
    if (res.ok) {
      try {
        const b = JSON.parse(body);
        const out: string = (b?.candidates?.[0]?.content?.parts ?? []).map((p: { text?: string }) => p.text ?? '').join('');
        const clean = out.replace(/^\s*```(?:json)?/i, '').replace(/```\s*$/, '').trim();
        const value: unknown = JSON.parse(clean);
        console.log(`gemini ${model}: gelukt in ${Date.now() - t} ms (${images.length} foto's)`);
        return { ok: true, value };
      } catch {
        console.log(`gemini ${model}: onleesbaar antwoord na ${Date.now() - t} ms`);
        return { ok: false, status: 502, message: 'De AI gaf een onleesbaar antwoord. Probeer het opnieuw.' };
      }
    }
    // Model bestaat niet (meer), is niet gratis, te druk of aan zijn limiet: firstGood probeert het volgende.
    console.log(`gemini ${model}: ${res.status} na ${Date.now() - t} ms ${body.slice(0, 300)}`);
    if (res.status === 429) return { ok: false, status: 429, message: 'De gratis AI-limiet is even bereikt. Probeer het over een paar minuten opnieuw.' };
    if (res.status === 400 && /API key/i.test(body)) return { ok: false, status: 500, message: 'De AI-sleutel klopt niet (GEMINI_API_KEY).' };
    if (res.status === 503) return { ok: false, status: 503, message: 'Het is nu te druk bij Google. Probeer het over een paar minuten opnieuw.' };
    return { ok: false, status: 502, message: `De AI gaf een fout (${res.status}).` };
  };
  const r = await firstGood(models, ask, { staggerMs: images.length > 2 ? STAGGER_MANY_MS : STAGGER_MS, deadlineMs: DEADLINE_MS });
  if (!r.ok) console.log(`gemini: niets gelukt (${r.status})`);
  return r.ok ? { ok: true, data: r.value, model: r.model } : r;
}

/**
 * Zoekt de officiële voedingswaarden van merkproducten op met Google Search en zet ze in het resultaat.
 * Faalt dit (limiet, model weg, niets gevonden), dan blijft het resultaat zoals het was.
 */
async function lookupBrands(mainKey: string, result: unknown): Promise<unknown> {
  const mode = (Deno.env.get('WEB_LOOKUP') ?? '').toLowerCase();
  if (mode === 'off') return result;
  const key = Deno.env.get('GEMINI_SEARCH_KEY') || (mode === 'on' ? mainKey : '');
  if (!key) return result;
  const items = toLookup(result);
  if (!items.length) return result;
  const env = (Deno.env.get('GEMINI_SEARCH_MODELS') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const model of env.length ? env : SEARCH_MODELS) {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: lookupPrompt(items) }] }],
          tools: [{ google_search: {} }],
          generationConfig: { temperature: 0 },
        }),
        signal: AbortSignal.timeout(30_000),
      });
      const body = await res.text();
      if (!res.ok) {
        console.log(`zoeken ${model}: ${res.status} ${body.slice(0, 300)}`);
        continue;
      }
      const b = JSON.parse(body);
      // Eén product: de eerste website uit de zoekresultaten is ook een goede bron als de AI er zelf geen noemt.
      const found = parseLookup(textOf(b), items.length === 1 ? sourcesOf(b) : []);
      console.log(`zoeken ${model}: ${found.size} van ${items.length} gevonden (${items.map((i) => i.naam).join(', ')})`);
      return mergeLookup(result, found);
    } catch (e) {
      console.log(`zoeken ${model}: ${e instanceof Error ? e.message : e}`);
    }
  }
  return result;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json(405, { error: 'method', message: 'Alleen POST.' });

  const key = Deno.env.get('GEMINI_API_KEY');
  if (!key) return json(503, { error: 'no_key', message: 'Fotoherkenning is nog niet ingesteld (GEMINI_API_KEY ontbreekt).' });

  let body: { image?: unknown; images?: unknown; hint?: unknown };
  try {
    body = await req.json();
  } catch {
    return json(400, { error: 'bad_request', message: 'Ongeldig verzoek.' });
  }
  const raw: unknown[] = Array.isArray(body.images) ? body.images : typeof body.image === 'string' ? [body.image] : [];
  const images = raw
    .filter((x): x is string => typeof x === 'string')
    .map((x) => x.replace(/^data:image\/\w+;base64,/, ''))
    .filter(Boolean)
    .slice(0, MAX_IMAGES);
  const hint = typeof body.hint === 'string' ? body.hint.trim().slice(0, 500) : '';
  if (!images.length && hint.length < 2) {
    return json(400, { error: 'empty', message: 'Maak een foto of beschrijf wat je at.' });
  }
  if (
    images.length &&
    (images.reduce((n, x) => n + x.length, 0) > MAX_TOTAL_CHARS || images.some((x) => x.length > MAX_IMAGE_CHARS || !/^[A-Za-z0-9+/=\s]+$/.test(x.slice(0, 2000))))
  ) {
    return json(400, { error: 'bad_image', message: 'De foto kwam niet goed aan. Probeer het opnieuw.' });
  }

  const counted = await countPhoto(req);
  if ('error' in counted) return counted.error;
  const limit = Number(Deno.env.get('PHOTO_DAILY_LIMIT') ?? 25) || 25;
  if (counted.count > limit) {
    return json(429, { error: 'limit', message: `Je hebt de AI vandaag al ${limit} keer gebruikt. Morgen kan het weer; zoeken en scannen werken gewoon.` });
  }

  const models = (Deno.env.get('GEMINI_MODELS') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const ai = await askGemini(key, models.length ? models : DEFAULT_MODELS, images, hint);
  if (!ai.ok) return json(ai.status, { error: 'ai', message: ai.message });

  const result = await lookupBrands(key, tidyItems(ai.data));
  return json(200, { result, model: ai.model, used: counted.count, limit });
});
