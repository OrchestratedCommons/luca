// SPDX-License-Identifier: Apache-2.0

// A saved link (bookmark, shared URL, reload) opens the page it names, with its query, on first load. Only the
// New list page goes back to the Lists page on first load, where the banner resumes an upload in progress.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation, useParams, useSearchParams } from "react-router-dom";

vi.mock("./api/endpoints", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api/endpoints")>()),
  getMeta: vi.fn(),
  getHealth: vi.fn(),
  getLists: vi.fn(),
  getProviderSettings: vi.fn(),
  getUploadJobStatus: vi.fn(),
}));

vi.mock("./components/ListsTable", () => ({ default: () => <h1>Lists page</h1> }));
vi.mock("./components/NewListShell", () => ({ default: () => <h1>New list page</h1> }));
vi.mock("./components/ResultsShell", () => ({
  default: function ResultsPage() {
    const { listId } = useParams();
    const [params] = useSearchParams();
    return <h1>Results page {listId} tab={params.get("tab") ?? "-"}</h1>;
  },
}));
vi.mock("./components/Settings", () => ({ default: () => <h1>Settings page</h1> }));
vi.mock("./components/GuidePage", () => ({ default: () => <h1>Guide page</h1> }));
vi.mock("./components/DataSourcesFooter", () => ({ default: () => <footer>footer</footer> }));

import App from "./App";
import * as endpoints from "./api/endpoints";

function Where() {
  const loc = useLocation();
  return <output data-testid="where">{loc.pathname + loc.search}</output>;
}

const openAt = (url: string) =>
  render(<MemoryRouter initialEntries={[url]}><App /><Where /></MemoryRouter>);

beforeEach(() => {
  vi.mocked(endpoints.getMeta).mockResolvedValue({
    loss_years: [2021], driver_keys: [], driver_labels: {}, none_floor_ha: 0, mixed_threshold: 0,
    show_eudr_badge: false, units: {},
  } as any);
  vi.mocked(endpoints.getHealth).mockResolvedValue({ status: "ok" } as any);
  vi.mocked(endpoints.getLists).mockResolvedValue([]);
  vi.mocked(endpoints.getProviderSettings).mockResolvedValue({ providers: [] } as any);
});

describe("a saved link opens its page on first load", () => {
  it("/lists/<id> opens the results of that list", async () => {
    openAt("/lists/01M76WZPP4YA298ZHV6WM8JK37");
    expect((await screen.findByRole("heading", { name: /Results page/ })).textContent)
      .toBe("Results page 01M76WZPP4YA298ZHV6WM8JK37 tab=-");
    expect(screen.getByTestId("where").textContent).toBe("/lists/01M76WZPP4YA298ZHV6WM8JK37");
    expect(screen.queryByText("Lists page")).toBeNull();
  });

  it("the query of the link (tab, rerun job) is kept", async () => {
    openAt("/lists/abc123?tab=alerts&rerun_job=j1");
    expect((await screen.findByRole("heading", { name: /Results page/ })).textContent)
      .toBe("Results page abc123 tab=alerts");
    expect(screen.getByTestId("where").textContent).toBe("/lists/abc123?tab=alerts&rerun_job=j1");
  });

  it.each([
    ["/settings", "Settings page"],
    ["/guide/03-analysis-and-results", "Guide page"],
  ])("%s opens its page", async (url, heading) => {
    openAt(url);
    expect(await screen.findByRole("heading", { name: heading })).toBeTruthy();
    expect(screen.getByTestId("where").textContent).toBe(url);
  });

  it("/lists/new still goes to the Lists page on first load (the upload resume banner is there)", async () => {
    openAt("/lists/new");
    expect(await screen.findByRole("heading", { name: "Lists page" })).toBeTruthy();
    expect(screen.getByTestId("where").textContent).toBe("/");
  });
});
