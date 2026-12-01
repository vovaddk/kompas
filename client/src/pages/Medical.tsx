import { EMERGENCY } from '../core/content.ts';
import { SETS } from '../core/directory.ts';
import { PointsView } from '../ui/PointsView.tsx';

export default function Medical() {
  return (
    <PointsView
      set="med"
      title="Медицина"
      lead="Аптеки, лікарні й травмпункти. Години роботи вказано біля кожного."
      types={SETS.med}
      services={['generator']}
      top={
        <section class="sos-in" aria-labelledby="hot">
          <h2 id="hot">Екстрені номери</h2>
          <ul>
            {EMERGENCY.map((e) => (
              <li key={e.number}>
                <a href={`tel:${e.number}`}><b>{e.number}</b> <span>{e.label}</span></a>
              </li>
            ))}
          </ul>
        </section>
      }
    />
  );
}
