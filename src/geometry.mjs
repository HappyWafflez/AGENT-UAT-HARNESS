// Measurements for opt-in checks. These functions run in the page.
// SVG className is an object, so labels use the tag and id only.

export function probeTarget(selector) {
  function clips(value) {
    return value === "hidden" || value === "auto" || value === "scroll" || value === "clip";
  }

  function labelOf(el) {
    if (!el || el.nodeType !== 1) return "nothing";
    const parts = [];
    let current = el;
    for (let guard = 0; guard < 6 && current && current.nodeType === 1; guard += 1) {
      const tag = String(current.tagName || "unknown").toLowerCase();
      const id = typeof current.id === "string" ? current.id : "";
      parts.push(id ? `${tag}#${id}` : tag);
      if (id) break;
      current = current.parentElement;
    }
    return parts.reverse().join(" > ");
  }

  function roundedBox(rect) {
    return {
      left: Math.round(rect.left),
      top: Math.round(rect.top),
      right: Math.round(rect.right),
      bottom: Math.round(rect.bottom),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
  }

  function isHidden(el) {
    if (el.hidden) return true;
    const style = getComputedStyle(el);
    return style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse";
  }

  function isDisabled(el) {
    if (typeof el.matches === "function" && el.matches(":disabled")) return true;
    let node = el;
    while (node && node.nodeType === 1) {
      if (node.getAttribute && node.getAttribute("aria-disabled") === "true") return true;
      node = node.parentElement;
    }
    return false;
  }

  const el = document.querySelector(selector);
  if (!el) return { missing: true, message: `selector matched nothing: ${selector}` };

  const raw = el.getBoundingClientRect();
  const width = window.innerWidth;
  const height = window.innerHeight;
  const viewportEdges = [];
  if (-raw.left > 1) viewportEdges.push({ edge: "left", px: Math.round(-raw.left) });
  if (-raw.top > 1) viewportEdges.push({ edge: "top", px: Math.round(-raw.top) });
  if (raw.right - width > 1) viewportEdges.push({ edge: "right", px: Math.round(raw.right - width) });
  if (raw.bottom - height > 1) viewportEdges.push({ edge: "bottom", px: Math.round(raw.bottom - height) });

  const ancestors = [];
  let parent = el.parentElement;
  while (parent && ancestors.length < 6) {
    const skip = parent === document.body || parent === document.documentElement;
    if (!skip) {
      const style = getComputedStyle(parent);
      const clipsX = clips(style.overflowX);
      const clipsY = clips(style.overflowY);
      if (clipsX || clipsY) {
        const originLeft = parent.getBoundingClientRect().left + parent.clientLeft;
        const originTop = parent.getBoundingClientRect().top + parent.clientTop;
        const clip = {
          left: originLeft,
          top: originTop,
          right: originLeft + parent.clientWidth,
          bottom: originTop + parent.clientHeight,
        };
        const box = roundedBox(clip);
        if (clipsX && clip.left - raw.left > 1) {
          ancestors.push({
            label: labelOf(parent),
            axis: "horizontally",
            edge: "left",
            px: Math.round(clip.left - raw.left),
            box,
          });
        }
        if (clipsX && raw.right - clip.right > 1) {
          ancestors.push({
            label: labelOf(parent),
            axis: "horizontally",
            edge: "right",
            px: Math.round(raw.right - clip.right),
            box,
          });
        }
        if (clipsY && clip.top - raw.top > 1) {
          ancestors.push({
            label: labelOf(parent),
            axis: "vertically",
            edge: "top",
            px: Math.round(clip.top - raw.top),
            box,
          });
        }
        if (clipsY && raw.bottom - clip.bottom > 1) {
          ancestors.push({
            label: labelOf(parent),
            axis: "vertically",
            edge: "bottom",
            px: Math.round(raw.bottom - clip.bottom),
            box,
          });
        }
      }
    }
    parent = parent.parentElement;
  }

  const center = {
    x: Math.round(raw.left + raw.width / 2),
    y: Math.round(raw.top + raw.height / 2),
  };
  const hit = document.elementFromPoint(center.x, center.y);
  const inside = Boolean(hit) && (hit === el || el.contains(hit));

  return {
    missing: false,
    label: labelOf(el),
    hidden: isHidden(el),
    disabled: isDisabled(el),
    box: roundedBox(raw),
    viewport: { width, height },
    scroll: { x: Math.round(window.scrollX), y: Math.round(window.scrollY) },
    viewportEdges,
    ancestors,
    center,
    hit: { label: labelOf(hit), inside },
  };
}

export function scrollVertically(selector) {
  const el = document.querySelector(selector);
  if (!el) return { missing: true };
  const beforeX = window.scrollX;
  const beforeY = window.scrollY;
  const rect = el.getBoundingClientRect();
  const viewH = window.innerHeight;
  const margin = 2;
  let top = beforeY;
  if (rect.height >= viewH - margin * 2) top = beforeY + rect.top - margin;
  else if (rect.top < margin) top = beforeY + rect.top - margin;
  else if (rect.bottom > viewH - margin) top = beforeY + rect.bottom - (viewH - margin);
  top = Math.max(0, Math.round(top));
  window.scrollTo({ left: beforeX, top, behavior: "instant" });
  if (Math.abs(window.scrollX - beforeX) > 0.5) {
    window.scrollTo({ left: beforeX, top: window.scrollY, behavior: "instant" });
  }
  return {
    missing: false,
    beforeX,
    beforeY,
    afterX: window.scrollX,
    afterY: window.scrollY,
  };
}

function boxOf(box) {
  return `${box.left},${box.top} ${box.width}x${box.height}`;
}

function place(info) {
  return `box ${boxOf(info.box)}; viewport ${info.viewport.width}x${info.viewport.height}; scroll ${info.scroll.x},${info.scroll.y}`;
}

export function viewProblem(info) {
  if (!info || info.missing) return info?.message || "selector matched nothing";
  if (info.hidden) return `${info.label} is hidden and was left unchanged (${place(info)})`;
  if (info.box.width < 1 || info.box.height < 1) {
    return `${info.label} has no visible box (${place(info)})`;
  }
  const parts = [];
  if (info.viewportEdges.length) {
    const bits = info.viewportEdges.map((edge) => `${edge.edge} ${edge.px}px`).join(" and ");
    parts.push(`clipped by the viewport on the ${bits}`);
  }
  for (const clip of info.ancestors) {
    parts.push(
      `clipped ${clip.axis} by ${clip.label} on the ${clip.edge} by ${clip.px}px (clipper ${boxOf(clip.box)})`,
    );
  }
  if (!parts.length) return null;
  return `${info.label} is ${parts.join("; ")}; ${place(info)}`;
}

export function hitProblem(info) {
  if (!info || info.missing) return info?.message || "selector matched nothing";
  if (info.hidden || info.box.width < 1 || info.box.height < 1) {
    return `${info.label} has no visible box (${place(info)})`;
  }
  if (info.hit.inside) return null;
  const top = info.hit.label || "nothing";
  return `${info.label} is not the element at its center ${info.center.x},${info.center.y} (top element is ${top}; ${place(info)})`;
}

export function enabledProblem(info) {
  if (!info || info.missing) return info?.message || "selector matched nothing";
  if (!info.disabled) return null;
  return `${info.label} is disabled (${place(info)})`;
}

export function pointerProblem(info) {
  return viewProblem(info) || hitProblem(info) || enabledProblem(info);
}
