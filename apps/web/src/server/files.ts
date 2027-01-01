import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import {
	attachmentName,
	attachmentPath,
	isFileId,
	isImageType,
	isInlineType,
	MAX_FILE_BYTES,
	PREVIEW_MAX_BYTES,
} from "#/lib/attachments";
import { db, getAuth } from "./auth";
import { hasAgentKey, keyTeams } from "./auth/agents";
import { MCP_SCOPE } from "./auth/config";
import { hasConsent } from "./auth/grants";
import { schema } from "./db";
import { demoEnabled } from "./demo/mode";
import { releaseFileStorage, reserveFileStorage } from "./file-quota";
import { limitUploads } from "./rate-limit";
import { findMembershipById, workspaceStub } from "./workspaces";

const FILE_ROUTE = /^\/api\/files\/([^/]+)\/([^/]+)\/([^/]+)$/;

/** Said with 501: trying again does not help, so no browser keeps trying. */
const NOT_SET_UP = "File uploads are not set up on this deployment";

export function isFileRequest(url: URL): boolean {
	return url.pathname.startsWith("/api/files/");
}

/**
 * Gateway to the files attached in workspaces, kept in R2 under `<workspaceId>/<fileId>/<name>`.
 * Only members of the workspace get past it, checked against D1 as the sync gateway does, and
 * everyone else gets the same 404 as a file that does not exist.
 *
 *   PUT  /api/files/:workspaceId/:fileId/:name  upload; the browser makes the id
 *   PUT  /api/files/:workspaceId/:fileId/:name  an agent's upload, no session, with the token in
 *     the X-Track-Upload header so request logs do not write it down with the URL
 *   GET  /api/files/:workspaceId/:fileId/:name  the file, with ranges and revalidation;
 *     `?download=1` asks the browser to save it instead of showing it
 *   GET  /api/files/:workspaceId/:fileId/:name  an agent's download, no session, with the token
 *     `read_file` gave in the X-Track-Download header, checked again on every request
 *   HEAD /api/files/:workspaceId/:fileId/:name
 *
 * A file is never served as a page of this origin: only images, audio, video and plain text show
 * in place, and always under a sandboxing Content-Security-Policy; everything else downloads.
 */
export async function handleFileRequest(request: Request): Promise<Response> {
	const url = new URL(request.url);
	const match = FILE_ROUTE.exec(url.pathname);
	if (!match) return error(404, "Not found");
	const [, workspaceId, fileId, encodedName] = match as unknown as [string, string, string, string];
	const name = decoded(encodedName);
	if (!name || !isFileId(fileId) || attachmentName(name) !== name) return error(404, "Not found");

	const write = request.method === "PUT";
	if (!write && request.method !== "GET" && request.method !== "HEAD") {
		return error(405, "Method not allowed");
	}
	// Each address does one thing: a download address never uploads, an upload address never
	// reads. Neither falls through to a session, so a refused address is never a cookie's request.
	const downloadToken = request.headers.get(DOWNLOAD_HEADER);
	if (downloadToken !== null) {
		if (write) return error(403, "A download address cannot upload");
		return downloadByAddress(request, downloadToken, {
			workspaceId: decoded(workspaceId) ?? "",
			fileId,
			name,
		});
	}
	if (!write && request.headers.has(UPLOAD_HEADER)) {
		return error(403, "An upload address cannot read files");
	}
	// Anyone can join the public demo, so it keeps no files.
	if (write && demoEnabled()) return error(403, "Attachments are turned off in the demo");
	// A token in the URL would be written down with it in request logs. One left there is not an
	// upload, and a session never makes up for an address that fails.
	if (write && url.searchParams.has(UPLOAD_PARAM)) {
		return error(403, "Upload tokens belong in the X-Track-Upload header");
	}
	// An upload address stands in for a session, so no cookie is read for it.
	const token = write ? request.headers.get(UPLOAD_HEADER) : null;
	if (token !== null) {
		return uploadByAddress(request, token, {
			workspaceId: decoded(workspaceId) ?? "",
			fileId,
			name,
		});
	}
	// Session cookies ride along on cross-site requests; only the app itself may upload.
	if (write && request.headers.get("Origin") !== url.origin)
		return error(403, "Cross-origin request");

	const session = await getAuth().api.getSession({ headers: request.headers });
	if (!session) return error(401, "Not signed in");
	const membership = await findMembershipById(db, decoded(workspaceId) ?? "", session.user.id);
	if (!membership) return error(404, "Not found");

	const bucket = env.FILES;
	if (!bucket) return error(501, NOT_SET_UP);
	const key = `${membership.workspaceId}/${fileId}/${name}`;
	if (write) {
		const type = mediaType(request.headers.get("Content-Type"));
		return upload(request, bucket, membership.workspaceId, key, session.user.id, type);
	}
	return serve(request, bucket, key, name, {
		saveAs: url.searchParams.get("download") === "1",
		agent: false,
	});
}

