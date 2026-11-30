// Coordinates refer to the normalized whole original painting (1000 square).
export const branch = (id, root, end, region, channel, gain = 1, delay = 0) => ({
  id,
  root,
  end,
  region,
  channel,
  gain,
  delay,
});
export const rig = (groundTop, branches) => ({ groundTop, branches });
export const crown = (id, root, end, top, bottom, channel = 'flower', gain = 1) =>
  branch(
    id,
    root,
    end,
    [
      [140, top],
      [900, top],
      [900, end[1] + 15],
      [root[0] + 28, end[1] + 15],
      [root[0] + 28, bottom],
      [root[0] - 28, bottom],
      [root[0] - 28, end[1] + 15],
      [140, end[1] + 15],
    ],
    channel,
    gain,
  );
