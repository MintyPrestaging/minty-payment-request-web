// The header bar (components/layout/Header.tsx).
//
// Prestaging run-through (2026-12-23): on a 360px phone the company's side kept its width and the
// title was cut to "Payment R…" on the list and "Pa…" on a request's page. The rule Petty Cash and
// minty-web already follow: the way back and the name stay whole; the company's side gives way.
// jsdom does not lay out, so these pin the classes that carry the rule; the widths were checked
// in a browser at 360, 720 and 1440px.

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/ui/NavMenu", () => ({ NavMenu: () => null }));
vi.mock("@/components/ui/ViewerBadge", () => ({ ViewerBadge: () => null }));

import { Header } from "@/components/layout/Header";

describe("the header's title on a phone", () => {
  it("keeps the title whole instead of cutting it", () => {
    render(<Header title="Payment Request" companyName="Run-through Test Kitchen" />);

    const title = screen.getByText("Payment Request");
    expect(title.className).not.toMatch(/\btruncate\b/);
    expect(title.className).toMatch(/\bwhitespace-nowrap\b/);
  });

  it("lets the company's side give way", () => {
    render(<Header title="Payment Request" companyName="Run-through Test Kitchen" />);

    const company = screen.getByText("Run-through Test Kitchen");
    const side = company.parentElement!;
    expect(side.className).toMatch(/\bmin-w-0\b/);
    expect(side.className).not.toMatch(/\bshrink-0\b/);
  });

  it("shows the short title on a phone and the full one from sm", () => {
    render(
      <Header
        title="Payment Request Details"
        shortTitle="Request Details"
        backHref="/list"
        companyName="Run-through Test Kitchen"
      />,
    );

    expect(screen.getByText("Request Details").className).toMatch(/\bsm:hidden\b/);
    const full = screen.getByText("Payment Request Details");
    expect(full.className).toMatch(/\bhidden\b/);
    expect(full.className).toMatch(/\bsm:inline\b/);
  });

  it("shows only the title when there is no short one", () => {
    render(<Header title="Payment Request" companyName="Run-through Test Kitchen" />);

    expect(screen.getAllByText("Payment Request")).toHaveLength(1);
    expect(screen.getByText("Payment Request").className).not.toMatch(/\bhidden\b/);
  });
});