async function upload(
	request: Request,
	bucket: R2Bucket,
	workspaceId: string,
	key: string,
	userId: string,
	type: string,
	size?: number,
): Promise<Response> {
	const length = Number(request.headers.get("Content-Length"));
	if (!request.body || !Number.isInteger(length) || length <= 0) {
		return error(411, "The file's length is needed");
	}
	if (size !== undefined && length !== size) {
		return error(400, `The upload address is for a file of ${size} bytes`);
	}
	if (length > MAX_FILE_BYTES) {
		return error(413, `Files can be up to ${MAX_FILE_BYTES / 1024 / 1024} MB`);
	}
	// A retry sends the whole file again; when it is there already, say so before reading it.
	const existing = await bucket.head(key);
	if (existing) return taken(existing, userId);

	const allowance = await limitUploads(userId, length);
	if (!allowance.allowed) {
		const wait = allowance.retryAfter ?? 60;
		const response = error(
			429,
			`You have uploaded a lot today. Try again in ${Math.ceil(wait / 60)} minutes`,
		);
		response.headers.set("Retry-After", String(wait));
		return response;
	}

	if (!(await reserveFileStorage(bucket, workspaceId, length))) {
		return error(
			413,
			"This workspace's files are full. Whoever runs this Track can raise its limit",
		);
	}
	let stored: R2Object | null;
	try {
		// The file is read whole, at most MAX_FILE_BYTES, so its SHA-256 is kept with it: a reader
		// can then check the bytes it got against the digest read_file names.
		const bytes = await request.arrayBuffer();
		if (bytes.byteLength !== length) {
			await releaseFileStorage(workspaceId, length);
			return error(400, "The file's bytes did not match its length");
		}
		const sha256 = toHex(await crypto.subtle.digest("SHA-256", bytes));
		// The browser puts a file's link in the text before the upload ends, so other members can
		// see the id first. Only the first write stores anything, and R2 decides which was first.
		stored = await bucket.put(key, bytes, {
			onlyIf: new Headers({ "If-None-Match": "*" }),
			httpMetadata: { contentType: type },
			customMetadata: { uploadedBy: userId, sha256 },
		});
	} catch (cause) {
		await releaseFileStorage(workspaceId, length);
		throw cause;
	}
	if (!stored) {
		await releaseFileStorage(workspaceId, length);
		const winner = await bucket.head(key);
		return winner ? taken(winner, userId) : error(503, "Try the upload again");
	}
	if (await removedWithWorkspace(bucket, workspaceId, key)) return error(404, "Not found");
	return Response.json({ size: length }, { status: 201 });
}

/**
 * Deletes a file just stored when its workspace was deleted while it arrived: that deletion may
 * have listed the files before this one was there, and nothing else would delete it. Says whether
 * it did. The space is not given back, as reaching the workspace's object would make it again.
 */
export async function removedWithWorkspace(
	bucket: R2Bucket,
	workspaceId: string,
	key: string,
): Promise<boolean> {
	try {
		const workspace = await db
			.select({ id: schema.organization.id })
			.from(schema.organization)
			.where(eq(schema.organization.id, workspaceId))
			.get();
		if (workspace) return false;
		await bucket.delete(key);
		return true;
	} catch {
		// The file is stored either way, so a look that fails does not fail the upload.
		console.error("files: a stored file's workspace could not be checked");
		return false;
	}
}

/**
 * An upload to an id in use. The file never changes under its link. When the uploader is the one
 * who stored it, this is a retry, or another tab, and 409 tells their browser it is there; when
 * someone else stored it, their browser must not take it for its own.
 */
