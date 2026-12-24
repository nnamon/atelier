import { expect, test } from "bun:test";
import { pictureUrl } from "../src/components/workspace/Thumbnail.js";

test("a card shows the newest version, in the reader's theme when there is a choice", () => {
  const p = (theme: "light" | "dark", version: number) => ({ theme, version, url: `${theme}${version}` });
  expect(pictureUrl({ previews: [] }, "light")).toBeUndefined();
  expect(pictureUrl({ previews: [p("dark", 2), p("light", 2)] }, "light")).toBe("light2");
  expect(pictureUrl({ previews: [p("dark", 2), p("light", 2)] }, "dark")).toBe("dark2");
  expect(pictureUrl({ previews: [p("dark", 1), p("light", 3)] }, "dark")).toBe("light3");
});
