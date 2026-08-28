import {
  finishRenderMath,
  loadMathJax,
  renderMath
} from "obsidian";

import type { IRenderMime } from "@jupyterlab/rendermime-interfaces";

const MATH_PATTERN =
  /(\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$([^$\n]+?)\$)/gu;

/**
 * Bridges Jupyter RenderMime's public typesetter contract to Obsidian's public
 * MathJax rendering API.
 */
export const createObsidianLatexTypesetter =
  (): IRenderMime.ILatexTypesetter => ({
    typeset: async (element) => {
      // Jupyter's dedicated text/latex renderer supplies the raw expression
      // without Markdown delimiters. Its public renderer class is the only
      // reliable distinction between that payload and ordinary prose passed
      // through the same typesetter by the Markdown renderer.
      if (element.classList.contains("jp-RenderedLatex")) {
        const source = element.textContent.trim();
        if (source.length > 0) {
          await loadMathJax();
          element.replaceChildren(renderMath(source, true));
          await finishRenderMath();
        }
        return;
      }

      const textNodes = collectMathTextNodes(element);
      if (!textNodes.some(containsMath)) {
        return;
      }
      await loadMathJax();
      let rendered = false;
      for (const textNode of textNodes) {
        rendered = replaceMath(textNode) || rendered;
      }
      if (rendered) {
        await finishRenderMath();
      }
    }
  });

const containsMath = (node: Text): boolean => {
  MATH_PATTERN.lastIndex = 0;
  return MATH_PATTERN.test(node.data);
};

const collectMathTextNodes = (root: HTMLElement): Text[] => {
  const nodes: Text[] = [];
  const walker = root.ownerDocument.createTreeWalker(
    root,
    NodeFilter.SHOW_TEXT
  );
  let current = walker.nextNode();
  while (current !== null) {
    const parent = current.parentElement;
    if (
      parent !== null &&
      !["CODE", "PRE", "SCRIPT", "STYLE", "TEXTAREA"].includes(
        parent.tagName
      )
    ) {
      nodes.push(current as Text);
    }
    current = walker.nextNode();
  }
  return nodes;
};

const replaceMath = (node: Text): boolean => {
  const source = node.data;
  MATH_PATTERN.lastIndex = 0;
  const matches = [...source.matchAll(MATH_PATTERN)];
  if (matches.length === 0) {
    return false;
  }
  const fragment = node.ownerDocument.createDocumentFragment();
  let offset = 0;
  for (const match of matches) {
    const index = match.index;
    if (index > offset) {
      fragment.append(source.slice(offset, index));
    }
    const latex = match[2] ?? match[3] ?? match[4] ?? match[5] ?? "";
    const display =
      match[2] !== undefined ||
      match[3] !== undefined;
    fragment.append(renderMath(latex, display));
    offset = index + match[0].length;
  }
  if (offset < source.length) {
    fragment.append(source.slice(offset));
  }
  node.replaceWith(fragment);
  return true;
};