function taken(object: R2Object, userId: string): Response {
	if (object.customMetadata?.uploadedBy === userId) return error(409, "That file already exists");
	return error(412, "Someone else's file is already at that link");
}

// Upload addresses. An agent working over MCP has no session, so `attach_file` hands it one
// address for one file: the file's path and a token, signed with the app's secret under a purpose
// of its own, that names the workspace, the file, its type and size, the member who asked, the
// agent key or the OAuth approval they asked with (and when that credential expires), and when it
// stops working. Whoever holds it may store that file once, while the member still belongs and the
// key, or that very approval and its credential, are still live.

const UPLOAD_PARAM = "upload";
const UPLOAD_HEADER = "x-track-upload";
const UPLOAD_PURPOSE = "track-file-upload";
/** Long enough to make and send a large file, short enough that a leaked address soon goes. */
const UPLOAD_TTL_SECONDS = 10 * 60;

interface UploadFile {
	workspaceId: string;
	fileId: string;
	name: string;
}

/**
 * What the member asked with: an agent's key, or the one approval (consent) a person gave an OAuth
 * client, with the expiry of the access credential it came in, in seconds since the epoch. A new
 * approval of the same client is another consent, so it does not revive what the old one asked for.
 */
export type UploadAsker =
	{ kind: "key"; id: string } | { kind: "grant"; id: string; credentialExpires: number };

interface UploadGrant extends UploadFile {
	type: string;
	size: number;
	userId: string;
	asker: UploadAsker;
	/** Seconds since the epoch. */
	expires: number;
}

export interface UploadAddress {
	/** The address to `PUT` the file's bytes to. */
	url: string;
	/** The header the file's token travels in, so it stays out of request URLs. */
	headers: Record<string, string>;
	/** The file's path in the app, which the Markdown links. */
	path: string;
	/** The name and type the file is stored and served with. */
	name: string;
	type: string;
	expiresAt: number;
}

/**
 * An address a member may upload one new file to, without a session, for ten minutes. Null where
 * this deployment keeps no files. The caller has checked membership; the upload checks it again,
 * and that the key or grant that asked still works.
 */
export async function uploadAddress(
	origin: string,
	file: {
		workspaceId: string;
		userId: string;
		asker: UploadAsker;
		name: string;
		type: string;
		size: number;
	},
	now = Date.now(),
): Promise<UploadAddress | null> {
	if (!env.FILES || demoEnabled()) return null;
	const grant: UploadGrant = {
		...file,
		fileId: crypto.randomUUID(),
		name: attachmentName(file.name),
		type: mediaType(file.type),
		expires: Math.floor(now / 1000) + UPLOAD_TTL_SECONDS,
	};
	const path = attachmentPath(grant.workspaceId, grant.fileId, grant.name);
	const token = await uploadToken(grant);
	return {
		url: `${origin}${path}`,
		headers: { [UPLOAD_HEADER]: token },
		path,
		name: grant.name,
		type: grant.type,
		expiresAt: grant.expires * 1000,
	};
}

async function uploadByAddress(
	request: Request,
	token: string,
	file: UploadFile,
): Promise<Response> {
	const grant = await readUploadToken(token);
	if (
		!grant ||
		grant.workspaceId !== file.workspaceId ||
		grant.fileId !== file.fileId ||
		grant.name !== file.name
	) {
		return error(403, "This upload address does not work. It may have expired");
	}
	// The member may have left, or been removed, since they asked.
	const membership = await findMembershipById(db, grant.workspaceId, grant.userId);
	if (!membership) return error(404, "Not found");
	// Nor may the key or grant they asked with have been revoked since: an address would otherwise
	// outlive the revoke by up to ten minutes. It answers as a removed member does.
	if (!(await askerIsLive(grant))) return error(404, "Not found");
	const bucket = env.FILES;
	if (!bucket) return error(501, NOT_SET_UP);
	const key = `${membership.workspaceId}/${grant.fileId}/${grant.name}`;
	return upload(request, bucket, membership.workspaceId, key, grant.userId, grant.type, grant.size);
}

