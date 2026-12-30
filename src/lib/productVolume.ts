export function productVolumeMl(
  item: { description: string; volume_ml?: number | null }, allowBareVolume = false, fallbackMl?: number,
) {
  if (typeof item.volume_ml === 'number' && Number.isFinite(item.volume_ml) && item.volume_ml > 0) return item.volume_ml;
  const pattern = /(?:^|[^\d.])(\d+(?:\.\d+)?)\s*(ml|cl|l)\b/gi;
  const sizes = new Set([...item.description.matchAll(pattern)].map(([, amount, unit]) =>
    Number(amount) * ({ ml: 1, cl: 10, l: 1000 }[unit.toLowerCase()] ?? 0)));
  if (sizes.size) return sizes.size === 1 ? sizes.values().next().value : undefined;
  if (fallbackMl !== undefined) return fallbackMl;
  if (allowBareVolume) return Number(item.description.match(/\b(180|330|375|500|625|700|750|1000)\)?[.\s]*$/)?.[1]) || undefined;
}
