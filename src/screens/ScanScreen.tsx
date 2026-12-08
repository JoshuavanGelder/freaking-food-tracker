import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as IMns from 'expo-image-manipulator';
import { decodeJpegBase64 } from '../logic/photoscan';
import { readBarcodeFromFile } from '../../modules/barcode-photo';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { nl } from '../logic/calc';
import { Food, hasValidCheckDigit, isStoreLabel, lookupBarcode, normalizeBarcode, unitOf } from '../logic/off';
import { prettyCode, resolveBarcode } from '../logic/barcodes';
import { MealId, useApp } from '../store';
import { useNav } from '../nav';
import { C, shadow } from '../theme';
import { BackHeader, Button, Empty, Field, IconButton, Row, Screen, T } from '../ui';

const IM: any = IMns;

/** Foto verkleinen tot max. 1600 px breed en als base64-JPEG teruggeven. */
async function shrinkToBase64(uri: string): Promise<string | null> {
  if (IM.ImageManipulator?.manipulate) {
    const ctx = IM.ImageManipulator.manipulate(uri);
    ctx.resize({ width: 1600 });
    const img = await ctx.renderAsync();
    const saved = await img.saveAsync({ format: IM.SaveFormat.JPEG, base64: true, compress: 0.9 });
    return saved.base64 ?? null;
  }
  const r = await IM.manipulateAsync(uri, [{ resize: { width: 1600 } }], { format: IM.SaveFormat.JPEG, base64: true, compress: 0.9 });
  return r.base64 ?? null;
}

type Hit =
  | { code: string; kind: 'loading' }
  /** `linked`: door jou aan deze barcode gekoppeld. */
  | { code: string; kind: 'found'; food: Food; linked?: boolean }
  | { code: string; kind: 'missing'; text: string }
  /** Koppelmodus: deze barcode aan `linkTo` koppelen? */
  | { code: string; kind: 'link' };

/**
 * Een gevonden product blijft onderin staan (de camera stopt met scannen) tot je op "Opnieuw" of "Verder" tikt.
 * Bij een onbekende barcode blijft de camera scannen, maar alleen een barcode die twee keer achter elkaar
 * met kloppend controlecijfer wordt gelezen telt, en een net getoond bericht blijft even staan. Zo flikkert het niet.
 *
 * Met `linkTo` (vanaf een productscherm: "Barcode koppelen") zoekt de scanner niets op: de gelezen barcode wordt na
 * jouw bevestiging aan dat product gekoppeld. Een onbekende of verkeerde barcode kun je vanuit de normale scan
 * koppelen aan een product naar keuze, met de AI (foto van het etiket) of door het zelf in te voeren.
 */
