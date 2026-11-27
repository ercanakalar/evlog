import type { AddedToList, Recipe, RecipeInput } from '@/types/api/models';
import { baseApi } from '../middlewares/createApi';

/**
 * The household's recipes, each ingredient checked against what is at home.
 * They depend on the at-home counts and the shelf, so they refetch when those change.
 */
export const recipeService = baseApi.injectEndpoints({
  endpoints: (build) => ({
    /** Best suggestion first: what can be cooked now, then what misses one or two things. */
    listRecipes: build.query<Recipe[], void>({
      query: () => '/recipes',
      providesTags: ['Recipe', 'HomeItem', 'Item'],
    }),
    getRecipe: build.query<Recipe, string>({
      query: (id) => `/recipes/${id}`,
      providesTags: ['Recipe', 'HomeItem', 'Item'],
    }),
    createRecipe: build.mutation<Recipe, RecipeInput>({
      query: (body) => ({ url: '/recipes', method: 'POST', body }),
      invalidatesTags: ['Recipe'],
    }),
    updateRecipe: build.mutation<Recipe, RecipeInput & { id: string }>({
      query: ({ id, ...body }) => ({ url: `/recipes/${id}`, method: 'PATCH', body }),
      invalidatesTags: ['Recipe'],
    }),
    deleteRecipe: build.mutation<void, string>({
      query: (id) => ({ url: `/recipes/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Recipe'],
    }),
    /** What is missing goes on the first market list; null when it is all there or already on one. */
    addMissingToList: build.mutation<{ addedToList: AddedToList | null }, { id: string; newListName: string }>({
      query: ({ id, newListName }) => ({ url: `/recipes/${id}/shopping-list`, method: 'POST', body: { newListName } }),
      invalidatesTags: ['List'],
    }),
  }),
});

export const {
  useListRecipesQuery,
  useGetRecipeQuery,
  useCreateRecipeMutation,
  useUpdateRecipeMutation,
  useDeleteRecipeMutation,
  useAddMissingToListMutation,
} = recipeService;
