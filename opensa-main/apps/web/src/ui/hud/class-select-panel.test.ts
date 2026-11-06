// @vitest-environment jsdom
import type { ClassInfo } from '@samp-web/client/samp-session.js';

import { cleanup, fireEvent, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ClassSelectPanel } from './class-select-panel';

function info(partial: Partial<ClassInfo> = {}): ClassInfo {
  return { classId: 3, ModelID: 105, Selectable: 1, TeamID: 255, ...partial } as ClassInfo;
}

function renderPanel(classInfo: ClassInfo, onSpawn = vi.fn()): ReturnType<typeof render> {
  return render(
    createElement(ClassSelectPanel, {
      classCount: 10,
      info: classInfo,
      onCycle: vi.fn(),
      onSpawn,
      skinName: () => 'Grove',
    }),
  );
}

afterEach(() => cleanup());

describe('ClassSelectPanel — denied class and chip row', () => {
  describe('negative cases', () => {
    it('does not call onSpawn when the disabled SPAWN button is clicked for a denied class', () => {
      const onSpawn = vi.fn();
      const view = renderPanel(info({ Selectable: 0 }), onSpawn);
      const spawn = view.getByRole('button', { name: 'SPAWN' }) as HTMLButtonElement;
      expect(spawn.disabled).toBe(true);
      fireEvent.click(spawn);
      expect(onSpawn).not.toHaveBeenCalled();
    });

    it('does not advertise SHIFT / ENTER spawning for a denied class', () => {
      const view = renderPanel(info({ Selectable: 0 }));
      expect(view.container.textContent).not.toContain('SHIFT / ENTER');
      expect(view.container.textContent).toContain('NOT SELECTABLE');
    });

    it('shows no denied chip or team chip for a selectable class without a team', () => {
      const view = renderPanel(info());
      expect(view.container.textContent).not.toContain('NOT SELECTABLE');
      expect(view.container.textContent).not.toContain('TEAM');
    });
  });

  describe('positive cases', () => {
    it('lets the chip row wrap so SKIN, TEAM and the denied chip stay inside the panel', () => {
      const view = renderPanel(info({ Selectable: 0, TeamID: 2 }));
      const chip = view.getByText('SKIN 105');
      expect((chip.parentElement as HTMLElement).style.flexWrap).toBe('wrap');
      expect(view.container.textContent).toContain('TEAM 2');
    });

    it('spawns through the enabled button and keeps the key hint for a selectable class', () => {
      const onSpawn = vi.fn();
      const view = renderPanel(info(), onSpawn);
      fireEvent.click(view.getByRole('button', { name: 'SPAWN' }));
      expect(onSpawn).toHaveBeenCalledTimes(1);
      expect(view.container.textContent).toContain('SHIFT / ENTER');
    });
  });
});
