// SPDX-License-Identifier: Apache-2.0
//
// Browser lane (real Chromium) for the chip tablist structure. These checks live only here because the jsdom suite
// computes no accessibility tree and cannot see aria-owns reparenting or id collision:
//
//   1. the computed a11y tree exposes exactly seven role=tab nodes, in MAP_CHIP_ORDER, under exactly one
//      role=tablist selected by its accessible name (joined by name, scoped to the fixture), plus its required
//      negative control (scrambled aria-owns must fail).
//   2. two surfaces: every DOM id is unique (no collision).
//   3. two surfaces: owned(s) == mine(s) on backendDOMNodeId (set equality, not cardinality: seven-of-the-wrong-seven
//      must fail).
//   4. pointer and keyboard activation produce identical onSheetChange (native <button> click fires for both; jsdom
//      does not synthesize it).
//
// The fixture (mapChipFixture.tsx) mounts into no production surface.
//
// CDP frame note: vitest browser runs the test body inside an iframe, so the raw Accessibility/DOM domains are bound
// to the top frame by default. We resolve the fixture's own frame (via the main-frame AX Iframe node ->
// describeNode frameId) and scope both getFullAXTree and querySelectorAll to it.

import { describe, it, expect, vi } from 'vitest';
import { cdp } from 'vitest/browser';
import { userEvent } from '@vitest/browser/context';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../lib/i18n';
import { MAP_CHIP_ORDER, MapChipTab, type SheetId } from './index';
import { ChipSurfaceHarness } from './mapChipFixture';

type AXNode = {
  nodeId: string;
  ignored?: boolean;
  role?: { value: string };
  name?: { value: string };
  childIds?: string[];
  backendDOMNodeId?: number;
};

// The installed CDPSession type does not surface `send`; the runtime session does (the lane already depends on
// it). Cast once here.
const cdpSend = async (method: string, params?: unknown): Promise<any> =>
  (cdp() as unknown as { send: (m: string, p?: unknown) => Promise<any> }).send(method, params);

function mount(children: React.ReactNode): { container: HTMLElement; cleanup: () => void } {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  root.render(
    React.createElement(I18nextProvider, { i18n }, children as never),
  );
  return {
    container,
    cleanup: () => { root.unmount(); container.remove(); },
  };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn: () => boolean, timeout = 8000, interval = 50): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (fn()) return true;
    await wait(interval);
  }
  return fn();
}

async function settleMount(selector: string): Promise<HTMLElement> {
  const ok = await waitFor(() => !!document.querySelector(selector));
  if (!ok) throw new Error(`mount did not settle: no ${selector}`);
  return document.querySelector(selector) as HTMLElement;
}

// ---- CDP helpers (scoped to the fixture's frame) ----------------------------

async function getFixtureFrame(): Promise<{ frameId: string; contentNodeId: number }> {
  // Main-frame AX tree -> the Iframe node -> its backendDOMNodeId -> describeNode
  // -> the iframe's frameId.
  await cdpSend('Accessibility.enable');
  const mainAx = (await cdpSend('Accessibility.getFullAXTree')) as { nodes: AXNode[] };
  const iframes = mainAx.nodes.filter(
    (n) => n.role?.value === 'Iframe' || n.role?.value === 'IframePresentational',
  );

  // Pierced DOM tree so we can map each frameId to its contentDocument nodeId.
  const doc = await cdpSend('DOM.getDocument', { depth: -1, pierce: true });
  const frames = new Map<string, number>();
  const stack: unknown[] = [doc.root];
  while (stack.length) {
    const n = stack.pop() as any;
    if (!n) continue;
    if (n.nodeName === 'IFRAME' && n.frameId && n.contentDocument?.nodeId) {
      frames.set(n.frameId, n.contentDocument.nodeId);
    }
    if (n.contentDocument?.nodeId) stack.push(n.contentDocument);
    if (n.children) for (const c of n.children) stack.push(c);
  }

  for (const iframe of iframes) {
    if (typeof iframe.backendDOMNodeId !== 'number') continue;
    const { node } = await cdpSend('DOM.describeNode', { backendNodeId: iframe.backendDOMNodeId });
    const contentNodeId = frames.get(node.frameId);
    if (!contentNodeId) continue;
    // The fixture's frame is the one that actually contains the harness.
    const qr = await cdpSend('DOM.querySelectorAll', { nodeId: contentNodeId, selector: '[data-surface]' });
    if (qr.nodeIds?.length) return { frameId: node.frameId, contentNodeId };
  }
  throw new Error('fixture frame not found');
}

async function axTreeForFrame(frameId: string): Promise<AXNode[]> {
  const res = (await cdpSend('Accessibility.getFullAXTree', { frameId })) as { nodes: AXNode[] };
  return res.nodes;
}

