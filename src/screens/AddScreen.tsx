import React, { useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, TextInput, View } from 'react-native';
import { nl } from '../logic/calc';
import { Food, amountText, searchFoods, unitOf } from '../logic/off';
import { nevoToFood, searchIn } from '../logic/nevo';
import { recentForMeal, searchMine } from '../logic/mine';
import { NEVO } from '../data/nevo';
import { prettyCode } from '../logic/barcodes';
import { MealId, mealLabel, useApp } from '../store';
import { useNav } from '../nav';
import { C, F, shadow } from '../theme';
import { Icon } from '../icons';
import { BackHeader, Button, Empty, HeartButton, IconButton, Row, Screen, Segmented, T } from '../ui';

type TabId = 'recent' | 'fav' | 'eigen';

function mealRecentInit(state: { log: { meal: MealId; food: Food }[] }, meal: MealId, picking: boolean): boolean {
  return !picking && state.log.some((e) => e.meal === meal);
}

/**
 * Zoeken en toevoegen. Met `linkCode` (vanaf de scanner) werkt het scherm als kiezer: het product waarop je tikt
 * wordt aan die barcode gekoppeld, zodat de scanner het de volgende keer meteen vindt.
 */
export function AddScreen({ meal, date, linkCode }: { meal: MealId; date: string; linkCode?: string }) {
  const { state, actions } = useApp();
  const nav = useNav();
  const [tab, setTab] = useState<TabId>(mealRecentInit(state, meal, !!nav.pickFor) ? 'recent' : 'fav');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Food[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [moreNevo, setMoreNevo] = useState(false);
  const pickMeal = nav.pickFor ? state.favMeals.find((m) => m.id === nav.pickFor) : undefined;

  // Basisproducten uit NEVO zoeken we direct tijdens het typen (staat in de app, dus ook offline).
  const searching = query.trim().length >= 2;
  const nevoHits = useMemo(() => (searching ? searchIn(NEVO.items, query, 40).map(nevoToFood) : []), [query, searching]);
  const shownNevo = useMemo(() => (moreNevo ? nevoHits : nevoHits.slice(0, 8)), [nevoHits, moreNevo]);
  // Daarna je eigen producten die passen: recent, favorieten en zelfgemaakt (zonder dubbelen van hierboven).
  const mineHits = useMemo(
    () => (searching ? searchMine(state, query, new Set(shownNevo.map((f) => f.id))) : []),
    [state.foods, state.recent, state.favorites, query, searching, shownNevo],
  );

  const onType = (t: string) => {
    setQuery(t);
    setResults(null);
    setError(null);
    setMoreNevo(false);
  };

  const search = async () => {
    const q = query.trim();
    if (q.length < 2) return;
    setBusy(true);
    setError(null);
    try {
      setResults(await searchFoods(q));
    } catch (e: any) {
      setError(e?.message ?? 'Zoeken lukte niet.');
    } finally {
      setBusy(false);
    }
  };

  const clear = () => {
    setQuery('');
    setResults(null);
    setError(null);
    setMoreNevo(false);
  };

  // Lijkt de zoekopdracht op een beschrijving ("2 kiwi's en een banaan")? Dan bieden we de AI bovenaan aan.
  const words = query.trim().split(/\s+/).filter(Boolean);
  const looksLikeMeal = searching && (/\d|,|\ben\b|\bmet\b/i.test(query) || words.length >= 3);
  const askAi = () => nav.push({ name: 'photo', meal, date, text: query.trim(), barcode: linkCode });
  const manual = () => nav.push({ name: 'manual', meal, date, barcode: linkCode });
  const aiButton = !pickMeal && searching ? (
    <Button small variant={looksLikeMeal ? 'primary' : 'ghost'} icon="edit" label="Laat de AI dit invullen" onPress={askAi} />
  ) : null;

  const open = (food: Food) => {
    if (linkCode) {
      actions.linkBarcode(linkCode, food);
      nav.replace({ name: 'product', food, meal, date, grams: state.lastPortion[food.id], linkedCode: linkCode });
      return;
    }
    nav.push({ name: 'product', food, meal, date, grams: state.lastPortion[food.id] });
  };
  const byIds = (ids: string[]) => ids.map((id) => state.foods[id]).filter(Boolean) as Food[];
  // Recent voor deze maaltijd: producten die je eerder bij precies deze maaltijd hebt gelogd, nieuwste eerst.
  const mealRecent = useMemo(() => (pickMeal ? [] : recentForMeal(state.log, state.foods, meal, Infinity)), [state.log, state.foods, meal, pickMeal]);
  const [recentShown, setRecentShown] = useState(20);
  const own = Object.values(state.foods).filter((f) => f.source === 'eigen');

  const list = (foods: Food[], editable = false) => (
    <View style={{ gap: 8 }}>
      {foods.map((f) => (
        <FoodRow
          key={f.id}
          food={f}
          portion={state.lastPortion[f.id]}
          fav={state.favorites.includes(f.id)}
          onFav={() => actions.toggleFavorite(f)}
          onOpen={() => open(f)}
          onEdit={editable ? () => nav.push({ name: 'manual', meal, date, base: f, editOnly: true }) : undefined}
        />
      ))}
    </View>
  );

  const newMeal = () => {
    const id = actions.createFavMeal('Nieuwe maaltijd');
    nav.push({ name: 'favmeal', id });
  };

  return (
    <Screen>
      <BackHeader
        title={linkCode ? 'Product voor barcode' : pickMeal ? `Toevoegen aan ${pickMeal.name}` : `Toevoegen aan ${mealLabel(meal)}`}
        onBack={nav.back}
      />

      {linkCode ? (
        <View style={{ borderRadius: 16, paddingVertical: 12, paddingHorizontal: 16, backgroundColor: C.accentTint, gap: 4 }}>
          <T size={15} weight="bold">
            Barcode {prettyCode(linkCode)}
          </T>
          <T size={13} color={C.soft} style={{ lineHeight: 19 }}>
            Tik op het product dat erbij hoort, bijv. de NEVO-variant. De scanner vindt het daarna meteen. Staat het er niet bij? Laat de AI het etiket lezen of voer het zelf in.
          </T>
        </View>
      ) : null}

      <View>
        <View style={{ position: 'absolute', left: 16, top: 14, zIndex: 1 }}>
          <Icon name="search" size={20} color={C.muted} />
        </View>
        <TextInput
          accessibilityLabel="Zoek een product"
          value={query}
          onChangeText={onType}
          onSubmitEditing={search}
          returnKeyType="search"
          autoFocus={!!linkCode}
          placeholder="Zoek een product, bijv. kwark"
          placeholderTextColor="#9A9D96"
          style={{
            height: 48,
            borderWidth: 1,
            borderColor: C.line,
            borderRadius: 14,
            backgroundColor: C.card,
            paddingLeft: 46,
            paddingRight: query ? 48 : 16,
            fontFamily: F.regular,
            fontSize: 15,
            color: C.ink,
          }}
        />
        {query ? (
          <View style={{ position: 'absolute', right: 2, top: 2 }}>
            <IconButton icon="close" label="Zoekopdracht wissen" onPress={clear} iconSize={18} />
          </View>
        ) : null}
      </View>

      {linkCode ? (
        <Row style={{ gap: 10 }}>
          {!pickMeal ? (
            <Button
              small
              label="Etiket (AI)"
              icon="camera"
              variant="outline"
              onPress={() => nav.push({ name: 'photo', meal, date, barcode: linkCode })}
              style={{ flex: 1 }}
            />
          ) : null}
          <Button small label="Zelf invoeren" icon="edit" variant="outline" onPress={manual} style={{ flex: 1 }} />
        </Row>
      ) : (
        <Row style={{ gap: 10 }}>
          <Button label="Scan barcode" icon="barcode" onPress={() => nav.push({ name: 'scan', meal, date })} style={{ flex: 1 }} />
          {!pickMeal ? (
            <Button label="Foto" icon="camera" variant="outline" onPress={() => nav.push({ name: 'photo', meal, date })} style={{ flex: 1 }} />
          ) : null}
        </Row>
      )}

      {searching ? (
        <View style={{ gap: 8 }}>
          <Row style={{ justifyContent: 'space-between' }}>
            <T size={13} weight="bold" color={C.muted}>
              {nevoHits.length ? `Basisproducten (NEVO) · ${nevoHits.length}${nevoHits.length === 40 ? '+' : ''}` : mineHits.length ? 'Geen basisproducten gevonden' : 'Zoekresultaten'}
            </T>
            <Pressable onPress={clear} hitSlop={10}>
              <T size={13} weight="bold" color={C.accent}>
                Terug naar lijsten
              </T>
            </Pressable>
          </Row>
          {looksLikeMeal ? aiButton : null}
          {nevoHits.length ? list(shownNevo) : null}
          {nevoHits.length > 8 && !moreNevo ? (
            <Button small variant="ghost" label={`Meer basisproducten tonen`} onPress={() => setMoreNevo(true)} />
          ) : null}

          {mineHits.length ? (
            <>
              <T size={13} weight="bold" color={C.muted} style={{ marginTop: 4 }}>
                Jouw producten (recent, favorieten, eigen) · {mineHits.length}
              </T>
              {list(mineHits)}
            </>
          ) : null}

          {busy ? (
            <ActivityIndicator color={C.accent} style={{ marginTop: 12 }} />
          ) : error ? (
            <Empty title="Merkproducten zoeken lukte niet" text={error}>
              <Button small variant="outline" label="Opnieuw proberen" onPress={search} />
            </Empty>
          ) : results ? (
            <>
              <T size={13} weight="bold" color={C.muted} style={{ marginTop: 8 }}>
                Merkproducten (Open Food Facts) · {results.length}
              </T>
              {results.length ? list(results) : null}
              {results.length || nevoHits.length || mineHits.length ? (
                <Button small variant="ghost" label="Staat het er niet bij? Zelf invoeren" onPress={manual} />
              ) : (
                <Empty title="Niets gevonden" text="Probeer een ander woord, of voer het product zelf in.">
                  <Button small variant="outline" label="Zelf invoeren" onPress={manual} />
                </Empty>
              )}
            </>
          ) : (
            <Button
              small
              variant="outline"
              icon="search"
              label={`Zoek merken: "${query.trim()}"`}
              onPress={search}
              style={{ marginTop: nevoHits.length || mineHits.length ? 4 : 0 }}
            />
          )}
          {!looksLikeMeal ? aiButton : null}
        </View>
      ) : (
        <>
          <Segmented<TabId>
            options={[
              { value: 'recent', label: 'Recent' },
              { value: 'fav', label: 'Favorieten' },
              { value: 'eigen', label: 'Eigen' },
            ]}
            value={tab}
            onChange={setTab}
          />

          {tab === 'recent' ? (
            mealRecent.length ? (
              <View style={{ gap: 8 }}>
                {list(mealRecent.slice(0, recentShown))}
                {mealRecent.length > recentShown ? (
                  <Button
                    small
                    variant="outline"
                    label={`Meer laden (${mealRecent.length - recentShown} te gaan)`}
                    onPress={() => setRecentShown((n) => n + 20)}
                  />
                ) : null}
              </View>
            ) : (
              <Empty title={`Nog niets bij ${mealLabel(meal)}`} text="Zoek of scan een product. Wat je hier toevoegt, verschijnt de volgende keer bij deze maaltijd." />
            )
          ) : null}

          {tab === 'fav' ? (
            <View style={{ gap: 8 }}>
              {!pickMeal && !linkCode ? (
                <>
                  <Row style={{ justifyContent: 'space-between' }}>
                    <T size={13} weight="bold" color={C.muted}>
                      Maaltijden
                    </T>
                    <Pressable accessibilityRole="button" onPress={newMeal} hitSlop={10}>
                      <T size={13} weight="bold" color={C.accent}>
                        + Nieuwe maaltijd
                      </T>
                    </Pressable>
                  </Row>
                  {state.favMeals.map((m) => {
                    const kcal = m.items.reduce((s, i) => s + (i.food.per.kcal * i.grams) / 100, 0);
                    const edit = () => nav.push({ name: 'favmeal', id: m.id });
                    return (
                      <Row key={m.id} style={{ backgroundColor: C.card, borderRadius: 14, paddingVertical: 8, paddingLeft: 16, paddingRight: 8, gap: 4, ...shadow }}>
                        <Pressable accessibilityRole="button" accessibilityLabel={`${m.name} aanpassen`} onPress={edit} style={{ flex: 1, gap: 2 }}>
                          <T size={15} weight="semibold" numberOfLines={1}>
                            {m.name}
                          </T>
                          <T size={13} color={C.muted} numberOfLines={1}>
                            {m.items.length ? `${m.items.length === 1 ? '1 product' : `${m.items.length} producten`} · ${nl(kcal)} kcal` : 'Nog geen producten'}
                          </T>
                        </Pressable>
                        <IconButton icon="edit" label={`${m.name} aanpassen`} onPress={edit} iconSize={18} />
                        <IconButton
                          icon="plus"
                          label={m.items.length ? `${m.name} helemaal toevoegen` : `${m.name} aanpassen`}
                          onPress={() => {
                            if (!m.items.length) return edit();
                            actions.addFavMealTo(m, date, meal);
                            nav.home();
                          }}
                          color={C.accent}
                          bg={C.accentTint}
                        />
                      </Row>
                    );
                  })}
                  {state.favMeals.length ? (
                    <T size={13} weight="bold" color={C.muted} style={{ marginTop: 4 }}>
                      Producten
                    </T>
                  ) : null}
                </>
              ) : null}
              {state.favorites.length ? (
                list(byIds(state.favorites), true)
              ) : (
                <Empty
                  title="Nog geen favorieten"
                  text="Zoek een product en tik op het hartje om het hier te bewaren. Bij Vandaag kun je met het hartje een hele maaltijd opslaan, of maak hierboven zelf een maaltijd."
                />
              )}
            </View>
          ) : null}

          {tab === 'eigen' ? (
            <View style={{ gap: 8 }}>
              {own.length ? list(own) : null}
              <Empty
                title={own.length ? 'Nog iets missen?' : 'Nog geen eigen producten'}
                text="Staat iets niet in de database? Voer de voedingswaarden van het etiket in en bewaar het hier. Recepten komen in fase 2."
              >
                <Button small variant="outline" label="Product maken" onPress={manual} />
              </Empty>
            </View>
          ) : null}
        </>
      )}
    </Screen>
  );
}

function FoodRow({
  food,
  portion,
  fav,
  onFav,
  onOpen,
  onEdit,
}: {
  food: Food;
  portion?: number;
  fav: boolean;
  onFav: () => void;
  onOpen: () => void;
  onEdit?: () => void;
}) {
  const u = unitOf(food);
  const p = portion ?? food.servingG;
  const sub = p
    ? `${amountText(food, p)} · ${nl((food.per.kcal * p) / 100)} kcal`
    : food.servingOnly && food.servingG
      ? `${nl((food.per.kcal * food.servingG) / 100)} kcal per portie`
      : `${nl(food.per.kcal)} kcal per 100 ${u}`;
  return (
    <Row style={{ backgroundColor: C.card, borderRadius: 14, paddingVertical: 8, paddingLeft: 16, paddingRight: 8, gap: 4, ...shadow }}>
      <Pressable accessibilityRole="button" accessibilityLabel={`${food.name} bekijken`} onPress={onOpen} style={{ flex: 1, gap: 2 }}>
        <T size={15} weight="semibold" numberOfLines={1}>
          {food.name}
        </T>
        <T size={13} color={C.muted} numberOfLines={1}>
          {food.brand ? `${food.brand} · ` : ''}
          {sub}
        </T>
      </Pressable>
      {onEdit ? <IconButton icon="edit" label={`${food.name} aanpassen`} onPress={onEdit} iconSize={18} /> : null}
      <HeartButton on={fav} onPress={onFav} label={fav ? `${food.name} uit favorieten halen` : `${food.name} als favoriet bewaren`} />
      <IconButton icon="plus" label={`${food.name} toevoegen`} onPress={onOpen} color={C.accent} bg={C.accentTint} />
    </Row>
  );
}
