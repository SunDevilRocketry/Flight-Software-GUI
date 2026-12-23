import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ViewportFit } from "@/components/liquids/ViewportFit";

const originalWidth = window.innerWidth;
const originalHeight = window.innerHeight;

function setViewport(width: number, height: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
  act(() => window.dispatchEvent(new Event("resize")));
}

afterEach(() => {
  setViewport(originalWidth, originalHeight);
});

describe("ViewportFit", () => {
  it("matches the 75% reference and adapts to viewport changes", () => {
    setViewport(1917, 987);
    const { container } = render(<ViewportFit><button>Dashboard control</button></ViewportFit>);
    const content = container.querySelector<HTMLElement>(".liquids-viewport__content")!;

    expect(screen.getByRole("button", { name: "Dashboard control" })).toBeInTheDocument();
    expect(content.style.transform).toBe("scale(0.75)");
    expect(parseFloat(content.style.width)).toBeCloseTo(100 / 0.75);
    expect(parseFloat(content.style.height)).toBeCloseTo(100 / 0.75);

    setViewport(1280, 900);
    expect(content.style.transform).toBe(`scale(${1280 / 2556})`);

    setViewport(2560, 658);
    expect(content.style.transform).toBe("scale(0.5)");

    setViewport(0, 0);
    expect(content.style.transform).toBe("scale(1)");
  });

  it("unsubscribes from viewport changes on unmount", () => {
    const removeListener = vi.spyOn(window, "removeEventListener");
    const { unmount } = render(<ViewportFit>Dashboard</ViewportFit>);
    unmount();

    expect(removeListener).toHaveBeenCalledWith("resize", expect.any(Function));
    removeListener.mockRestore();
  });
});