async function domBackendIds(contentNodeId: number, selector: string): Promise<number[]> {
  const qr = await cdpSend('DOM.querySelectorAll', { nodeId: contentNodeId, selector });
  const ids: number[] = [];
  for (const nodeId of qr.nodeIds) {
    const { node } = await cdpSend('DOM.describeNode', { nodeId });
    ids.push(node.backendNodeId);
  }
  return ids;
}

function axNodeForBackendId(nodes: AXNode[], backendId: number): AXNode | undefined {
  return nodes.find((n) => n.backendDOMNodeId === backendId);
}

function axName(node: AXNode): string | undefined {
  return node.name?.value;
}

function resolveByNodeId(nodes: AXNode[], id: string): AXNode {
  const n = nodes.find((x) => x.nodeId === id);
  if (!n) throw new Error(`AX node ${id} not found in tree`);
  return n;
}

const CHIP_NAMES = (): string[] =>
  MAP_CHIP_ORDER.map((s) => i18n.t(`chips.${s}`, { ns: 'map' }));

describe('the computed a11y tree shows the seven tabs under one tablist, in order', () => {
  it('GREEN: the tablist (by name) owns exactly seven tab children with the expected name sequence', async () => {
    const h = mount(
      <div>
        <ChipSurfaceHarness dataSurface="S" />
      </div>,
    );
    try {
      await settleMount('[data-surface="S"]');
      const { frameId, contentNodeId } = await getFixtureFrame();
      const nodes = await axTreeForFrame(frameId);
      const [tablistBackendId] = await domBackendIds(contentNodeId, '[data-surface="S"] [role="tablist"]');
      expect(tablistBackendId, 'tablist backend id must exist').toBeDefined();

      const tablist = axNodeForBackendId(nodes, tablistBackendId);
      expect(tablist, 'tablist AX node must be found').toBeDefined();
      expect(tablist!.role?.value).toBe('tablist');
      expect(axName(tablist!), 'tablist must carry its accessible name').toBe(i18n.t('chips.title', { ns: 'map' }));

      // Exactly seven childIds (Layers, Date periods, Datasets, Clear, Basemap, Style, Configuration).
      expect(tablist!.childIds, 'tablist must have exactly seven children').toHaveLength(7);
      const children = tablist!.childIds!.map((id) => resolveByNodeId(nodes, id));
      for (const child of children) {
        expect(child.role?.value, 'each owned child must be a tab').toBe('tab');
        expect(child.backendDOMNodeId, 'owned tab must expose a DOM join key').toBeDefined();
      }
      // The name sequence equals MAP_CHIP_ORDER's names (derived, never hardcoded).
      const names = children.map((c) => axName(c));
      expect(names).toEqual(CHIP_NAMES());
    } finally {
      h.cleanup();
    }
  });

  it('NEGATIVE CONTROL (required): with aria-owns scrambled, the same assertion FAILS', async () => {
    const h = mount(
      <div>
        <ChipSurfaceHarness dataSurface="S" ariaOwnsOverride="nonsense-scrambled-id" />
      </div>,
    );
    try {
      await settleMount('[data-surface="S"]');
      const { frameId, contentNodeId } = await getFixtureFrame();
      const nodes = await axTreeForFrame(frameId);
      const [tablistBackendId] = await domBackendIds(contentNodeId, '[data-surface="S"] [role="tablist"]');
      const tablist = axNodeForBackendId(nodes, tablistBackendId);
      expect(tablist).toBeDefined();

      // Scrambled aria-owns must NOT yield the seven expected tabs under this tablist
      // (either the ownership resolves to nothing/other nodes, or is unhonoured and
      // the empty tablist owns nothing). In every branch the GREEN property fails.
      const childNames = (tablist!.childIds ?? []).map((id) => {
        try { return axName(resolveByNodeId(nodes, id)); } catch { return undefined; }
      });
      const greenHolds = childNames.length === 7 && childNames.every((n) => CHIP_NAMES().includes(n ?? ''));
      expect(greenHolds, 'scrambled aria-owns must NOT pass the green assertion').toBe(false);
    } finally {
      h.cleanup();
    }
  });
});

