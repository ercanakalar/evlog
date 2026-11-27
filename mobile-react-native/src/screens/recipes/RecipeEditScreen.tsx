import Feather from '@expo/vector-icons/Feather';
import { useTranslation } from 'react-i18next';
import { Pressable, TextInput, View } from 'react-native';
import {
  Button,
  Card,
  ErrorView,
  Field,
  FooterBar,
  IconButton,
  InlineAdd,
  Loading,
  Rule,
  Screen,
  ScreenHeader,
  SectionHeader,
  Text,
} from '@/components/ui';
import { HIT, radius, space } from '@/constants/layout';
import { useRecipeForm, type IngredientLine } from '@/hooks/recipes/useRecipeForm';
import { useGetRecipeQuery } from '@/store/services/recipeService';
import { useTheme } from '@/theme';
import type { Recipe } from '@/types/api/models';
import type { RootScreenProps } from '@/types/screens/navigation';

/** A new recipe, or the one being edited once it has loaded. */
export function RecipeEditScreen({ route }: RootScreenProps<'RecipeEdit'>) {
  const recipeId = route.params?.recipeId;
  const recipe = useGetRecipeQuery(recipeId ?? '', { skip: !recipeId });
  if (!recipeId) return <RecipeForm />;
  if (recipe.isLoading) return <Loading />;
  if (!recipe.data) return <ErrorView error={recipe.error} onRetry={recipe.refetch} />;
  return <RecipeForm initial={recipe.data} />;
}

function RecipeForm({ initial }: { initial?: Recipe }) {
  const { t } = useTranslation();
  const { colors, fonts } = useTheme();
  const form = useRecipeForm(initial);

  const input = {
    fontFamily: fonts.body,
    fontSize: 15,
    color: colors.text,
    backgroundColor: colors.card,
    borderColor: colors.inputBorder,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    height: 44,
  };

  const line = (item: IngredientLine) => (
    <View style={{ gap: 2, paddingVertical: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <TextInput
          accessibilityLabel={t('recipes.ingredientName')}
          value={item.name}
          onChangeText={(name) => form.updateLine(item.key, { name })}
          placeholder={t('recipes.ingredientName')}
          placeholderTextColor={colors.textMuted}
          style={[input, { flex: 1 }]}
        />
        <TextInput
          accessibilityLabel={t('recipes.amountFor', { name: item.name })}
          value={item.amount}
          onChangeText={(amount) => form.updateLine(item.key, { amount })}
          placeholder={t('recipes.amountPlaceholder')}
          placeholderTextColor={colors.textMuted}
          style={[input, { width: 88 }]}
        />
        <IconButton icon="x" iconSize={20} label={t('recipes.removeIngredient', { name: item.name })} onPress={() => form.removeLine(item.key)} />
      </View>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: item.optional }}
        onPress={() => form.updateLine(item.key, { optional: !item.optional })}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36, alignSelf: 'flex-start' }}>
        <Feather name={item.optional ? 'check-square' : 'square'} size={18} color={colors.text} />
        <Text variant="small">{t('recipes.niceToHave')}</Text>
      </Pressable>
    </View>
  );

  return (
    <Screen
      header={<ScreenHeader back title={form.editing ? t('recipes.editTitle') : t('recipes.new')} />}
      footer={
        <FooterBar>
          <Button title={t('common.save')} variant="accent" loading={form.saving} onPress={form.save} />
        </FooterBar>
      }
      gap={18}>
      <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'flex-start' }}>
        <View style={{ flex: 1 }}>
          <Field
            label={t('recipes.name')}
            value={form.name}
            onChangeText={form.setName}
            placeholder={t('recipes.namePlaceholder')}
            autoCapitalize="sentences"
            error={form.nameError}
          />
        </View>
        <View style={{ width: 88 }}>
          <Field
            label={t('recipes.servings')}
            value={form.servings}
            onChangeText={form.setServings}
            placeholder="4"
            keyboardType="number-pad"
          />
        </View>
      </View>

      <View style={{ gap: 8 }}>
        <SectionHeader title={t('recipes.ingredients')} />
        {form.lines.length > 0 ? (
          <Card style={{ paddingVertical: 2, gap: 0 }}>
            {form.lines.map((item, index) => (
              <View key={item.key}>
                {index > 0 ? <Rule /> : null}
                {line(item)}
              </View>
            ))}
          </Card>
        ) : null}
        <InlineAdd
          label={t('recipes.addIngredient')}
          placeholder={t('recipes.addIngredient')}
          action={t('common.add')}
          value={form.query}
          onChangeText={form.setQuery}
          onSubmit={form.addLine}
        />
        {form.ingredientsError ? (
          <Text variant="small" color={colors.urgentText} accessibilityRole="alert">
            {form.ingredientsError}
          </Text>
        ) : null}
        {form.search && form.suggestions.length === 0 ? (
          <Text variant="small" muted>
            {t('recipes.noneAtHome', { query: form.search })}
          </Text>
        ) : null}
        {form.suggestions.length > 0 ? (
          <View style={{ gap: 6 }}>
            <Text variant="smallMedium" muted>
              {form.search ? t('recipes.matchingAtHome', { count: form.suggestions.length }) : t('recipes.fromHome')}
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {form.suggestions.map((name) => (
                <Pressable
                  key={name}
                  accessibilityRole="button"
                  accessibilityLabel={t('recipes.addSuggestion', { name })}
                  onPress={() => form.addLine(name)}
                  style={({ pressed }) => ({
                    height: HIT,
                    paddingHorizontal: 12,
                    borderRadius: radius.md,
                    borderWidth: 1,
                    borderStyle: 'dashed',
                    borderColor: colors.text,
                    justifyContent: 'center',
                    opacity: pressed ? 0.7 : 1,
                  })}>
                  <Text variant="smallMedium" style={{ fontSize: 13.5 }}>
                    + {name}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>
        ) : null}
      </View>

      <View style={{ gap: 8 }}>
        <SectionHeader title={t('recipes.steps')} />
        <TextInput
          accessibilityLabel={t('recipes.steps')}
          value={form.steps}
          onChangeText={form.setSteps}
          placeholder={t('recipes.stepsPlaceholder')}
          placeholderTextColor={colors.textMuted}
          multiline
          textAlignVertical="top"
          style={[input, { height: 150, paddingTop: 12 }]}
        />
      </View>
    </Screen>
  );
}
