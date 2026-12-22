/**
 * Browser page translation (Chrome, Edge) swaps each text node for `<font><font>translated</font></font>`
 * behind React's back. When React later removes that text, or inserts something before it, the browser
 * throws NotFoundError and the whole page falls to the error screen (2026-12: ~60 people in 14 days,
 * nearly all zh-CN). So: when the node is no longer where React left it, act on the wrapper that took its
 * place. A node that IS in place takes the native path untouched.
 *
 * ponytail: the browser drops the original text node, so nothing links it to its wrapper. One wrapper in
 * the parent is certainly its own; with several we cannot tell, so the old translated text stays on screen
 * (removeChild) or the new node goes last (insertBefore). Put such a text in its own element to fix one spot.
 * It also hides a real "wrong parent" DOM bug of ours, on every page.
 */
export function installTranslateGuard(proto: Node = Node.prototype): void {
  const { removeChild, insertBefore } = proto;

  /** What stands in `parent` for a node that was moved into, or replaced by, a translation wrapper. */
  const standIn = (parent: Node, child: Node): Node | null => {
    for (let n: Node | null = child.parentNode; n; n = n.parentNode) if (n.parentNode === parent) return n;
    const fonts = Array.from(parent.childNodes).filter((n) => n.nodeName === "FONT");
    return fonts.length === 1 ? fonts[0]! : null;
  };

  proto.removeChild = function <T extends Node>(this: Node, child: T): T {
    if (!child || child.parentNode === this) return removeChild.call(this, child) as T;
    const wrapper = standIn(this, child);
    if (wrapper) removeChild.call(this, wrapper);
    return child;
  };
  proto.insertBefore = function <T extends Node>(this: Node, node: T, ref: Node | null): T {
    return insertBefore.call(this, node, !ref || ref.parentNode === this ? ref : standIn(this, ref)) as T;
  };
}
