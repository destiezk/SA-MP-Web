import type { DestinationPlacement } from '@opensa/game/plugins/mp/destination-placement';

import { type ReactElement, useEffect, useState } from 'react';

import './destination-status.css';

export function DestinationStatus({ placement }: { placement: DestinationPlacement }): null | ReactElement {
  const [status, setStatus] = useState(() => placement.snapshot());
  useEffect(() => {
    const refresh = (): void => setStatus(placement.snapshot());
    const unsubscribe = placement.subscribe(refresh);
    refresh();

    return unsubscribe;
  }, [placement]);
  if (status.state !== 'preparing' && status.state !== 'failed') return null;

  return (
    <div className="sa-destination" role="status">
      {status.state === 'failed' ? (
        <>
          <span>Could not load this area.</span>
          <button onClick={() => placement.retry()} type="button">
            Retry
          </button>
        </>
      ) : (
        'Loading area…'
      )}
    </div>
  );
}
