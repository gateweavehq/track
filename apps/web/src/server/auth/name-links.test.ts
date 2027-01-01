import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../db";
import { invitationEmail } from "../email/templates";
import { createAuth } from "./config";

// Names are printed in invitation emails, where mail programs turn a web address into a link.

let mf: Miniflare;
let d1: Awaited<ReturnType<Miniflare["getD1Database"]>>;

beforeAll(async () => {
	mf = new Miniflare(
		convertV4MiniflareOptions({
			modules: true,
			script: "export default { fetch: () => new Response() };",
			d1Databases: { DB: "auth-name-links-test" },
		}),
	);
	d1 = await mf.getD1Database("DB");
	const migrations = resolve(import.meta.dirname, "../../../migrations");
	for (const file of readdirSync(migrations)
		.filter((name) => name.endsWith(".sql"))
		.sort()) {
		const statements = readFileSync(join(migrations, file), "utf8")
			.split("--> statement-breakpoint")
			.map((statement) => statement.trim())
			.filter(Boolean);
		await d1.batch(statements.map((statement) => d1.prepare(statement)));
	}
});

afterAll(async () => {
	await mf?.dispose();
});

const baseURL = "https://track.test";
const ADDRESSES = [
	"See www.example.org",
	"example.org",
	"Go to HTTP://192.0.2.1",
	"a@b.example",
	"пример.рф",
	"example。com",
	"example．com",
	"example｡com",
];
const NAMES = [
	"Ada Lovelace",
	"J. R. R. Tolkien",
	"Acme Inc.",
	"Release 2.0",
	"Ali e.g.",
	"モーニング娘。ファン",
];

describe("web addresses in names", () => {
	it("are refused when a person or a workspace is named", async () => {
		const auth = createAuth({
			db: createDb(d1 as never),
			secret: "a-test-secret-that-is-long-enough-for-better-auth",
			baseURL,
		});
		const signUp = (name: string, email: string) =>
			auth.api.signUpEmail({
				body: { name, email, password: "a-long-test-password" },
				returnHeaders: true,
			});
		const signedUp = await signUp("Rio", "rio@names.test");
		const headers = new Headers({
			origin: baseURL,
			cookie: signedUp.headers
				.getSetCookie()
				.map((line) => line.split(";")[0])
				.join("; "),
		});
		const space = await auth.api.createOrganization({
			body: { name: "Acme Inc.", slug: "acme-names" },
			headers,
		});
		const refused = { message: expect.stringContaining("web address") };
		for (const [index, name] of ADDRESSES.entries()) {
			await expect(signUp(name, `p${index}@names.test`), name).rejects.toMatchObject(refused);
			await expect(auth.api.updateUser({ body: { name }, headers }), name).rejects.toMatchObject(
				refused,
			);
			await expect(
				auth.api.createOrganization({ body: { name, slug: `space-${index}` }, headers }),
				name,
			).rejects.toMatchObject(refused);
			await expect(
				auth.api.updateOrganization({
					body: { organizationId: space.id, data: { name } },
					headers,
				}),
				name,
			).rejects.toMatchObject(refused);
		}
		for (const name of NAMES) {
			await auth.api.updateUser({ body: { name }, headers });
			await auth.api.updateOrganization({
				body: { organizationId: space.id, data: { name } },
				headers,
			});
		}
	});

	it("that are already stored are printed in an invitation without a link", () => {
		const mail = invitationEmail({
			inviter: { name: "www.first.example", email: "rio@names.test" },
			workspace: "See https://second.example",
			url: "https://track.test/invite/abc",
			expiresAt: Date.now(),
		});
		for (const part of [mail.subject, mail.text, mail.html]) {
			expect(part).not.toMatch(/first\.example|second\.example|https:\/\/second/);
			expect(part).toContain("www[.]first[.]example");
		}
		expect(mail.text).toContain("https://track.test/invite/abc");
	});
});
