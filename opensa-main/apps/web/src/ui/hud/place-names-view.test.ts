// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PlaceNameLabels } from './place-names-view';

type Props = Parameters<typeof PlaceNameLabels>[0];
const props: Props = { aircraft: false, messageUp: false, outline: {}, vehicle: null, zone: '' };

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
function opacityOf(view: ReturnType<typeof render>, testId: string): number {
  return Number(view.getByTestId(testId).style.opacity || 0);
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('PlaceNameLabels', () => {
  describe('negative cases', () => {
    it('shows nothing and keeps no frame loop running without a zone or a vehicle', async () => {
      const view = render(createElement(PlaceNameLabels, props));
      await advance(2000);
      expect(opacityOf(view, 'hud-zone-name')).toBe(0);
      expect(opacityOf(view, 'hud-vehicle-name')).toBe(0);
      expect(view.getByTestId('hud-zone-name').textContent).toBe('');
      expect(vi.getTimerCount()).toBe(0);
    });

    it('shows no area name in an aircraft but still shows the vehicle name', async () => {
      const view = render(
        createElement(PlaceNameLabels, { ...props, aircraft: true, vehicle: 'Beagle', zone: 'Ganton' }),
      );
      await advance(1500);
      expect(opacityOf(view, 'hud-zone-name')).toBe(0);
      expect(view.getByTestId('hud-zone-name').textContent).toBe('');
      expect(opacityOf(view, 'hud-vehicle-name')).toBe(1);
      expect(view.getByTestId('hud-vehicle-name').textContent).toBe('Beagle');
    });

    it('stops the frame loop once the labels have faded out, and on unmount', async () => {
      const view = render(createElement(PlaceNameLabels, { ...props, zone: 'Ganton' }));
      await advance(4500);
      expect(opacityOf(view, 'hud-zone-name')).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
      const running = render(createElement(PlaceNameLabels, { ...props, vehicle: 'Infernus' }));
      await advance(200);
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      running.unmount();
      expect(vi.getTimerCount()).toBe(0);
    });

    it('draws no area name while a bottom-right message is up', async () => {
      const view = render(createElement(PlaceNameLabels, { ...props, messageUp: true, zone: 'Ganton' }));
      await advance(2000);
      expect(opacityOf(view, 'hud-zone-name')).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('fades the area name in, holds it, then fades it out and keeps the text', async () => {
      const view = render(createElement(PlaceNameLabels, { ...props, zone: 'Ganton' }));
      await advance(500);
      expect(opacityOf(view, 'hud-zone-name')).toBeGreaterThan(0.3);
      expect(opacityOf(view, 'hud-zone-name')).toBeLessThan(0.7);
      expect(view.getByTestId('hud-zone-name').textContent).toBe('Ganton');
      await advance(1500);
      expect(opacityOf(view, 'hud-zone-name')).toBe(1);
      await advance(1500);
      expect(opacityOf(view, 'hud-zone-name')).toBeLessThan(0.7);
      await advance(1000);
      expect(opacityOf(view, 'hud-zone-name')).toBe(0);
    });

    it('shows the vehicle name when a vehicle appears and a new area name after the vehicle label', async () => {
      const view = render(createElement(PlaceNameLabels, { ...props, vehicle: 'Infernus' }));
      await advance(1500);
      expect(opacityOf(view, 'hud-vehicle-name')).toBe(1);
      expect(view.getByTestId('hud-vehicle-name').textContent).toBe('Infernus');
      view.rerender(createElement(PlaceNameLabels, { ...props, vehicle: 'Infernus', zone: 'Idlewood' }));
      await advance(1500);
      expect(view.getByTestId('hud-zone-name').textContent).toBe('Idlewood');
      expect(opacityOf(view, 'hud-zone-name')).toBe(1);
      expect(opacityOf(view, 'hud-vehicle-name')).toBe(0);
    });
  });
});
