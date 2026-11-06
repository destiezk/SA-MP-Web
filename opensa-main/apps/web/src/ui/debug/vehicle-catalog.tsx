import { type KeyboardEvent, type ReactElement, useState } from 'react';

import { styles } from './debug-styles';

/** Catalog browsing never downloads cars. Only a selected spawn asks the adapter for assets. */
export function VehicleCatalog({
  models,
  onFlip,
  onSpawn,
}: {
  models: readonly string[];
  onFlip: () => void;
  onSpawn: (model: string) => Promise<void>;
}): ReactElement {
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState<null | string>(null);
  const [error, setError] = useState('');
  const filtered = models.filter((name) => name.includes(query.trim().toLowerCase()));
  const spawn = async (model: string): Promise<void> => {
    if (loading) return;
    setLoading(model);
    setError('');
    try {
      await onSpawn(model);
    } catch (cause) {
      setError(`Could not load ${model}: ${String(cause)}`);
    } finally {
      setLoading(null);
    }
  };

  return (
    <div style={styles.group}>
      <label style={styles.label}>
        Find vehicle
        <input
          aria-label="Find imported vehicle"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={typing}
          onKeyUp={typing}
          value={query}
        />
      </label>
      <div style={styles.info}>
        {filtered.length} of {models.length} imported vehicles
      </div>
      <div style={styles.hint}>Spawn boats near water.</div>
      {loading && (
        <div role="status" style={styles.info}>
          Loading {loading}…
        </div>
      )}
      {error && (
        <div role="alert" style={styles.info}>
          {error}
        </div>
      )}
      {filtered.map((model) => (
        <button
          disabled={loading !== null}
          key={model}
          onClick={() => void spawn(model)}
          style={styles.actionButton}
          type="button"
        >
          {model.charAt(0).toUpperCase() + model.slice(1)} Spawn
        </button>
      ))}
      <button onClick={onFlip} style={styles.actionButton} type="button">
        Flip vehicle
      </button>
    </div>
  );
}

function typing(event: KeyboardEvent<HTMLInputElement>): void {
  if (event.code !== 'F2' && event.code !== 'Escape') event.stopPropagation();
}
