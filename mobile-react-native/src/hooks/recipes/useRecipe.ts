import { useNavigation } from '@react-navigation/native';
import { useTranslation } from 'react-i18next';
import { useModal } from '@/components/ui';
import { useErrorAlert } from '@/hooks/common/useErrorAlert';
import { useScannedBy } from '@/hooks/household/useScannedBy';
import {
  useAddMissingToListMutation,
  useDeleteRecipeMutation,
  useGetRecipeQuery,
} from '@/store/services/recipeService';

/** One recipe: what is at home, putting what is missing on the list, editing and deleting it. */
export function useRecipe(recipeId: string) {
  const { t } = useTranslation();
  const navigation = useNavigation();
  const modal = useModal();
  const showError = useErrorAlert();
  const recipe = useGetRecipeQuery(recipeId);
  const [addMissing, addState] = useAddMissingToListMutation();
  const [deleteRecipe] = useDeleteRecipeMutation();
  // Only someone else is named: "Added by Ayşe".
  const addedBy = useScannedBy(recipe.data?.addedBy);

  return {
    recipe: recipe.data,
    addedBy,
    isLoading: recipe.isLoading,
    error: recipe.error,
    isRefreshing: recipe.isFetching && !recipe.isLoading,
    refresh: recipe.refetch,
    adding: addState.isLoading,
    addMissing: () => {
      const current = recipe.data;
      if (!current) return;
      void addMissing({ id: current.id, newListName: t('lists.defaultName') })
        .unwrap()
        .then(({ addedToList }) =>
          addedToList
            ? modal.alert(
                t('lists.addedTo', { list: addedToList.name }),
                t('recipes.addedMissing', { recipe: current.name, names: addedToList.added.join(', ') }),
              )
            : modal.alert(t('recipes.alreadyOnList')),
        )
        .catch((error: unknown) => showError(t('common.somethingWrong'), error));
    },
    openHomeItem: (homeItemId: string) => navigation.navigate('HomeItem', { homeItemId }),
    edit: () => navigation.navigate('RecipeEdit', { recipeId }),
    remove: () => {
      const current = recipe.data;
      if (!current) return;
      modal.confirm({
        title: t('recipes.deleteTitle', { name: current.name }),
        confirmLabel: t('recipes.delete'),
        destructive: true,
        onConfirm: () =>
          deleteRecipe(current.id)
            .unwrap()
            .then(() => navigation.goBack())
            .catch((error: unknown) => showError(t('common.somethingWrong'), error)),
      });
    },
  };
}
