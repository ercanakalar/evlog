import { useNavigation } from '@react-navigation/native';
import { RECIPE_NEARLY_MISSING } from '@/constants/domain';
import { useListRecipesQuery } from '@/store/services/recipeService';
import type { Recipe } from '@/types/api/models';

/** A recipe can be cooked now, misses one or two things, or more. */
export const recipeReadiness = (r: Recipe) =>
  r.missing.length === 0 ? 'now' : r.missing.length <= RECIPE_NEARLY_MISSING && r.have > 0 ? 'nearly' : 'later';

/** The household's recipes in three groups, best suggestion first (the server sorts them). */
export function useRecipes() {
  const navigation = useNavigation();
  const recipes = useListRecipesQuery();
  const all = recipes.data ?? [];
  return {
    all,
    now: all.filter((r) => recipeReadiness(r) === 'now'),
    nearly: all.filter((r) => recipeReadiness(r) === 'nearly'),
    later: all.filter((r) => recipeReadiness(r) === 'later'),
    isLoading: recipes.isLoading,
    error: recipes.error,
    isRefreshing: recipes.isFetching && !recipes.isLoading,
    refresh: recipes.refetch,
    open: (recipeId: string) => navigation.navigate('Recipe', { recipeId }),
    create: () => navigation.navigate('RecipeEdit'),
  };
}
