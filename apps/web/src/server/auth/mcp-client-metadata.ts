import { createCimdClientDiscovery, validateClientIdUrl } from "@better-auth/cimd";
import type { ClientDiscovery } from "@better-auth/oauth-provider";

export interface ClientMetadataConfig {
	advertise?: boolean | undefined;
	clientIds?: string | undefined;
	fetchResource?: ((request: Request) => Promise<Response>) | undefined;
}

function trustedClientIds(config: ClientMetadataConfig | undefined): Set<string> {
	const ids = new Set<string>();
	if (!config?.fetchResource) return ids;
	for (const id of config.clientIds?.split(/\s+/).filter(Boolean) ?? []) {
		// The consent request accepts client IDs up to 256 characters.
		if (id.length > 256 || validateClientIdUrl(id) !== null) return new Set();
		if (new URL(id).href !== id) return new Set();
		ids.add(id);
	}
	return ids;
}

/** Uses a private transport that validates and pins the destination before connecting. */
export function trackClientDiscovery(config?: ClientMetadataConfig): ClientDiscovery {
	const allowed = trustedClientIds(config);
	const discovery = createCimdClientDiscovery({
		metadataProfile: "mcp-2026-07-28",
		isMetadataDocumentUrlAllowed: (url) => allowed.has(url),
		async fetchClientMetadataResource(input, init) {
			const request = new Request(input, init);
			if (!allowed.has(request.url) || request.method !== "GET" || !config?.fetchResource) {
				throw new TypeError("Client metadata request is outside the configured transport scope");
			}
			const headers = new Headers();
			for (const name of ["accept", "if-none-match", "if-modified-since"]) {
				const value = request.headers.get(name);
				if (value !== null) headers.set(name, value);
			}
			return config.fetchResource(
				new Request(request.url, {
					headers,
					redirect: "manual",
					signal: request.signal,
				}),
			);
		},
	});
	return {
		...discovery,
		discoveryMetadata: config?.advertise && allowed.size ? discovery.discoveryMetadata : {},
		resolve(ctx, clientId, existing) {
			if (allowed.has(clientId)) return discovery.resolve(ctx, clientId, existing);
			// Removing the client ID stops new registrations. The provider still checks existing grants
			// against their saved client, consent, redirect and resource restrictions.
			return Promise.resolve(
				existing?.clientId === clientId &&
					existing.clientDiscoveryId === discovery.id &&
					!existing.disabled
					? existing
					: null,
			);
		},
	};
}
