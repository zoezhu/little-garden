import { paintCluster } from '../../rendering/co-planting-renderer.js';

export function paintCoPlantingPreview(canvas, cluster, { selectedId = null } = {}) {
  const scene = paintCluster(canvas, cluster, { selectedId }),
    selected = scene.members.find((member) => member.id === selectedId);
  if (!selected) return;
  const ctx = canvas.getContext('2d'),
    radius = canvas.height * 0.016;
  ctx.save();
  ctx.beginPath();
  ctx.arc(selected.root.x, selected.root.y, radius, 0, Math.PI * 2);
  ctx.fillStyle = '#668250';
  ctx.fill();
  ctx.lineWidth = Math.max(2, canvas.height * 0.006);
  ctx.strokeStyle = '#fffdf6';
  ctx.stroke();
  ctx.restore();
}

export function paintCoPlantingMember(canvas, member, cluster) {
  // Use the saved appearance and facing so two flowers of the same species
  // remain recognizable, including hidden members in the arrangement editor.
  // A single root is centered inside each card.
  paintCluster(canvas, {
    ...cluster,
    memberIds: [member.id],
    members: [{ ...member, shown: true, settings: { ...member.settings, hidden: false } }],
    settings: { ...cluster.settings, pot: 'soil' },
    layout: { [member.id]: { ...cluster.layout[member.id], x: 0.5 } },
  });
}
