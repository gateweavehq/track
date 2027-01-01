import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createWorkspaceRefusal, slugProblem } from "./slug";

// What the Worker answers before the router, in `src/server.ts`. The rest of its gateways are
// under /api.
const GATEWAYS = ["api", "mcp", "request"];

/** The first segment of each page's path, from its file's name, which is what names its route. */
function pagePaths(): string[] {
	return readdirSync(resolve(import.meta.dirname, "../routes"))
		.filter((file) => !/^(?:__root|index|\$)/.test(file))
		.map((file) => file.split(".")[0] ?? "");
}

describe("slugProblem", () => {
	it("keeps workspaces off every path the app answers itself", () => {
		const paths = pagePaths();
		expect(paths).toContain("login");
		for (const path of [...paths, ...GATEWAYS]) {
			expect(slugProblem(path), `a workspace at /${path}`).not.toBeNull();
		}
	});

	it("leaves a workspace free to be called what a page used to be", () => {
		expect(slugProblem("account")).toBeNull();
	});
});

describe("slugify", () => {
	it("keeps the letters of Turkish, Vietnamese, German and Nordic names", async () => {
		const { slugify } = await import("./slug");
		expect(slugify("Işık Yazılım")).toBe("isik-yazilim");
		expect(slugify("Đặng Văn")).toBe("dang-van");
		expect(slugify("Straße")).toBe("strasse");
		expect(slugify("\u01fern")).toBe("orn");
		expect(slugify("Søren Łukasz Æther Œuvre Þór")).toBe("soren-lukasz-aether-oeuvre-thor");
		expect(slugify("İstanbul Ğ")).toBe("istanbul-g");
	});

	it("gives an empty address for a name without Latin letters", async () => {
		const { slugify } = await import("./slug");
		expect(slugify("東京")).toBe("");
	});

	it("takes a whole first character, not half an emoji", async () => {
		const { firstCharacter } = await import("./slug");
		expect(firstCharacter("🚀 Team")).toBe("🚀");
		expect(firstCharacter("  ada")).toBe("a");
		expect(firstCharacter("")).toBe("");
	});
});

describe("a workspace that could not be made", () => {
	it("says a URL is taken in words, and what to do", () => {
		expect(
			createWorkspaceRefusal({
				code: "ORGANIZATION_ALREADY_EXISTS",
				message: "Organization already exists",
			}),
		).toBe("That URL is taken. Choose another.");
	});

	it("says any other refusal as it came", () => {
		expect(
			createWorkspaceRefusal({ code: "TOO_MANY_REQUESTS", message: "Too many requests" }),
		).toBe("Too many requests");
		expect(createWorkspaceRefusal({})).toBe("Could not create the workspace");
	});
});
