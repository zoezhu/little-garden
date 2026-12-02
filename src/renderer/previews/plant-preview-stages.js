import { speciesList } from '../../data/species.js';
import { bubbleCopyFor } from '../../data/bubble-copy.js';

const flowers = [
  { key: 'seedling', label: '幼苗' },
  { key: 'bud', label: '花苞' },
  { key: 'bloom', label: '盛开' },
];
const plans = new Map(speciesList.map((kind) => [kind.id, kind.growthStages || flowers]));

export function previewStages(kind) {
  return plans.get(kind) || [];
}

export function previewStageLabel(kind, stage) {
  return previewStages(kind).find((step) => step.key === stage)?.label || stage;
}

export function previewStageNote(kind, stage) {
  const step = previewStages(kind).find((item) => item.key === stage);
  return Number.isFinite(step?.day)
    ? `${step.label} · 种下后约 ${step.day} 天`
    : bubbleCopyFor(kind).preview[stage];
}
