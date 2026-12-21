// SPDX-License-Identifier: Apache-2.0

if (typeof SVGElement !== 'undefined') {
  const svgPrototype = SVGElement.prototype as SVGElement & {
    createSVGRect?: () => { x: number; y: number; width: number; height: number };
  };

  if (typeof svgPrototype.createSVGRect !== 'function') {
    Object.defineProperty(svgPrototype, 'createSVGRect', {
      configurable: true,
      writable: true,
      value: () => ({ x: 0, y: 0, width: 0, height: 0 }),
    });
  }
}

export {};
