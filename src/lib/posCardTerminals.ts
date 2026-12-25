// HNB uses the register's existing secondary card settlement slot.
export const posCardTerminals = [
  { method: 'dfcc', label: 'DFCC' },
  { method: 'seylan', label: 'HNB' },
] as const;

export type POSCardTerminal = (typeof posCardTerminals)[number]['method'];

export const posCardTerminalLabels = { dfcc: 'DFCC', seylan: 'HNB' } as const;
