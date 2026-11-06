import type { ReactElement } from 'react';

interface ErrorPanelProps {
  /** Optional technical detail (e.g. the caught error message). */
  detail?: string;
  onRetry: () => void;
}

export function ErrorPanel({ detail, onRetry }: ErrorPanelProps): ReactElement {
  return (
    <div className="sa-overlay">
      <div aria-labelledby="sa-error-title" aria-modal className="sa-panel sa-panel--error" role="alertdialog">
        <h2 className="sa-panel__title" id="sa-error-title">
          Something went wrong
        </h2>
        <div className="sa-panel__body">
          <p>We could not finish loading the game. Please check your connection and try again.</p>
          {detail ? <p>{detail}</p> : null}
        </div>
        <div className="sa-panel__actions">
          <button className="sa-button" onClick={onRetry} type="button">
            Retry
          </button>
        </div>
      </div>
    </div>
  );
}
