import type { ComponentChildren } from 'preact';
import { Icon } from './icons.tsx';

export function Field(p: { id: string; label: string; hint?: string; hintId?: string; error?: string; required?: boolean; children: ComponentChildren }) {
  return (
    <div class="field">
      <label for={p.id}>
        {p.label}
        {p.required ? <span class="muted"> (обов’язково)</span> : <span class="muted"> (за бажанням)</span>}
      </label>
      {p.hint && <span class="hint" id={p.hintId}>{p.hint}</span>}
      {p.children}
      {p.error && (
        <span class="field-error" id={`${p.id}-e`} role="alert">
          <Icon name="alert" /> {p.error}
        </span>
      )}
    </div>
  );
}

export function RequiredBlocks({ blocks, art }: { blocks: readonly { id: string; title: string; text: string }[]; art?: (id: string) => ComponentChildren }) {
  return (
    <div class="blocks" data-required-blocks>
      {blocks.map((b) => (
        <section key={b.id} data-required-block={b.id} class={art ? 'with-art' : ''}>
          {art?.(b.id)}
          <div class="stack-s">
            <h3>{b.title}</h3>
            <p>{b.text}</p>
          </div>
        </section>
      ))}
    </div>
  );
}
