// AI-herkenning: foto maken, kiezen uit de galerij of gewoon beschrijven wat je at ("2 kiwi's en een banaan").
// De AI laat zien wat het is met (geschatte) grammen, en jij keurt het goed ("Dit zie ik") voordat het in je dagboek komt. Voedingswaarden komen uit NEVO
// en je eigen producten; alleen als daar niets bij past, gebruiken we de schatting van de AI.
// Foto van een etiket of een screenshot met voedingswaarden: dan gelden precies die waarden (bron "Van etiket"); de naam kun je
// aanpassen en zonder portiegewicht tel je in porties. Merkproducten (Big Mac): eigen product met op internet opgezochte waarden.
// Lukt het niet, dan kun je het opnieuw proberen met dezelfde foto of tekst, en een gemaakte foto in je galerij bewaren.
// Met `barcode` (vanaf de scanner, als de barcode niet werkte): het herkende product wordt aan die barcode gekoppeld.

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Image, Pressable, TextInput, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as IMns from 'expo-image-manipulator';
import { nl } from '../logic/calc';
import { Food, unitOf } from '../logic/off';
import { nevoToFood, searchIn } from '../logic/nevo';
import { searchMine } from '../logic/mine';
import { Confidence, Finders, MatchSource, PhotoItem, canRetryPhoto, matchAll, matchItem, parsePhotoResult, photoTotals, renameLabel } from '../logic/photofood';
import { NEVO } from '../data/nevo';
import { savePhotoToGallery } from '../savePhoto';
import { cloudConfigured, recognizeFood, useCloudStatus } from '../cloud';
import { MEALS, MealId, itemsKey, mealLabel, useApp } from '../store';
import { useNav } from '../nav';
import { C, F, shadow } from '../theme';
import { BackHeader, Button, Card, Chip, Empty, IconButton, Row, Screen, Segmented, T } from '../ui';
import { prettyCode } from '../logic/barcodes';

const IM: any = IMns;

/** Foto verkleinen tot max. 1024 px en als base64-JPEG teruggeven (scheelt upload, blijft scherp genoeg). */
async function shrink(uri: string, width: number, height: number): Promise<string | null> {
  const resize = width >= height ? { width: Math.min(1024, width || 1024) } : { height: Math.min(1024, height || 1024) };
  if (IM.ImageManipulator?.manipulate) {
    const ctx = IM.ImageManipulator.manipulate(uri);
    ctx.resize(resize);
    const img = await ctx.renderAsync();
    const saved = await img.saveAsync({ format: IM.SaveFormat.JPEG, base64: true, compress: 0.7 });
    return saved.base64 ?? null;
  }
  const r = await IM.manipulateAsync(uri, [{ resize }], { format: IM.SaveFormat.JPEG, base64: true, compress: 0.7 });
  return r.base64 ?? null;
}

type Line = {
  key: string;
  food: Food;
  grams: number;
  text: string;
  source: MatchSource;
  /** Wat de AI zag; ontbreekt bij iets wat je zelf hebt toegevoegd. */
  item?: PhotoItem;
  alternatives: Food[];
};

/** Max. aantal foto's uit de galerij per keer (alles gaat samen in één AI-aanvraag). */
const MAX_PHOTOS = 8;

/** Waar de herkenning vandaan komt: één of meer foto's (uris) of alleen je beschrijving (uris leeg). */
type Phase =
  | { kind: 'start' }
  | { kind: 'busy'; uris: string[] }
  | { kind: 'result'; uris: string[]; empty: boolean; title: string; note: string; hiddenFat: boolean; used: number | null; limit: number | null }
  | { kind: 'error'; message: string; retry: boolean };

/** De laatste poging, om hem opnieuw te kunnen doen. `taken` = net gemaakt met de camera (staat dus nog niet in je galerij). */
type Attempt = { uris: string[]; getImages: () => Promise<string[]>; taken: boolean };
/** Een foto in je galerij bewaren: bezig, gelukt of mislukt (met uitleg). */
type Saved = { uri: string; state: 'busy' | 'done' | 'bad'; message?: string };

let counter = 0;
const nextKey = () => `l${++counter}`;

