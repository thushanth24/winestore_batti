// Matches the deployed staff sign-in PIN policy.
export const PIN_LENGTH = 4;
export const PIN_PATTERN = `[0-9]{${PIN_LENGTH}}`;
export const isValidPin = (value: string) => new RegExp(`^${PIN_PATTERN}$`).test(value);
