// Content is selected once at startup; every window sees the same installed catalog.
export function mergePlantLibrary(base, entries = []) {
  const result = structuredClone(base);
  result.pixels = {};
  result.rigs = {};
  result.anchors = {};
  const species = new Map(result.speciesList.map((item) => [item.id, item]));
  for (const entry of entries) {
    const { id, definition } = entry;
    species.set(id, structuredClone(definition.species));
    result.profiles[id] = structuredClone(definition.profile);
    result.bubbleCopy[id] = structuredClone(definition.bubbleCopy);
    const source = definition.artwork;
    if (source.type === 'sequence') {
      result.artwork.sequences ||= {};
      result.artwork.sequences[id] = structuredClone(source.sequence);
    } else if (source.type === 'stills') result.artwork.stills[id] = structuredClone(source.stills);
    else if (source.type === 'atlas') result.artwork.atlases[id] = source.atlas;
    if (source.facing) {
      result.artwork.facing ||= {};
      result.artwork.facing[id] = structuredClone(source.facing);
    }
    if (definition.pixel) result.pixels[id] = structuredClone(definition.pixel);
    if (definition.rigs)
      for (const [stage, rig] of Object.entries(definition.rigs))
        result.rigs[`${id}/${stage}`] = structuredClone(rig);
    if (definition.anchors) result.anchors[id] = structuredClone(definition.anchors);
  }
  result.speciesList = [...species.values()];
  return result;
}
