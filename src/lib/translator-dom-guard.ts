/**
 * Keeps React from crashing when a browser translator has rewritten the page.
 *
 * Chrome's built-in translation (and extensions like it) replaces text nodes
 * with its own `<font>` wrappers. React still holds the original nodes, so the
 * next update that removes or inserts next to one calls `removeChild` /
 * `insertBefore` on a parent that no longer contains it, the DOM throws
 * `NotFoundError`, and the route's error boundary takes over the page. A
 * collaborator reading the portal through Chrome's English translation hit this
 * on every "Aplicar umbral" (2026-12-17): the threshold was saved, then the
 * re-render crashed with a translated "Algo salió mal".
 *
 * The workaround is the one suggested on React's tracking issue
 * (facebook/react#11538): when the node is not actually where React thinks it
 * is, skip the call instead of throwing. Both checks are true on every normal
 * call, so untranslated pages behave exactly as before; on a translated page the
 * worst case is a stale piece of translated text rather than a dead page.
 *
 * It has to be patched before React's first DOM mutation, so it ships as an
 * inline `beforeInteractive` script from the root layout, not as a component.
 */
export const TRANSLATOR_DOM_GUARD_SCRIPT = `(function () {
  if (typeof Node !== "function" || !Node.prototype) return;
  var removeChild = Node.prototype.removeChild;
  Node.prototype.removeChild = function (child) {
    if (child.parentNode !== this) return child;
    return removeChild.apply(this, arguments);
  };
  var insertBefore = Node.prototype.insertBefore;
  Node.prototype.insertBefore = function (newNode, referenceNode) {
    if (referenceNode && referenceNode.parentNode !== this) return newNode;
    return insertBefore.apply(this, arguments);
  };
})();`;
