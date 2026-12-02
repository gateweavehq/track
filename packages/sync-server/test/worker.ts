import { WorkspaceDO as Workspace } from "../src";

/** The test Worker's GitHub App secret, as the app's Worker reads its setting. */
export const GITHUB_APP_SECRET = "github-app-test-secret";

/** Test-controlled sealing settings, as the deployment's env would carry them. */
export const webhookSecretSettings: { SECRETS_KEY?: string; SECRETS_KEY_PREVIOUS?: string } = {};

export class WorkspaceDO extends Workspace {
	protected override githubAppSecret(): string | null {
		return GITHUB_APP_SECRET;
	}

	protected override secretsKeySettings() {
		return webhookSecretSettings;
	}
}