const sourceOf = (f: Food): MatchSource =>
  f.id.startsWith('ai:')
    ? 'ai'
    : f.id.startsWith('label:')
      ? 'label'
      : f.id.startsWith('merk:')
        ? 'merk'
        : f.source === 'nevo'
          ? 'nevo'
          : 'mine';
const SOURCE_LABEL: Record<MatchSource, string> = {
  nevo: 'NEVO',
  mine: 'Jouw product',
  ai: 'Schatting (AI)',
  label: 'Van etiket',
  merk: 'Merkproduct',
};

/** Alleen in porties (etiket zonder portiegewicht): je vult het aantal porties in, geen grammen. */
const portionOnly = (f: Food) => !!f.servingOnly && !!f.servingG && f.servingG > 0;
const countText = (x: number) => String(Math.round(x * 10) / 10).replace('.', ',');
/** Wat er in het invulveld staat: grammen, of het aantal porties. */
const amountOf = (f: Food, grams: number) => (portionOnly(f) ? countText(grams / f.servingG!) : String(grams));
const LABEL_FALLBACK = 'Product van etiket';
const CONF_LABEL: Record<Confidence, string> = { hoog: 'hoeveelheid vrij zeker', midden: 'hoeveelheid geschat', laag: 'hoeveelheid onzeker' };

