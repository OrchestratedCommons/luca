// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import React from "react";
import { downloadCsv, exportErrorMessage } from "../../api/endpoints";
import { ApiError } from "../../api/client";
import PostTab from "../../components/PostTab";

// Mock the react-router-dom and other irrelevant pieces if needed
vi.mock("react-router-dom", () => ({
  useNavigate: () => vi.fn(),
  Link: ({ children, to }: any) => <a href={to}>{children}</a>,
}));

// Mock sub-components that are complex or fetch data themselves to make the test hermetic
vi.mock("../../components/LocationDetailDrawer", () => ({
  default: () => <div data-testid="mock-drawer">Mock Drawer</div>,
}));
vi.mock("../../components/MapView", () => ({
  default: () => <div data-testid="mock-map">Mock Map</div>,
}));
vi.mock("../../components/OverlayMapView", () => ({
  default: () => <div data-testid="mock-overlay-map">Mock Overlay Map</div>,
}));

describe("Export-failure UX", () => {
  const originalLocationAssign = window.location.assign;
  const originalLocationReload = window.location.reload;

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    // jsdom lacks these:
    (URL as any).createObjectURL = vi.fn(() => "blob:mock-csv-data");
    (URL as any).revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    
    // Track calls to assign to prove no navigation occurs
    Object.defineProperty(window, "location", {
      writable: true,
      value: {
        ...window.location,
        assign: vi.fn(),
        reload: vi.fn(),
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    window.location.assign = originalLocationAssign;
    window.location.reload = originalLocationReload;
    vi.restoreAllMocks();
  });

  describe("downloadCsv API helper", () => {
    it("success -> triggers blob object-URL download and clean revocation, NO page navigation", async () => {
      const mockBlob = new Blob(["col1,col2\nval1,val2"], { type: "text/csv" });
      vi.mocked(fetch).mockResolvedValue({
        ok: true,
        blob: async () => mockBlob,
      } as Response);

      await expect(downloadCsv("/api/lists/42/export?analysis=post2020", "test.csv")).resolves.toBeUndefined();

      expect(URL.createObjectURL).toHaveBeenCalledWith(mockBlob);
      expect(HTMLAnchorElement.prototype.click).toHaveBeenCalled();
      expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:mock-csv-data");
      expect(window.location.assign).not.toHaveBeenCalled();
    });

    it("failure -> rejects with ApiError (using parsed detail payload), NO page navigation", async () => {
      vi.mocked(fetch).mockResolvedValue({
        ok: false,
        status: 500,
        json: async () => ({ detail: "Database overload" }),
      } as Response);

      await expect(downloadCsv("/api/lists/42/export?analysis=post2020", "test.csv"))
        .rejects.toThrowError(new ApiError(500, "Database overload"));

      expect(window.location.assign).not.toHaveBeenCalled();
    });

    it("failure with fallback message -> parses taxonomy style body.message, NO page navigation", async () => {
      vi.mocked(fetch).mockResolvedValue({
        ok: false,
        status: 400,
        json: async () => ({ code: "BAD_EXPORT", message: "Taxonomy violation error message", detail: {} }),
      } as Response);

      await expect(downloadCsv("/api/lists/42/export?analysis=post2020", "test.csv"))
        .rejects.toThrowError(new ApiError(400, "Taxonomy violation error message"));

      expect(window.location.assign).not.toHaveBeenCalled();
    });

    it('failure with object detail captures code for translated mapping', async () => {
      vi.mocked(fetch).mockResolvedValue({
        ok: false,
        status: 409,
        json: async () => ({ detail: { code: 'EXPORT_NOTHING_COMPUTED' } }),
      } as Response);

      await expect(downloadCsv('/api/lists/42/export?analysis=post2020', 'test.csv'))
        .rejects.toMatchObject({ status: 409, code: 'EXPORT_NOTHING_COMPUTED' });

      const msg = exportErrorMessage(
        new ApiError(409, 'Export failed (409)', 'EXPORT_NOTHING_COMPUTED'),
        (key) => key,
      );
      expect(msg).toBe('completeness.exportNothingComputed');
    });

    it('a partial list refusal maps to the list-incomplete sentence', () => {
      const msg = exportErrorMessage(
        new ApiError(409, 'Export failed (409)', 'EXPORT_LIST_INCOMPLETE'),
        (key) => key,
      );
      expect(msg).toBe('completeness.exportListIncomplete');
    });
  });

  describe("Component Integration and RED negative control", () => {
    // Negative control proving a plain anchor-href navigation behaves differently on error.
    it("RED negative control: direct anchor-href navigation approach navigates the page on click", () => {
      // Simulate a plain anchor-href handler
      const handlePreFixClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
        // This handler does not prevent default and lets the browser assign location or follow the href.
        // If simulated via JS click handling:
        const targetHref = e.currentTarget.getAttribute("href");
        if (targetHref) {
          window.location.assign(targetHref);
        }
      };

      render(
        <a href="/api/lists/42/export?analysis=post2020" onClick={handlePreFixClick}>
          Download
        </a>
      );

      const anchor = screen.getByText("Download");
      fireEvent.click(anchor);

      // A plain anchor navigates window.location away from the app on error or success.
      expect(window.location.assign).toHaveBeenCalledWith("/api/lists/42/export?analysis=post2020");
    });

    it("PostTab integration: successful fetch then download CSV does not navigate", async () => {
      // Mock getPost2020 so PostTab loads successfully
      vi.mocked(fetch).mockImplementation(async (url) => {
        if (typeof url === "string" && url.includes("/results/post2020")) {
          return {
            ok: true,
            json: async () => ({
              rows: [
                { location_id: 1, sbtn_loss_ha: 10, jrc_loss_ha: 12, drivers: {} }
              ],
              aggregate: { sbtn_loss_ha: 10, jrc_loss_ha: 12, drivers: {} },
              loss_years: [2021, 2022],
            }),
          } as Response;
        }
        // Mock download endpoint returning CSV
        if (typeof url === "string" && url.includes("/export")) {
          return {
            ok: true,
            blob: async () => new Blob(["csv content"], { type: "text/csv" }),
          } as Response;
        }
        return { ok: false, status: 404 } as Response;
      });

      render(
        <PostTab
          listId="list-abc"
          lossYears={[2021, 2022]}
          onLossYearsChange={() => {}}
          alertRange={null}
          onAlertRangeChange={() => {}}
        />,
      );

      // Wait for data to load and toolbar to appear
      const downloadBtn = await screen.findByRole("button", { name: /Download CSV/i });
      expect(downloadBtn).toBeTruthy();

      // Trigger download
      fireEvent.click(downloadBtn);

      await waitFor(() => {
        expect(URL.createObjectURL).toHaveBeenCalled();
      });

      // No page navigation occurred!
      expect(window.location.assign).not.toHaveBeenCalled();
      expect(screen.queryByText(/Export failed/i)).toBeNull();
    });

    it("PostTab integration: download failure surfaces error in-app and DOES NOT navigate", async () => {
      // Mock getPost2020 so PostTab loads successfully, but download fails
      vi.mocked(fetch).mockImplementation(async (url) => {
        if (typeof url === "string" && url.includes("/results/post2020")) {
          return {
            ok: true,
            json: async () => ({
              rows: [
                { location_id: 1, sbtn_loss_ha: 10, jrc_loss_ha: 12, drivers: {} }
              ],
              aggregate: { sbtn_loss_ha: 10, jrc_loss_ha: 12, drivers: {} },
              loss_years: [2021, 2022],
            }),
          } as Response;
        }
        if (typeof url === "string" && url.includes("/export")) {
          return {
            ok: false,
            status: 503,
            json: async () => ({ detail: "Service Unavailable during CSV compilation" }),
          } as Response;
        }
        return { ok: false, status: 404 } as Response;
      });

      render(
        <PostTab
          listId="list-abc"
          lossYears={[2021, 2022]}
          onLossYearsChange={() => {}}
          alertRange={null}
          onAlertRangeChange={() => {}}
        />,
      );

      const downloadBtn = await screen.findByRole("button", { name: /Download CSV/i });
      expect(downloadBtn).toBeTruthy();

      // Trigger download
      fireEvent.click(downloadBtn);

      // Verify the in-app error notice is displayed
      const errorMsg = await screen.findByText("Service Unavailable during CSV compilation");
      expect(errorMsg).toBeTruthy();

      // Crucially, page did not navigate
      expect(window.location.assign).not.toHaveBeenCalled();
    });
  });
});
