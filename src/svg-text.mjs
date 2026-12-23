// Visible SVG text for assertText. Selectors only; no page script.

export function svgTextTarget(el) {
  const svgNs = "http://www.w3.org/2000/svg";
  const metadata = { title: true, desc: true, metadata: true };

  function tagOf(node) {
    return String(node && node.tagName ? node.tagName : "").toLowerCase();
  }

  function isHidden(node) {
    let current = node;
    while (current && current.nodeType === 1) {
      if (current.hidden) return true;
      const style = getComputedStyle(current);
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") {
        return true;
      }
      current = current.parentElement;
    }
    return false;
  }

  function invisiblePaint(node) {
    const style = getComputedStyle(node);
    if (Number(style.opacity) === 0) return true;
    const fill = String(style.fill || "");
    const stroke = String(style.stroke || "");
    const fillOn = fill && fill !== "none" && fill !== "transparent" && Number(style.fillOpacity) !== 0;
    const strokeOn = stroke && stroke !== "none" && stroke !== "transparent" && Number(style.strokeOpacity) !== 0;
    return !fillOn && !strokeOn;
  }

  function collect(node, parts) {
    if (!node) return;
    if (node.nodeType === 3) {
      parts.push(node.nodeValue || "");
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = tagOf(node);
    if (metadata[tag]) return;
    if (isHidden(node) || invisiblePaint(node)) return;
    for (const child of node.childNodes) collect(child, parts);
  }

  if (!el || el.nodeType !== 1) return { kind: "other", problem: "selector is not HTML or SVG text" };
  if (el instanceof HTMLElement) return { kind: "html" };

  const tag = tagOf(el);
  if (el.namespaceURI === svgNs && metadata[tag]) {
    return { kind: "other", problem: "selector is SVG metadata" };
  }
  if (el.namespaceURI !== svgNs || (tag !== "text" && tag !== "tspan")) {
    return { kind: "other", problem: "selector is not HTML or SVG text" };
  }
  if (isHidden(el)) return { kind: "svg", problem: "SVG text is hidden" };
  if (invisiblePaint(el)) return { kind: "svg", problem: "SVG text is invisible" };

  const parts = [];
  collect(el, parts);
  const text = parts.join("").replace(/\s+/g, " ").trim();
  if (!text) return { kind: "svg", problem: "SVG text is hidden" };
  return { kind: "svg", text };
}
