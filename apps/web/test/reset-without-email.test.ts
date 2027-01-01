import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTrack } from "./track-worker";

// A server with no email cannot send anyone a reset link, so docs/self-hosting.md tells whoever runs
// it how to make one. This runs what the guide says, against the public routes of the built Worker.

const origin = "https://track.test";
const PASSWORD = "a-long-test-password";
const NEW_PASSWORD = "another-long-test-password";

let track: Awaited<ReturnType<typeof startTrack>>;

beforeAll(async () => {
	track = await startTrack(origin, { vars: { EMAIL_FROM: "" } });
});

afterAll(async () => {
	await track?.dispose();
});

it("offers neither email recovery nor an unconfigured provider after a sign-up refusal", async () => {
	const html = await (await track.fetch(`${origin}/login?error=SIGN_UP_CLOSED`)).text();
	expect(html).toContain("Already a member?");
	expect(html).not.toContain("linked account on GitHub");
	expect(html).not.toContain('href="/forgot-password"');
});

let clients = 0;

function post(path: string, body: object) {
	clients += 1;
	return track.fetch(`${origin}/api/auth${path}`, {
		method: "POST",
		headers: {
			origin,
			"cf-connecting-ip": `198.51.100.${clients}`,
			"content-type": "application/json",
		},
		body: JSON.stringify(body),
	});
}

const guide = readFileSync(
	join(import.meta.dirname, "..", "..", "..", "docs", "self-hosting.md"),
	"utf8",
);

function fromGuide(pattern: RegExp) {
	const statement = pattern.exec(guide)?.[1];
	if (!statement) throw new Error("The guide has no such statement");
	return statement;
}

const LIST = /"(SELECT id, email FROM user[^"]*)"/;
const MAKE_LINK = /"(INSERT INTO verification [^"]+)"/;

/** Finds someone as the guide says to: by reading the list. */
async function idFromTheList(email: string) {
	const { results } = await track.db.prepare(fromGuide(LIST)).all();
	const id = (results as { id: string; email: string }[]).find((row) => row.email === email)?.id;
	if (!id) throw new Error("They are not in the list");
	return id;
}

const HASH = /^(HASH=.+)$/m;

/** What the database keeps for a reset token: a hash, with nothing of the token beside it. */
function storedIdentifier(token: string) {
	return createHash("sha256").update(`reset-password:${token}`).digest("base64url");
}

/** Runs the guide's own line in a shell, so the test fails if that line hashes otherwise. */
function hashAsTheGuideMakesIt(token: string) {
	const script = `TOKEN=$1\n${fromGuide(HASH)}\nprintf %s "$HASH"`;
	return execFileSync("bash", ["-c", script, "bash", token], { encoding: "utf8" });
}

let rows = 0;

/** The statement the guide gives, for this person and this token. */
function statementFor(person: string, token: string) {
	rows += 1;
	return fromGuide(MAKE_LINK)
		.replaceAll("$ROW_ID", `row-${rows}`)
		.replaceAll("$HASH", hashAsTheGuideMakesIt(token))
		.replaceAll("$PERSON", person);
}

/** The statement the guide gave before identifiers were hashed, for a link made then. */
function plainStatementFor(person: string, token: string) {
	return `INSERT INTO verification (id, identifier, value, expires_at) VALUES ('${token}', 'reset-password:${token}', '${person}', (unixepoch() + 3600) * 1000)`;
}

const EXPIRE_PLAIN_LINKS = readFileSync(
	join(import.meta.dirname, "..", "migrations", "0022_expire-plain-reset-links.sql"),
	"utf8",
);

async function sessionOf(cookie: string) {
	clients += 1;
	const response = await track.fetch(`${origin}/api/auth/get-session`, {
		headers: { "cf-connecting-ip": `198.51.100.${clients}`, cookie },
	});
	return response.json();
}

