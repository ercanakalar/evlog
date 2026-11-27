import { StackActions, useNavigation } from '@react-navigation/native';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useModal } from '@/components/ui';
import { useErrorAlert } from '@/hooks/common/useErrorAlert';
import { useListHomeItemsQuery } from '@/store/services/homeItemService';
import { useCreateRecipeMutation, useUpdateRecipeMutation } from '@/store/services/recipeService';
import type { Recipe, RecipeInput } from '@/types/api/models';

/** An ingredient as it is being typed; `key` keeps its row while names change. */
export interface IngredientLine {
  key: string;
  name: string;
  amount: string;
  optional: boolean;
}

/** At-home products offered as ingredients, so names match what is counted. */
const SUGGESTIONS = 12;

let lastKey = 0;
const newKey = () => `line-${++lastKey}`;
const same = (a: string, b: string) => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();

/** A new recipe, or changes to `initial`. Asks before leaving with unsaved changes. */
export function useRecipeForm(initial?: Recipe) {
  const { t } = useTranslation();
  const navigation = useNavigation();
  const modal = useModal();
  const showError = useErrorAlert();
  const homeItems = useListHomeItemsQuery();
  const [create, createState] = useCreateRecipeMutation();
  const [update, updateState] = useUpdateRecipeMutation();

  const [name, setName] = useState(initial?.name ?? '');
  const [servings, setServings] = useState(initial?.servings ? String(initial.servings) : '');
  const [steps, setSteps] = useState(initial?.steps ?? '');
  const [lines, setLines] = useState<IngredientLine[]>(() =>
    (initial?.ingredients ?? []).map((i) => ({ key: newKey(), name: i.name, amount: i.amount ?? '', optional: i.optional })),
  );
  const [dirty, setDirty] = useState(false);
  // Errors show once the user tried to save.
  const [tried, setTried] = useState(false);
  const saved = useRef(false);

  useEffect(
    () =>
      navigation.addListener('beforeRemove', (event) => {
        if (!dirty || saved.current) return;
        event.preventDefault();
        modal.confirm({
          title: t('recipes.discardTitle'),
          confirmLabel: t('recipes.discard'),
          destructive: true,
          onConfirm: () => navigation.dispatch(event.data.action),
        });
      }),
    [navigation, dirty, modal, t],
  );

  const changed =
    <T>(set: (value: T) => void) =>
    (value: T) => {
      setDirty(true);
      set(value);
    };
  const filled = lines.filter((l) => l.name.trim());

  const addLine = (ingredient: string) => {
    if (lines.some((l) => same(l.name, ingredient))) return;
    setDirty(true);
    setLines((current) => [...current, { key: newKey(), name: ingredient, amount: '', optional: false }]);
  };

  const save = () => {
    setTried(true);
    if (!name.trim() || filled.length === 0) return;
    const count = Number.parseInt(servings, 10);
    const input: RecipeInput = {
      name: name.trim(),
      servings: count > 0 ? Math.min(99, count) : null,
      steps: steps.trim() || null,
      ingredients: filled.map((l) => ({ name: l.name.trim(), amount: l.amount.trim() || null, optional: l.optional })),
    };
    const request = initial ? update({ id: initial.id, ...input }) : create(input);
    void request
      .unwrap()
      .then((recipe) => {
        saved.current = true;
        if (initial) navigation.goBack();
        else navigation.dispatch(StackActions.replace('Recipe', { recipeId: recipe.id }));
      })
      .catch((error: unknown) => showError(t('common.somethingWrong'), error));
  };

  return {
    editing: Boolean(initial),
    name,
    setName: changed(setName),
    servings,
    setServings: changed((value: string) => setServings(value.replace(/\D/g, '').slice(0, 2))),
    steps,
    setSteps: changed(setSteps),
    lines,
    addLine,
    updateLine: (key: string, patch: Partial<Omit<IngredientLine, 'key'>>) => {
      setDirty(true);
      setLines((current) => current.map((l) => (l.key === key ? { ...l, ...patch } : l)));
    },
    removeLine: (key: string) => {
      setDirty(true);
      setLines((current) => current.filter((l) => l.key !== key));
    },
    /** At-home products not in the recipe yet, those still there first. */
    suggestions: (homeItems.data ?? [])
      .filter((h) => !lines.some((l) => same(l.name, h.name)))
      .sort((a, b) => Number(b.count > 0) - Number(a.count > 0))
      .slice(0, SUGGESTIONS)
      .map((h) => h.name),
    nameError: tried && !name.trim() ? t('recipes.needName') : undefined,
    ingredientsError: tried && filled.length === 0 ? t('recipes.needIngredient') : undefined,
    saving: createState.isLoading || updateState.isLoading,
    save,
  };
}
