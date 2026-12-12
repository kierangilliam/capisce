import type { IconName } from '@/components/focus/icons';

/** One choice inside a submenu that opens in place (a radio-style list). */
export type MenuChoice = { label: string; sub?: string; selected?: boolean; hint?: string; run: () => void };

export type MenuEntry =
    | {
          kind?: 'item';
          label: string;
          /** A quieter second line under the label. */
          sub?: string;
          icon?: IconName;
          /** Keyboard shortcut, already formatted for the platform. */
          hint?: string;
          /** The current setting, shown on the right of a row that opens a submenu. */
          value?: string;
          href?: string;
          /** Opens in a new tab (GitHub links). */
          external?: boolean;
          run?: () => void;
          /** Choices that expand in place under this row while the rest of the menu fades back. */
          choices?: MenuChoice[];
          choices_caption?: string;
          on?: boolean;
          disabled?: boolean;
      }
    | { kind: 'sep' }
    | { kind: 'caption'; label: string };

/** Drops separators and captions left dangling by conditional entries. */
export function tidy_menu(entries: (MenuEntry | false | null | undefined)[]): MenuEntry[] {
    const kept = entries.filter((entry): entry is MenuEntry => Boolean(entry));
    const out: MenuEntry[] = [];
    for (const entry of kept) {
        const last = out[out.length - 1];
        if (entry.kind === 'sep' && (!last || last.kind === 'sep' || last.kind === 'caption')) continue;
        if (entry.kind === 'caption' && last?.kind === 'caption') out.pop();
        out.push(entry);
    }
    while (out.length && (out[out.length - 1]!.kind === 'sep' || out[out.length - 1]!.kind === 'caption')) out.pop();
    return out;
}