export function ScanScreen({ meal, date, linkTo }: { meal: MealId; date: string; linkTo?: Food }) {
  const { state, actions } = useApp();
  const nav = useNav();
  const insets = useSafeAreaInsets();
  const [permission, requestPermission] = useCameraPermissions();
  const [hit, setHit] = useState<Hit | null>(null);
  const hitRef = useRef<Hit | null>(null);
  const shownAt = useRef(0);
  const pending = useRef<{ code: string; n: number; t: number } | null>(null);
  const lastCode = useRef<string | null>(null);
  const busy = useRef(false);
  const cache = useRef<Record<string, Hit>>({});

  const [typing, setTyping] = useState(false);
  const camRef = useRef<any>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoMsg, setPhotoMsg] = useState<string | null>(null);
  const [showPhoto, setShowPhoto] = useState(false);

  // Na een paar seconden zonder resultaat bieden we de fotoscanner aan (leest ook GS1 DataBar).
  useEffect(() => {
    if (hit) return;
    const t = setTimeout(() => setShowPhoto(true), 2500);
    return () => clearTimeout(t);
  }, [hit]);

  const photoScan = async () => {
    if (!camRef.current || photoBusy) return;
    setPhotoBusy(true);
    setPhotoMsg(null);
    try {
      const pic = await camRef.current.takePictureAsync({ quality: 0.8, shutterSound: false, skipProcessing: true });
      // Eerst de native lezer (zxing-cpp, kan ook DataBar Expanded), anders de JavaScript-lezer.
      let text = pic?.uri ? await readBarcodeFromFile(pic.uri) : null;
      if (!text && pic?.uri) {
        const b64 = await shrinkToBase64(pic.uri);
        await new Promise((r) => setTimeout(r, 30));
        text = b64 ? decodeJpegBase64(b64) : null;
      }
      if (text && normalizeBarcode(text)) {
        lastCode.current = null;
        await onScan({ data: text });
      } else {
        setPhotoMsg('Geen barcode gevonden op de foto. Houd de telefoon stil en iets dichterbij, of typ de code in.');
      }
    } catch (e: any) {
      setPhotoMsg('De foto lezen lukte niet. Probeer het nog eens of typ de code in.');
    } finally {
      setPhotoBusy(false);
    }
  };
  const [typed, setTyped] = useState('');
  const typedCode = normalizeBarcode(typed.replace(/\s/g, ''));

  const submitTyped = () => {
    if (!typedCode) return;
    lastCode.current = null;
    setTyping(false);
    setTyped('');
    onScan({ data: typedCode });
  };

  const show = (h: Hit | null) => {
    hitRef.current = h;
    shownAt.current = Date.now();
    setHit(h);
  };

  /** Live camera: ruis en losse misreads negeren voordat er iets op het scherm verandert. */
  const onCameraScan = ({ data }: { data: string }) => {
    const code = normalizeBarcode(data);
    if (!code || code === lastCode.current || !hasValidCheckDigit(code)) return;
    const cur = hitRef.current;
    if (cur?.kind === 'found' || cur?.kind === 'loading' || cur?.kind === 'link') return;
    // Een net getoond "onbekend"-bericht blijft minstens 1,5 seconde staan.
    if (cur && Date.now() - shownAt.current < 1500) return;
    const now = Date.now();
    const p = pending.current;
    if (p && p.code === code && now - p.t < 1500) p.n += 1;
    else pending.current = { code, n: 1, t: now };
    if (pending.current!.n < 2) return;
    pending.current = null;
    onScan({ data: code });
  };

  const onScan = async ({ data }: { data: string }) => {
    const code = normalizeBarcode(data);
    if (!code || code === lastCode.current || busy.current) return;
    lastCode.current = code;

    if (isStoreLabel(code)) {
      show({
        code,
        kind: 'missing',
        text: linkTo
          ? 'Dit is een weegetiket van de winkel; die code verschilt per verpakking, dus koppelen heeft geen zin. Scan de gewone barcode op de verpakking als die er is.'
          : 'Dit is een weegetiket van de winkel; die codes staan in geen enkele database. Scan de gewone barcode op de verpakking als die er is, of zoek op naam.',
      });
      return;
    }

    if (linkTo) {
      show({ code, kind: 'link' });
      return;
    }

    // Eerst kijken of we het product al kennen (werkt ook offline): je eigen koppeling, dan je eigen aangepaste versie.
    const known = resolveBarcode(state.barcodes, state.foods, code);
    if (known) {
      show({ code, kind: 'found', food: known.food, linked: known.linked });
      return;
    }
    if (cache.current[code]) {
      show(cache.current[code]);
      return;
    }
    busy.current = true;
    // Staat er al een bericht, dan blijft dat tot het resultaat er is (geen tussenflits).
    if (!hitRef.current) show({ code, kind: 'loading' });
    let result: Hit;
    try {
      const r = await lookupBarcode(code);
      result =
        r.kind === 'found'
          ? { code, kind: 'found', food: r.food }
          : {
              code,
              kind: 'missing',
              text:
                r.kind === 'incomplete'
                  ? `${r.name ? `"${r.name}"` : 'Dit product'} staat in Open Food Facts, maar zonder voedingswaarden.`
                  : 'Deze barcode staat niet in Open Food Facts.',
            };
      cache.current[code] = result;
    } catch (e: any) {
      result = { code, kind: 'missing', text: e?.message ?? 'Opzoeken lukte niet.' };
      lastCode.current = null; // bij een fout mag dezelfde code opnieuw
    } finally {
      busy.current = false;
    }
    show(result);
  };

  const clear = () => {
    show(null);
    lastCode.current = null;
    pending.current = null;
  };

  /** Koppelmodus: barcode aan het product koppelen en terug naar het productscherm. */
  const confirmLink = (code: string) => {
    if (!linkTo) return;
    actions.linkBarcode(code, linkTo);
    nav.back();
  };
  // Waar de barcode in de koppelmodus nu bij hoort (om te waarschuwen dat die koppeling vervalt).
  const linkCurrent = hit?.kind === 'link' ? resolveBarcode(state.barcodes, state.foods, hit.code) : null;
  const linkSame = !!linkCurrent && !!linkTo && linkCurrent.food.id === linkTo.id;

  if (!permission) return <View style={{ flex: 1, backgroundColor: C.bg }} />;

  if (!permission.granted) {
    return (
      <Screen>
        <BackHeader title={linkTo ? 'Barcode koppelen' : 'Barcode scannen'} onBack={nav.back} />
        <Empty title="Camera nodig" text="Geef de app toegang tot je camera om barcodes te scannen. Foto's worden niet opgeslagen.">
          <Button small label="Camera toestaan" onPress={requestPermission} />
        </Empty>
      </Screen>
    );
  }

  const found = hit?.kind === 'found' || hit?.kind === 'link';
  const scanning = !found && !typing;

  return (
    <View style={{ flex: 1, backgroundColor: '#000' }}>
      <CameraView
        ref={camRef}
        style={StyleSheet.absoluteFill}
        facing="back"
        barcodeScannerSettings={{ barcodeTypes: ['ean13', 'ean8', 'upc_a', 'upc_e', 'code128', 'datamatrix', 'qr'] }}
        onBarcodeScanned={scanning ? onCameraScan : undefined}
      />
      <View style={{ position: 'absolute', top: insets.top + 8, left: 8 }}>
        <IconButton icon="back" label="Terug" onPress={nav.back} color={C.white} bg="#00000066" />
      </View>
      <View style={[styles.frame, { borderColor: found ? '#4ADE80' : '#FFFFFF' }]} />

      {/* Bij intypen staat het vak bovenin, zodat het toetsenbord het niet bedekt. */}
      <View
        style={
          typing
            ? { position: 'absolute', left: 16, right: 16, top: insets.top + 64, gap: 10 }
            : { position: 'absolute', left: 16, right: 16, bottom: insets.bottom + 24, gap: 10 }
        }
      >
        {typing ? (
          <View style={{ backgroundColor: C.card, borderRadius: 20, padding: 16, gap: 10, ...shadow }}>
            <Field
              label="Cijfers onder de barcode"
              value={typed}
              onChangeText={setTyped}
              keyboardType="number-pad"
              placeholder="Bijv. 8719587122211"
              invalid={typed.length > 7 && !typedCode}
              onSubmitEditing={submitTyped}
            />
            <T size={12} color={C.muted}>
              Bij vlees en vis van de versafdeling: typ de 14 cijfers na (01), zoals 08719587122211.
            </T>
            <Row style={{ gap: 8 }}>
              <Button small variant="outline" label="Annuleren" onPress={() => setTyping(false)} style={{ flex: 1 }} />
              <Button small label="Zoeken" onPress={submitTyped} disabled={!typedCode} style={{ flex: 1 }} />
            </Row>
          </View>
        ) : !hit ? (
          <View style={{ alignItems: 'center', gap: 10 }}>
            <View style={{ backgroundColor: '#000000AA', borderRadius: 12, paddingVertical: 10, paddingHorizontal: 16 }}>
              <T color={C.white} weight="semibold" style={{ textAlign: 'center' }}>
                {linkTo ? `Scan de barcode voor ${linkTo.name}` : 'Richt de camera op de barcode'}
              </T>
            </View>
            {photoMsg ? (
              <View style={{ backgroundColor: '#000000AA', borderRadius: 12, paddingVertical: 8, paddingHorizontal: 12 }}>
                <T size={13} color={C.white} style={{ textAlign: 'center' }}>
                  {photoMsg}
                </T>
              </View>
            ) : null}
            {showPhoto ? (
              <Button
                small
                icon={photoBusy ? undefined : 'barcode'}
                label={photoBusy ? 'Foto lezen…' : 'Wordt hij niet herkend? Foto-scan'}
                onPress={photoScan}
                disabled={photoBusy}
              />
            ) : null}
            <Button small variant="outline" label="Code intypen" onPress={() => setTyping(true)} />
          </View>
        ) : (
          <View style={{ backgroundColor: C.card, borderRadius: 20, padding: 16, gap: 12, ...shadow }}>
            {hit.kind === 'loading' ? (
              <Row style={{ gap: 10 }}>
                <ActivityIndicator color={C.accent} />
                <T weight="semibold">Barcode {hit.code} opzoeken…</T>
              </Row>
            ) : hit.kind === 'found' ? (
              <>
                <View style={{ gap: 2 }}>
                  <T size={17} weight="bold" numberOfLines={2}>
                    {hit.food.name}
                  </T>
                  <T size={13} color={C.muted} numberOfLines={1}>
                    {hit.food.brand ? `${hit.food.brand} · ` : ''}
                    {hit.food.servingOnly && hit.food.servingG
                      ? `${nl((hit.food.per.kcal * hit.food.servingG) / 100)} kcal per portie`
                      : `${nl(hit.food.per.kcal)} kcal per 100 ${unitOf(hit.food)}`}
                  </T>
                  {hit.linked ? (
                    <T size={12} weight="semibold" color={C.accent}>
                      Door jou aan deze barcode gekoppeld
                    </T>
                  ) : null}
                </View>
                <Row style={{ gap: 8 }}>
                  <Button small variant="outline" label="Opnieuw" onPress={clear} style={{ flex: 1 }} />
                  <Button
                    small
                    label="Verder"
                    onPress={() =>
                      nav.replace({ name: 'product', food: hit.food, meal, date, grams: state.lastPortion[hit.food.id] })
                    }
                    style={{ flex: 2 }}
                  />
                </Row>
                <Button
                  small
                  variant="ghost"
                  label="Klopt niet? Ander product koppelen"
                  onPress={() => nav.replace({ name: 'add', meal, date, linkCode: hit.code })}
                />
              </>
            ) : hit.kind === 'link' ? (
              <>
                <View style={{ gap: 4 }}>
                  <T size={16} weight="bold">
                    Barcode {prettyCode(hit.code)}
                  </T>
                  <T size={13} color={C.muted} style={{ lineHeight: 19 }}>
                    {linkSame
                      ? `Deze barcode hoort al bij ${linkTo!.name}.`
                      : linkCurrent
                        ? `Hoort nu bij "${linkCurrent.food.name}". Na koppelen gaat hij naar ${linkTo!.name}.`
                        : `Koppelen aan ${linkTo!.name}? Daarna vindt de scanner dit product meteen.`}
                  </T>
                </View>
                <Row style={{ gap: 8 }}>
                  <Button small variant="outline" label="Opnieuw" onPress={clear} style={{ flex: 1 }} />
                  {linkSame ? (
                    <Button small label="Klaar" onPress={nav.back} style={{ flex: 2 }} />
                  ) : (
                    <Button small label="Koppelen" onPress={() => confirmLink(hit.code)} style={{ flex: 2 }} />
                  )}
                </Row>
              </>
            ) : (
              <>
                <View style={{ gap: 2 }}>
                  <T size={16} weight="bold">
                    Barcode {prettyCode(hit.code)}
                  </T>
                  <T size={13} color={C.muted}>
                    {hit.text}
                    {isStoreLabel(hit.code) || linkTo ? '' : ' Kies welk product erbij hoort; de volgende keer herkent de scanner hem.'}
                  </T>
                </View>
                {isStoreLabel(hit.code) || linkTo ? (
                  linkTo ? null : (
                    <Row style={{ gap: 8 }}>
                      <Button small variant="outline" label="Zoeken" onPress={nav.back} style={{ flex: 1 }} />
                      <Button small label="Zelf invoeren" onPress={() => nav.replace({ name: 'manual', meal, date })} style={{ flex: 1 }} />
                    </Row>
                  )
                ) : (
                  <>
                    <Button
                      small
                      icon="search"
                      label="Koppel aan een product"
                      onPress={() => nav.replace({ name: 'add', meal, date, linkCode: hit.code })}
                    />
                    <Row style={{ gap: 8 }}>
                      {/* Bij het samenstellen van een favoriete maaltijd logt de AI niet, dus dan alleen zelf invoeren. */}
                      {nav.pickFor ? null : (
                        <Button
                          small
                          variant="outline"
                          icon="camera"
                          label="Etiket (AI)"
                          onPress={() => nav.replace({ name: 'photo', meal, date, barcode: hit.code })}
                          style={{ flex: 1 }}
                        />
                      )}
                      <Button
                        small
                        variant="outline"
                        icon="edit"
                        label="Zelf invoeren"
                        onPress={() => nav.replace({ name: 'manual', meal, date, barcode: hit.code })}
                        style={{ flex: 1 }}
                      />
                    </Row>
                  </>
                )}
                <Button small variant="ghost" label="Opnieuw scannen" onPress={clear} />
              </>
            )}
            {hit.kind === 'missing' ? (
              <T size={12} color={C.muted}>
                De camera blijft scannen. Richt op een andere barcode om te wisselen.
              </T>
            ) : null}
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  frame: {
    position: 'absolute',
    left: '12%',
    right: '12%',
    top: '28%',
    height: 150,
    borderWidth: 3,
    borderRadius: 18,
    pointerEvents: 'none',
  },
});
