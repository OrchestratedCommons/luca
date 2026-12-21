// SPDX-License-Identifier: Apache-2.0
//
// THE EDGE SCROLL CUE, AS ONE HOOK. MapKey and the sheet host (whose body needs the same cue) share it.
// Two copies of a measured cue would be
// two answers to "is there more?" that never visibly disagree.
//
// `data-scroll` names WHICH EDGE HAS MORE BEHIND IT: '', 'top', 'bottom' or 'top bottom'. The CSS fades
// exactly those edges.
// IT IS MEASURED, NEVER ASSUMED. A fade painted unconditionally would promise hidden content on a list
// that is entirely visible — the same misinformation as the hard cut, pointing the other way. The cue has
// to be able to be ABSENT, or it is decoration.

import { useEffect, type DependencyList, type RefObject } from 'react';

export function useEdgeScrollCue(ref: RefObject<HTMLElement | null>, deps: DependencyList): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const publish = () => {
      // 1px epsilon: sub-pixel layout routinely leaves scrollHeight a hair above clientHeight on a
      // box with nothing hidden, and a fade that appears on a fully-visible list is the defect.
      const tokens: string[] = [];
      if (el.scrollTop > 1) tokens.push('top');
      if (el.scrollHeight - el.clientHeight - el.scrollTop > 1) tokens.push('bottom');
      el.setAttribute('data-scroll', tokens.join(' '));
    };
    publish();
    el.addEventListener('scroll', publish, { passive: true });
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(publish);
      // BOTH the viewport AND the content: the box is squeezed by a panel opening (the box changes)
      // and by rows growing (the content changes), and watching only one of them leaves the cue stale.
      ro.observe(el);
      for (const child of Array.from(el.children)) ro.observe(child);
    }
    // A CHILD THAT ARRIVES IS NOT A CHILD THAT RESIZES. Children are enumerated
    // ONCE above, and conditional content (a sub-key, a footnote, a PORTAL filling a sheet body) can
    // mount later with nothing watching, leaving the cue showing THE LAST TRUE ANSWER. A
    // MutationObserver rather than a longer dependency list: enumerating which conditional children
    // exist is the same bet that the DOM is finished, made again with more words.
    let mo: MutationObserver | null = null;
    if (typeof MutationObserver !== 'undefined') {
      mo = new MutationObserver(() => {
        if (ro) for (const child of Array.from(el.children)) ro.observe(child);
        publish();
      });
      mo.observe(el, { childList: true, subtree: true });
    }
    return () => {
      el.removeEventListener('scroll', publish);
      ro?.disconnect();
      mo?.disconnect();
    };
    // The caller owns the dependency list: the hook cannot know what re-creates its element.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
