import spacingConfig from '../data/co-planting-spacing.json' with { type: 'json' };
import displaySizes from '../data/display-sizes.json' with { type: 'json' };

// The native window includes the note above the drawing canvas.
export const NOTE_MARGIN = 35;

// Saved size values identify the original small/medium/large tiers. Resolve
// their current pixel widths here so existing choices survive size changes.
export function displayWidth(size) {
  return displaySizes[size] ?? size;
}

export function singleDimensions(size) {
  const width = displayWidth(size);
  return { width, height: Math.round(width * 1.55) };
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
  const { width, height } = singleDimensions(size),
    ratio = spacingRatio(spacing),
    // Two roots need a little extra room for asymmetric crowns. Plant scale
    // is based on the unpadded frame, so this margin never moves the roots.
    crownRoom = crownPadding && count === 2 ? 0.12 + 0.22 * Math.max(0, ratio - 1) : 0;
  return {
    width: Math.round(width * (1.1 + 0.48 * (count - 1) * ratio + crownRoom)),
    height,
  };
}