async function askerIsLive({
	asker,
	workspaceId,
	userId,
}: {
	asker: UploadAsker;
	workspaceId: string;
	userId: string;
}): Promise<boolean> {
	if (asker.kind === "key") return hasAgentKey(db, asker.id, userId, workspaceId);
	// Agent keys carry their own expiry; a consent relies on the access credential's.
	if (asker.credentialExpires * 1000 <= Date.now()) return false;
	return hasConsent(db, userId, asker.id, MCP_SCOPE);
}

// Download addresses. An agent working over MCP has no session either, so `read_file` hands it
// one address for one file, the mirror of an upload address: a token under a purpose of its own
// that names the workspace, the file, its size, its R2 etag and SHA-256, the member who asked and
// the agent key or OAuth approval they asked with. Every GET or HEAD with it, each range and each
// resume, checks again that the member still belongs and the key or approval is still live, and
// that the object is still the one the token names.

const DOWNLOAD_HEADER = "x-track-download";
const DOWNLOAD_PURPOSE = "track-file-download";
/** Long enough to fetch a large file over a slow link, short enough that a leaked address soon goes. */
const DOWNLOAD_TTL_SECONDS = 10 * 60;
const SHA256 = /^[0-9a-f]{64}$/;

interface DownloadGrant extends UploadFile {
	issueId: string;
	size: number;
	etag: string;
	sha256: string;
	userId: string;
	asker: UploadAsker;
	/** Seconds since the epoch. */
	expires: number;
}

export interface DownloadAddress {
	/** The address to `GET` the file's bytes from. */
	url: string;
	/** The header the file's token travels in, so it stays out of request URLs. */
	headers: Record<string, string>;
	path: string;
	fileId: string;
	name: string;
	type: string;
	size: number;
	sha256: string;
	expiresAt: number;
	/** The image's bytes, base64, when a preview was asked for and the file is a small image. */
	preview?: string;
}

export type DownloadAnswer =
	{ address: DownloadAddress } | { refused: "off" | "not_found" | "too_large" };

/** The workspace, id and name in an attachment's path, or its full URL on this origin. */
export function parseAttachmentPath(
	origin: string,
	value: string,
): { workspaceId: string; fileId: string; name: string } | null {
	let url: URL;
	try {
		url = new URL(value, origin);
	} catch {
		return null;
	}
	if (url.origin !== new URL(origin).origin) return null;
	const match = FILE_ROUTE.exec(url.pathname);
	if (!match) return null;
	const [, workspaceId, fileId, encodedName] = match as unknown as [string, string, string, string];
	const name = decoded(encodedName);
	const workspace = decoded(workspaceId);
	if (!name || !workspace || !isFileId(fileId) || attachmentName(name) !== name) return null;
	return { workspaceId: workspace, fileId, name };
}

/**
 * An address a member may download one attached file from, without a session, for ten minutes.
 * The caller has checked membership; every download checks it again, and that the key or grant
 * that asked still works. Files uploaded before digests were kept get theirs computed here, from
 * the stored bytes, without writing anything back: R2 can only change an object's metadata by
 * writing the object again, and a file never changes under its id.
 */
