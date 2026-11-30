import { expect, it, vi } from "vitest";
import { trackClientDiscovery } from "./mcp-client-metadata";

const document = "https://client.example.com/track-metadata.json";

it("advertises client metadata only when enabled with a trusted address and transport", () => {
	const fetchResource = vi.fn();
	expect(trackClientDiscovery({ advertise: true, clientIds: document }).discoveryMetadata).toEqual(
		{},
	);
	expect(trackClientDiscovery({ advertise: true, fetchResource }).discoveryMetadata).toEqual({});
	expect(
		trackClientDiscovery({ advertise: true, clientIds: `${document} not-a-url`, fetchResource })
			.discoveryMetadata,
	).toEqual({});
	expect(trackClientDiscovery({ clientIds: document, fetchResource }).discoveryMetadata).toEqual(
		{},
	);
	expect(
		trackClientDiscovery({ advertise: true, clientIds: document, fetchResource }).discoveryMetadata,
	).toEqual({ client_id_metadata_document_supported: true });
});

it("passes only an exact approved document and the cache headers to the private transport", async () => {
	const fetchResource = vi.fn(async (_request: Request) => new Response(null, { status: 304 }));
	const fetch = trackClientDiscovery({
		clientIds: document,
		fetchResource,
	}).fetchClientMetadataResource;
	if (!fetch) throw new Error("Missing client metadata transport");
	await expect(fetch("https://client.example.com/another-document.json")).rejects.toThrow();
	await expect(fetch(document, { method: "POST" })).rejects.toThrow();
	expect(fetchResource).not.toHaveBeenCalled();

	const controller = new AbortController();
	const response = await fetch(document, {
		signal: controller.signal,
		headers: {
			accept: "application/json",
			"if-none-match": '"known"',
			cookie: "test-cookie=ignored",
			authorization: "Bearer synthetic",
		},
	});
	expect(response.status).toBe(304);
	expect(fetchResource).toHaveBeenCalledTimes(1);
	const request = fetchResource.mock.calls[0]?.[0];
	expect(request?.url).toBe(document);
	expect(request?.redirect).toBe("manual");
	expect(Object.fromEntries(request?.headers ?? [])).toEqual({
		accept: "application/json",
		"if-none-match": '"known"',
	});
	controller.abort();
	expect(request?.signal.aborted).toBe(true);
});
