/**
 * Settings Track runs without (see src/server/env.d.ts). `secrets.required` in wrangler.jsonc
 * stops a deploy that lacks BETTER_AUTH_SECRET, but in local dev it also drops every other key
 * from .dev.vars. So in dev, these are added to the list when .dev.vars sets them.
 */
export const OPTIONAL_SECRETS = [
	"BETTER_AUTH_URL",
	"SECRETS_KEY",
	"SECRETS_KEY_PREVIOUS",
	"GATEWEAVE_ENVIRONMENT",
	"MCP_CIMD_CLIENT_IDS",
	"MCP_CIMD_ADVERTISE",
	"ID_ISSUER",
	"GITHUB_CLIENT_ID",
	"GITHUB_CLIENT_SECRET",
	"OIDC_ISSUER",
	"OIDC_CLIENT_ID",
	"OIDC_CLIENT_SECRET",
	"OIDC_PROVIDER_NAME",
	"EMAIL_FROM",
	"TURNSTILE_SITE_KEY",
	"TURNSTILE_SECRET_KEY",
	"INTAKE_EMAIL_DOMAIN",
	"ATTACHMENT_QUOTA_MB",
	"LEGAL_NOTICE_URL",
	"PRIVACY_POLICY_URL",
	"TERMS_URL",
	"SIGN_UP_REQUEST_URL",
	"CONNECT_ORIGINS",
	"GITHUB_APP_SLUG",
	"GITHUB_APP_CLIENT_ID",
	"GITHUB_APP_CLIENT_SECRET",
	"GITHUB_APP_WEBHOOK_SECRET",
	"PUSH_VAPID_KEY",
	// Local workerd has no jurisdictions: set, every workspace fails to open.
	"DURABLE_OBJECT_JURISDICTION",
	"TRACK_DEMO",
	"EXTERNAL_MCP",
	"TRACK_APPROVAL_RECEIPT_KEYS",
	"TRACK_FLOWS_PILOT",
	"TRACK_FLOWS_GROWTH_CLIENT_ID",
	"POSTHOG_DISABLED",
	"POSTHOG_MCP_PROJECT_TOKEN",
	"POSTHOG_MCP_HOST",
	"POSTHOG_MCP_WORKSPACE",
] as const;

/** What local dev loads from .dev.vars: the required secrets, and the optional ones it sets. */
export function devSecrets(required: readonly string[], set: ReadonlySet<string>): string[] {
	return [...required, ...OPTIONAL_SECRETS.filter((key) => set.has(key))];
}