export async function downloadAddress(
	origin: string,
	request: {
		workspaceId: string;
		userId: string;
		asker: UploadAsker;
		path: string;
		preview: boolean;
		issueId: string;
		visible: (path: string) => Promise<boolean>;
	},
	now = Date.now(),
): Promise<DownloadAnswer> {
	const bucket = env.FILES;
	if (!bucket || demoEnabled()) return { refused: "off" };
	const file = parseAttachmentPath(origin, request.path);
	if (!file || file.workspaceId !== request.workspaceId) return { refused: "not_found" };
	const path = attachmentPath(file.workspaceId, file.fileId, file.name);
	if (!(await request.visible(path))) return { refused: "not_found" };
	const key = `${file.workspaceId}/${file.fileId}/${file.name}`;
	const head = await bucket.head(key);
	if (!head) return { refused: "not_found" };
	if (head.size > MAX_FILE_BYTES) return { refused: "too_large" };
	const type = head.httpMetadata?.contentType ?? "application/octet-stream";
	const stored = head.customMetadata?.sha256;
	const wantsPreview = request.preview && isImageType(type) && head.size <= PREVIEW_MAX_BYTES;
	let sha256 = stored && SHA256.test(stored) ? stored : null;
	let preview: string | undefined;
	if (!sha256 || wantsPreview) {
		// Read by etag, so the digest and the preview are of the object the token will name.
		const object = await bucket.get(key, { onlyIf: { etagMatches: head.etag } });
		if (!object || !("body" in object)) return { refused: "not_found" };
		const bytes = await (object as R2ObjectBody).arrayBuffer();
		sha256 ??= toHex(await crypto.subtle.digest("SHA-256", bytes));
		if (wantsPreview) preview = toBase64(new Uint8Array(bytes));
	}
	const grant: DownloadGrant = {
		issueId: request.issueId,
		...file,
		size: head.size,
		etag: head.etag,
		sha256,
		userId: request.userId,
		asker: request.asker,
		expires: Math.floor(now / 1000) + DOWNLOAD_TTL_SECONDS,
	};
	// Audit issuance without recording names, file contents or bearer headers.
	console.log(
		JSON.stringify({
			event: "file.read",
			member: request.userId,
			workspace: file.workspaceId,
			file: file.fileId,
		}),
	);
	return {
		address: {
			url: `${origin}${path}`,
			headers: { [DOWNLOAD_HEADER]: await downloadToken(grant) },
			path,
			fileId: file.fileId,
			name: file.name,
			type,
			size: head.size,
			sha256,
			expiresAt: grant.expires * 1000,
			...(preview !== undefined && { preview }),
		},
	};
}

async function downloadByAddress(
	request: Request,
	token: string,
	file: UploadFile,
): Promise<Response> {
	const grant = await readDownloadToken(token);
	if (
		!grant ||
		grant.workspaceId !== file.workspaceId ||
		grant.fileId !== file.fileId ||
		grant.name !== file.name
	) {
		return error(403, "This download address does not work. It may have expired");
	}
	// Checked on every request, so a range or a resume after a revoke gets nothing more.
	const membership = await findMembershipById(db, grant.workspaceId, grant.userId);
	if (!membership) return error(404, "Not found");
	if (!(await askerIsLive(grant))) return error(404, "Not found");
	let teamIds: string[] | undefined;
	if (grant.asker.kind === "key") {
		const { agentKey } = schema;
		const row = await db
			.select({ teams: agentKey.teamIds })
			.from(agentKey)
			.where(eq(agentKey.id, grant.asker.id))
			.get();
		if (!row) return error(404, "Not found");
		teamIds = keyTeams(row.teams) ?? undefined;
	}
	const path = attachmentPath(grant.workspaceId, grant.fileId, grant.name);
	if (!(await workspaceStub(membership).canReadAttachment(grant.issueId, path, teamIds)))
		return error(404, "Not found");
	const bucket = env.FILES;
	if (!bucket) return error(503, "File uploads are not set up on this deployment");
	const key = `${membership.workspaceId}/${grant.fileId}/${grant.name}`;
	return serve(request, bucket, key, grant.name, { saveAs: true, agent: true, expected: grant });
}

async function downloadToken(grant: DownloadGrant): Promise<string> {
	const payload = toBase64Url(
		new TextEncoder().encode(
			JSON.stringify([
				grant.workspaceId,
				grant.fileId,
				grant.name,
				grant.size,
				grant.etag,
				grant.sha256,
				grant.userId,
				grant.expires,
				grant.asker.kind,
				grant.asker.id,
				grant.asker.kind === "grant" ? grant.asker.credentialExpires : null,
				grant.issueId,
			]),
		),
	);
	return signToken(DOWNLOAD_PURPOSE, payload);
}

