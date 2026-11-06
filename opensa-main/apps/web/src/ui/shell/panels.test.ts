// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Disclaimer } from './disclaimer';
import { ErrorPanel } from './error-panel';
import { Preloader } from './preloader';

afterEach(() => cleanup());

describe('Disclaimer', () => {
  describe('negative cases', () => {
    it('does not accept until OK is pressed', () => {
      const onAccept = vi.fn();
      render(createElement(Disclaimer, { children: 'notice', onAccept }));

      expect(onAccept).not.toHaveBeenCalled();
    });

    it('is not styled as the error variant', () => {
      render(createElement(Disclaimer, { children: 'notice', onAccept: vi.fn() }));

      expect(screen.getByRole('dialog').classList.contains('sa-panel--error')).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('is a named modal dialog whose OK button accepts exactly once', () => {
      const onAccept = vi.fn();
      render(createElement(Disclaimer, { children: 'notice', onAccept }));

      expect(screen.getByRole('dialog', { name: 'Before you play' }).getAttribute('aria-modal')).toBe('true');
      fireEvent.click(screen.getByRole('button', { name: 'OK' }));
      expect(onAccept).toHaveBeenCalledTimes(1);
    });
  });
});

describe('ErrorPanel', () => {
  describe('negative cases', () => {
    it('omits the technical detail line when none is given', () => {
      const { container } = render(createElement(ErrorPanel, { onRetry: vi.fn() }));

      expect(container.querySelectorAll('.sa-panel__body p')).toHaveLength(1);
    });

    it('does not retry until Retry is pressed', () => {
      const onRetry = vi.fn();
      render(createElement(ErrorPanel, { onRetry }));

      expect(onRetry).not.toHaveBeenCalled();
    });
  });

  describe('positive cases', () => {
    it('is a named alert dialog in the error variant, with a Retry button and the detail text', () => {
      const onRetry = vi.fn();
      render(createElement(ErrorPanel, { detail: 'HTTP 404', onRetry }));

      const dialog = screen.getByRole('alertdialog', { name: 'Something went wrong' });
      expect(dialog.classList.contains('sa-panel--error')).toBe(true);
      expect(screen.getByText('HTTP 404')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(onRetry).toHaveBeenCalledTimes(1);
    });
  });
});

describe('Preloader', () => {
  describe('negative cases', () => {
    it('does not hide the progress bar from assistive tech', () => {
      render(createElement(Preloader, { percent: 0, status: 'Loading' }));

      expect(screen.getByRole('progressbar').getAttribute('aria-hidden')).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('exposes the percent as progressbar value and shows the status line', () => {
      render(createElement(Preloader, { percent: 42, status: 'Reading models' }));

      const bar = screen.getByRole('progressbar', { name: 'Loading' });
      expect(bar.getAttribute('aria-valuenow')).toBe('42');
      expect(bar.getAttribute('aria-valuemin')).toBe('0');
      expect(bar.getAttribute('aria-valuemax')).toBe('100');
      expect(screen.getByText('Reading models')).toBeTruthy();
    });
  });
});
