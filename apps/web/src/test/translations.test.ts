import { describe, expect, it } from "vitest";
import en from "../../i18n/en.json";
import fr from "../../i18n/fr.json";

/** The path of every string in a translation file, e.g. `events.query_state.error` */
const keys = (value: unknown, path = ""): string[] =>
    typeof value === "object" && value !== null
        ? Object.entries(value).flatMap(([key, child]) =>
              keys(child, path ? `${path}.${key}` : key),
          )
        : [path];

describe("translations", () => {
    it("has the same keys in English and French", () => {
        expect(keys(fr).toSorted()).toEqual(keys(en).toSorted());
    });
});
