// The server validates the PIN length for its deployed configuration.
export const PIN_MAX_LENGTH = 6;
export const PIN_PATTERN = '(?:[0-9]{4}|[0-9]{6})';
export const isValidPin = (value: string) => new RegExp(`^${PIN_PATTERN}$`).test(value);