async function readDownloadToken(token: string): Promise<DownloadGrant | null> {
	const fields = await verifiedFields(DOWNLOAD_PURPOSE, token);
	if (!Array.isArray(fields) || fields.length !== 12) return null;
	const [
		workspaceId,
		fileId,
		name,
		size,
		etag,
		sha256,
		userId,
		expires,
		askerKind,
		askerId,
		credential,
		issueId,
	] = fields as unknown[];
	if (
		typeof workspaceId !== "string" ||
		typeof fileId !== "string" ||
		typeof name !== "string" ||
		typeof issueId !== "string" ||
		typeof etag !== "string" ||
		typeof sha256 !== "string" ||
		typeof userId !== "string" ||
		(askerKind !== "key" && askerKind !== "grant") ||
		typeof askerId !== "string" ||
		!Number.isInteger(size) ||
		!Number.isInteger(expires) ||
		(expires as number) * 1000 <= Date.now() ||
		(askerKind === "grant" ? !Number.isInteger(credential) : credential !== null)
	) {
		return null;
	}
	return {
		workspaceId,
		fileId,
		name,
		size: size as number,
		issueId,
		etag,
		sha256,
		userId,
		asker:
			askerKind === "grant"
				? { kind: "grant", id: askerId, credentialExpires: credential as number }
				: { kind: "key", id: askerId },
		expires: expires as number,
	};
}

async function uploadToken(grant: UploadGrant): Promise<string> {
	const payload = toBase64Url(
		new TextEncoder().encode(
			JSON.stringify([
				grant.workspaceId,
				grant.fileId,
				grant.name,
				grant.type,
				grant.size,
				grant.userId,
				grant.expires,
				grant.asker.kind,
				grant.asker.id,
				grant.asker.kind === "grant" ? grant.asker.credentialExpires : null,
			]),
		),
	);
	return signToken(UPLOAD_PURPOSE, payload);
}

async function readUploadToken(token: string): Promise<UploadGrant | null> {
	const fields = await verifiedFields(UPLOAD_PURPOSE, token);
	if (!Array.isArray(fields) || fields.length !== 10) return null;
	const [workspaceId, fileId, name, type, size, userId, expires, askerKind, askerId, credential] =
		fields as unknown[];
	if (
		typeof workspaceId !== "string" ||
		typeof fileId !== "string" ||
		typeof name !== "string" ||
		typeof type !== "string" ||
		typeof userId !== "string" ||
		(askerKind !== "key" && askerKind !== "grant") ||
		typeof askerId !== "string" ||
		!Number.isInteger(size) ||
		!Number.isInteger(expires) ||
		(expires as number) * 1000 <= Date.now() ||
		(askerKind === "grant" ? !Number.isInteger(credential) : credential !== null)
	) {
		return null;
	}
	return {
		workspaceId,
		fileId,
		name,
		type,
		size: size as number,
		userId,
		asker:
			askerKind === "grant"
				? { kind: "grant", id: askerId, credentialExpires: credential as number }
				: { kind: "key", id: askerId },
		expires: expires as number,
	};
}

/** Signs a token's payload under its purpose. */
async function signToken(purpose: string, payload: string): Promise<string> {
	const mac = await crypto.subtle.sign(
		"HMAC",
		await purposeKey(purpose),
		tokenMessage(purpose, payload),
	);
	return `${payload}.${toBase64Url(new Uint8Array(mac))}`;
}

/** A token's fields when it is well formed and signed under `purpose`, else null. */
async function verifiedFields(purpose: string, token: string): Promise<unknown> {
	const [payload = "", signature = "", ...rest] = token.split(".");
	const mac = fromBase64Url(signature);
	const bytes = fromBase64Url(payload);
	if (rest.length > 0 || !mac || mac.length !== 32 || !bytes) return null;
	// `verify` compares in constant time.
	if (
		!(await crypto.subtle.verify(
			"HMAC",
			await purposeKey(purpose),
			mac,
			tokenMessage(purpose, payload),
		))
	) {
		return null;
	}
	try {
		return JSON.parse(new TextDecoder().decode(bytes));
	} catch {
		return null;
	}
}

/**
 * A key of the app's secret for one purpose alone: upload addresses or download addresses. A
 * token made under one purpose is never valid under another, nor as any other token of the secret.
 */
async function purposeKey(purpose: string) {
	const secret = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(env.BETTER_AUTH_SECRET),
		"HKDF",
		false,
		["deriveKey"],
	);
	return crypto.subtle.deriveKey(
		{
			name: "HKDF",
			hash: "SHA-256",
			salt: new Uint8Array(),
			info: new TextEncoder().encode(purpose),
		},
		secret,
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign", "verify"],
	);
}

function tokenMessage(purpose: string, payload: string) {
	return new TextEncoder().encode(`${purpose}:${payload}`);
}