describe("a server that sends no email", () => {
	it("has nobody paste an address into a command", () => {
		// An address can hold a quote or a $( ), and this runs in a shell and in SQL.
		expect(fromGuide(MAKE_LINK)).not.toContain("@");
		expect(fromGuide(LIST)).not.toContain("@");
	});

	it("keeps the token out of the database", () => {
		const statement = fromGuide(MAKE_LINK);
		expect(statement).not.toContain("$TOKEN");
		expect(statement).toContain("'$HASH'");
		expect(hashAsTheGuideMakesIt("a-token-as-openssl-would-make-it")).toBe(
			storedIdentifier("a-token-as-openssl-would-make-it"),
		);
	});

	it("prints the token only in the fragment of the link", () => {
		expect(fromGuide(/echo "(https:\/\/your-server\/reset-password[^"]*)"/)).toBe(
			"https://your-server/reset-password#$TOKEN",
		);
	});

	it("lets whoever runs it help someone back in, as the guide says, once", async () => {
		const email = "locked-out@reset.test";
		const entered = await post("/sign-up/email", { name: "Ada", email, password: PASSWORD });
		expect(entered.status).toBe(200);
		const cookie = entered.headers
			.getSetCookie()
			.map((line) => line.split(";")[0] ?? "")
			.filter((line) => !line.endsWith("="))
			.join("; ");
		expect(await sessionOf(cookie)).toMatchObject({ user: { email } });

		// It says it cannot do this for them, so the guide is the only way.
		const page = await track.fetch(`${origin}/forgot-password`);
		expect(await page.text()).toContain("does not send email");

		const token = "a-token-as-openssl-would-make-it";
		await track.db.prepare(statementFor(await idFromTheList(email), token)).run();
		const legacy = await track.fetch(
			`${origin}/api/auth/reset-password/${token}?callbackURL=${encodeURIComponent(`${origin}/reset-password`)}`,
			{ redirect: "manual" },
		);
		expect(legacy.status).toBeLessThan(400);
		const legacyLocation = new URL(legacy.headers.get("location") ?? "", origin);
		expect(legacyLocation.pathname).toBe("/reset-password");
		expect(legacyLocation.searchParams.get("token")).toBe(token);
		expect(legacyLocation.searchParams.get("error")).toBeNull();

		const opened = await track.fetch(`${origin}/reset-password?token=${token}`);
		expect(opened.status).toBe(200);

		const chosen = await post("/reset-password", { token, newPassword: NEW_PASSWORD });
		expect(chosen.status).toBe(200);

		expect(await sessionOf(cookie)).toBeNull();
		expect((await post("/sign-in/email", { email, password: PASSWORD })).status).toBe(401);
		expect((await post("/sign-in/email", { email, password: NEW_PASSWORD })).status).toBe(200);

		const again = await post("/reset-password", {
			token,
			newPassword: "yet-another-long-password",
		});
		expect(again.status).toBe(400);
		expect((await post("/sign-in/email", { email, password: NEW_PASSWORD })).status).toBe(200);
	});

	it("changes nothing with a link for an id nobody has", async () => {
		const token = "a-token-for-nobody";
		await track.db.prepare(statementFor("not-anyone", token)).run();
		expect((await post("/reset-password", { token, newPassword: NEW_PASSWORD })).status).toBe(400);
	});

	it("stops taking a link that has run out", async () => {
		const email = "too-late@reset.test";
		const entered = await post("/sign-up/email", { name: "Ada", email, password: PASSWORD });
		expect(entered.status).toBe(200);

		const token = "a-token-left-too-long";
		await track.db.prepare(statementFor(await idFromTheList(email), token)).run();
		const row = await track.db
			.prepare("SELECT expires_at AS expiresAt FROM verification WHERE identifier = ?")
			.bind(storedIdentifier(token))
			.first<{ expiresAt: number }>();
		// An hour, as the guide says.
		expect(row?.expiresAt).toBeGreaterThan(Date.now() + 59 * 60 * 1000);
		expect(row?.expiresAt).toBeLessThanOrEqual(Date.now() + 60 * 60 * 1000);

		await track.db
			.prepare("UPDATE verification SET expires_at = ? WHERE identifier = ?")
			.bind(Date.now() - 1000, storedIdentifier(token))
			.run();
		expect((await post("/reset-password", { token, newPassword: NEW_PASSWORD })).status).toBe(400);
		expect((await post("/sign-in/email", { email, password: PASSWORD })).status).toBe(200);
	});

	it("ends the links made before tokens were hashed, and new links still work", async () => {
		const email = "made-earlier@reset.test";
		const entered = await post("/sign-up/email", { name: "Ada", email, password: PASSWORD });
		expect(entered.status).toBe(200);
		const person = await idFromTheList(email);

		const old = "a-token-made-before-the-change";
		await track.db.prepare(plainStatementFor(person, old)).run();
		const check = () =>
			track.fetch(
				`${origin}/api/auth/reset-password/${old}?callbackURL=${encodeURIComponent(`${origin}/reset-password`)}`,
				{ redirect: "manual" },
			);
		const errorOf = async () =>
			new URL((await check()).headers.get("location") ?? "", origin).searchParams.get("error");
		// Better Auth still finds a plain identifier when the hashed one is missing, so without
		// the migration this link would still reset the password.
		expect(await errorOf()).toBeNull();

		await track.db.prepare(EXPIRE_PLAIN_LINKS.replace(/^--.*$/gm, "").trim()).run();
		expect(await errorOf()).toBe("INVALID_TOKEN");
		expect((await post("/reset-password", { token: old, newPassword: NEW_PASSWORD })).status).toBe(
			400,
		);
		expect((await post("/sign-in/email", { email, password: PASSWORD })).status).toBe(200);

		const token = "a-token-made-after-the-change";
		await track.db.prepare(statementFor(person, token)).run();
		expect((await post("/reset-password", { token, newPassword: NEW_PASSWORD })).status).toBe(200);
		expect((await post("/sign-in/email", { email, password: NEW_PASSWORD })).status).toBe(200);
	});

	it("takes no hash read from the database as a token", async () => {
		const email = "read-the-backup@reset.test";
		const entered = await post("/sign-up/email", { name: "Ada", email, password: PASSWORD });
		expect(entered.status).toBe(200);

		const token = "a-token-whose-hash-leaked";
		await track.db.prepare(statementFor(await idFromTheList(email), token)).run();
		const leaked = storedIdentifier(token);
		expect(
			(await post("/reset-password", { token: leaked, newPassword: NEW_PASSWORD })).status,
		).toBe(400);
		expect((await post("/sign-in/email", { email, password: PASSWORD })).status).toBe(200);
	});
});
