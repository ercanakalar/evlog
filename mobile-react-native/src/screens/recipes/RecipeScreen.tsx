import Feather from '@expo/vector-icons/Feather';
import { useTranslation } from 'react-i18next';
import { Pressable, View } from 'react-native';
import { Button, Card, ErrorView, Loading, Rule, Screen, ScreenHeader, SectionHeader, Tag, Text } from '@/components/ui';
import { HIT } from '@/constants/layout';
import { useRecipe } from '@/hooks/recipes/useRecipe';
import { useTheme } from '@/theme';
import type { RecipeIngredient } from '@/types/api/models';
import type { RootScreenProps } from '@/types/screens/navigation';

/** A recipe with each ingredient ticked off against what is at home. */
export function RecipeScreen({ route }: RootScreenProps<'Recipe'>) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const r = useRecipe(route.params.recipeId);

  if (r.isLoading) return <Loading />;
  if (!r.recipe) return <ErrorView error={r.error} onRetry={r.refresh} />;
  const { recipe } = r;
  const ready = recipe.missing.length === 0;
  const about = [
    recipe.servings ? t('recipes.serves', { count: recipe.servings }) : null,
    r.addedBy ? t('recipes.addedBy', { name: r.addedBy }) : null,
  ].filter(Boolean);

  const ingredient = (item: RecipeIngredient) => {
    const have = item.atHome !== null;
    const label = item.optional ? `${item.name} (${t('recipes.optional')})` : item.name;
    const soon =
      item.useSoonDays === null
        ? null
        : item.useSoonDays === 0
          ? t('recipes.useToday')
          : t('recipes.useWithin', { count: item.useSoonDays });
    const homeItemId = item.atHome?.homeItemId;
    const body = (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, paddingVertical: 6 }}>
        <Feather
          name={have ? 'check-circle' : 'circle'}
          size={20}
          color={have ? colors.text : item.optional ? colors.textMuted : colors.urgentText}
        />
        <View style={{ flex: 1, gap: 2, alignItems: 'flex-start' }}>
          <Text variant="bodyMedium" muted={!have && item.optional}>
            {label}
          </Text>
          {item.atHome && item.atHome.name.toLocaleLowerCase() !== item.name.toLocaleLowerCase() ? (
            <Text variant="small" muted>
              {t('recipes.atHomeAs', { name: item.atHome.name })}
            </Text>
          ) : null}
          {soon ? <Tag label={soon} tone="accent" /> : null}
        </View>
        {item.amount ? <Text variant="mono">{item.amount}</Text> : null}
      </View>
    );
    const a11y = [label, item.amount, have ? t('recipes.haveIt') : t('recipes.notAtHome'), soon].filter(Boolean).join(', ');
    return homeItemId ? (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={a11y}
        onPress={() => r.openHomeItem(homeItemId)}
        style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}>
        {body}
      </Pressable>
    ) : (
      <View accessible accessibilityLabel={a11y}>
        {body}
      </View>
    );
  };

  return (
    <Screen
      header={
        <ScreenHeader
          back
          action={
            <Pressable
              accessibilityRole="button"
              onPress={r.edit}
              style={{ height: HIT, paddingHorizontal: 12, justifyContent: 'center' }}>
              <Text variant="label" style={{ textDecorationLine: 'underline' }}>
                {t('recipes.edit')}
              </Text>
            </Pressable>
          }
        />
      }
      refreshing={r.isRefreshing}
      onRefresh={r.refresh}
      gap={16}>
      <View style={{ gap: 4 }}>
        <Text variant="title" accessibilityRole="header">
          {recipe.name}
        </Text>
        {about.length > 0 ? (
          <Text variant="small" muted>
            {about.join(' · ')}
          </Text>
        ) : null}
      </View>

      <Card tone="ink" style={{ gap: 10, paddingVertical: 14 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Feather name={ready ? 'check' : 'shopping-cart'} size={18} color={colors.onInk} />
          <Text variant="bodyStrong" color={colors.onInk} style={{ flexShrink: 1 }}>
            {ready ? t('recipes.readyTitle') : t('recipes.missingTitle', { count: recipe.missing.length })}
          </Text>
        </View>
        {ready ? null : (
          <>
            <Text variant="small" color={colors.onInkMuted}>
              {recipe.missing.join(', ')}
            </Text>
            <Button
              title={t('recipes.addMissing', { count: recipe.missing.length })}
              variant="accent"
              compact
              loading={r.adding}
              onPress={r.addMissing}
            />
          </>
        )}
      </Card>

      <View style={{ gap: 6 }}>
        <SectionHeader title={t('recipes.ingredients')} />
        <Card style={{ paddingVertical: 4, gap: 0 }}>
          {recipe.ingredients.map((item, index) => (
            <View key={item.id}>
              {index > 0 ? <Rule /> : null}
              {ingredient(item)}
            </View>
          ))}
        </Card>
      </View>

      {recipe.steps ? (
        <View style={{ gap: 6 }}>
          <SectionHeader title={t('recipes.steps')} />
          <Card>
            <Text variant="body">
              {recipe.steps}
            </Text>
          </Card>
        </View>
      ) : null}

      <Button title={t('recipes.delete')} variant="danger" onPress={r.remove} />
    </Screen>
  );
}
