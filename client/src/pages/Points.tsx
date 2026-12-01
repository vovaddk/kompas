import { SETS } from '../core/directory.ts';
import { PointsView } from '../ui/PointsView.tsx';

export default function Points() {
  return (
    <PointsView
      set="help"
      title="Пункти допомоги"
      lead="Тепло, зарядка, зв’язок, вода й укриття."
      types={SETS.help}
      services={['heat', 'power', 'internet', 'water']}
    />
  );
}