function toBase64(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary);
}

function toHex(buffer: ArrayBuffer): string {
	return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function toBase64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> | null {
	if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
	try {
		const padded = value.replaceAll("-", "+").replaceAll("_", "/");
		const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
		return Uint8Array.from(binary, (char) => char.charCodeAt(0));
	} catch {
		return null;
	}
}

/** How a file is answered: `saveAs` downloads it; an agent's copy is never cached. */
type ServeAs =
	| { saveAs: boolean; agent: false }
	| { saveAs: true; agent: true; expected: Pick<DownloadGrant, "etag" | "size"> };

async function serve(
	request: Request,
	bucket: R2Bucket,
	key: string,
	name: string,
	as: ServeAs,
): Promise<Response> {
	// Check the returned object itself. A separate HEAD before GET leaves a race.
	const changed = (object: R2Object) =>
		as.agent && (object.etag !== as.expected.etag || object.size !== as.expected.size);
	const mismatch = () => error(412, "The file is not the one this address was made for");
	if (request.method === "HEAD") {
		const object = await bucket.head(key);
		if (!object) return error(404, "Not found");
		if (changed(object)) return mismatch();
		const headers = fileHeaders(object, name, as);
		headers.set("Content-Length", String(object.size));
		return new Response(null, { headers });
	}
	const object = await bucket.get(key, { onlyIf: request.headers, range: request.headers });
	if (!object) return error(404, "Not found");
	if (changed(object)) {
		if ("body" in object) await object.body.cancel();
		return mismatch();
	}
	const headers = fileHeaders(object, name, as);
	// Without a body, a precondition failed: the browser's copy is current.
	if (!("body" in object)) return new Response(null, { status: 304, headers });
	const body = (object as R2ObjectBody).body;
	if (object.range && request.headers.has("Range")) {
		// Runtimes differ in which of these they leave out, so take the range apart loosely.
		const range: { offset?: number; length?: number; suffix?: number } = object.range;
		const start = range.suffix !== undefined ? object.size - range.suffix : (range.offset ?? 0);
		const end = range.length !== undefined ? start + range.length : object.size;
		headers.set("Content-Range", `bytes ${start}-${end - 1}/${object.size}`);
		headers.set("Content-Length", String(end - start));
		return new Response(body, { status: 206, headers });
	}
	headers.set("Content-Length", String(object.size));
	return new Response(body, { headers });
}

function fileHeaders(object: R2Object, name: string, as: ServeAs): Headers {
	const stored = object.httpMetadata?.contentType ?? "application/octet-stream";
	const inline = isInlineType(stored) && !as.saveAs && !as.agent;
	// An agent gets the stored type even for a download, so it can tell a video from an error.
	const type =
		!inline && !(as.agent && isInlineType(stored))
			? "application/octet-stream"
			: stored === "text/plain"
				? "text/plain; charset=utf-8"
				: stored;
	return new Headers({
		"Content-Type": type,
		"Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${asciiName(name)}"; filename*=UTF-8''${encodeURIComponent(name)}`,
		// The file is all a browser may load, and nothing in it runs.
		"Content-Security-Policy":
			"default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox",
		"X-Content-Type-Options": "nosniff",
		"Cross-Origin-Resource-Policy": "same-origin",
		"Cache-Control": as.agent ? "private, no-store" : "private, no-cache",
		"Accept-Ranges": "bytes",
		ETag: object.httpEtag,
	});
}

/** The declared type without parameters, or a download type when it is missing or malformed. */
/** A content type as the bucket keeps it: its media type alone, or a download when it is odd. */
export function mediaType(header: string | null): string {
	const type = header?.split(";")[0]?.trim().toLowerCase() ?? "";
	return /^[a-z0-9][\w.+-]*\/[a-z0-9][\w.+-]*$/.test(type) ? type : "application/octet-stream";
}

function asciiName(name: string): string {
	return name.replace(/[^\x20-\x7e]/g, "_");
}

function decoded(segment: string): string | null {
	try {
		return decodeURIComponent(segment);
	} catch {
		return null;
	}
}

function error(status: number, message: string): Response {
	return Response.json({ error: message }, { status });
}
