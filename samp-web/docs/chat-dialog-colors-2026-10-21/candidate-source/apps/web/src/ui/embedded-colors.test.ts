import type { ChatMessage } from '@samp-web/client/samp-session.js';
// @vitest-environment jsdom
import type { ShowDialog } from '@samp-web/netcode/index.js';

import { DIALOG_STYLE, DialogInteraction } from '@opensa/game/plugins/mp/dialog-ui';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DialogPanel } from './hud/dialog-panel';
import { type MultiplayerHandle, MultiplayerPanel } from './mp/multiplayer-panel';

function show(partial: Partial<ShowDialog> = {}): ShowDialog {
  return {
    Body: '',
    FirstButton: 'OK',
    ID: 42,
    SecondButton: 'Cancel',
    Style: DIALOG_STYLE.MSGBOX,
    Title: 'Title',
    ...partial,
  };
}
function showChat(): { emit: (message: ChatMessage) => void; view: ReturnType<typeof render> } {
  let receive: (message: ChatMessage) => void = () => undefined;
  const mp: MultiplayerHandle = {
    chat: vi.fn(),
    connect: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn(),
    onChat: (callback) => {
      receive = callback;

      return (): void => {
        receive = (): void => undefined;
      };
    },
    status: () => ({ connection: 'online', detail: '', players: 1, session: 'spawned' }),
  };
  const view = render(createElement(MultiplayerPanel, { mp }));

  return {
    emit: (message): void => {
      act(() => receive(message));
    },
    view,
  };
}
function showDialog(dialog: ShowDialog): {
  state: DialogInteraction;
  submit: ReturnType<typeof vi.fn>;
  view: ReturnType<typeof render>;
} {
  const state = new DialogInteraction(dialog);
  const submit = vi.fn();

  return { state, submit, view: render(createElement(DialogPanel, { dialog, onSubmit: submit, state })) };
}
beforeEach(() => {
  HTMLElement.prototype.scrollTo = vi.fn();
});
afterEach(() => cleanup());

describe('SA-MP communication colour embedding', () => {
  describe('negative cases', () => {
    it('never parses server HTML or GTA gametext codes and leaves invalid/alpha tags literal', () => {
      const { emit, view } = showChat();
      const literal = '<img src=x onerror=alert(1)> & ~r~ {12345678} {GG0000} {12}';
      emit({ color: 0xffffffff, text: `{00ff00}${literal}` });
      expect(view.container.querySelector('img')).toBeNull();
      expect(view.getByText(literal).textContent).toBe(literal);
      expect(view.getByText(literal).style.color).toBe('rgb(0, 255, 0)');
    });

    it('does not leak embedded colour into the next chat line or dialog field', () => {
      const { emit, view } = showChat();
      emit({ color: 0x336699ff, text: '{ff0000}first' });
      emit({ color: 0x336699ff, text: 'second' });
      expect(getComputedStyle(view.getByText('second')).color).toBe('rgb(51, 102, 153)');
      const shown = showDialog(
        show({ Body: 'plain body', FirstButton: 'plain button', Title: '{ff0000}coloured title' }),
      );
      expect(getComputedStyle(shown.view.getByText('plain body')).color).toBe('rgb(232, 232, 232)');
      expect(getComputedStyle(shown.view.getByText('plain button')).color).toBe('rgb(255, 255, 255)');
    });

    it.each([DIALOG_STYLE.INPUT, DIALOG_STYLE.PASSWORD])(
      'preserves raw typed input including brace tags and HTML-looking text for style %s',
      (style) => {
        const { submit, view } = showDialog(show({ Body: '{ff0000}Enter text', Style: style }));
        const literal = '{00FF00}<script>~r~';
        fireEvent.change(view.container.querySelector('input')!, { target: { value: literal } });
        fireEvent.click(view.getByRole('button', { name: 'OK' }));
        expect(submit).toHaveBeenCalledExactlyOnceWith(1, -1, literal);
        expect(view.container.querySelector('script')).toBeNull();
      },
    );
  });

  describe('positive cases', () => {
    it('renders six-digit mixed-case RGB chat spans and retains the packed base colour', () => {
      const { emit, view } = showChat();
      emit({ color: 0x336699ff, text: 'base {Ab12Ef}coloured' });
      expect(getComputedStyle(view.getByText('base')).color).toBe('rgb(51, 102, 153)');
      expect(view.getByText('coloured').style.color).toBe('rgb(171, 18, 239)');
      expect(view.container.textContent).not.toContain('{Ab12Ef}');
    });

    it('renders all four dialog fields with independent embedding and persistent message-body tabs/newlines', () => {
      const { view } = showDialog(
        show({
          Body: '{00ff00}green\n\tstill green',
          FirstButton: '{0000ff}Accept',
          SecondButton: '{abcdef}Reject',
          Title: '{ff0000}Caption',
        }),
      );
      expect(view.getByText('Caption').style.color).toBe('rgb(255, 0, 0)');
      expect(view.getByText(/still green/).style.color).toBe('rgb(0, 255, 0)');
      expect(view.getByRole('button', { name: 'Accept' }).textContent).toBe('Accept');
      expect(view.getByText('Accept').style.color).toBe('rgb(0, 0, 255)');
      expect(view.getByText('Reject').style.color).toBe('rgb(171, 205, 239)');
    });

    it('resets tablist colour at each actual column and row, preserving selection and first-column response', () => {
      const { submit, view } = showDialog(
        show({ Body: '{112233}Name\tPrice\n{ff0000}MP5\t$500\nPistol\t$100', Style: DIALOG_STYLE.TABLIST_HEADERS }),
      );
      expect(view.getByText('Name').style.color).toBe('rgb(17, 34, 51)');
      expect(getComputedStyle(view.getByText('Price')).color).toBe('rgba(255, 255, 255, 0.55)');
      expect(view.getByText('MP5').style.color).toBe('rgb(255, 0, 0)');
      expect(getComputedStyle(view.getByText('$500')).color).toBe('rgb(232, 232, 232)');
      expect(getComputedStyle(view.getByText('Pistol')).color).toBe('rgb(232, 232, 232)');
      fireEvent.click(view.getByRole('button', { name: 'OK' }));
      expect(submit).toHaveBeenCalledExactlyOnceWith(1, 0, 'MP5');
    });

    it('keeps LIST tabs in the response while removing only valid colour tags on either button', () => {
      const { submit, view } = showDialog(
        show({ Body: '{ff0000}DM\t{00ff00}Arena {12345678}', Style: DIALOG_STYLE.LIST }),
      );
      fireEvent.click(view.getByRole('button', { name: 'Cancel' }));
      expect(submit).toHaveBeenCalledExactlyOnceWith(0, 0, 'DM\tArena {12345678}');
      expect(view.getByText('DM').style.color).toBe('rgb(255, 0, 0)');
      expect(view.getByText('Arena {12345678}').style.color).toBe('rgb(0, 255, 0)');
    });
  });
});
