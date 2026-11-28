// The step header reads "Title · Project" with nothing in between: no hidden separator text that copies or reads
// as an empty part ("Project Setup · , Ludo Star").
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { StepFrame } from "../../src/components/step/StepFrame";

const headingText = (html: string): string => {
  const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1] ?? "";
  return h1.replace(/<!--.*?-->/g, "").replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'");
};

describe("StepFrame heading", () => {
  it("joins the step and the project with one separator", () => {
    const html = renderToString(createElement(MemoryRouter, null, createElement(StepFrame, { title: "Project Setup", subject: "Ludo Star" })));
    expect(headingText(html)).toBe("Project Setup · Ludo Star");
  });

  it("shows the step alone without a project", () => {
    const html = renderToString(createElement(MemoryRouter, null, createElement(StepFrame, { title: "Software Engineering" })));
    expect(headingText(html)).toBe("Software Engineering");
  });
});