export function PhotoScreen({ meal: startMeal, date, text, barcode }: { meal: MealId; date: string; text?: string; barcode?: string }) {
  const { state, actions } = useApp();
  const nav = useNav();
  const cloud = useCloudStatus();
  const [meal, setMeal] = useState<MealId>(startMeal);
  const [hint, setHint] = useState(text ?? '');
  const [phase, setPhase] = useState<Phase>({ kind: 'start' });
  const [lines, setLines] = useState<Line[]>([]);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [saved, setSaved] = useState<Saved | null>(null);
  /** Welke regel aan de barcode wordt gekoppeld (alleen met `barcode`). */
  const [linkKey, setLinkKey] = useState<string | null>(null);

  const find: Finders = useMemo(
    () => ({
      nevo: (q: string) => searchIn(NEVO.items, q, 10).map(nevoToFood),
      mine: (q: string) => searchMine(state, q),
    }),
    [state.foods, state.recent, state.favorites],
  );

  const signedIn = !!cloud.email;

  /** Stuurt een foto (base64) of alleen de beschrijving naar de AI en zet het resultaat klaar om na te kijken. */
  const recognize = async (a: Attempt) => {
    const { uris, getImages } = a;
    setAttempt(a);
    setPhase({ kind: 'busy', uris });
    setLines([]);
    setOpenKey(null);
    setAdding(false);
    try {
      const images = uris.length ? await getImages() : [];
      if (uris.length && images.length < uris.length) throw new Error(uris.length > 1 ? 'Een van de foto’s kon niet worden gelezen. Probeer andere foto’s.' : 'De foto kon niet worden gelezen. Probeer een andere.');
      const reply = await recognizeFood(images, hint.trim());
      const result = parsePhotoResult(reply.result);
      const matches = matchAll(result, find);
      const next: Line[] = matches.map((m) => ({ key: nextKey(), food: m.food, grams: m.grams, text: amountOf(m.food, m.grams), source: m.source, item: m.item, alternatives: m.alternatives }));
      setLines(next);
      // Voor de barcode: liefst het product van het etiket, anders het eerste.
      setLinkKey((next.find((l) => l.source === 'label') ?? next[0])?.key ?? null);
      setPhase({ kind: 'result', uris, empty: !next.length, title: result.title, note: result.note, hiddenFat: result.hiddenFat, used: reply.used, limit: reply.limit });
    } catch (e: any) {
      setPhase({ kind: 'error', message: e?.message ?? 'Herkennen lukte niet. Probeer het opnieuw.', retry: canRetryPhoto(e?.code) });
    }
  };

  const describe = () => {
    if (hint.trim().length < 2) return;
    recognize({ uris: [], getImages: async () => [], taken: false });
  };

  /** Dezelfde foto('s) nog een keer, met de tekst die er nu staat als hint. */
  const retry = () => {
    if (attempt?.uris.length) recognize(attempt);
    else describe();
  };

  const savePhoto = async (uri: string) => {
    setSaved({ uri, state: 'busy' });
    try {
      await savePhotoToGallery(uri);
      setSaved({ uri, state: 'done' });
    } catch (e: any) {
      setSaved({ uri, state: 'bad', message: e?.message ?? 'onbekende fout' });
    }
  };

  // Vanuit het zoekveld ("Laat de AI dit invullen") meteen starten.
  const started = useRef(false);
  useEffect(() => {
    if (started.current || !text || text.trim().length < 2 || !signedIn) return;
    started.current = true;
    describe();
  }, [signedIn]);

  const pick = async (from: 'camera' | 'library') => {
    try {
      if (from === 'camera') {
        const p = await ImagePicker.requestCameraPermissionsAsync();
        if (!p.granted) {
          setPhase({ kind: 'error', message: 'De app mag de camera niet gebruiken. Zet het aan bij de app-instellingen van Android, of kies een foto uit je galerij.', retry: false });
          return;
        }
      }
      const opts: any = { mediaTypes: ['images'], quality: 1 };
      if (from === 'library') {
        opts.allowsMultipleSelection = true;
        opts.selectionLimit = MAX_PHOTOS;
        opts.orderedSelection = true;
      }
      const res = from === 'camera' ? await ImagePicker.launchCameraAsync(opts) : await ImagePicker.launchImageLibraryAsync(opts);
      if (res.canceled || !res.assets?.length) return;
      const assets = res.assets.slice(0, MAX_PHOTOS);
      await recognize({
        uris: assets.map((a) => a.uri),
        getImages: async () => {
          const out: string[] = [];
          for (const a of assets) {
            const b = await shrink(a.uri, a.width, a.height);
            if (b) out.push(b);
          }
          return out;
        },
        taken: from === 'camera',
      });
    } catch (e: any) {
      setPhase({ kind: 'error', message: e?.message ?? 'De camera of galerij openen lukte niet.', retry: false });
    }
  };

  const update = (key: string, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const setGrams = (l: Line, text: string) => {
    const n = Number(text.replace(',', '.'));
    const g = Number.isFinite(n) && n > 0 ? n * (portionOnly(l.food) ? l.food.servingG! : 1) : 0;
    update(l.key, { text, grams: Math.min(5000, g) });
  };
  const step = (l: Line, d: number) => {
    if (portionOnly(l.food)) {
      // Per halve portie.
      const size = l.food.servingG!;
      const c = Math.max(0, Math.round((l.grams / size + Math.sign(d) * 0.5) * 2) / 2);
      update(l.key, { grams: c * size, text: countText(c) });
      return;
    }
    const g = Math.max(0, Math.round((l.grams + d) / 5) * 5);
    update(l.key, { grams: g, text: String(g) });
  };
  const choose = (l: Line, f: Food) => {
    const alts = [l.food, ...l.alternatives].filter((x) => x.id !== f.id);
    update(l.key, { food: f, source: sourceOf(f), alternatives: alts, text: amountOf(f, l.grams) });
    setOpenKey(null);
  };
  const rename = (l: Line, name: string) => update(l.key, { food: { ...renameLabel(l.food, name), name } });
  const remove = (key: string) => setLines((ls) => ls.filter((l) => l.key !== key));
  const addFood = (f: Food, grams?: number) => {
    const g = grams ?? state.lastPortion[f.id] ?? f.servingG ?? 100;
    setLines((ls) => [...ls, { key: nextKey(), food: f, grams: g, text: amountOf(f, g), source: sourceOf(f), alternatives: [] }]);
    setAdding(false);
  };
  const addFat = (name: string, query: string, grams: number) => {
    const item: PhotoItem = { name, query, grams, unit: 'g', confidence: 'midden', portion: '', per: { kcal: 880, e: 0, k: 0, v: 99 } };
    const m = matchItem(item, find);
    setLines((ls) => [...ls, { key: nextKey(), food: m.food, grams, text: String(grams), source: m.source, item, alternatives: m.alternatives }]);
  };

  const valid = lines.filter((l) => l.grams > 0);
  const totals = photoTotals(valid);
  // Naam van een etiket-product: leeg getypt = de standaardnaam.
  const items = valid.map((l) => ({
    food: l.source === 'label' ? renameLabel(l.food, l.food.name.trim() || LABEL_FALLBACK) : l.food,
    grams: l.grams,
  }));
  const hasLabel = lines.some((l) => l.source === 'label');
  const hasBrand = lines.some((l) => l.source === 'merk');
  const hasEstimate = lines.some((l) => l.source !== 'label' && l.source !== 'merk');
  // Eén product van een etiket: de maaltijd heet zoals jij het product noemt.
  const title =
    phase.kind !== 'result' ? 'Maaltijd' : items.length === 1 && lines.length === 1 && lines[0].source === 'label' ? items[0].food.name : phase.title;

  // Het product dat aan de barcode wordt gekoppeld (zelfde versie als in `items`, dus met de naam die je gaf).
  const linkLine = barcode ? (valid.find((l) => l.key === linkKey) ?? valid[0]) : undefined;
  const linkFood = linkLine ? items[valid.indexOf(linkLine)]?.food : undefined;

  const logIt = (asFav: boolean) => {
    if (!items.length) return;
    if (barcode && linkFood) actions.linkBarcode(barcode, linkFood);
    if (asFav && !state.favMeals.some((f) => itemsKey(f.items) === itemsKey(items))) actions.toggleFavMeal(title, items);
    actions.addFavMealTo({ id: 'foto', name: title, items }, date, meal);
    nav.home();
  };

  /** Alleen bewaren en koppelen, zonder iets in je dagboek te zetten; daarna het productscherm. */
  const linkOnly = () => {
    if (!barcode || !linkFood) return;
    actions.linkBarcode(barcode, linkFood);
    nav.replace({ name: 'product', food: linkFood, meal, date, linkedCode: barcode });
  };

  // Na een mislukte poging: de foto (die ben je dus niet kwijt), opnieuw proberen en een gemaakte foto bewaren.
  const photo = attempt?.taken ? attempt.uris[0] : undefined;
  const photoSaved = saved && saved.uri === photo ? saved : null;
  const canRetry = phase.kind === 'error' ? phase.retry : true;
  const failed =
    attempt && phase.kind !== 'busy' && phase.kind !== 'start' ? (
      <>
        {phase.kind === 'error' && attempt.uris.length ? <Thumbs uris={attempt.uris} height={attempt.uris.length > 1 ? 90 : 160} /> : null}
        {canRetry ? (
          <Button
            label={attempt.uris.length > 1 ? 'Opnieuw met deze foto’s' : attempt.uris.length ? 'Opnieuw met deze foto' : 'Opnieuw proberen'}
            icon="refresh"
            small
            disabled={!attempt.uris.length && hint.trim().length < 2}
            onPress={retry}
          />
        ) : null}
        {photo && photoSaved?.state !== 'done' ? (
          <Button
            label={photoSaved?.state === 'busy' ? 'Bewaren…' : 'Foto bewaren op je telefoon'}
            icon="download"
            variant="outline"
            small
            disabled={photoSaved?.state === 'busy'}
            onPress={() => savePhoto(photo)}
          />
        ) : null}
        {photoSaved?.state === 'done' ? (
          <T size={13} weight="semibold" color={C.accent} style={{ textAlign: 'center' }}>
            Bewaard in je galerij. Je kunt hem later kiezen via Galerij.
          </T>
        ) : photoSaved?.state === 'bad' ? (
          <T size={13} color={C.warn} style={{ lineHeight: 19 }}>
            Bewaren lukte niet: {photoSaved.message}
          </T>
        ) : null}
      </>
    ) : null;

  if (!cloudConfigured || !signedIn) {
    return (
      <Screen>
        <BackHeader title="Herkennen met AI" onBack={nav.back} />
        <Empty
          title="Log in om de AI te gebruiken"
          text="Foto's en beschrijvingen worden op de server herkend, zodat de AI-sleutel geheim blijft. Daarvoor moet je ingelogd zijn. Zoeken en scannen werken ook zonder."
        >
          <Button small variant="outline" label="Inloggen" onPress={() => nav.push({ name: 'cloud' })} />
        </Empty>
      </Screen>
    );
  }

  return (
    <Screen>
      <BackHeader title={phase.kind === 'result' ? 'Dit zie ik' : 'Herkennen met AI'} onBack={nav.back} />

      {phase.kind === 'start' || phase.kind === 'error' ? (
        <>
          {phase.kind === 'error' ? (
            <Card style={{ borderWidth: 1.5, borderColor: C.warn }}>
              <T size={15} weight="bold" color={C.warn}>
                Dat lukte niet
              </T>
              <T size={14} color={C.soft} style={{ lineHeight: 20 }}>
                {phase.message}
              </T>
              {failed}
            </Card>
          ) : barcode ? (
            <Card style={{ backgroundColor: C.accentTint, shadowOpacity: 0, elevation: 0, gap: 4 }}>
              <T size={15} weight="bold">
                Barcode {prettyCode(barcode)}
              </T>
              <T size={14} color={C.soft} style={{ lineHeight: 20 }}>
                Maak een foto van het etiket met de voedingswaarden (en liefst de naam). De AI neemt de waarden over en het product wordt aan deze barcode gekoppeld, zodat de scanner het de volgende keer meteen vindt.
              </T>
            </Card>
          ) : (
            <T size={14} color={C.muted} style={{ lineHeight: 20 }}>
              Beschrijf wat je at, of maak een foto van je bord. De AI maakt er een lijst van met grammen; jij kijkt het na voordat het in je dagboek komt. Een foto van een etiket of een screenshot met voedingswaarden kan ook: dan neemt de AI die waarden over.
            </T>
          )}
          <View style={{ gap: 6 }}>
            <T size={13} weight="semibold" color={C.muted}>
              Wat at of dronk je?
            </T>
            <TextInput
              accessibilityLabel="Beschrijf wat je at"
              value={hint}
              onChangeText={setHint}
              placeholder="Bijv. 2 kiwi's en een banaan"
              placeholderTextColor="#9A9D96"
              multiline
              maxLength={500}
              style={{
                minHeight: 48,
                borderWidth: 1.5,
                borderColor: C.line,
                borderRadius: 12,
                backgroundColor: C.card,
                paddingHorizontal: 14,
                paddingVertical: 12,
                fontFamily: F.regular,
                fontSize: 15,
                color: C.ink,
              }}
            />
          </View>
          <Button
            label="Herken tekst"
            icon="edit"
            variant={phase.kind === 'error' ? 'outline' : 'primary'}
            disabled={hint.trim().length < 2}
            onPress={describe}
          />
          <T size={13} weight="semibold" color={C.muted} style={{ textAlign: 'center', marginVertical: 2 }}>
            of met een foto, of met meerdere uit je galerij (je tekst geldt dan als hint)
          </T>
          <Row style={{ gap: 10 }}>
            <Button label="Foto maken" icon="camera" variant="outline" onPress={() => pick('camera')} style={{ flex: 1 }} small />
            <Button label="Galerij (meerdere)" icon="image" variant="outline" onPress={() => pick('library')} style={{ flex: 1 }} small />
          </Row>
          <T size={12} color={C.muted} style={{ lineHeight: 17 }}>
            Je tekst of foto gaat via onze server naar Google Gemini en wordt niet bewaard.
          </T>
        </>
      ) : null}

      {phase.kind === 'busy' ? (
        <Card style={{ alignItems: 'center', gap: 14 }}>
          {phase.uris.length ? (
            <Thumbs uris={phase.uris} height={phase.uris.length > 1 ? 110 : 220} />
          ) : (
            <T size={15} color={C.soft} style={{ textAlign: 'center', fontStyle: 'italic' }}>
              “{hint.trim()}”
            </T>
          )}
          <ActivityIndicator color={C.accent} />
          <T size={15} weight="semibold">
            {phase.uris.length > 1 ? `Even kijken wat er op je ${phase.uris.length} foto’s staat…` : phase.uris.length ? 'Even kijken wat er op je foto staat…' : 'Even uitzoeken wat je bedoelt…'}
          </T>
        </Card>
      ) : null}

      {phase.kind === 'result' ? (
        <>
          <Row style={{ gap: 12 }}>
            {phase.uris.length ? <Image source={{ uri: phase.uris[0] }} style={{ width: 72, height: 72, borderRadius: 12 }} resizeMode="cover" /> : null}
            <View style={{ flex: 1, gap: 2 }}>
              <T size={17} weight="bold" numberOfLines={2}>
                {title}
              </T>
              <T size={13} color={C.muted}>
                {lines.length ? `${nl(totals.kcal)} kcal · E ${nl(totals.e)} g · K ${nl(totals.k)} g · V ${nl(totals.v)} g` : 'Niets herkend'}
              </T>
            </View>
          </Row>

          {phase.note ? (
            <Card style={{ backgroundColor: C.accentTint, shadowOpacity: 0, elevation: 0 }}>
              <T size={14} color={C.soft} style={{ lineHeight: 20 }}>
                {phase.note}
              </T>
            </Card>
          ) : null}

          {phase.empty && !lines.length ? <Card>{failed}</Card> : null}

          {lines.map((l) => (
            <LineCard
              key={l.key}
              line={l}
              open={openKey === l.key}
              onToggle={() => setOpenKey(openKey === l.key ? null : l.key)}
              onText={(t) => setGrams(l, t)}
              onRename={(n) => rename(l, n)}
              onStep={(d) => step(l, d)}
              onChoose={(f) => choose(l, f)}
              onRemove={() => remove(l.key)}
              find={find}
            />
          ))}

          {phase.hiddenFat ? (
            <Card>
              <T size={15} weight="bold">
                Gebakken in olie of boter?
              </T>
              <T size={14} color={C.muted} style={{ lineHeight: 20 }}>
                {phase.uris.length ? 'Dat zie je niet goed op een foto' : 'Dat stond er niet bij'}, maar het telt flink mee. Een eetlepel is ongeveer 10 g.
              </T>
              <Row style={{ gap: 8 }}>
                <Button small variant="outline" label="+ Olie 10 g" onPress={() => addFat('Olijfolie', 'olie olijf', 10)} style={{ flex: 1 }} />
                <Button small variant="outline" label="+ Boter 10 g" onPress={() => addFat('Boter', 'boter', 10)} style={{ flex: 1 }} />
              </Row>
            </Card>
          ) : null}

          {adding ? (
            <Card>
              <Row style={{ justifyContent: 'space-between' }}>
                <T size={15} weight="bold">
                  Iets toevoegen
                </T>
                <IconButton icon="close" label="Sluiten" onPress={() => setAdding(false)} iconSize={18} />
              </Row>
              <Picker find={find} onPick={(f) => addFood(f)} autoFocus />
            </Card>
          ) : (
            <Button small variant="ghost" icon="plus" label="Iets toevoegen dat mist" onPress={() => setAdding(true)} />
          )}

          {barcode && linkLine && linkFood ? (
            <Card style={{ gap: 8 }}>
              <T size={15} weight="bold">
                Barcode {prettyCode(barcode)}
              </T>
              {valid.length > 1 ? (
                <>
                  <T size={13} color={C.muted}>
                    Welk product hoort bij deze barcode?
                  </T>
                  <Row style={{ gap: 8, flexWrap: 'wrap' }}>
                    {valid.map((l, i) => (
                      <Chip key={l.key} wide label={items[i].food.name} on={l.key === linkLine.key} onPress={() => setLinkKey(l.key)} />
                    ))}
                  </Row>
                </>
              ) : (
                <T size={13} color={C.muted} style={{ lineHeight: 19 }}>
                  Wordt gekoppeld aan "{linkFood.name}". De scanner vindt het daarna meteen.
                </T>
              )}
            </Card>
          ) : null}

          <View style={{ gap: 6 }}>
            <T size={13} weight="semibold" color={C.muted}>
              Toevoegen aan
            </T>
            <Segmented<MealId> options={MEALS.map((m) => ({ value: m.id, label: m.label }))} value={meal} onChange={setMeal} />
          </View>

          <Button label={`Toevoegen aan ${mealLabel(meal).toLowerCase()}`} disabled={!items.length} onPress={() => logIt(false)} />
          <Button
            small
            variant="outline"
            icon="heart"
            label="Toevoegen en bewaren als favoriet"
            disabled={!items.length}
            onPress={() => logIt(true)}
          />
          {barcode && linkFood ? <Button small variant="ghost" icon="barcode" label="Alleen koppelen, niet toevoegen" onPress={linkOnly} /> : null}
          <Button small variant="ghost" icon={phase.uris.length ? 'camera' : 'edit'} label={phase.uris.length > 1 ? 'Nieuwe foto’s' : phase.uris.length ? 'Nieuwe foto' : 'Beschrijving aanpassen'} onPress={() => setPhase({ kind: 'start' })} />

          <T size={12} color={C.muted} style={{ lineHeight: 17 }}>
            {hasLabel ? 'Waarden van een etiket of screenshot zijn door de AI overgenomen: kijk ze na. ' : ''}
            {hasBrand ? 'Merkproducten zijn door de AI op internet opgezocht (of geschat als dat niet lukte): kijk de waarden na. ' : ''}
            {hasEstimate || !lines.length ? 'Grammen zijn een schatting van de AI: kijk ze na. ' : ''}
            {phase.used && phase.limit ? `Vandaag ${phase.used} van ${phase.limit} keer AI gebruikt. ` : ''}
            {hasEstimate ? 'Waarden: NEVO-online versie 2025/9.0, RIVM, Bilthoven, of je eigen producten.' : ''}
          </T>
        </>
      ) : null}
    </Screen>
  );
}

/** Eén of meer foto's naast elkaar (tijdens het herkennen). */
function Thumbs({ uris, height }: { uris: string[]; height: number }) {
  if (uris.length > 4) {
    return (
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, width: '100%' }}>
        {uris.map((u) => (
          <Image key={u} source={{ uri: u }} style={{ width: '23.5%', aspectRatio: 1, borderRadius: 10 }} resizeMode="cover" />
        ))}
      </View>
    );
  }
  return (
    <Row style={{ gap: 6, width: '100%' }}>
      {uris.map((u) => (
        <Image key={u} source={{ uri: u }} style={{ flex: 1, height, borderRadius: 14 }} resizeMode="cover" />
      ))}
    </Row>
  );
}

