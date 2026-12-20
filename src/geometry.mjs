// Measurements for opt-in checks. These functions run in the page.
// SVG className is an object, so labels use the tag and id only.

export function probeTarget(input) {
  const selector = typeof input === "string" ? input : input && input.selector;
  const point = input && typeof input === "object" ? input.point : null;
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
    const left = Math.round(rect.left);
    const top = Math.round(rect.top);
    const right = Math.round(rect.right);
    const bottom = Math.round(rect.bottom);
    return {
      left,
      top,
      right,
      bottom,
      width: Number.isFinite(rect.width) ? Math.round(rect.width) : right - left,
      height: Number.isFinite(rect.height) ? Math.round(rect.height) : bottom - top,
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
  const hitAt = {
    x: point && Number.isFinite(point.x) ? Math.round(point.x) : center.x,
    y: point && Number.isFinite(point.y) ? Math.round(point.y) : center.y,
  };
  const hit = document.elementFromPoint(hitAt.x, hitAt.y);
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
    hit: { label: labelOf(hit), inside, x: hitAt.x, y: hitAt.y },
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
  const atX = Number.isFinite(info.hit.x) ? info.hit.x : info.center.x;
  const atY = Number.isFinite(info.hit.y) ? info.hit.y : info.center.y;
  const where = atX === info.center.x && atY === info.center.y ? "its center" : "the press point";
  return `${info.label} is not the element at ${where} ${atX},${atY} (top element is ${top}; ${place(info)})`;
}

export function enabledProblem(info) {
  if (!info || info.missing) return info?.message || "selector matched nothing";
  if (!info.disabled) return null;
  return `${info.label} is disabled (${place(info)})`;
}

export function pointerProblem(info) {
  return viewProblem(info) || hitProblem(info) || enabledProblem(info);
}

export function probeLabels(selector) {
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

  function isHidden(el) {
    if (el.hidden) return true;
    const style = getComputedStyle(el);
    return style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse";
  }

  function isTextLabel(el) {
    const tag = String(el.tagName || "").toLowerCase();
    return tag === "text" || tag === "tspan";
  }

  function roundBox(left, top, right, bottom) {
    const x = Math.round(left);
    const y = Math.round(top);
    const r = Math.round(right);
    const b = Math.round(bottom);
    return { left: x, top: y, right: r, bottom: b, width: r - x, height: b - y };
  }

  function renderedOf(el) {
    if (typeof el.getBBox === "function" && typeof el.getScreenCTM === "function") {
      const local = el.getBBox();
      const ctm = el.getScreenCTM();
      if (local && ctm) {
        const corners = [
          [local.x, local.y],
          [local.x + local.width, local.y],
          [local.x, local.y + local.height],
          [local.x + local.width, local.y + local.height],
        ].map(([x, y]) => new DOMPoint(x, y).matrixTransform(ctm));
        const xs = corners.map((point) => point.x);
        const ys = corners.map((point) => point.y);
        return {
          box: roundBox(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)),
          local: {
            x: Math.round(local.x),
            y: Math.round(local.y),
            width: Math.round(local.width),
            height: Math.round(local.height),
          },
          scale: {
            x: Math.round(Math.hypot(ctm.a, ctm.b) * 100) / 100,
            y: Math.round(Math.hypot(ctm.c, ctm.d) * 100) / 100,
          },
        };
      }
    }
    const raw = el.getBoundingClientRect();
    return {
      box: roundBox(raw.left, raw.top, raw.right, raw.bottom),
      local: null,
      scale: { x: 1, y: 1 },
    };
  }

  function clipEdges(el, box) {
    const viewportEdges = [];
    const width = window.innerWidth;
    const height = window.innerHeight;
    if (-box.left > 1) viewportEdges.push({ edge: "left", px: Math.round(-box.left) });
    if (-box.top > 1) viewportEdges.push({ edge: "top", px: Math.round(-box.top) });
    if (box.right - width > 1) viewportEdges.push({ edge: "right", px: Math.round(box.right - width) });
    if (box.bottom - height > 1) viewportEdges.push({ edge: "bottom", px: Math.round(box.bottom - height) });
    const ancestors = [];
    let parent = el.parentElement;
    while (parent && ancestors.length < 6) {
      const skip = parent === document.body || parent === document.documentElement;
      if (!skip) {
        const style = getComputedStyle(parent);
        const clipsX = clips(style.overflowX);
        const clipsY = clips(style.overflowY);
        if (clipsX || clipsY) {
          const origin = parent.getBoundingClientRect();
          const hasClient = parent.clientWidth > 0 && parent.clientHeight > 0;
          const clipLeft = hasClient ? origin.left + parent.clientLeft : origin.left;
          const clipTop = hasClient ? origin.top + parent.clientTop : origin.top;
          const clipRight = hasClient ? clipLeft + parent.clientWidth : origin.right;
          const clipBottom = hasClient ? clipTop + parent.clientHeight : origin.bottom;
          const clipBox = roundBox(clipLeft, clipTop, clipRight, clipBottom);
          if (clipsX && clipLeft - box.left > 1) {
            ancestors.push({
              label: labelOf(parent),
              axis: "horizontally",
              edge: "left",
              px: Math.round(clipLeft - box.left),
              box: clipBox,
            });
          }
          if (clipsX && box.right - clipRight > 1) {
            ancestors.push({
              label: labelOf(parent),
              axis: "horizontally",
              edge: "right",
              px: Math.round(box.right - clipRight),
              box: clipBox,
            });
          }
          if (clipsY && clipTop - box.top > 1) {
            ancestors.push({
              label: labelOf(parent),
              axis: "vertically",
              edge: "top",
              px: Math.round(clipTop - box.top),
              box: clipBox,
            });
          }
          if (clipsY && box.bottom - clipBottom > 1) {
            ancestors.push({
              label: labelOf(parent),
              axis: "vertically",
              edge: "bottom",
              px: Math.round(box.bottom - clipBottom),
              box: clipBox,
            });
          }
        }
      }
      parent = parent.parentElement;
    }
    return { viewportEdges, ancestors };
  }

  const matches = [...document.querySelectorAll(selector)];
  if (!matches.length) return { missing: true, message: `selector matched nothing: ${selector}`, count: 0, labels: [] };
  const seen = new Set();
  const labels = [];
  for (const node of matches) {
    const targets = isTextLabel(node) ? [node] : [...node.querySelectorAll("text")];
    const chosen = targets.length ? targets : [node];
    for (const el of chosen) {
      if (seen.has(el)) continue;
      seen.add(el);
      const hidden = isHidden(el);
      let measured = null;
      let failed = "";
      try {
        measured = renderedOf(el);
      } catch (error) {
        failed = error instanceof Error ? error.message : String(error);
      }
      const box = measured ? measured.box : { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
      const edges = measured && !hidden ? clipEdges(el, box) : { viewportEdges: [], ancestors: [] };
      labels.push({
        name: labelOf(el),
        hidden,
        failed,
        box,
        local: measured ? measured.local : null,
        scale: measured ? measured.scale : { x: 1, y: 1 },
        viewportEdges: edges.viewportEdges,
        ancestors: edges.ancestors,
      });
    }
  }
  return {
    missing: false,
    count: labels.length,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    scroll: { x: Math.round(window.scrollX), y: Math.round(window.scrollY) },
    labels,
  };
}

function scaleText(scale) {
  if (!scale) return "1,1";
  return `${scale.x},${scale.y}`;
}

function localText(local) {
  if (!local) return "none";
  return `${local.x},${local.y} ${local.width}x${local.height}`;
}

export function textBoundsProblem(info) {
  if (!info || info.missing) return info?.message || "selector matched nothing";
  if (!info.labels || info.labels.length === 0) return "selector matched no labels";
  const place = `viewport ${info.viewport.width}x${info.viewport.height}; scroll ${info.scroll.x},${info.scroll.y}`;
  for (const item of info.labels) {
    if (item.hidden) return `${item.name} is hidden and was left unchanged (${place})`;
    if (item.failed) return `${item.name} has no rendered text box (${item.failed}; ${place})`;
    if (item.box.width < 1 || item.box.height < 1) {
      return `${item.name} has no rendered text box (${place})`;
    }
    const parts = [];
    if (item.viewportEdges.length) {
      const bits = item.viewportEdges.map((edge) => `${edge.edge} ${edge.px}px`).join(" and ");
      parts.push(`clipped by the viewport on the ${bits}`);
    }
    for (const clip of item.ancestors) {
      parts.push(
        `clipped ${clip.axis} by ${clip.label} on the ${clip.edge} by ${clip.px}px (clipper ${boxOf(clip.box)})`,
      );
    }
    if (parts.length) {
      return `${item.name} rendered box is ${parts.join("; ")} after scale ${scaleText(item.scale)} (local ${localText(item.local)}; rendered ${boxOf(item.box)}; ${place})`;
    }
  }
  return null;
}

export function overlapProblem(info) {
  if (!info || info.missing) return info?.message || "selector matched nothing";
  const labels = (info.labels || []).filter((item) => !item.hidden && !item.failed && item.box.width >= 1 && item.box.height >= 1);
  if (labels.length < 2) return `found ${labels.length} rendered labels`;
  const place = `viewport ${info.viewport.width}x${info.viewport.height}; scroll ${info.scroll.x},${info.scroll.y}`;
  for (let i = 0; i < labels.length; i += 1) {
    for (let j = i + 1; j < labels.length; j += 1) {
      const a = labels[i];
      const b = labels[j];
      const width = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
      const height = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
      if (width > 1 && height > 1) {
        const left = Math.max(a.box.left, b.box.left);
        const top = Math.max(a.box.top, b.box.top);
        return `${a.name} and ${b.name} overlap by ${width}x${height} at ${left},${top} (rendered ${boxOf(a.box)} scale ${scaleText(a.scale)} and ${boxOf(b.box)} scale ${scaleText(b.scale)}; ${place})`;
      }
    }
  }
  return null;
}
