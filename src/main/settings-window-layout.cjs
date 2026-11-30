const pages = new Set(['status', 'settings', 'ending', 'planting', 'book']);

function createSettingsWindowLayout(workAreaFor) {
  let anchorY = null,
    fittedY = null;

  function reset() {
    anchorY = fittedY = null;
  }

  function fit(win, data) {
    if (
      !data ||
      !pages.has(data.page) ||
      !Number.isFinite(data.height) ||
      data.height < 0 ||
      data.height > 10000
    )
      return;
    const bounds = win.getBounds(),
      area = workAreaFor(bounds),
      chrome = bounds.height - win.getContentBounds().height;
    // Retain manual moves while tracking the original position separately from
    // automatic clamping when a longer page needs more screen space.
    if (anchorY !== null && fittedY !== null) anchorY += bounds.y - fittedY;
    if (data.page !== 'status' && anchorY === null) anchorY = bounds.y;
    const desired = data.page === 'status' ? 320 : Math.max(360, Math.ceil(data.height) + chrome);
    const height = Math.min(desired, Math.max(260, Math.floor(area.height * 0.9)));
    const x = Math.max(area.x, Math.min(bounds.x, area.x + area.width - bounds.width));
    const y = Math.max(area.y, Math.min(anchorY ?? bounds.y, area.y + area.height - height));
    if (bounds.height !== height || bounds.x !== x || bounds.y !== y)
      win.setBounds({ x, y, width: bounds.width, height });
    fittedY = win.getBounds().y;
    if (data.page === 'status') anchorY = null;
    return win.getBounds();
  }

  return { fit, reset };
}

module.exports = { createSettingsWindowLayout };
