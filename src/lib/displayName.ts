const internalReference = /^(?:(?:user|cashier|terminal|register|device|browser)\s+)?(?:[\da-f]{8}|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/i;

export function displayName(value: string | null | undefined, fallback: string) {
  const label = value?.trim();
  return label && !internalReference.test(label) ? label : fallback;
}