function LineCard({
  line: l,
  open,
  onToggle,
  onText,
  onRename,
  onStep,
  onChoose,
  onRemove,
  find,
}: {
  line: Line;
  open: boolean;
  onToggle: () => void;
  onText: (t: string) => void;
  onRename: (name: string) => void;
  onStep: (d: number) => void;
  onChoose: (f: Food) => void;
  onRemove: () => void;
  find: Finders;
}) {
  const byPortion = portionOnly(l.food);
  const u = byPortion ? (l.grams === l.food.servingG ? 'portie' : 'porties') : unitOf(l.food);
  const kcal = (l.food.per.kcal * l.grams) / 100;
  const label = l.source === 'label';
  const low = l.item?.confidence === 'laag';
  const brand = l.source === 'merk';
  const guessed = brand && !l.item?.web;
  const sub = [
    brand ? l.food.brand || SOURCE_LABEL.merk : SOURCE_LABEL[l.source],
    brand ? (l.item?.web ? `opgezocht${l.item.webSource ? ` op ${l.item.webSource}` : ''}` : 'schatting AI') : '',
    !label && !brand && l.item && l.item.name.toLowerCase() !== l.food.name.toLowerCase() ? `AI: ${l.item.name}` : '',
    l.item?.portion ? l.item.portion : l.item ? CONF_LABEL[l.item.confidence] : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <View style={{ backgroundColor: C.card, borderRadius: 16, padding: 12, paddingLeft: 16, gap: 10, ...shadow }}>
      <Row style={{ gap: 4, alignItems: 'flex-start' }}>
        <View style={{ flex: 1, gap: 2 }}>
          {label ? (
            <TextInput
              accessibilityLabel="Naam van het product"
              value={l.food.name}
              onChangeText={onRename}
              placeholder={LABEL_FALLBACK}
              placeholderTextColor="#9A9D96"
              maxLength={60}
              style={{
                borderBottomWidth: 1.5,
                borderColor: C.line,
                paddingVertical: 4,
                marginRight: 6,
                fontFamily: F.semibold,
                fontSize: 15,
                color: C.ink,
              }}
            />
          ) : (
            <T size={15} weight="semibold" numberOfLines={2}>
              {l.food.name}
            </T>
          )}
          <T size={12} color={l.source === 'ai' || guessed || low ? C.warn : C.muted} numberOfLines={2}>
            {sub}
          </T>
        </View>
        <IconButton icon="close" label={`${l.food.name} weghalen`} onPress={onRemove} iconSize={18} size={36} />
      </Row>
      <Row style={{ gap: 8 }}>
        <IconButton icon="minus" label="Minder" onPress={() => onStep(-10)} color={C.accent} bg={C.accentTint} size={40} />
        <View style={{ width: byPortion ? 120 : 92 }}>
          <TextInput
            accessibilityLabel={byPortion ? `Aantal porties ${l.food.name}` : `Hoeveelheid ${l.food.name}`}
            value={l.text}
            onChangeText={onText}
            keyboardType="decimal-pad"
            style={{
              height: 42,
              borderWidth: 1.5,
              borderColor: l.grams > 0 ? (low ? C.warn : C.line) : C.warn,
              borderRadius: 10,
              backgroundColor: C.card,
              paddingLeft: 12,
              paddingRight: byPortion ? 64 : 30,
              fontFamily: F.semibold,
              fontSize: 16,
              color: C.ink,
            }}
          />
          <T size={13} color={C.muted} style={{ position: 'absolute', right: 10, top: 12 }}>
            {u}
          </T>
        </View>
        <IconButton icon="plus" label="Meer" onPress={() => onStep(10)} color={C.accent} bg={C.accentTint} size={40} />
        <T size={15} weight="bold" style={{ flex: 1, textAlign: 'right' }}>
          {nl(kcal)} kcal
        </T>
      </Row>
      <Pressable accessibilityRole="button" onPress={onToggle} hitSlop={8}>
        <T size={13} weight="bold" color={C.accent}>
          {open ? 'Sluiten' : 'Ander product kiezen'}
        </T>
      </Pressable>
      {open ? (
        <View style={{ gap: 8 }}>
          {l.alternatives.map((f) => (
            <FoodOption key={f.id} food={f} onPress={() => onChoose(f)} />
          ))}
          <Picker find={find} onPick={onChoose} initial={l.item?.query ?? ''} />
        </View>
      ) : null}
    </View>
  );
}

