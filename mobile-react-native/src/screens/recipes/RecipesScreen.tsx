import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { RecipeRow } from '@/components/recipes/RecipeRow';
import { Button, Card, ErrorView, Loading, Screen, ScreenHeader, SectionHeader, Text } from '@/components/ui';
import { HIT } from '@/constants/layout';
import { useRecipes } from '@/hooks/recipes/useRecipes';
import type { Recipe } from '@/types/api/models';

/** The household's recipes: what can be cooked now, what misses one or two things, the rest. */
export function RecipesScreen() {
  const { t } = useTranslation();
  const r = useRecipes();

  if (r.isLoading) return <Loading />;
  if (r.error && r.all.length === 0) return <ErrorView error={r.error} onRetry={r.refresh} />;

  const group = (title: string, recipes: Recipe[]) =>
    recipes.length > 0 ? (
      <View style={{ gap: 8 }}>
        <SectionHeader title={title} />
        {recipes.map((recipe) => (
          <RecipeRow key={recipe.id} recipe={recipe} onPress={() => r.open(recipe.id)} />
        ))}
      </View>
    ) : null;

  return (
    <Screen
      header={
        <ScreenHeader
          back
          title={t('recipes.title')}
          action={
            r.all.length > 0 ? (
              <Button
                title={t('recipes.new')}
                variant="outline"
                compact
                onPress={r.create}
                style={{ minHeight: HIT, paddingHorizontal: 14, backgroundColor: 'transparent' }}
              />
            ) : undefined
          }
        />
      }
      refreshing={r.isRefreshing}
      onRefresh={r.refresh}
      gap={20}>
      {r.all.length === 0 ? (
        <Card style={{ gap: 12, paddingVertical: 16 }}>
          <Text variant="small" muted>
            {t('recipes.empty')}
          </Text>
          <Button title={t('recipes.add')} variant="accent" compact onPress={r.create} />
        </Card>
      ) : null}
      {group(t('recipes.cookNow'), r.now)}
      {group(t('recipes.nearly'), r.nearly)}
      {group(r.now.length + r.nearly.length > 0 ? t('recipes.later') : t('recipes.yours'), r.later)}
    </Screen>
  );
}
