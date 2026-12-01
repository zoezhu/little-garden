import spacingConfig from '../data/co-planting-spacing.json' with { type: 'json' };

// The native window includes the note above the drawing canvas.
export const NOTE_MARGIN = 35;

export function singleDimensions(size) {
  return { width: size, height: Math.round(size * 1.55) };
}

export function spacingRatio(value = spacingConfig.reference) {
  const spacing = Number.isFinite(value) ? value : spacingConfig.reference;
  return Math.max(spacingConfig.min, Math.min(spacingConfig.max, spacing)) / 100;
}

export function clusterDimensions(
  size,
  count,
  spacing = spacingConfig.reference,
  { crownPadding = true } = {},
) {
  const ratio = spacingRatio(spacing),
    // Two roots need a little extra room for asymmetric crowns. Plant scale
    // is based on the unpadded frame, so this margin never moves the roots.
    crownRoom = crownPadding && count === 2 ? 0.12 + 0.22 * Math.max(0, ratio - 1) : 0;
  return {
    width: Math.round(size * (1.1 + 0.48 * (count - 1) * ratio + crownRoom)),
    height: singleDimensions(size).height,
  };
}