function FoodOption({ food, onPress }: { food: Food; onPress: () => void }) {
  const src = sourceOf(food);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Kies ${food.name}`}
      onPress={onPress}
      style={({ pressed }) => ({ borderWidth: 1, borderColor: C.line, borderRadius: 12, paddingVertical: 8, paddingHorizontal: 12, opacity: pressed ? 0.7 : 1 })}
    >
      <T size={14} weight="semibold" numberOfLines={1}>
        {food.name}
      </T>
      <T size={12} color={C.muted} numberOfLines={1}>
        {SOURCE_LABEL[src]}
        {food.brand ? ` · ${food.brand}` : ''} · {nl(food.per.kcal)} kcal per 100 {unitOf(food)}
      </T>
    </Pressable>
  );
}

/** Zoeken in NEVO en je eigen producten, tijdens het typen. */
function Picker({ find, onPick, initial = '', autoFocus }: { find: Finders; onPick: (f: Food) => void; initial?: string; autoFocus?: boolean }) {
  const [q, setQ] = useState(initial);
  const hits = useMemo(() => {
    if (q.trim().length < 2) return [];
    const seen = new Set<string>();
    const out: Food[] = [];
    for (const f of [...find.mine(q).slice(0, 3), ...find.nevo(q).slice(0, 6)]) {
      if (seen.has(f.id)) continue;
      seen.add(f.id);
      out.push(f);
    }
    return out;
  }, [q, find]);
  return (
    <View style={{ gap: 8 }}>
      <TextInput
        accessibilityLabel="Zoek een product"
        value={q}
        onChangeText={setQ}
        autoFocus={autoFocus}
        placeholder="Zoek, bijv. rijst"
        placeholderTextColor="#9A9D96"
        style={{
          height: 44,
          borderWidth: 1.5,
          borderColor: C.line,
          borderRadius: 12,
          backgroundColor: C.card,
          paddingHorizontal: 14,
          fontFamily: F.regular,
          fontSize: 15,
          color: C.ink,
        }}
      />
      {hits.map((f) => (
        <FoodOption key={f.id} food={f} onPress={() => onPick(f)} />
      ))}
      {q.trim().length >= 2 && !hits.length ? (
        <T size={13} color={C.muted}>
          Niets gevonden. Probeer een ander woord; merkproducten vind je via het gewone zoeken.
        </T>
      ) : null}
    </View>
  );
}
