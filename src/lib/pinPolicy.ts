// Matches the four-digit PIN contract deployed to the current database.
export const PIN_LENGTH = 4;
export const PIN_PATTERN = `\\d{${PIN_LENGTH}}`;
export const isValidPin = (value: string) => new RegExp(`^${PIN_PATTERN}$`).test(value);