describe('two co-mounted surfaces: every DOM id is unique', () => {
  it('fourteen elements, fourteen distinct ids, every id group of size 1', async () => {
    const h = mount(
      <div>
        <ChipSurfaceHarness dataSurface="B" />
        <ChipSurfaceHarness dataSurface="A" />
      </div>,
    );
    try {
      await settleMount('[data-surface="A"]');
      const ids = Array.from(document.querySelectorAll('[id]')).map((el) => el.id);
      // Control: two surfaces mounted -> 14 id-bearing elements (7 tabs each).
      expect(document.querySelectorAll('[data-surface]')).toHaveLength(2);
      expect(ids).toHaveLength(14);
      const groups = new Map<string, number>();
      for (const id of ids) groups.set(id, (groups.get(id) ?? 0) + 1);
      const dupes = Array.from(groups.entries()).filter(([, n]) => n > 1);
      expect(dupes, 'no DOM id may occur more than once across surfaces').toEqual([]);
    } finally {
      h.cleanup();
    }
  });
});

describe('two co-mounted surfaces: OWNED(s) == MINE(s) on backendDOMNodeId (set equality)', () => {
  it('each surface\'s tablist owns EXACTLY that surface\'s own seven tabs', async () => {
    const h = mount(
      <div>
        <ChipSurfaceHarness dataSurface="B" />
        <ChipSurfaceHarness dataSurface="A" />
      </div>,
    );
    try {
      // Control: two surfaces mounted (the paired control for two-surface tests).
      expect(await waitFor(() => document.querySelectorAll('[data-surface]').length === 2)).toBe(true);
      const { frameId, contentNodeId } = await getFixtureFrame();
      const nodes = await axTreeForFrame(frameId);

      for (const s of ['A', 'B']) {
        // MINE(s) — the seven tabs surface s actually rendered.
        const mineBackendIds = await domBackendIds(contentNodeId, `[data-surface="${s}"] [role="tab"]`);
        expect(mineBackendIds, `surface ${s}: MINE must have seven backend ids`).toHaveLength(7);
        // Presence guard: backendDOMNodeId must be present on all seven BEFORE comparing; two empty sets
        // compare equal and would go green in the case where the check learned nothing.
        for (const id of mineBackendIds) expect(id, `surface ${s}: MINE backend id must be present`).toBeDefined();

        // OWNED(s) — the tabs surface s's tablist claims (via childIds in the AX tree).
        const [tablistBackendId] = await domBackendIds(contentNodeId, `[data-surface="${s}"] [role="tablist"]`);
        expect(tablistBackendId, `surface ${s}: tablist backend id must exist`).toBeDefined();
        const tablist = axNodeForBackendId(nodes, tablistBackendId);
        expect(tablist, `surface ${s}: tablist AX node must be found`).toBeDefined();
        const ownedBackendIds = (tablist!.childIds ?? [])
          .map((id) => resolveByNodeId(nodes, id).backendDOMNodeId)
          .filter((x): x is number => typeof x === 'number');
        // Presence guard on the owned set too.
        expect(ownedBackendIds, `surface ${s}: OWNED must have seven backend ids`).toHaveLength(7);

        // SET EQUALITY, not cardinality. Seven-of-the-wrong-seven FAILS.
        const owned = new Set(ownedBackendIds);
        expect(owned.size, `surface ${s}: OWNED must not contain duplicates`).toBe(7);
        for (const id of mineBackendIds) {
          expect(owned.has(id), `surface ${s}: OWNED must contain every MINE backend id (${id})`).toBe(true);
        }
      }
    } finally {
      h.cleanup();
    }
  });
});

describe('pointer and keyboard activation produce identical onSheetChange (real Chromium)', () => {
  it('pointer click, Enter and Space all produce the same onSheetChange call', async () => {
    const calls: (SheetId | null)[] = [];
    const onSheetChange = (next: SheetId | null) => { calls.push(next); };
    const onFocused = vi.fn();
    const tabRefs = { current: { config: null, datasets: null, style: null, basemap: null, time: null, layers: null, clear: null } } as {
      current: Record<SheetId, HTMLButtonElement | null>;
    };
    const h = mount(
      <MapChipTab
        sheet="config"
        uid="probe-uid"
        tabRefs={tabRefs}
        activeSheet={null}
        focusedSheet={undefined}
        onSheetChange={onSheetChange}
        onFocusedSheetChange={onFocused}
      />,
    );
    try {
      await settleMount('[role="tab"]');
      const button = h.container.querySelector('[role="tab"]') as HTMLButtonElement;
      const userEventInst = userEvent;

      // Pointer path: a real click on the button.
      await userEventInst.click(button);

      // Keyboard path: real user input — a native <button> synthesizes click from
      // Enter/Space. (Synthetic KeyboardEvent dispatch does NOT trigger the browser's
      // native activation behaviour, so this uses the real input pipeline.)
      button.focus();
      await userEventInst.keyboard('{Enter}');
      await userEventInst.keyboard(' ');

      // All three must have produced the identical activation ('config').
      expect(calls).toEqual(['config', 'config', 'config']);
    } finally {
      h.cleanup();
    }
  }, 30000);
});
