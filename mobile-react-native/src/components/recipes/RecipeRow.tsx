import Feather from '@expo/vector-icons/Feather';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { Card, SpaceBetween, Tag, Text } from '@/components/ui';
import { useTheme } from '@/theme';
import type { Recipe } from '@/types/api/models';

/**
 * "Menemen · Everything is at home", or "Missing: Peppers", with a tag when
 * it would use up a product that goes off soon.
 */
export function RecipeRow({ recipe, onPress }: { recipe: Recipe; onPress: () => void }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const ready = recipe.missing.length === 0;
  const status = ready ? t('recipes.everything') : t('recipes.missing', { names: recipe.missing.join(', ') });
  const soon = recipe.useSoon.length > 0 ? t('recipes.usesSoon', { names: recipe.useSoon.join(', ') }) : null;
  return (
    <Card onPress={onPress} accessibilityLabel={[recipe.name, status, soon].filter(Boolean).join(', ')}>
      <SpaceBetween style={{ gap: 10 }}>
        <View style={{ flexShrink: 1, gap: 3, alignItems: 'flex-start' }}>
          <Text variant="bodyStrong">{recipe.name}</Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            {ready ? <Feather name="check" size={15} color={colors.text} /> : null}
            <Text variant="small" muted={!ready} numberOfLines={2} style={{ flexShrink: 1 }}>
              {status}
            </Text>
          </View>
          {soon ? <Tag label={soon} tone="accent" /> : null}
        </View>
        <Feather name="chevron-right" size={18} color={colors.textMuted} />
      </SpaceBetween>
    </Card>
  );
}
